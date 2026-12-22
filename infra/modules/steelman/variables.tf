variable "project_id" {
  description = "The GCP project: steelman-staging or steelman-production."
  type        = string
}

variable "environment" {
  description = "\"staging\" or \"production\"."
  type        = string
  validation {
    condition     = contains(["staging", "production"], var.environment)
    error_message = "The environment is staging or production."
  }
}

variable "region" {
  description = "Where everything runs (Q15: us-central1, which supports Cloud Run's domain mapping)."
  type        = string
  default     = "us-central1"
}

variable "domain" {
  description = "The app's address, e.g. staging.steelman-argument.com."
  type        = string
}

variable "google_client_id" {
  description = "This environment's Google OAuth client ID (plans/build-plan.md, M1). Not secret."
  type        = string
}

variable "email_from" {
  description = "Who sign-in emails come from, on the domain Resend has verified."
  type        = string
  default     = "Steelman <sign-in@steelman-argument.com>"
}

variable "posthog_key" {
  description = "PostHog's public project key, for analytics in the browser. Empty: no analytics."
  type        = string
  default     = ""
}

variable "github_repository" {
  description = "The repository whose workflows may deploy, as owner/name."
  type        = string
  default     = "building-with-ai-f26/kfl8095-steelman"
}

variable "billing_account" {
  description = "The billing account's ID, for the budget alert. Kept in terraform.tfvars, which is never committed."
  type        = string
}

variable "alert_email" {
  description = "Where the uptime and budget alerts go. Kept in terraform.tfvars, which is never committed."
  type        = string
}

variable "monthly_budget_usd" {
  description = "The monthly budget the alerts are measured against (architecture §6: alerts at 50, 90, and 100%). Alerts don't stop spending."
  type        = number
}

variable "max_instances" {
  description = "The most copies of the service Cloud Run may run at once: the ceiling on compute, however much traffic arrives."
  type        = number
  default     = 3
}

variable "runner_max_instances" {
  description = "The most copies of the AI job runner Cloud Run may run at once (M4c-6): the ceiling on AI jobs' compute, however many are queued."
  type        = number
  default     = 2
}

variable "fetcher_max_instances" {
  description = "The most copies of the fetcher Cloud Run may run at once (M4e-9): the ceiling on reading sources' pages, however many checks run."
  type        = number
  default     = 2
}

variable "stop_database_nightly" {
  description = "Stop the database at midnight and start it by 9:00 in the morning, New York time (staging: it bills for storage only while stopped; the deploy workflow starts it too)."
  type        = bool
  default     = false
}

variable "backup_start_time" {
  description = "When the daily backup may start, in UTC. Cloud SQL takes no backup of a stopped database, so on staging it has to be an hour when the database is on."
  type        = string
  default     = "08:00" # 2 or 3 in the morning in the US Midwest
}

variable "export_bucket_project" {
  description = "If set, a weekly SQL export of the database goes to a bucket in this other project, kept 8 weeks (architecture §6). Empty: no export."
  type        = string
  default     = ""
}

variable "payments_on" {
  description = "Give the service Stripe's two secrets as STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET (M4d-9). Turn it on only after the builder has put real values in both secrets: the service refuses to start on Terraform's placeholder."
  type        = bool
  default     = false
  validation {
    condition     = !var.payments_on || var.ai_model_on || var.environment != "production"
    error_message = "Production can't sell credits while AI is off, since there is nothing to spend them on. Turn ai_model_on on first, or leave payments_on off."
  }
}

variable "ai_model_on" {
  description = "Give the runner OpenRouter's key as OPENROUTER_API_KEY and set its AI_GATEWAY to openrouter (M4e-9). Turn it on only after the builder has put a real key in openrouter-api-key: the runner refuses to start on Terraform's placeholder."
  type        = bool
  default     = false
}
