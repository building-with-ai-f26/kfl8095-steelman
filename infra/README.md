# infra/: Steelman on Google Cloud

Terraform for the two environments (plans/architecture.md §5 and §6; M1-14b):

| | Staging | Production |
|---|---|---|
| Folder | `staging/` | `production/` |
| GCP project | `steelman-staging` | `steelman-production` |
| Address | https://staging.steelman-argument.com | https://steelman-argument.com (until the builder makes the move below, production is still served at https://app.steelman-argument.com) |
| Budget alerts at | $10 a month | $25 a month |
| Database | on from 9:00 am to midnight in New York, and started by each deploy | always on; a weekly export to a bucket in `steelman-staging`, kept 8 weeks |

Both use `modules/steelman/`, which reads top to bottom: the APIs, the database, the secrets, the service
accounts and GitHub's way in, the Cloud Run service and its three jobs, the schedules, and the monitoring.

**What applying it costs:** about $15–20 a month in all (plans/build-plan.md, M1): the production database
about $9–10, Cloud Run $0–5, staging's database about $2 while stopped. Budget alerts don't stop spending.
The ceilings are Cloud Run's 3 instances and the database disk, which grows on its own up to 20 GB and stops there.

**What it doesn't do:** put Steelman's own image in. The service and its jobs start on Google's sample
container; the deploy workflow (M1-14c) builds the image from `app/Dockerfile`, runs the migration job, and
deploys. Until then the address shows Google's sample page.

## Secrets

| Secret | Who makes it |
|---|---|
| `database-url`, `migrate-database-url`, `service-database-password`, `better-auth-secret` | Terraform, at random. Their values are in Terraform's state, in the private, versioned bucket below |
| `resend-api-key`, `google-client-secret` | The builder (step 6). Terraform gives them a placeholder only, so their values never pass through Terraform or a file |
| `stripe-secret-key`, `stripe-webhook-secret` | The builder, as "Stripe for buying credits (M4d-9)" says. Terraform gives them a placeholder only, and only the service's account may read them |
| `openrouter-api-key` | The builder, as "The fetcher and the OpenRouter key (M4e-9)" says. Terraform gives it a placeholder only, and only the runner's account may read it |

The service reads only its own secrets; the migration job only the database owner's login and the service
login's password; the deploy account none.

## The database's logins

- `steelman_owner` owns the tables. Only the migration job signs in as it.
- `steelman_service` is the service's own login, made by the migration job
  (`app/server/src/db/service-login.ts`): it has `steelman_app`'s rights and nothing more, so the database
  itself enforces the invariants (no content row removed, the change log only grows). It may switch to
  `steelman_account_deletion`, which only account deletion does.

## Applying it (the builder, once per environment)

**Before you start:** the Google login you apply with must be a verified owner of `steelman-argument.com` in
Search Console (done Nov 14), or creating the address fails, and an administrator of the billing account,
for the budget. To check the first, `steelman-argument.com` should be in:

```bash
gcloud domains list-user-verified
```

From the repository's root. Staging first; then the same for production, with `production` and
`steelman-production` in place of `staging` and `steelman-staging`.

1. Sign in, if you haven't (each opens the browser):

   ```bash
   gcloud auth login
   ```
   ```bash
   gcloud auth application-default login
   ```

2. Once, for both: the bucket for Terraform's state, private and versioned:

   ```bash
   gcloud storage buckets create gs://steelman-production-terraform-state --project=steelman-production --location=us-central1 --uniform-bucket-level-access --public-access-prevention
   ```
   ```bash
   gcloud storage buckets update gs://steelman-production-terraform-state --versioning
   ```

3. Switch on the three APIs Terraform needs before it can switch on the rest:

   ```bash
   gcloud services enable serviceusage.googleapis.com cloudresourcemanager.googleapis.com billingbudgets.googleapis.com --project=steelman-staging
   ```

4. Your settings, in a file that's never committed. Find the billing account's ID with
   `gcloud billing accounts list`, then put it and the email for alerts in place of the two `PASTE` values:

   ```bash
   printf 'billing_account = "PASTE-BILLING-ACCOUNT-ID"\nalert_email     = "PASTE-EMAIL"\nposthog_key     = ""\n' > infra/staging/terraform.tfvars
   ```

5. Plan, read what it will create, then apply. This starts the monthly cost. The database takes about ten
   minutes to create. If the apply stops with "Permission denied on secret", the permissions it just granted
   hadn't reached Cloud Run yet: run the apply again (plan, then apply).

   ```bash
   terraform -chdir=infra/staging init
   ```
   ```bash
   terraform -chdir=infra/staging plan -out=plan.tfplan
   ```
   ```bash
   terraform -chdir=infra/staging apply plan.tfplan
   ```

6. Add the two secrets Terraform doesn't make. For each, copy the value first (it stays on the clipboard, not in
   your shell's history), then run the command, which hands it to Secret Manager without the newline a paste
   would add. Resend's API key (Resend's dashboard, a sending key for `steelman-argument.com`):

   ```bash
   pbpaste | tr -d '\r\n' | gcloud secrets versions add resend-api-key --project=steelman-staging --data-file=-
   ```

   This environment's Google OAuth client secret (Google Cloud console, APIs & Services, Credentials, the
   client whose ID is in plans/build-plan.md):

   ```bash
   pbpaste | tr -d '\r\n' | gcloud secrets versions add google-client-secret --project=steelman-staging --data-file=-
   ```

7. The address. Print the DNS records Google asks for:

   ```bash
   terraform -chdir=infra/staging output dns_records
   ```

   In Cloudflare, add each for `steelman-argument.com` (for staging, a `CNAME` named `staging` pointing to
   `ghs.googlehosted.com.`), with the proxy **off** (DNS only, the grey cloud), so Google can issue the
   certificate. It can take up to an hour or so to be issued.

   Production is at the bare address, `steelman-argument.com`, and a bare address can't have a `CNAME`. For
   it, Google gives `A` and `AAAA` records instead. Add each of them with the name `@`, also DNS only.

8. For M1-14c's workflows, note these two values (not secret):

   ```bash
   terraform -chdir=infra/staging output workload_identity_provider
   ```
   ```bash
   terraform -chdir=infra/staging output deploy_service_account
   ```

## Changing it later

Edit the module or a folder's `main.tf` in a pull request; after it merges, the builder runs step 5's plan
and apply again. Staging's database is stopped from midnight to 9:00 am in New York, and Terraform can't read a stopped database's
logins, so start it first:

```bash
gcloud sql instances patch steelman-staging --project=steelman-staging --activation-policy=ALWAYS
```

 Terraform leaves alone what other things change: the image (each deploy), and staging's
database being stopped or started.

### The version-name line a plan shows after a deploy

A plan made after a deploy shows one change to the app's service, even when nothing in `infra/` changed. It is
on `module.steelman.google_cloud_run_v2_service.app`, with whatever name the last deploy gave:

```text
  ~ template {
      - revision = "steelman-00249-zar" -> null
```

This line is expected. When nothing else changed, the plan says `Plan: 0 to add, 1 to change, 0 to destroy.`, and
you don't have to apply it. Applying it has Cloud Run make a new version of the app under a name Cloud Run
chooses, with the image and the settings the service already has. That version takes all the traffic without the
deploy's smoke test, as any change Terraform makes to the service does. The plan after that says "No changes."
until the next deploy. The runner and the fetcher show no such line.

The line is there because the deploy names each new version of the app and Terraform names none. `gcloud run
deploy` names the version only when it is given `--tag` or `--revision-suffix`, and the app's deploy passes
`--tag candidate` for its test address. Cloud Run keeps that name in the service's template. The runner's and the
fetcher's deploys pass neither, so their templates hold no name. On December 14 staging's `steelman` held
`steelman-00249-zar`, and `steelman-runner` and `steelman-fetcher` held none.

Until the module was changed on December 14, it told Terraform to ignore that name (`template[0].revision` in
`ignore_changes`). Terraform then kept the name and sent it back with its next change to the service, and Cloud
Run answered "Error 409: Revision named '…' with different configuration already exists", on November 23 in
production and on December 14 in staging. The Google provider declares the name as a plain optional setting and sends the whole
template on every update (`resource_cloud_run_v2_service.go` in version 8.11.0), so an ignored name always goes
back. The module no longer ignores it, so Terraform sends no name and Cloud Run chooses one. That was read from
the provider's source and from staging's services, and no apply has run with it yet.

If an apply still stops with that 409, the service is unchanged and keeps serving. Make the same change with
gcloud, which gives the new version no name, then plan again and check that the service shows nothing more than
the version-name line:

```bash
gcloud run services update steelman --project steelman-staging --region us-central1 --update-env-vars NAME=value
```

## The AI job runner (M4c-6)

This apply adds what AI jobs run on (decision record 010). Staging has it since December 14 and production since December 18:

- **Cloud Tasks' API and one queue,** `steelman-ai-jobs`. It tries a task at most 3 times, about 10 and then 20
  seconds apart, and sends at most 8 at once. Its retries have no time limit (`max_retry_duration = "0s"`), since
  Cloud Tasks stops retrying only once both the count and the duration are reached.
- **Two accounts.** `steelman-runner` runs the jobs. `steelman-tasks` is the account Cloud Tasks signs each
  task's token as.
- **The runner,** `steelman-runner`: a second Cloud Run service. A request may last 30 minutes, an instance
  takes 4 at a time, and there are at most 2 instances. It reaches the database, and it calls the fake model
  gateway (`AI_GATEWAY=fake`). No member lets everyone call it. The apply creates it on Google's sample image
  with no start command, because the sample can't run Node, so until the first deploy it answers nothing useful.
- **Two alerts by email,** each on one JSON log line: `ai_job_failed_by_sweep` and `ai_daily_ceiling_reached`.
- **New rights.** `steelman-runner` gets Cloud SQL Client (`roles/cloudsql.client`) on the project and Secret
  Accessor on `database-url` only. `steelman-tasks` gets Cloud Run Invoker (`roles/run.invoker`) on
  `steelman-runner` only. `steelman-service` gets Cloud Tasks Enqueuer (`roles/cloudtasks.enqueuer`) on the
  queue, and Service Account User (`roles/iam.serviceAccountUser`) on `steelman-tasks`, so it may add tasks
  whose token is signed as that account.
- **The service's new settings:** `APP_ENVIRONMENT`, `AI_QUEUE`, `AI_RUNNER_URL`, and `AI_TASKS_ACCOUNT`.

The runner becomes real when a deploy first sets its image and start command. Pull request 207 (branch
`m4c-deploy-runner`) changes the staging deploy to run this each time, after the new version's smoke test and
before anyone is sent to it:

```bash
gcloud run deploy steelman-runner --image "$DIGEST" --command=node --args=server/dist/runner.mjs
```

That pull request also lets the deploy account act as `steelman-runner` (Service Account User,
`roles/iam.serviceAccountUser`, on that account only), which deploying the runner needs. The runner is private,
so the deploy doesn't call it: the deploy fails when the runner's new version doesn't become ready, and the
runner's startup checks refuse to start on a bad setting. Terraform leaves the runner's image, command, and
arguments to the deploy, so a later apply doesn't undo them.

Pull request 207 also carries the fetcher's deploy edits, so one apply covers both. Pull request 206, which
carries the runner's code, has merged. Keep to the order in "The fetcher and the OpenRouter key (M4e-9)" below.
Between the apply and 207's deploy, the service already has its queue settings and the sample image answers 200
to anything, so a test job started then is counted as delivered and stays queued until the sweep refunds it 30
minutes later.

Production's apply made the same parts on December 18, with AI off. The release deploys the runner since the change of
December 21 ("Real AI in production", below).

## Stripe for buying credits (M4d-9)

The module makes two secrets, `stripe-secret-key` and `stripe-webhook-secret`. Each starts with the placeholder
`not-set-yet`, and the builder adds the real value as a newer version. Only `steelman-service` may read them: the
runner, the tasks account, the migrations, and the deploy account can't. The module also adds six alerts by email,
each on one JSON log line: `stripe_webhook_refused`, `credit_refund_failed` (a refund was marked failed),
`credit_refund_unanswered` (Stripe couldn't be asked about a refund for more than a day),
`credit_refund_after_deletion` (a payment came after its account was deleted, and all of it is being refunded),
`stripe_webhook_failed` (the service failed while handling an event, so Stripe sends it again), and
`stripe_payment_recovered` (the service found a payment whose event never came, so check the endpoint in Stripe).
The last two arrive with the next apply after December 16.

The service gets the two settings, `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`, only when `payments_on` is
`true`. Staging sets it to `true`, with Stripe's test mode only, and production sets it to `false`. The service
refuses to start on the placeholder, so a root turns the switch on only once both of its secrets hold real values.
Every step below is the builder's, and staging comes first.

1. Open a Stripe account, and stay in test mode or in a sandbox. Nothing in these steps needs live mode.

2. Create a restricted key in Stripe's dashboard (Developers, API keys, "Create restricted key"). Give it write
   access to Checkout Sessions and to Refunds, and read access to Charges and to Refunds: the service looks up a
   charge's payment when a dispute names only its charge (`paymentOfCharge` in `app/server/src/payments/stripe.ts`),
   and lists a payment's refunds to finish a refund Stripe didn't answer (`findRefund`). It also reads a Checkout
   Session, to find a payment whose webhook was lost (`findCheckout`). Write access should include reading, and a
   test purchase confirms it. If the key can't, the service's log has a `stripe_lookup_failed` line with the reason
   `permission_denied`. It needs nothing else. The
   agent couldn't open Stripe's dashboard, so check the exact names of these permissions there. A test-mode
   restricted key starts with `rk_test_`.

3. Add a webhook endpoint in Stripe's dashboard (Developers, Webhooks) at this address, and choose Snapshot as its
   payload style, since the service reads the whole object in each event:

   ```text
   https://staging.steelman-argument.com/api/stripe/webhook
   ```

   Choose the eight events the service reads (`WEBHOOK_EVENTS` in `app/server/src/payments/webhook.ts`):
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired`,
   `refund.created`, `refund.updated`, `refund.failed`, `charge.dispute.created`, and `charge.dispute.closed`.
   Stripe then shows the endpoint's signing secret, which starts with `whsec_`.

4. Apply once with `payments_on` still off. This creates the two secrets with the placeholder, lets the service's
   account read them, and adds the two alerts. It doesn't change the service's settings, and the plan shows only
   the version-name line on the service ("Changing it later"). Start the database first:

   ```bash
   gcloud sql instances patch steelman-staging --project=steelman-staging --activation-policy=ALWAYS
   ```
   ```bash
   terraform -chdir=infra/staging plan -out=plan.tfplan
   ```
   ```bash
   terraform -chdir=infra/staging apply plan.tfplan
   ```

5. Put each value in its secret. Copy the value first, so it stays on the clipboard and out of your shell's history,
   then run the command, which hands it to Secret Manager without the newline a paste would add. The restricted key
   from step 2:

   ```bash
   pbpaste | tr -d '\r\n' | gcloud secrets versions add stripe-secret-key --project=steelman-staging --data-file=-
   ```

   The signing secret from step 3:

   ```bash
   pbpaste | tr -d '\r\n' | gcloud secrets versions add stripe-webhook-secret --project=steelman-staging --data-file=-
   ```

6. The pull request of December 15 changes `payments_on = false` to `payments_on = true` in `infra/staging/main.tf`,
   as "Changing it later" says. After it merges, start the database and apply again:

   ```bash
   gcloud sql instances patch steelman-staging --project=steelman-staging --activation-policy=ALWAYS
   ```
   ```bash
   terraform -chdir=infra/staging plan -out=plan.tfplan
   ```
   ```bash
   terraform -chdir=infra/staging apply plan.tfplan
   ```

7. This apply adds the two settings to the service, so Cloud Run starts a new version of the image that already
   runs. Terraform leaves the image to the deploy, and each deploy sends all the traffic to the newest version, so
   this version takes the traffic as soon as it starts, without the deploy's smoke test. If a secret still holds the
   placeholder or a key of the wrong kind, the new version doesn't start, the old one keeps serving, and the apply
   fails. The next deploy keeps the settings, so from then on the service starts with buying on. Buying appears only
   once the image carries M4d's code: an older image ignores the two settings.

Production's two secrets stay as the placeholder, and its `payments_on` stays off, until the gate in
`plans/build-plan.md` that turns Stripe's live mode on at a release. Terraform refuses `payments_on` in production
while `ai_model_on` is off, so production can't sell credits that nothing spends.

## The fetcher and the OpenRouter key (M4e-9)

This apply adds what the evidence check reads sources and calls the model with (decision record 010). Staging's
apply ran on December 14 and production's on December 18, both with `ai_model_on` off.

- **One account with no rights.** `steelman-fetcher` holds no role on the project, no secret, and no right on any
  other resource. The fetcher opens addresses that somebody else supplied, so a trick address that reaches the
  metadata server gets a token that opens nothing of ours.
- **The fetcher,** `steelman-fetcher`: a third Cloud Run service on the same image. A request may last 2 minutes, an
  instance takes 8 at a time, and there are at most 2 instances (`fetcher_max_instances`, which neither root sets),
  each with 1 CPU and 1 GiB. Its only setting is `APP_ENVIRONMENT`. It has no secret, no `DATABASE_URL`, no Cloud
  SQL volume, and no network connector. The apply creates it on Google's sample image with no start command, and
  the deploy sets the image and `node server/dist/fetcher.mjs`.
- **One new right.** `steelman-runner` gets Cloud Run Invoker (`roles/run.invoker`) on `steelman-fetcher` only. No
  member lets everyone call the fetcher, and the main service can't call it until M4h.
- **The runner's new setting,** `AI_FETCHER_URL`, the fetcher's address. Adding it starts a new version of the
  runner on the image it already runs.
- **A secret,** `openrouter-api-key`, which starts as the placeholder `not-set-yet`. Only `steelman-runner` may
  read it: the service, the tasks account, the migrations, the deploy account, and the fetcher can't.
- **A switch,** `ai_model_on`, which staging sets to `true` since December 17 and production since December 21. Only when it is `true` does the runner get the key
  as `OPENROUTER_API_KEY` and `AI_GATEWAY=openrouter`. Until then it keeps the fake gateway.

Pull request 207 (branch `m4c-deploy-runner`) carries the deploy edits for both the runner and the fetcher, as the
builder approved on December 14. Its staging deploy deploys `steelman-runner` and then `steelman-fetcher` from the
same digest, after the new version's smoke test and before the traffic moves, and the deploy account may act as
both services' accounts. No invoker grant in the Terraform names the deploy account, so neither deploy step calls
its service: each step's smoke test is that `gcloud run deploy` fails when the new version doesn't become ready.
The release didn't change then (see "Real AI in production" below). Pull request 206, which carries the runner's code, and
pull request 210, which carries M4e's code and this Terraform, have merged. Every step below is the builder's, in
this order.

1. Check out pull request 207 without merging it, so that one apply adds the runner, the queue, and the fetcher,
   and gives the deploy account its right to act as the runner's and the fetcher's accounts:

   ```bash
   gh pr checkout 207
   ```

2. Start the database, then plan, read what it will add, and apply, with `ai_model_on` still off:

   ```bash
   gcloud sql instances patch steelman-staging --project=steelman-staging --activation-policy=ALWAYS
   ```
   ```bash
   terraform -chdir=infra/staging plan -out=plan.tfplan
   ```
   ```bash
   terraform -chdir=infra/staging apply plan.tfplan
   ```

   On December 14 this apply made all 31 additions and then stopped on its one change, the app's four new
   settings, with "Error 409: Revision named 'steelman-00244-liy' with different configuration already exists".
   It is the same error as on November 23: Terraform sends the version name the last deploy gave the service,
   and Cloud Run refuses a name that already exists. Staging kept serving. The builder set the four settings
   with gcloud, and the next plan said "No changes":

   ```bash
   gcloud run services update steelman --project steelman-staging --region us-central1 --update-env-vars AI_QUEUE=projects/steelman-staging/locations/us-central1/queues/steelman-ai-jobs,AI_RUNNER_URL=https://steelman-runner-qfyuur4bfq-uc.a.run.app,AI_TASKS_ACCOUNT=steelman-tasks@steelman-staging.iam.gserviceaccount.com,APP_ENVIRONMENT=staging
   ```

   The module no longer has Terraform keep that name, so a later apply that changes the service shouldn't stop
   this way ("Changing it later", "The version-name line a plan shows after a deploy"). The runner and the
   fetcher were never affected, because their deploys give their versions no name.

3. Merge pull request 207 straight away. The staging deploy that follows gives the runner and the fetcher their
   image and start command, and fails at those steps if the apply hasn't run. Wait until the deploy has finished,
   check that the runner runs Steelman's image, and then return to `main`:

   ```bash
   gcloud run services describe steelman-runner --project steelman-staging --region us-central1 --format='value(spec.template.spec.containers[0].image)'
   ```
   ```bash
   git checkout main && git pull
   ```

4. Grant yourself credits, then start a test job on staging from the app:

   ```bash
   gcloud run jobs execute steelman-operator --project steelman-staging --region us-central1 --args=grant-credits,<your username>,50 --wait
   ```

Steps 1 to 4 are done on staging. Steps 5 to 11 turn real AI on there. Do step 8's merge only after step 7 passes.

5. On <https://openrouter.ai/settings/keys>, create a key named `steelman-staging` with a credit limit of $5, and check
   that the account has at least $5 of credits. This costs money. Use a new key and not one that a laptop uses, so
   staging's limit and spending stay its own. A key starts with `sk-or-`. Copy it, and keep the page open, because
   OpenRouter shows the key once.

6. Put the key in its secret. Run the command, paste the key at its prompt, and press Return. The prompt shows nothing
   as you paste. The key goes to Google through a pipe, so it isn't in the command, your shell's history, or a file:

   ```bash
   read -rs "k?Paste the key, then press Return: "; printf %s "$k" | tr -d '[:space:]' | gcloud secrets versions add openrouter-api-key --project=steelman-staging --data-file=-; unset k
   ```

   It prints `Created version [2] of the secret [openrouter-api-key].`, or a higher number. The command is for zsh,
   the Mac's shell.

7. Ask OpenRouter whether the stored key works. This prints the key's limits and never the key, and it costs nothing:

   ```bash
   gcloud secrets versions access latest --secret=openrouter-api-key --project=steelman-staging | sed 's/^/Authorization: Bearer /' | curl -s -H @- https://openrouter.ai/api/v1/key | python3 -c 'import json,sys; d=json.load(sys.stdin).get("data"); print("The key works. Its limit is $%s, and $%s is left." % (d["limit"], d["limit_remaining"]) if d else "OpenRouter refused the key.")'
   ```

   Go on only when it prints `The key works. Its limit is $5, and $5 is left.` The runner checks only the key's shape when it
   starts, so a wrong or revoked key of the right shape passes the apply, and then every AI job fails.

8. Merge the pull request that sets `ai_model_on = true` in `infra/staging/main.tf`, and wait until its staging deploy
   has finished. The merge alone changes nothing in Google Cloud. Then, from the repository's root on `main`:

   ```bash
   git checkout main && git pull
   ```
   ```bash
   gcloud sql instances patch steelman-staging --project=steelman-staging --activation-policy=ALWAYS
   ```
   ```bash
   terraform -chdir=infra/staging plan -out=plan.tfplan
   ```

   On `steelman-runner`, the plan should change `AI_GATEWAY` from `fake` to `openrouter` and add
   `OPENROUTER_API_KEY`, which names the secret and not its value. It may also show the version-name line on the app's
   service ("Changing it later"). It should add two alerts about the key, `ai_key_refused` and `ai_key_out_of_money`.
   It should end with `2 to add`, 1 or 2 to change, and `0 to destroy`. Stop if it shows anything else.

   ```bash
   terraform -chdir=infra/staging apply plan.tfplan
   ```

   This starts a new version of the runner with the key and the real gateway, without the deploy's checks. If the
   secret still holds the placeholder or a key of the wrong shape, the new version doesn't start, the old one keeps
   running, and the apply fails.

9. Check that the runner uses the real gateway. This should print `openrouter`:

   ```bash
   gcloud run services describe steelman-runner --project steelman-staging --region us-central1 --format=json | python3 -c 'import json,sys; print([e["value"] for e in json.load(sys.stdin)["spec"]["template"]["spec"]["containers"][0]["env"] if e["name"]=="AI_GATEWAY"][0])'
   ```

10. On https://staging.steelman-argument.com, write a new wording with one web source and ask AI to check it (AGENTS.md
    rule 14). Use a new wording: the fake model's checks stay on the old ones, and a wording that has a check can't be
    checked again until it or its sources change. The result should name Claude Haiku 5.5 and quote the page. Then try
    one draft with Search off and one with Search on.

11. Read what the jobs did and cost. Each line should say `done`, with a cost above zero:

    ```bash
    gcloud logging read 'resource.labels.service_name="steelman-runner" AND jsonPayload.message="The runner ran a job."' --project=steelman-staging --freshness=1h --limit=10 --format='value(timestamp,jsonPayload.status,jsonPayload.reason,jsonPayload.model,jsonPayload.costUsd)'
    ```

**Turning real AI off on staging.** To stop all spending at once, disable the key on
<https://openrouter.ai/settings/keys>. Every AI job then fails and gives its credits back. To go back to the fake model,
run this, which takes effect in about a minute:

```bash
gcloud run services update steelman-runner --project steelman-staging --region us-central1 --update-env-vars AI_GATEWAY=fake
```

The next apply would turn real AI on again, so also set `ai_model_on = false` in `infra/staging/main.tf` in a pull
request, and apply it. The fake model posts its made-up checks and drafts to steelmans, as it did before.

**What limits the spending.** The key's own limit is the hard one. In the app, all jobs together may cost $5 a day
(UTC), counting each running job at its cap: 9.5¢ for a check, 9¢ for a draft with Search off, and 54¢ for one with
Search on. One person may start 20 jobs an hour, 5 of them drafts, and may have 3 queued or running at once. They are
refused for the day once their failed and stopped jobs have cost 50¢. Staging's credits cost nothing, because Stripe's
test cards buy them, so anyone who can sign in to staging can spend the key's money up to these limits.

**When the key is refused or out of money,** each job fails, its credits come back, and the person reads a sentence
such as "AI couldn’t check this wording, and your credit came back." You get one email, "OpenRouter refused the key, so
AI jobs are failing" or "OpenRouter's key or account is out of money, so AI jobs are failing", and at most one a day for
each. If the key fails again within that day, no second email comes. These calls cost nothing and count as nothing.

To replace a key, run steps 5 to 7 with a new one, and then deploy staging again. The runner reads the key when it
starts, and the deploy starts a new version of it:

```bash
gh workflow run deploy-staging.yml --repo building-with-ai-f26/kfl8095-steelman
```

**When OpenRouter itself is down,** jobs fail in the same way, and no email comes. A call that may have run, such as one
that timed out or answered with a 5xx, counts at its worst case, about 10¢ for a search. So after five failed drafts
with Search on, that person can't start another job until the next day (UTC). Record 008 says what counts.

**Real AI in production.** `infra/production/main.tf` sets `ai_model_on` to `true` since December 21, when the builder
asked for it. Nothing changes in Google Cloud until the builder applies it, and `plans/production-release.md` has every
command in order. Production differs from staging in four ways:

- **The apply can't tell a bad key.** Production's runner is on Google's sample image until a release deploys it, and the
  sample reads no key. So ask OpenRouter about the stored key before the apply, as step 7 does. A placeholder or a key of
  the wrong shape is found only by the release, which stops at the runner's step.
- **The apply shows AI's controls before anything can run them.** Production's service gets `AI_QUEUE`, `AI_RUNNER_URL`, and
  `AI_TASKS_ACCOUNT` only while `ai_model_on` is `true`, and the version that gets them takes all the traffic at once. A
  job started before the release has deployed the runner never runs, and the sweep gives its credits back after 30
  minutes. So merge the release's change first, and release straight after the apply.
- **The release deploys the runner and the fetcher,** as the staging deploy does: the same digest and start commands,
  after the new version's smoke test and before the traffic moves. The runner refuses the fake gateway, the placeholder,
  and a key of the wrong shape, so each of them stops the release before anyone is sent to the new version.
- **`AI_GATEWAY=fake` doesn't work there.** The runner refuses it in production, so staging's command for going back to
  the fake model fails, and the runner keeps the real one.

Turn `payments_on` on only once a check has finished in production.

**Turning real AI off in production.** To stop all spending at once, disable production's key on
<https://openrouter.ai/settings/keys>. The page still shows AI, and every job then fails and gives its credits back. To
hide AI and refuse every new job, take the queue's settings off the service, which takes about a minute:

```bash
gcloud run services update steelman --project steelman-production --region us-central1 --remove-env-vars AI_QUEUE,AI_RUNNER_URL,AI_TASKS_ACCOUNT
```

This starts a new version on the image that already serves, and it takes the traffic unless a rollback or a failed
release has pinned the traffic to an older one. Jobs that were already queued still run. One that dies is refunded by the
daily job, and not after 30 minutes, because with AI hidden nothing else looks for dead jobs. A later release keeps AI hidden,
and the next Terraform apply in production shows it again.

Don't turn it off by setting `ai_model_on` to `false` and applying. That gives the runner the fake gateway, which it
refuses, so the apply fails at the runner. Terraform updates the service only after the runner, so the service would keep
its queue settings and AI would still show. Every release after that would stop at the runner's step too. Keeping AI off
for longer needs a pull request that also changes the release.

**To replace production's key,** run steps 5 to 7 with `steelman-production` in place of `steelman-staging`, a limit of
$20, and no reset, since a limit that resets allows another $20 each time. Then run the release again, since the runner reads the key when it starts. The release also brings production to the image that
staging serves.

## Taking something down

The `steelman-operator` job (M3d-36, `app/server/src/jobs/operator.ts`) suspends an account or makes a public
space private. It runs as the service, on the service's image, and nothing schedules it: the builder runs it
by hand. Each command prints one sentence and changes nothing when it runs twice. A username or space ID
that matches nothing prints a sentence and fails the run.

- `suspend <username>` signs the person out everywhere and stops them signing back in. Their sessions end,
  and a code or Google sign-in shows "This account is suspended." The code is still emailed when they ask
  for one, so asking reveals nothing. What they wrote stays, and Editors hide it with the tools they
  already have.
- `unsuspend <username>` lets them sign in again.
- `make-private <space ID>` makes a public space private. Its members stay, and its change log credits the
  change to the `steelman` stand-in.
- `grant-credits <username> <amount>` gives the person that many credits, a whole number from 1 to 10,000
  (K-04, M4b-5). It adds one grant row to their ledger, credited to the `steelman` stand-in, and prints their
  balance before and after. It refuses a deleted or suspended account. Unlike the other commands, it is not
  safe to run twice: running it twice grants the credits twice.
- `margin-report` prints the weekly margin report (K-04, M4d-8), several lines of plain sentences instead of
  one. For the last 7 days and for all time, it gives each kind of job's credits spent, the dollars they
  brought in after Stripe's estimated fee (granted credits bring in nothing), and the dollars the jobs cost,
  charged or not, with the margin with granted credits and without them. Then it gives the week's purchases,
  refunds, disputes, expired credits, and granted credits. It names no person and changes nothing.
  It begins with the credits each action needs over the last 30 days (M4j-1).
- `margin-report --email` emails the weekly margin report to the builder at once (K-04, M4j-3), and prints
  it. The email begins with any decision the builder needs to make, then says whether a watched model's list
  price on OpenRouter moved by more than 10%, then gives the report. It goes to `alert_email` from
  `terraform.tfvars`, which the job gets as `MARGIN_REPORT_TO`, through Resend. Without that address or the
  Resend key, it prints the email and doesn't send it. Production's daily job sends the same email every
  Monday (UTC). Staging's daily job runs after each deploy instead of on a schedule, so it doesn't get the
  address or the key. Staging's daily job therefore doesn't email the report, and on a Monday it only
  prints it in its log. On staging the builder sends the email by hand:

  ```sh
  gcloud run jobs execute steelman-operator --project steelman-staging --region us-central1 --args=margin-report,--email --wait
  ```

  The daily email of replies and closing soon (L-07, M3e-6) is the same: production's daily job also gets
  `APP_ORIGIN` and the sign-in secret and sends it every day, and staging's job gets neither, so it logs a
  warning that the daily email is skipped and still cleans up. Staging never sends it.
- `reprice` reprices each AI action within its band at once (K-04, M4j-6), as the daily job does every Monday
  (UTC), and prints each price it raised or lowered. A raise takes effect 30 days later and a fall at once. It
  reads OpenRouter's public list of models, which needs no key. A second run on the same day writes nothing.
  On staging the builder runs it by hand, then `margin-report --email`:

  ```sh
  gcloud run jobs execute steelman-operator --project steelman-staging --region us-central1 --args=reprice --wait
  ```
- `resume <kind>` turns an AI action back on after the reprice switched it off because it lost money (K-04,
  M4j-8). The email says which kind was switched off and names it, such as `check`. Raise its ceiling in
  `prices.ts` or change its model first; the next reprice then judges only the jobs started since:

  ```sh
  gcloud run jobs execute steelman-operator --project steelman-staging --region us-central1 --args=resume,check --wait
  ```
- `check-report` prints the evidence check's report for the last 7 days (K-02, M4e-7), several lines of plain
  sentences. It gives the checks people asked for by state, the verdicts of those that saved a result, the
  share of sources read in all and by kind of page (a web page, a PDF, another kind, or not fetched), the
  reasons the rest weren't read, and the mean and 95th-percentile cost. It is how Phase 3 measures, from
  Cloud Run, the share of sources read. It names no person, wording, or address and changes nothing.

Why a job and not SQL by hand: finding F8 of `plans/reviews/public-spaces-security-review.md` says deleting
someone's sessions alone lets them sign straight back in. Suspension has to be a mark on the account that
sign-in checks, so it goes through the job. Running SQL by hand against staging or production is on the Ask
me first list anyway.

Each command except `grant-credits` changes nothing when it runs twice. Before running a grant again, read
the log below to see whether the first run went through.

The job starts on the placeholder image, as the daily job does, and gets Steelman's image from the next
deploy (staging) or release (production). Check which image it has before the first run:

```bash
gcloud run jobs describe steelman-operator --project steelman-staging --region us-central1 --format='value(template.template.containers[0].image)'
```

Staging's database is stopped from midnight to 9:00 am in New York, so start it first if it is off:

```bash
gcloud sql instances patch steelman-staging --project=steelman-staging --activation-policy=ALWAYS
```

Then, on staging:

```bash
gcloud run jobs execute steelman-operator --project steelman-staging --region us-central1 --args=suspend,lin_zhao --wait
```
```bash
gcloud run jobs execute steelman-operator --project steelman-staging --region us-central1 --args=unsuspend,lin_zhao --wait
```
```bash
gcloud run jobs execute steelman-operator --project steelman-staging --region us-central1 --args=make-private,SPACE_ID --wait
```
```bash
gcloud run jobs execute steelman-operator --project steelman-staging --region us-central1 --args=grant-credits,lin_zhao,50 --wait
```
```bash
gcloud run jobs execute steelman-operator --project steelman-staging --region us-central1 --args=margin-report --wait
```
```bash
gcloud run jobs execute steelman-operator --project steelman-staging --region us-central1 --args=check-report --wait
```

The sentence the job printed is in its log:

```bash
gcloud logging read 'resource.type="cloud_run_job" AND resource.labels.job_name="steelman-operator"' --project steelman-staging --limit 5 --format='value(textPayload)'
```

On production, only the builder runs it, with `--project steelman-production` in place of
`--project steelman-staging`, for example:

```bash
gcloud run jobs execute steelman-operator --project steelman-production --region us-central1 --args=suspend,lin_zhao --wait
```

## Moving production to steelman-argument.com

Build plan M3d-12 moves production from `app.steelman-argument.com` to the bare address,
`steelman-argument.com` (plans/architecture.md Q13). Merging its pull request applies nothing, because CI
only checks the Terraform's format and validity. The builder runs these steps, in this order, whenever it is
convenient. This is the simple path: the bare address may be down for minutes to about an hour while Google
issues its certificate, which is acceptable while the builder is probably the only person who has used
production.

1. Check that the Google account you use for Terraform has verified `steelman-argument.com`, since Cloud Run
   maps only a domain you have verified:

   ```bash
   gcloud domains list-user-verified
   ```

   The list should include `steelman-argument.com`. If it doesn't, verify it first, which opens Google Search
   Console:

   ```bash
   gcloud domains verify steelman-argument.com
   ```

2. In the Google Cloud console for `steelman-production`, open APIs & Services, then Credentials, then the
   production OAuth client (its ID is in `production/main.tf`). Under Authorized redirect URIs, add this one
   and save. Keep `https://app.steelman-argument.com/api/auth/callback/google` for now, because step 10
   removes it once the move is checked.

   ```text
   https://steelman-argument.com/api/auth/callback/google
   ```

3. Prepare Terraform for production:

   ```bash
   terraform -chdir=infra/production init
   ```

4. Make the plan and read it before applying it:

   ```bash
   terraform -chdir=infra/production plan -out=plan.tfplan
   ```

   The expected plan below is read from the code, not from a run. It should say
   `Plan: 2 to add, 2 to change, 2 to destroy.`, with these changes and no others:

   - `module.steelman.google_cloud_run_domain_mapping.app` must be replaced, because its `name` changes from
     `app.steelman-argument.com` to `steelman-argument.com`.
   - `module.steelman.google_monitoring_uptime_check_config.health` must be replaced, because the `host` in
     its `monitored_resource` changes to `steelman-argument.com`. That this forces a replacement, rather than
     an update in place, comes from memory of the Google provider and wasn't checked.
   - `module.steelman.google_cloud_run_v2_service.app` is updated in place, because the `APP_ORIGIN`
     variable in its template changes to `https://steelman-argument.com`. Cloud Run then makes a new revision
     on the image already running, since Terraform leaves the image alone. Traffic was last set with
     `--to-latest`, so the new revision should take the traffic, but that is inferred and wasn't checked.
     The same change shows the version-name line, `revision = "steelman-…" -> null` ("Changing it later").
   - `module.steelman.google_monitoring_alert_policy.down` is updated in place, because its filter names the
     new uptime check.
   - Under Changes to Outputs, `dns_records` is known after apply.

   If the plan shows anything else, such as another variable on the service, don't apply it. Stop and bring
   the plan to a pull request or an issue.

5. Apply the plan:

   ```bash
   terraform -chdir=infra/production apply plan.tfplan
   ```

   The apply shouldn't stop with a 409 on the service any more. On November 23, `terraform apply` failed that
   way, because Terraform sent the revision name the last deploy gave the service and Cloud Run refuses a name
   that already exists (tests/build-1-manual.md, "PostHog on the live app"). The module no longer has Terraform
   keep that name ("Changing it later"), which was read from the provider's source and hasn't been proven by an
   apply. If it stops this way all the same, the old address may already be unmapped while the new one isn't
   mapped yet, so production is down at both addresses until you finish. The agent proposes this way through,
   the same as on November 23, and it hasn't been run. First, set the variable with gcloud:

   ```bash
   gcloud run services update steelman --project steelman-production --region us-central1 --update-env-vars APP_ORIGIN=https://steelman-argument.com
   ```

   Then make the plan again. It should now show only the version-name line on the service and add what the
   first apply didn't finish, such as the domain mapping:

   ```bash
   terraform -chdir=infra/production plan -out=plan.tfplan
   ```

   ```bash
   terraform -chdir=infra/production apply plan.tfplan
   ```

   The apply may also stop at the uptime check. Terraform deletes the old check before it makes the new one,
   and the alert policy still names the old check until the apply updates it. Cloud Monitoring may refuse to
   delete a check that an alert policy uses, which comes from memory and wasn't checked. If the apply stops
   because the old uptime check is still in use by the alert policy, stop and bring the output to an issue.
   Don't change the module during the run. A lasting fix, such as `create_before_destroy` on the uptime check,
   is outside this step and goes in its own pull request.

6. Print the DNS records Google asks for:

   ```bash
   terraform -chdir=infra/production output dns_records
   ```

   In Cloudflare, for `steelman-argument.com`, add each `A` and `AAAA` record with the name `@` and the proxy
   **off** (DNS only, the grey cloud), so Google can issue the certificate. If Cloudflare already has an `A`,
   `AAAA`, or `CNAME` record named `@`, check what it serves before you replace it.

7. Check the certificate. Run this until its conditions say `CertificateProvisioned` and `Ready` are `True`,
   which can take minutes to about an hour:

   ```bash
   gcloud beta run domain-mappings describe --domain steelman-argument.com --region us-central1 --project steelman-production
   ```

8. Forward the old address and `www` to the bare address, keeping each link's path and query, so `/b/`,
   `/v/`, and `/c/` links keep working (plans/architecture.md Q13). In Cloudflare's DNS, set the existing
   `app` record to Proxied (the orange cloud). Add a `www` record set to Proxied too: a common choice is an
   `AAAA` record named `www` with the content `100::`, which only lets Cloudflare answer for the name. That
   choice comes from memory of Cloudflare's guidance and wasn't checked. Then, under Rules, Redirect Rules,
   create a Single Redirect for each name:

   - For `app`, match a custom filter expression of `(http.host eq "app.steelman-argument.com")`.
   - For `www`, match a custom filter expression of `(http.host eq "www.steelman-argument.com")`.
   - For both, choose the type Dynamic with the expression below, the status code 301, and Preserve query
     string turned on.

   ```text
   concat("https://steelman-argument.com", http.request.uri.path)
   ```

9. Check the move. Each of the first two should answer `301` with `location: https://steelman-argument.com/b/test`:

   ```bash
   curl -sI https://app.steelman-argument.com/b/test
   ```

   ```bash
   curl -sI https://www.steelman-argument.com/b/test
   ```

   This one should answer `{"status":"ok",` and the time:

   ```bash
   curl -s https://steelman-argument.com/api/health
   ```

   From `app/`, run the smoke test. It checks the page, the app's script, a board's address, health, the
   config read, and that sign-in is on. It also checks that a signed-out write sent to the new address is
   refused only because nobody is signed in. It doesn't check `APP_ORIGIN`, so it passes even when the
   service still has the old address:

   ```bash
   npx tsx server/src/smoke-cli.ts https://steelman-argument.com
   ```

   Check that the service's settings now include `APP_ORIGIN=https://steelman-argument.com`:

   ```bash
   gcloud run services describe steelman --project steelman-production --region us-central1 --format 'value(spec.template.spec.containers[0].env)'
   ```

   Then open https://steelman-argument.com, sign in with Google, and make one write, such as a vote on a
   board. This step must pass, because it is the only check that sign-in and writes work at the new address.

10. Once those checks pass, go back to the production OAuth client from step 2 and remove the old redirect
    URI, then save:

    ```text
    https://app.steelman-argument.com/api/auth/callback/google
    ```

After the run, add a dated entry to `tests/build-1-manual.md` with the plan's output and each check's result.
The link to the app on the Product Page, in `docs/index.html`, changes in a follow-up after the move.
