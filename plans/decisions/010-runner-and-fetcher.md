# 010. The job runner's and the fetcher's shape

**Status:** proposed. This is a draft that waits for a test job on staging, and the builder decides. · **Date:** 2026-12-10 (draft) · **Details:** [ai-buildout.md §4, "The pieces"](../ai-buildout.md#the-pieces), ["How it runs on what we have"](../ai-buildout.md#how-it-runs-on-what-we-have), [§12](../ai-buildout.md#12-what-stays-with-the-builder)

> **This record is a draft.** The agent wrote what can be known before anything is deployed: the context, the options, and what Google's documentation said on December 10. Nothing here was tried on Google Cloud, because the agent applies no Terraform. The sections marked *for the builder* stay open until the builder applies M4c-6 on staging and runs a test job.

## Context
Every AI action is a job: it takes minutes, it costs money, and the person may close the tab before it ends. The app has no place for one. It is a single Cloud Run service that anyone on the internet may call, where a request ends at 300 seconds and the CPU stops between requests. Its only background work is three Cloud Run jobs (migrate, daily, and operator), which are the service's image started with another command. Nothing uses Cloud Tasks, and no route checks a Google-signed token.

M4c builds the runner with a fake model. M4e builds the fetcher, the only code of ours that opens an address somebody else supplied. This record holds both shapes so they are decided together.

## Options
| Option | For | Against |
|---|---|---|
| **A private second service that Cloud Tasks calls** (proposed) | Cloud Run checks the caller before the request reaches our code, so there is no token check to write and no package for one. Jobs get their own time limit, instances, and database connections, so a slow model never takes room from the board. It is the same image with another start command, so the deploy and the release still copy one digest. It scales to zero | Two more things to deploy, and more accounts and rights in Terraform. The deploy's account can't call a private service, so the smoke test can't reach it without a new right |
| An endpoint inside the open service | Nothing new to deploy | The service is open to everyone, so our own code would have to check Google's token, which needs a package or hand-written checking. A request there ends at 300 seconds. Jobs would share the board's 3 instances and its connections |
| A Cloud Run job for each AI job | No request limit to think about. Google's guide points long work at jobs | A job's run takes many seconds to start, each run needs the right to start jobs, and progress and Stop would still need a table. Nothing queues or spaces the runs |
| A worker reading a queue in Postgres (pg-boss) | No Cloud Tasks | It needs an instance that is always on, because Cloud Run gives no CPU between requests, and it adds a run-time package |

## What is proposed

**The runner (M4c).**

- `steelman-runner` is a second Cloud Run service on the image the service already uses, started with `node server/dist/runner.mjs`. No member lets everyone call it. Terraform creates it on Google's placeholder image with no start command, because that image can't run Node, and the deploy sets the image and the start command each time.
- The service adds a task to one Cloud Tasks queue. The task names the runner's address and the `tasks` account, and Cloud Tasks signs a token as that account. The `tasks` account's only right is to call the runner.
- The runner's request limit is 30 minutes, which is also the longest deadline Cloud Tasks allows. It takes 4 requests at a time on an instance and has at most 2 instances.
- The queue tries a task at most 3 times, about 10 and then 20 seconds apart, with no time limit on its retries. Cloud Tasks stops retrying only when both the count and the time limit are reached, so a time limit of 5 minutes would have meant about a dozen tries of a task that fails fast (the second reader's finding, December 11). A job is claimed once in the database, so a second delivery does nothing. A job that dies is failed and refunded by the sweep and isn't run again by itself.
- **No new run-time package.** Adding a task is one HTTPS request to Cloud Tasks' API. The service gets the token for it from Cloud Run's metadata server, with another plain request.
- **The runner's account** can reach the database and read the service's database login. From M4e it also reads the OpenRouter key and may call the fetcher. It can't add tasks.
- **Locally and in tests** there is no Cloud Tasks. The queue is one interface with two versions, as email is: the deployed one, and one that calls the runner's own function in the same process.

**The fetcher (M4e, described here and built later).**

- `steelman-fetcher` is a third service on the same image. Only the runner's and the service's accounts may call it, and its own account has no rights at all, so a trick address can't reach the database, the secrets, or anything the metadata server could unlock.
- A caller gets a token for the fetcher from the metadata server, with the fetcher's address as the audience, and sends it as a bearer token. That needs no package either.
- The fetcher is built from M4a's reading rules (`app/server/src/ai/`). It takes its name lookup and its connection as parameters, so its trick-address suite runs with no network.
- **Turning a page and a PDF into text** may need up to two run-time packages (ai-buildout.md §12). M4a turns HTML into text with its own code and uses `pdfjs-dist` as a development-only package. Whether the fetcher keeps the hand-written HTML reader and whether `pdfjs-dist` goes into the image are decided when M4e's backlog is written, and each package is the builder's to approve then.

## Checked on Dec 10
The agent read Google's documentation on December 10. Nothing was run.

- **Cloud Run checks the caller first.** For a service that requires authentication, Cloud Run checks IAM before the request reaches the container ([authentication overview](https://docs.cloud.google.com/run/docs/authenticating/overview)). The account in a task's token needs the Cloud Run Invoker role on the service ([running tasks on Cloud Run](https://docs.cloud.google.com/run/docs/triggering/using-tasks)).
- **The token's audience.** When a task leaves the audience out, Cloud Tasks uses the task's address ([OidcToken](https://docs.cloud.google.com/tasks/docs/reference/rest/v2/OidcToken)). Cloud Run wants the audience to be the service's own address ([service-to-service](https://docs.cloud.google.com/run/docs/authenticating/service-to-service)). The task's address has a path, so M4c sets the audience to the runner's address.
- **The rights to add a task.** The caller needs Cloud Tasks Enqueuer, which allows creating a task ([access control](https://docs.cloud.google.com/tasks/docs/reference-access-control)), and the right to act as the account the token names ([OidcToken](https://docs.cloud.google.com/tasks/docs/reference/rest/v2/OidcToken)). Cloud Tasks' own service agent is made when the API is switched on, and the token's account has to be in the queue's project ([HTTP target tasks](https://docs.cloud.google.com/tasks/docs/creating-http-target-tasks)).
- **Deadlines.** A task's deadline is 10 minutes unless set, and it may be from 15 seconds to 30 minutes. A request that passes it is cancelled and tried again as the queue's settings say ([tasks](https://docs.cloud.google.com/tasks/docs/reference/rest/v2/projects.locations.queues.tasks)). A Cloud Run request may last up to 60 minutes ([request timeout](https://docs.cloud.google.com/run/docs/configuring/request-timeout)).
- **Attempts.** A queue's `max_attempts` counts the first try, and -1 means no limit. Cloud Tasks stops retrying only after both the count and `max_retry_duration` are reached, a duration of zero means no time limit, and the count still applies then ([configuring queues](https://docs.cloud.google.com/tasks/docs/configuring-queues)).
- **Duplicates happen.** Cloud Tasks says a small number of tasks run more than once ([common pitfalls](https://docs.cloud.google.com/tasks/docs/common-pitfalls)). That is why the claim is in our database. A named task would also stop duplicates, but its name stays taken for up to 24 hours and naming slows the queue ([creating tasks](https://docs.cloud.google.com/tasks/docs/reference/rest/v2/projects.locations.queues.tasks/create)), so M4c doesn't name tasks.
- **The CPU stays on for the whole request.** With billing by request, CPU is given while a request is being handled ([billing settings](https://docs.cloud.google.com/run/docs/configuring/billing-settings)). The runner keeps its request open for the whole job.
- **One image, several services.** A service's `command` and `args` replace the image's own ([containers](https://docs.cloud.google.com/run/docs/configuring/services/containers)). With no minimum of instances a service scales to zero and costs nothing while idle ([minimum instances](https://docs.cloud.google.com/run/docs/configuring/min-instances)).
- **A token without a library.** A service asks the metadata server for an identity token with the receiving service's address as the audience, with the header `Metadata-Flavor: Google`. This works only on Google Cloud ([service-to-service](https://docs.cloud.google.com/run/docs/authenticating/service-to-service)).
- **Alerts on a log line.** An alert policy can match log lines directly, with no metric, and Terraform requires a notification rate limit on such a policy ([log-based alerts](https://docs.cloud.google.com/logging/docs/alerting/log-based-alerts), [the Terraform resource](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/monitoring_alert_policy)).
- **No emulator.** Google documents emulators for Firestore and Spanner only ([gcloud emulators](https://docs.cloud.google.com/sdk/gcloud/reference/emulators)), which is why the local queue is our own.
- **Cost.** Cloud Tasks' first million operations a month are free, from a search summary of [its pricing page](https://cloud.google.com/tasks/pricing), which didn't load in full.

## Still not confirmed
Each of these needs staging, or a page the agent couldn't find.

- **That the whole path works:** a task added by the service with a plain request, signed by Cloud Tasks as the `tasks` account, accepted by the private runner. The documentation describes each part, and nothing was run.
- **That our code needs no token check.** Google's page says the check comes before the container. No page says a service may leave checking out, and Google's own examples check the token again. The proposal relies on the first.
- **Narrowing who can reach the runner by network as well.** A service can accept only internal traffic, and Cloud Tasks in the same project counts as internal when it calls the default address ([ingress](https://docs.cloud.google.com/run/docs/securing/ingress)). M4c leaves the runner reachable and relies on the caller check, because the fetcher can't be internal: the open service has no private network to call it from. The builder can narrow the runner after the first test job works.
- **Whether a tagged address with no traffic gets the same caller check.** The rollout page doesn't say.
- **The exact price of Cloud Tasks,** as above.

## Smoke-testing a private service (*for the builder*)
The deploy's account may deploy and may not call. Two ways, and M4c takes the first:

1. **Don't call the runner from the deploy.** The service's health route says whether the queue is set up, and the smoke test prints it. The real check is a test job on staging after a deploy that touches the runner (AGENTS.md rule 14). No account gains a right.
2. **Give the deploy's account the right to call the runner, and only the runner.** The smoke test then asks the runner's health route with a token for its address. This lets a role do more than before, so it is the builder's to approve.

## Decision (*for the builder*)
*The builder writes the decision here after a test job has run on staging: the private runner as proposed, or another option, and which way the runner is smoke-tested.*

## Why
The service is open to everyone, so the question is who checks that a job's request really came from our queue. A private service gives that check to Cloud Run. The runner then has no token code, no key of its own to call with, and no new package, and it can't be reached by a person at all. The same reasoning puts the fetcher in its own service with no rights.

## The order on staging (*for the builder*)
The apply gives the service its queue settings at once, while the runner stays on Google's sample image until a deploy sets its image and start command. The sample answers 200 to anything, so a test job started in between would be handed to it, counted as delivered, and left queued until the sweep refunds it 30 minutes later. So the order is: merge the pull request that carries M4b and M4c, apply the Terraform on staging, merge the second pull request with the deploy's edits straight away, and start a test job only after its deploy has finished.

**Production waits.** The Terraform gives the runner the fake gateway everywhere, and the runner refuses to start with it in production. So the second pull request changes the staging deploy only. The release learns to deploy the runner in M4e, when a real gateway exists, and production's apply can wait until then.

## Open questions
- **How many jobs at once.** 4 on an instance and 2 instances are guesses, sized so the runner's database connections stay well under what a small Cloud SQL instance allows. M4e measures a real check's memory and time.
- **Staging's database stops every night.** A task delivered then fails, the queue gives up after its third try, and the sweep refunds the job the next time its person reads their job list or the daily job runs. The nightly stop can be switched off for the days a phase is under test.
- **The health route.** The plan asked for the health route to say whether AI is set up, so the smoke test could print it. An existing test (`server/test/health.test.ts`) pins that route's answer exactly, so M4c-4 left the route alone. A person's job list says instead whether test jobs can run. The builder decides whether the health route should change, which is an edit to that test.
- **The existing keys' placeholder.** M4c's startup check refuses `not-set-yet` only for the new AI settings. Doing the same for Resend's key and Google's client secret would be right, but a service that starts today might stop, so it waits for the builder.

## Revisit if
- a test job on staging shows Cloud Tasks can't call the private runner as described;
- a job needs more than 30 minutes;
- jobs are common enough that 2 instances make people wait;
- Google documents a way for a deploy to check a private service without a new right.
