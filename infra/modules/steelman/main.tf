# One Steelman environment in one GCP project (plans/architecture.md §5 and §6;
# M1-14b). staging/ and production/ each use this module with their own
# settings. What it holds, in reading order:
#
#   apis           the Google services the rest needs, switched on
#   database       Cloud SQL for Postgres 17: backups 14 days, restore to any
#                  moment of the last 7, a weekly export kept 8 weeks
#   secrets        Secret Manager: the database's logins and the sign-in secret,
#                  which Terraform makes; Resend's key, Google's client
#                  secret, Stripe's two, and OpenRouter's key, which the
#                  builder adds (see infra/README.md)
#   identities     a service account for each job to be done, each with only
#                  what that job needs, and GitHub's way in without a key
#   the service    Cloud Run: the service at the domain, the migration job,
#                  the daily job, the operator job
#   AI jobs        Cloud Tasks' queue, the private runner it calls (M4c-6),
#                  and the private fetcher the runner calls (M4e-9)
#   schedules      Cloud Scheduler: the daily job, the weekly export, and on
#                  staging the nightly stop
#   logs           Cloud Logging: request logs and Steelman's own log kept
#                  30 days, as the privacy page says
#   monitoring     an uptime check, the budget, and four log lines about AI
#                  jobs and payments, alerting by email
#
# The service and jobs start on Google's sample container; the deploy workflow
# (M1-14c) puts Steelman's own image in, so Terraform leaves the image alone.

locals {
  name         = "steelman"
  origin       = "https://${var.domain}"
  placeholder  = "us-docker.pkg.dev/cloudrun/container/hello"
  service_user = "steelman_service"
  owner_user   = "steelman_owner"
  database     = "steelman"
  socket       = "/cloudsql/${google_sql_database_instance.main.connection_name}"
}

data "google_project" "this" {
  project_id = var.project_id
}

# ── APIs ──

resource "google_project_service" "apis" {
  for_each = toset([
    "artifactregistry.googleapis.com",
    "billingbudgets.googleapis.com",
    "cloudresourcemanager.googleapis.com",
    "cloudscheduler.googleapis.com",
    "cloudtasks.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "monitoring.googleapis.com",
    "run.googleapis.com",
    "secretmanager.googleapis.com",
    "sqladmin.googleapis.com",
    "sts.googleapis.com",
  ])
  project            = var.project_id
  service            = each.value
  disable_on_destroy = false
}

# ── Database ──

resource "google_sql_database_instance" "main" {
  project             = var.project_id
  name                = "${local.name}-${var.environment}"
  region              = var.region
  database_version    = "POSTGRES_17"
  deletion_protection = true

  settings {
    # The smallest shared-core size, in the edition that offers it (architecture §5: about $9–10 a month).
    edition               = "ENTERPRISE"
    tier                  = "db-f1-micro"
    availability_type     = "ZONAL"
    disk_type             = "PD_SSD"
    disk_size             = 10
    disk_autoresize       = true
    disk_autoresize_limit = 20 # GB: the disk grows on its own up to here and no further (architecture §6)

    backup_configuration {
      enabled                        = true
      start_time                     = var.backup_start_time
      point_in_time_recovery_enabled = true
      transaction_log_retention_days = 7 # the most this edition allows (architecture §6)
      backup_retention_settings {
        retained_backups = 14
        retention_unit   = "COUNT"
      }
    }

    # Reached only through Cloud Run's own connection to Cloud SQL, which signs in with IAM: no address is open.
    ip_configuration {
      ipv4_enabled = true
      ssl_mode     = "ENCRYPTED_ONLY"
    }

    maintenance_window {
      day  = 7 # Sunday
      hour = 9 # UTC
    }
  }

  lifecycle {
    # On staging, the nightly stop, the morning start, and the deploy workflow's start change this; Terraform leaves it to them.
    ignore_changes = [settings[0].activation_policy]
  }

  depends_on = [google_project_service.apis]
}

resource "google_sql_database" "steelman" {
  project  = var.project_id
  instance = google_sql_database_instance.main.name
  name     = local.database
}

# The database's owner: the migration job signs in as it. The service has its own login, with only
# steelman_app's rights, which the migration job creates (app/server/src/db/service-login.ts).
resource "random_password" "owner" {
  length  = 32
  special = false
}

resource "random_password" "service" {
  length  = 32
  special = false
}

resource "google_sql_user" "owner" {
  project  = var.project_id
  instance = google_sql_database_instance.main.name
  name     = local.owner_user
  password = random_password.owner.result
  # It owns every table, so Postgres would refuse to drop it; if Terraform ever removes it, it leaves it be.
  deletion_policy = "ABANDON"
}

# ── Secrets ──
#
# Terraform makes the first four, so their values are in Terraform's state, which is kept in a private bucket
# with versioning (infra/README.md). The builder adds the rest: Terraform gives them a placeholder only. Stripe's
# two (M4d-9) are read by the service's account alone, and OpenRouter's key (M4e-9) by the runner's account alone.

resource "random_password" "auth" {
  length  = 48
  special = false
}

locals {
  made_secrets = {
    "database-url"              = "postgres://${local.service_user}:${random_password.service.result}@localhost/${local.database}?host=${local.socket}"
    "migrate-database-url"      = "postgres://${local.owner_user}:${random_password.owner.result}@localhost/${local.database}?host=${local.socket}"
    "service-database-password" = random_password.service.result
    "better-auth-secret"        = random_password.auth.result
  }
  builder_secrets = ["resend-api-key", "google-client-secret", "stripe-secret-key", "stripe-webhook-secret", "openrouter-api-key"]
}

resource "google_secret_manager_secret" "made" {
  for_each  = local.made_secrets
  project   = var.project_id
  secret_id = each.key
  replication {
    auto {}
  }
  depends_on = [google_project_service.apis]
}

resource "google_secret_manager_secret_version" "made" {
  for_each    = local.made_secrets
  secret      = google_secret_manager_secret.made[each.key].id
  secret_data = each.value
}

resource "google_secret_manager_secret" "builder" {
  for_each  = toset(local.builder_secrets)
  project   = var.project_id
  secret_id = each.value
  replication {
    auto {}
  }
  depends_on = [google_project_service.apis]
}

# A placeholder, so the service can be created before the builder adds the real value as a newer version.
resource "google_secret_manager_secret_version" "builder_placeholder" {
  for_each    = toset(local.builder_secrets)
  secret      = google_secret_manager_secret.builder[each.value].id
  secret_data = "not-set-yet"
  lifecycle {
    ignore_changes = [secret_data, enabled]
  }
}

# ── Identities ──

resource "google_service_account" "service" {
  project      = var.project_id
  account_id   = "steelman-service"
  display_name = "Steelman service (the app and its daily job)"
  depends_on   = [google_project_service.apis]
}

resource "google_service_account" "migrate" {
  project      = var.project_id
  account_id   = "steelman-migrate"
  display_name = "Steelman migrations (signs in to the database as its owner)"
  depends_on   = [google_project_service.apis]
}

resource "google_service_account" "scheduler" {
  project      = var.project_id
  account_id   = "steelman-scheduler"
  display_name = "Steelman schedules (starts the daily job, the export, and the nightly stop)"
  depends_on   = [google_project_service.apis]
}

# The AI job runner (M4c-6; decision record 010). It reaches the database, reads the service's database login and
# OpenRouter's key (M4e-9), and may call the fetcher, and nothing else: it can't add tasks or act as another account.
resource "google_service_account" "runner" {
  project      = var.project_id
  account_id   = "steelman-runner"
  display_name = "Steelman runner (runs AI jobs; reaches the database, adds no tasks)"
  depends_on   = [google_project_service.apis]
}

# The fetcher (M4e-9; decision record 010) opens the addresses that sources cite. Somebody else supplies each
# address, so this account holds no role anywhere: a trick address that reaches the metadata server gets a token
# that opens nothing of ours.
resource "google_service_account" "fetcher" {
  project      = var.project_id
  account_id   = "steelman-fetcher"
  display_name = "Steelman fetcher (opens the pages sources cite; holds no rights)"
  depends_on   = [google_project_service.apis]
}

# Cloud Tasks signs each task's token as this account. Its only right is to call the runner.
resource "google_service_account" "tasks" {
  project      = var.project_id
  account_id   = "steelman-tasks"
  display_name = "Steelman tasks (Cloud Tasks calls the runner as it, and it can do nothing else)"
  depends_on   = [google_project_service.apis]
}

resource "google_service_account" "deploy" {
  project      = var.project_id
  account_id   = "steelman-deploy"
  display_name = "Steelman deploys from GitHub (can deploy, can't read secrets)"
  depends_on   = [google_project_service.apis]
}

# The service, the migrations, and the runner reach the database through Cloud Run's connection to Cloud SQL.
resource "google_project_iam_member" "sql_client" {
  for_each = { service = google_service_account.service.email, migrate = google_service_account.migrate.email, runner = google_service_account.runner.email }
  project  = var.project_id
  role     = "roles/cloudsql.client"
  member   = "serviceAccount:${each.value}"
}

# Each reads only its own secrets.
locals {
  secret_readers = {
    "service/database-url"              = ["service", google_secret_manager_secret.made["database-url"].id]
    "service/better-auth-secret"        = ["service", google_secret_manager_secret.made["better-auth-secret"].id]
    "service/resend-api-key"            = ["service", google_secret_manager_secret.builder["resend-api-key"].id]
    "service/google-client-secret"      = ["service", google_secret_manager_secret.builder["google-client-secret"].id]
    "service/stripe-secret-key"         = ["service", google_secret_manager_secret.builder["stripe-secret-key"].id]
    "service/stripe-webhook-secret"     = ["service", google_secret_manager_secret.builder["stripe-webhook-secret"].id]
    "migrate/migrate-database-url"      = ["migrate", google_secret_manager_secret.made["migrate-database-url"].id]
    "migrate/service-database-password" = ["migrate", google_secret_manager_secret.made["service-database-password"].id]
    "runner/database-url"               = ["runner", google_secret_manager_secret.made["database-url"].id]
    "runner/openrouter-api-key"         = ["runner", google_secret_manager_secret.builder["openrouter-api-key"].id]
  }
  accounts = { service = google_service_account.service.email, migrate = google_service_account.migrate.email, runner = google_service_account.runner.email }
}

resource "google_secret_manager_secret_iam_member" "readers" {
  for_each  = local.secret_readers
  secret_id = each.value[1]
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${local.accounts[each.value[0]]}"
}

# GitHub's way in, with no key stored anywhere (architecture §6): GitHub proves which repository, branch, and
# environment a run belongs to, and only this repository's runs may act as the deploy account. Staging takes
# runs from main; production only runs on main in GitHub's protected "production" environment, which the builder approves.
resource "google_iam_workload_identity_pool" "github" {
  project                   = var.project_id
  workload_identity_pool_id = "github"
  display_name              = "GitHub Actions"
  depends_on                = [google_project_service.apis]
}

resource "google_iam_workload_identity_pool_provider" "github" {
  project                            = var.project_id
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "github"
  display_name                       = "GitHub Actions"
  attribute_mapping = {
    "google.subject"        = "assertion.sub"
    "attribute.repository"  = "assertion.repository"
    "attribute.ref"         = "assertion.ref"
    "attribute.environment" = "assertion.environment"
  }
  # Staging: only runs on main that a merge, a schedule, or the builder started; never a pull request's run.
  attribute_condition = var.environment == "production" ? "assertion.repository == '${var.github_repository}' && assertion.environment == 'production' && assertion.ref == 'refs/heads/main'" : "assertion.repository == '${var.github_repository}' && assertion.ref == 'refs/heads/main' && assertion.event_name in ['push', 'schedule', 'workflow_dispatch']"
  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

resource "google_service_account_iam_member" "deploy_from_github" {
  service_account_id = google_service_account.deploy.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.repository/${var.github_repository}"
}

# What deploying takes: push the image, deploy the service and jobs and run the migration job, act as the
# accounts they run as, and (staging) start the database. Not reading secrets. Cloud SQL Editor, which starting
# the database needs, also lets its holder export the database or change its settings, so only staging, whose
# database each deploy starts, has it (M2-13, plans/reviews/deployment-trust-boundary.md).
resource "google_project_iam_member" "deploy" {
  for_each = toset(concat(["roles/run.developer"], var.stop_database_nightly ? ["roles/cloudsql.editor"] : []))
  project  = var.project_id
  role     = each.value
  member   = "serviceAccount:${google_service_account.deploy.email}"
}

resource "google_artifact_registry_repository_iam_member" "deploy_push" {
  project    = var.project_id
  location   = var.region
  repository = google_artifact_registry_repository.images.name
  role       = "roles/artifactregistry.writer"
  member     = "serviceAccount:${google_service_account.deploy.email}"
}

# The deploy runs the service, the migrations, the AI job runner (M4c-6), and the fetcher (M4e-9) as their own
# accounts, so it may act as each. Its Cloud Run role is on the project, so neither service needs a grant of its own.
resource "google_service_account_iam_member" "deploy_acts_as" {
  for_each           = { service = google_service_account.service.name, migrate = google_service_account.migrate.name, runner = google_service_account.runner.name, fetcher = google_service_account.fetcher.name }
  service_account_id = each.value
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.deploy.email}"
}

# ── The service ──

resource "google_artifact_registry_repository" "images" {
  project       = var.project_id
  location      = var.region
  repository_id = local.name
  format        = "DOCKER"
  description   = "Steelman's container images"
  # Keep the ten newest images (enough to roll back to any recent release); delete older ones.
  cleanup_policies {
    id     = "keep-recent"
    action = "KEEP"
    most_recent_versions {
      keep_count = 10
    }
  }
  cleanup_policies {
    id     = "delete-old"
    action = "DELETE"
    condition {
      older_than = "2592000s" # 30 days
    }
  }
  depends_on = [google_project_service.apis]
}

locals {
  # The AI settings say where the service adds a job (the queue), which address the task calls (the runner), and
  # which account Cloud Tasks signs the task's token as (M4c-6). Without them AI is off. Production gets them only
  # with ai_model_on, because its runner refuses the fake model: before that a job would be charged and never run.
  queue_env = var.environment != "production" || var.ai_model_on ? {
    AI_QUEUE         = google_cloud_tasks_queue.ai_jobs.id
    AI_RUNNER_URL    = google_cloud_run_v2_service.runner.uri
    AI_TASKS_ACCOUNT = google_service_account.tasks.email
  } : {}
  plain_env = merge(
    {
      APP_ORIGIN       = local.origin
      APP_ENVIRONMENT  = var.environment
      EMAIL_FROM       = var.email_from
      GOOGLE_CLIENT_ID = var.google_client_id
    },
    local.queue_env,
    var.posthog_key == "" ? {} : { POSTHOG_KEY = var.posthog_key },
  )
  service_secrets = merge({
    DATABASE_URL         = google_secret_manager_secret.made["database-url"].secret_id
    BETTER_AUTH_SECRET   = google_secret_manager_secret.made["better-auth-secret"].secret_id
    RESEND_API_KEY       = google_secret_manager_secret.builder["resend-api-key"].secret_id
    GOOGLE_CLIENT_SECRET = google_secret_manager_secret.builder["google-client-secret"].secret_id
  }, local.payment_secrets)
  # Stripe's two settings reach the service only once the builder turns payments_on on (M4d-9). The service
  # refuses to start on the placeholder Terraform writes, so an apply made before the builder has filled both
  # secrets must not give the service these settings, or its next version would never start.
  payment_secrets = var.payments_on ? {
    STRIPE_SECRET_KEY     = google_secret_manager_secret.builder["stripe-secret-key"].secret_id
    STRIPE_WEBHOOK_SECRET = google_secret_manager_secret.builder["stripe-webhook-secret"].secret_id
  } : {}
}

resource "google_cloud_run_v2_service" "app" {
  project             = var.project_id
  name                = local.name
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = var.environment == "production"

  template {
    service_account = google_service_account.service.email
    scaling {
      min_instance_count = 0
      max_instance_count = var.max_instances
    }
    containers {
      image = local.placeholder
      ports {
        container_port = 8080
      }
      resources {
        limits = { cpu = "1", memory = "512Mi" }
      }
      dynamic "env" {
        for_each = local.plain_env
        content {
          name  = env.key
          value = env.value
        }
      }
      dynamic "env" {
        for_each = local.service_secrets
        content {
          name = env.key
          value_source {
            secret_key_ref {
              secret  = env.value
              version = "latest"
            }
          }
        }
      }
      volume_mounts {
        name       = "cloudsql"
        mount_path = "/cloudsql"
      }
    }
    volumes {
      name = "cloudsql"
      cloud_sql_instance {
        instances = [google_sql_database_instance.main.connection_name]
      }
    }
  }

  lifecycle {
    # The deploy workflows own what each release changes: the image, and which version gets the traffic (each is
    # deployed with none at a test address, then given all of it).
    #
    # The version's name is not in this list, and must stay out of it. `gcloud run deploy --tag candidate` names
    # each new version, and Cloud Run keeps that name in the service's template. Ignoring template[0].revision made
    # Terraform send the name back with its next change, and Cloud Run answered "Error 409: Revision named '…' with
    # different configuration already exists" (November 23 and December 14). Without it, a plan made after a deploy
    # shows `revision = "steelman-…" -> null` on this service, and the apply has Cloud Run name a new version with
    # the same image and settings (infra/README.md, "Changing it later").
    ignore_changes = [template[0].containers[0].image, traffic, client, client_version]
  }

  depends_on = [google_secret_manager_secret_iam_member.readers, google_project_iam_member.sql_client, google_secret_manager_secret_version.made, google_secret_manager_secret_version.builder_placeholder]
}

# Anyone may reach the site: who may do what is the service's own sign-in and roles (architecture §7).
resource "google_cloud_run_v2_service_iam_member" "public" {
  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_service.app.name
  role     = "roles/run.invoker"
  member   = "allUsers"
}

# The address (architecture §6: domain mapping, a preview feature, acceptable for the class trial). Google gives
# the DNS records to add in Cloudflare: see the dns_records output.
resource "google_cloud_run_domain_mapping" "app" {
  project  = var.project_id
  location = var.region
  name     = var.domain
  metadata {
    namespace = var.project_id
  }
  spec {
    route_name = google_cloud_run_v2_service.app.name
  }
}

# The migration job: signs in as the database's owner, applies what's new, and creates the service's login.
resource "google_cloud_run_v2_job" "migrate" {
  project             = var.project_id
  name                = "${local.name}-migrate"
  location            = var.region
  deletion_protection = false

  template {
    task_count = 1
    template {
      service_account = google_service_account.migrate.email
      max_retries     = 0
      timeout         = "600s"
      containers {
        image   = local.placeholder
        command = ["node", "server/dist/migrate-cli.mjs"]
        env {
          name  = "SERVICE_DATABASE_USER"
          value = local.service_user
        }
        env {
          name = "DATABASE_URL"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.made["migrate-database-url"].secret_id
              version = "latest"
            }
          }
        }
        env {
          name = "SERVICE_DATABASE_PASSWORD"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.made["service-database-password"].secret_id
              version = "latest"
            }
          }
        }
        volume_mounts {
          name       = "cloudsql"
          mount_path = "/cloudsql"
        }
      }
      volumes {
        name = "cloudsql"
        cloud_sql_instance {
          instances = [google_sql_database_instance.main.connection_name]
        }
      }
    }
  }

  lifecycle {
    ignore_changes = [template[0].template[0].containers[0].image, client, client_version]
  }

  depends_on = [google_secret_manager_secret_iam_member.readers, google_project_iam_member.sql_client, google_secret_manager_secret_version.made]
}

# The weekly margin email's settings for the daily job (M4j-3): the Resend key the service's account already reads,
# the sender, and the builder's address from alert_email, which lives only in the uncommitted terraform.tfvars. Only
# where Cloud Scheduler runs the daily job (production). Staging's deploy runs it after every merge, so a Monday with
# three merges would send three emails; staging leaves these out and its daily job only prints the report, and the
# builder emails it from the operator job by hand (infra/README.md). The same switch leaves out staging's schedule.
locals {
  daily_email_secrets = var.stop_database_nightly ? {} : {
    RESEND_API_KEY = google_secret_manager_secret.builder["resend-api-key"].secret_id
  }
  daily_email_settings = var.stop_database_nightly ? {} : {
    EMAIL_FROM       = var.email_from
    MARGIN_REPORT_TO = var.alert_email
  }
}

# The daily email of replies and closing soon (L-07, M3e-6) needs two settings more: the site's address for its links,
# and the sign-in secret the service's account already reads, from which it derives the key that seals each unsubscribe
# link. It also uses the Resend key and the sender above. Behind the same switch, for the same reason: staging's job
# runs after every merge, so it gets neither, sends no daily email, and only warns that the email is skipped.
locals {
  daily_digest_secrets = var.stop_database_nightly ? {} : {
    BETTER_AUTH_SECRET = google_secret_manager_secret.made["better-auth-secret"].secret_id
  }
  daily_digest_settings = var.stop_database_nightly ? {} : {
    APP_ORIGIN = local.origin
  }
}

# The daily job: the retention table's clean-up (app/server/src/jobs/daily.ts), as the service. On Mondays (UTC) it
# also emails the weekly margin report to the builder where it runs on a schedule (M4j-3), and every day it sends the
# daily email of replies and closing soon there (M3e-6).
resource "google_cloud_run_v2_job" "daily" {
  project             = var.project_id
  name                = "${local.name}-daily"
  location            = var.region
  deletion_protection = false

  template {
    task_count = 1
    template {
      service_account = google_service_account.service.email
      max_retries     = 1
      timeout         = "600s"
      containers {
        image   = local.placeholder
        command = ["node", "server/dist/daily-cli.mjs"]
        env {
          name = "DATABASE_URL"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.made["database-url"].secret_id
              version = "latest"
            }
          }
        }
        # The weekly margin email to the builder (M4j-3), only where a schedule runs this job (local.daily_email_*).
        dynamic "env" {
          for_each = local.daily_email_secrets
          content {
            name = env.key
            value_source {
              secret_key_ref {
                secret  = env.value
                version = "latest"
              }
            }
          }
        }
        dynamic "env" {
          for_each = local.daily_email_settings
          content {
            name  = env.key
            value = env.value
          }
        }
        # The daily email of replies and closing soon (L-07, M3e-6), likewise only where a schedule runs this job.
        dynamic "env" {
          for_each = local.daily_digest_secrets
          content {
            name = env.key
            value_source {
              secret_key_ref {
                secret  = env.value
                version = "latest"
              }
            }
          }
        }
        dynamic "env" {
          for_each = local.daily_digest_settings
          content {
            name  = env.key
            value = env.value
          }
        }
        volume_mounts {
          name       = "cloudsql"
          mount_path = "/cloudsql"
        }
      }
      volumes {
        name = "cloudsql"
        cloud_sql_instance {
          instances = [google_sql_database_instance.main.connection_name]
        }
      }
    }
  }

  lifecycle {
    ignore_changes = [template[0].template[0].containers[0].image, client, client_version]
  }

  depends_on = [google_secret_manager_secret_iam_member.readers, google_project_iam_member.sql_client, google_secret_manager_secret_version.made]
}

# The operator job: the builder's suspend, unsuspend, and make-private (app/server/src/jobs/operator.ts; M3d-36,
# finding F8 of the public-spaces security review), as the service. Nothing schedules it: the builder runs it by hand,
# with the command as its arguments (infra/README.md, "Taking something down"). A failed run isn't retried, so a
# takedown that fails says so once and is never quietly run again.
resource "google_cloud_run_v2_job" "operator" {
  project             = var.project_id
  name                = "${local.name}-operator"
  location            = var.region
  deletion_protection = false

  template {
    task_count = 1
    template {
      service_account = google_service_account.service.email
      max_retries     = 0
      timeout         = "300s"
      containers {
        image   = local.placeholder
        command = ["node", "server/dist/operator-cli.mjs"]
        env {
          name = "DATABASE_URL"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.made["database-url"].secret_id
              version = "latest"
            }
          }
        }
        # The weekly margin email to the builder (M4j-3): the Resend key the service's account already reads, the
        # sender, and the builder's address from alert_email, which lives only in the uncommitted terraform.tfvars.
        env {
          name = "RESEND_API_KEY"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.builder["resend-api-key"].secret_id
              version = "latest"
            }
          }
        }
        env {
          name  = "EMAIL_FROM"
          value = var.email_from
        }
        env {
          name  = "MARGIN_REPORT_TO"
          value = var.alert_email
        }
        volume_mounts {
          name       = "cloudsql"
          mount_path = "/cloudsql"
        }
      }
      volumes {
        name = "cloudsql"
        cloud_sql_instance {
          instances = [google_sql_database_instance.main.connection_name]
        }
      }
    }
  }

  lifecycle {
    ignore_changes = [template[0].template[0].containers[0].image, client, client_version]
  }

  depends_on = [google_secret_manager_secret_iam_member.readers, google_project_iam_member.sql_client, google_secret_manager_secret_version.made]
}

# ── AI jobs ──
#
# The service records a job, takes its credits, and adds a task to this queue. Cloud Tasks calls the runner with
# a token signed as the tasks account, and Cloud Run checks that token before the request reaches the runner
# (M4c-6; decision record 010). A job is claimed once in the database, so a second delivery does nothing.

# A task is tried at most 3 times, 10 seconds and then 20 seconds apart. Cloud Tasks stops retrying only once both
# max_attempts and max_retry_duration are reached, and a duration of 0s has no limit, so the count alone ends the
# retries (Google's "Configure Cloud Tasks queues" page and its RetryConfig reference, read December 11, 2026). A job
# that dies after that is failed and refunded by the sweep.
resource "google_cloud_tasks_queue" "ai_jobs" {
  project  = var.project_id
  name     = "${local.name}-ai-jobs"
  location = var.region

  rate_limits {
    max_concurrent_dispatches = 8
  }

  retry_config {
    max_attempts       = 3
    max_retry_duration = "0s"
    min_backoff        = "10s"
    max_backoff        = "60s"
  }

  depends_on = [google_project_service.apis]
}

# The runner gets OpenRouter's key only once the builder turns ai_model_on on (M4e-9). The runner refuses to start on
# the placeholder Terraform writes, so an apply made before the builder has filled the secret must not give the
# runner this setting, or its next version would never start.
locals {
  model_secrets = var.ai_model_on ? {
    OPENROUTER_API_KEY = google_secret_manager_secret.builder["openrouter-api-key"].secret_id
  } : {}
}

# The runner: the service's image with the runner's start command, private, and with its own ceilings. A request
# may last 30 minutes, which is also the longest deadline Cloud Tasks allows, and the CPU stays on for all of it.
resource "google_cloud_run_v2_service" "runner" {
  project             = var.project_id
  name                = "${local.name}-runner"
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL" # Cloud Run's caller check keeps it private (decision record 010).
  deletion_protection = false

  template {
    service_account                  = google_service_account.runner.email
    timeout                          = "1800s"
    max_instance_request_concurrency = 4
    scaling {
      min_instance_count = 0
      max_instance_count = var.runner_max_instances
    }
    containers {
      # No command here: the placeholder can't run Node, so Terraform creates the runner on it as it is. The
      # deploy sets the image and the start command, node server/dist/runner.mjs, each time it deploys the runner.
      image = local.placeholder
      ports {
        container_port = 8080
      }
      resources {
        limits = { cpu = "1", memory = "512Mi" }
      }
      env {
        name  = "APP_ENVIRONMENT"
        value = var.environment
      }
      # The real model only once the builder turns ai_model_on on, together with the key (M4e-9). Until then the
      # fake gateway, which the runner refuses in production.
      env {
        name  = "AI_GATEWAY"
        value = var.ai_model_on ? "openrouter" : "fake"
      }
      # The address the runner sends each source to (M4e-9).
      env {
        name  = "AI_FETCHER_URL"
        value = google_cloud_run_v2_service.fetcher.uri
      }
      dynamic "env" {
        for_each = local.model_secrets
        content {
          name = env.key
          value_source {
            secret_key_ref {
              secret  = env.value
              version = "latest"
            }
          }
        }
      }
      env {
        name = "DATABASE_URL"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.made["database-url"].secret_id
            version = "latest"
          }
        }
      }
      volume_mounts {
        name       = "cloudsql"
        mount_path = "/cloudsql"
      }
    }
    volumes {
      name = "cloudsql"
      cloud_sql_instance {
        instances = [google_sql_database_instance.main.connection_name]
      }
    }
  }

  lifecycle {
    # The deploy workflows own the image and the start command and its arguments, so a later apply doesn't undo
    # what a deploy set. The runner gets no traffic split, so Terraform keeps all of its traffic on the newest
    # version. The version's name stays out of this list, for the reason given on the app's service above.
    ignore_changes = [template[0].containers[0].image, template[0].containers[0].command, template[0].containers[0].args, client, client_version]
  }

  depends_on = [google_secret_manager_secret_iam_member.readers, google_project_iam_member.sql_client, google_secret_manager_secret_version.made, google_secret_manager_secret_version.builder_placeholder]
}

# Only Cloud Tasks, signing as the tasks account, may call the runner. No member lets everyone call it.
resource "google_cloud_run_v2_service_iam_member" "tasks_call_runner" {
  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_service.runner.name
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.tasks.email}"
}

# The fetcher (M4e-9; decision record 010): the service's image with the fetcher's start command, private, with its
# own ceilings. It is the only code of ours that opens an address somebody else supplied, so it gets no secret, no
# database, no Cloud SQL volume, and no network connector, and APP_ENVIRONMENT is its only setting. It reaches the
# public web through Cloud Run's own outbound connection. A request may last 2 minutes, an instance takes 8 at a time,
# and 1 GiB leaves room for pdf.js reading a large PDF.
resource "google_cloud_run_v2_service" "fetcher" {
  project             = var.project_id
  name                = "${local.name}-fetcher"
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL" # Cloud Run's caller check keeps it private (decision record 010).
  deletion_protection = false

  template {
    service_account                  = google_service_account.fetcher.email
    timeout                          = "120s"
    max_instance_request_concurrency = 8
    scaling {
      min_instance_count = 0
      max_instance_count = var.fetcher_max_instances
    }
    containers {
      # No command here, as with the runner: the deploy sets the image and the start command,
      # node server/dist/fetcher.mjs, each time it deploys the fetcher.
      image = local.placeholder
      ports {
        container_port = 8080
      }
      resources {
        limits = { cpu = "1", memory = "1Gi" }
      }
      env {
        name  = "APP_ENVIRONMENT"
        value = var.environment
      }
    }
  }

  lifecycle {
    # The deploy workflows own the image and the start command and its arguments. The version's name stays out of
    # this list, for the reason given on the app's service above.
    ignore_changes = [template[0].containers[0].image, template[0].containers[0].command, template[0].containers[0].args, client, client_version]
  }

  depends_on = [google_project_service.apis]
}

# Only the runner's account may call the fetcher. No member lets everyone call it, and the main service's right to
# call it waits for M4h.
resource "google_cloud_run_v2_service_iam_member" "runner_calls_fetcher" {
  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_service.fetcher.name
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.runner.email}"
}

# The service may add tasks to this one queue.
resource "google_cloud_tasks_queue_iam_member" "service_adds_tasks" {
  project  = var.project_id
  location = var.region
  name     = google_cloud_tasks_queue.ai_jobs.name
  role     = "roles/cloudtasks.enqueuer"
  member   = "serviceAccount:${google_service_account.service.email}"
}

# The service may name the tasks account on a task, so Cloud Tasks signs the task's token as it.
resource "google_service_account_iam_member" "service_acts_as_tasks" {
  service_account_id = google_service_account.tasks.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.service.email}"
}

# ── Schedules ──

resource "google_cloud_run_v2_job_iam_member" "scheduler_runs_daily" {
  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_job.daily.name
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.scheduler.email}"
}

# Not on staging, because its database is stopped every night. Instead, deploy-staging.yml runs the daily job
# after each deploy, while the database is started (M3d-31).
resource "google_cloud_scheduler_job" "daily" {
  count     = var.stop_database_nightly ? 0 : 1
  project   = var.project_id
  region    = var.region
  name      = "${local.name}-daily"
  schedule  = "30 8 * * *" # every day, 08:30 UTC
  time_zone = "Etc/UTC"
  http_target {
    http_method = "POST"
    uri         = "https://run.googleapis.com/v2/projects/${var.project_id}/locations/${var.region}/jobs/${google_cloud_run_v2_job.daily.name}:run"
    oauth_token {
      service_account_email = google_service_account.scheduler.email
    }
  }
  depends_on = [google_cloud_run_v2_job_iam_member.scheduler_runs_daily]
}

# Stopping the database (staging) and exporting it (production) both go through Cloud SQL's own API.
resource "google_project_iam_member" "scheduler_sql" {
  count   = var.stop_database_nightly || var.export_bucket_project != "" ? 1 : 0
  project = var.project_id
  role    = "roles/cloudsql.editor"
  member  = "serviceAccount:${google_service_account.scheduler.email}"
}

# Staging: on from 9:00 in the morning until midnight in New York (the builder, December 22), so it bills only for
# storage in between.
resource "google_cloud_scheduler_job" "stop_database" {
  count     = var.stop_database_nightly ? 1 : 0
  project   = var.project_id
  region    = var.region
  name      = "${local.name}-stop-database"
  schedule  = "0 0 * * *" # every midnight
  time_zone = "America/New_York"
  http_target {
    http_method = "PATCH"
    uri         = "https://sqladmin.googleapis.com/v1/projects/${var.project_id}/instances/${google_sql_database_instance.main.name}"
    headers     = { "Content-Type" = "application/json" }
    body        = base64encode(jsonencode({ settings = { activationPolicy = "NEVER" } }))
    oauth_token {
      service_account_email = google_service_account.scheduler.email
      scope                 = "https://www.googleapis.com/auth/cloud-platform"
    }
  }
  depends_on = [google_project_iam_member.scheduler_sql]
}

# Staging: started every morning. A deploy at night starts it too, and it then stays on until the next midnight.
resource "google_cloud_scheduler_job" "start_database" {
  count     = var.stop_database_nightly ? 1 : 0
  project   = var.project_id
  region    = var.region
  name      = "${local.name}-start-database"
  schedule  = "40 8 * * *" # a start takes 9 to 12 minutes, so it is on by 9:00
  time_zone = "America/New_York"
  http_target {
    http_method = "PATCH"
    uri         = "https://sqladmin.googleapis.com/v1/projects/${var.project_id}/instances/${google_sql_database_instance.main.name}"
    headers     = { "Content-Type" = "application/json" }
    body        = base64encode(jsonencode({ settings = { activationPolicy = "ALWAYS" } }))
    oauth_token {
      service_account_email = google_service_account.scheduler.email
      scope                 = "https://www.googleapis.com/auth/cloud-platform"
    }
  }
  depends_on = [google_project_iam_member.scheduler_sql]
}

# Production: a weekly plain SQL export to a bucket in another project, so it outlives this one. Each week's
# export replaces the last, and versioning keeps the 7 before it: 8 weeks in all (architecture §6).
resource "google_storage_bucket" "exports" {
  count                       = var.export_bucket_project != "" ? 1 : 0
  project                     = var.export_bucket_project
  name                        = "${var.project_id}-database-exports"
  location                    = var.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  versioning {
    enabled = true
  }
  lifecycle_rule {
    condition {
      num_newer_versions = 8
      with_state         = "ARCHIVED"
    }
    action {
      type = "Delete"
    }
  }
}

# Object Admin, as Cloud SQL's export docs give it: replacing last week's export needs the right to delete it.
resource "google_storage_bucket_iam_member" "exports_writer" {
  count  = var.export_bucket_project != "" ? 1 : 0
  bucket = google_storage_bucket.exports[0].name
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:${google_sql_database_instance.main.service_account_email_address}"
}

resource "google_cloud_scheduler_job" "export" {
  count     = var.export_bucket_project != "" ? 1 : 0
  project   = var.project_id
  region    = var.region
  name      = "${local.name}-weekly-export"
  schedule  = "0 10 * * 0" # Sundays, 10:00 UTC
  time_zone = "Etc/UTC"
  http_target {
    http_method = "POST"
    uri         = "https://sqladmin.googleapis.com/v1/projects/${var.project_id}/instances/${google_sql_database_instance.main.name}/export"
    headers     = { "Content-Type" = "application/json" }
    body = base64encode(jsonencode({
      exportContext = {
        fileType  = "SQL"
        uri       = "gs://${google_storage_bucket.exports[0].name}/${local.database}.sql.gz"
        databases = [local.database]
      }
    }))
    oauth_token {
      service_account_email = google_service_account.scheduler.email
      scope                 = "https://www.googleapis.com/auth/cloud-platform"
    }
  }
  depends_on = [google_project_iam_member.scheduler_sql, google_storage_bucket_iam_member.exports_writer]
}

# ── Logs ──

# The privacy page says: "Google Cloud keeps request logs, which hold your IP
# address, your browser, and the address of each page you visit, for 30 days.
# It keeps Steelman's own log for 30 days too." Cloud Run writes both into the
# project's _Default bucket, whose retention is 30 days only by default, so
# Terraform sets it and a change in the console or in Google's default can't
# make the page false (M3d-46; answer 18 of Nov 29; architecture §7 Retention).
# This adopts the bucket Google already made; removing it from Terraform leaves
# the bucket in place. The retention stays unlocked, because a locked one can
# never be changed. The _Required bucket holds audit logs and can't be changed.
resource "google_logging_project_bucket_config" "default" {
  project        = var.project_id
  location       = "global"
  bucket_id      = "_Default"
  retention_days = 30
}

# ── Monitoring ──

resource "google_monitoring_notification_channel" "email" {
  project      = var.project_id
  display_name = "Steelman alerts (${var.environment})"
  type         = "email"
  labels       = { email_address = var.alert_email }
  depends_on   = [google_project_service.apis]
}

# /api/health, not /healthz: Cloud Run reserves some paths ending in z (architecture §6).
resource "google_monitoring_uptime_check_config" "health" {
  project      = var.project_id
  display_name = "Steelman ${var.environment} is up"
  timeout      = "10s"
  period       = "300s"
  http_check {
    path         = "/api/health"
    port         = 443
    use_ssl      = true
    validate_ssl = true
  }
  monitored_resource {
    type   = "uptime_url"
    labels = { project_id = var.project_id, host = var.domain }
  }
  depends_on = [google_project_service.apis]
}

resource "google_monitoring_alert_policy" "down" {
  project      = var.project_id
  display_name = "Steelman ${var.environment} is down"
  combiner     = "OR"
  conditions {
    display_name = "The health check fails"
    condition_threshold {
      filter          = "metric.type=\"monitoring.googleapis.com/uptime_check/check_passed\" AND metric.label.check_id=\"${google_monitoring_uptime_check_config.health.uptime_check_id}\" AND resource.type=\"uptime_url\""
      comparison      = "COMPARISON_GT"
      threshold_value = 1
      duration        = "600s"
      aggregations {
        alignment_period     = "300s"
        per_series_aligner   = "ALIGN_NEXT_OLDER"
        cross_series_reducer = "REDUCE_COUNT_FALSE"
        group_by_fields      = ["resource.label.*"]
      }
    }
  }
  notification_channels = [google_monitoring_notification_channel.email.id]
}

# Log lines that each need a person to look: four about AI jobs (M4c-6, and OpenRouter's key) and the rest about payments (M4d-9). Any can come
# from the service, the runner, or the daily job, which all write one JSON line per entry, so each alert matches the
# field and not one resource. Google sends at most one email for each every 5 minutes, and one a day for the
# two about the key, since every job prints one until the key is fixed. The name ai_log stays, so the
# two alerts that exist already are kept rather than made again.
locals {
  ai_log_alerts = {
    ai_job_failed_by_sweep       = "The sweep failed an AI job"
    ai_daily_ceiling_reached     = "AI jobs reached the daily ceiling"
    ai_key_refused               = "OpenRouter refused the key, so AI jobs are failing"
    ai_key_out_of_money          = "OpenRouter's key or account is out of money, so AI jobs are failing"
    stripe_webhook_refused       = "Steelman refused a call to Stripe's webhook"
    credit_refund_failed         = "A refund of credits failed"
    credit_refund_unanswered     = "Stripe couldn't be asked about a refund of credits for a day"
    credit_refund_after_deletion = "A payment came after its account was deleted and is refunded"
    stripe_webhook_failed        = "Steelman failed while handling Stripe's webhook"
    stripe_payment_recovered     = "Steelman found a payment that Stripe's webhook missed"
  }
  # The shortest time between two emails for an alert, where it isn't 5 minutes.
  ai_log_periods = {
    ai_key_refused      = "86400s"
    ai_key_out_of_money = "86400s"
  }
}

resource "google_monitoring_alert_policy" "ai_log" {
  for_each     = local.ai_log_alerts
  project      = var.project_id
  display_name = "Steelman ${var.environment}: ${each.value}"
  combiner     = "OR"
  conditions {
    display_name = "A log line has the event ${each.key}"
    condition_matched_log {
      filter = "jsonPayload.event=\"${each.key}\""
    }
  }
  alert_strategy {
    notification_rate_limit {
      period = lookup(local.ai_log_periods, each.key, "300s")
    }
  }
  notification_channels = [google_monitoring_notification_channel.email.id]
}

# Alerts at 50, 90, and 100% of the monthly budget. Google is explicit that this doesn't stop spending.
# The ceilings are max_instances, which allows three servers, and the database disk, which stops at 20 GB (architecture §6).
resource "google_billing_budget" "monthly" {
  billing_account = var.billing_account
  display_name    = "Steelman ${var.environment}"
  budget_filter {
    projects = ["projects/${data.google_project.this.number}"]
  }
  amount {
    specified_amount {
      currency_code = "USD"
      units         = tostring(var.monthly_budget_usd)
    }
  }
  dynamic "threshold_rules" {
    for_each = [0.5, 0.9, 1.0]
    content {
      threshold_percent = threshold_rules.value
    }
  }
  all_updates_rule {
    monitoring_notification_channels = [google_monitoring_notification_channel.email.id]
    disable_default_iam_recipients   = false
  }
  depends_on = [google_project_service.apis]
}
