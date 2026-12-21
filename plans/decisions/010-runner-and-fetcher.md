# 010. The job runner's and the fetcher's shape

**Status:** accepted on December 21, 2026: the private runner and the private fetcher, as proposed. · **Date:** 2026-12-10 (draft), with the fetcher's half rewritten on 2026-12-11 (M4e-1), 2026-12-21 (accepted) · **Details:** [ai-buildout.md §4, "The pieces"](../ai-buildout.md#the-pieces), ["How it runs on what we have"](../ai-buildout.md#how-it-runs-on-what-we-have), [§12](../ai-buildout.md#12-what-stays-with-the-builder)

> **December 21, 2026: the builder accepted this record.** The builder was asked for six approvals before AI goes to production, and this record was one of them. The builder wrote: "Approve all six." Staging has used this runner and this fetcher since December 14. The decision is written under "Decision", below.

> **The rest of this record was written before the decision,** and it is kept as it was. The agent wrote what could be known before anything was deployed: the context, the options, and what Google's documentation said on December 10. Nothing here was tried on Google Cloud, because the agent applies no Terraform. The fetcher's half was rewritten on December 11 from M4e's backlog. Where a sentence below says that something waits for the builder, the acceptance settles it as proposed, unless "Open questions" lists it.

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

**The fetcher (M4e).** *Rewritten on December 11 from "built later" to what M4e's backlog builds. None of it exists yet: each sentence below that says "is" or "has" describes M4e-3 and M4e-9 as written, except where it names code that exists today, which is M4a's reader in `app/server/src/ai/` and the slice's PDF child in `app/scripts/`.*

- **What it is.** `steelman-fetcher` is a third Cloud Run service on the image the service and the runner already use. It starts with `node server/dist/fetcher.mjs` (M4e-3), which the deploy sets as it sets the runner's. Terraform creates it on Google's placeholder image with no start command, as it does the runner (M4e-9).
- **Its one route.** `POST /read` takes `{ locator }` and answers M4a's reading result: when the source was read, the final address, the status, the content type, the bytes, the characters, the text (at most 60,000 bytes, and whether it was cut), and its hash; when it wasn't, the reason word with the same addresses. Beside it, `GET /health` answers for the deploy. A body over 4 KB or a link over 2,000 characters answers 400. The fetcher keeps nothing and has no database.
- **How it reads.** The route runs M4a's `fetchSource` (`server/src/ai/fetch-source.ts`) and `readSource` (`server/src/ai/reading.ts`) as they are today, on the real network in `server/src/ai/node-network.ts`. So the address rule in `server/src/ai/address.ts` runs before every hop: only `http` and `https` on ports 80 and 443, the name looked up once and the connection made to exactly the address checked, private, loopback, link-local, carrier-grade, and metadata ranges refused in IPv4 and IPv6, the names `localhost`, `metadata`, and anything ending in `.internal` refused, the machine's own networks refused, at most 3 redirects with the whole check run again on each, 10 MB and 20 seconds a try, and one more try after a timeout, a server error, or a name that didn't resolve (`server/src/ai/limits.ts`). The trick-address suite runs against the route and against the running fetcher, with no network (M4e-3).
- **Who may call it.** Only the runner's account, through Cloud Run's caller check, with no member that lets everyone call it (M4e-9). The fetcher has no token check of its own, for the reason the runner has none ("Still not confirmed", below). The main service gains the right to call it in M4h, which needs it for agents' registration documents, and not before.
- **How the runner calls it.** The runner asks the metadata server for an identity token whose audience is the fetcher's address and sends it as a bearer token, through the same kind of plain request `server/src/runner/queue.ts` already makes for an access token. That needs no package (M4e-5).
- **Its account has no roles.** The `fetcher` account holds no role anywhere and is the member of no grant (M4e-9). So a token the metadata server hands the fetcher's container opens nothing: no secret, no database, and no other service. The database has a public address that Cloud Run reaches through its own connection to Cloud SQL (`infra/modules/steelman/main.tf`, `ip_configuration`), and the fetcher has neither the Cloud SQL Client role nor a database login, and no Cloud SQL volume.
- **It holds no secret.** Its only setting is `APP_ENVIRONMENT`. It refuses to start, in one sentence that holds no value, when it is given `DATABASE_URL` or any setting whose name ends in `_KEY`, `_SECRET`, or `_PASSWORD`, so a slip in Terraform can't hand it one (M4e-3).
- **Its ceilings.** At most 2 instances (`fetcher_max_instances`, which neither root overrides), a request limit of 2 minutes, 8 requests at a time on an instance, and 1 CPU with 1 GiB of memory (M4e-9). One read takes at most two tries of 20 seconds and a PDF's 20 seconds, so 2 minutes leaves room. 2 instances of 8 is 16 reads at once, which is more than the runner's 8 jobs at a time (4 on each of 2 instances) when each job reads one source at a time. A job that read its sources side by side could fill it, and the runner counts a read the fetcher refuses or doesn't answer as a source not read (M4e-5).
- **PDFs.** pdf.js runs in a child process with an empty environment, as the slice's child does today (`app/scripts/ai-pdf.ts` and `ai-pdf-child.mjs`): a heap cap of 256 MB, Node's permission model with read access only to pdf.js and the child, at most 40 pages, and a kill after 20 seconds, which counts as a timeout. M4e-3 moves the two files to `server/src/ai/pdf.ts` and `server/src/ai/pdf-child.mjs` without changing what they do, and the old script re-exports them. Only the fetcher's start command loads pdf.js.
- **HTML stays with M4a's own reader.** `server/src/ai/html-text.ts` is a small scanner that reads a page once from start to end and drops scripts, styles, navigation, headers, footers, and anything hidden by an attribute or an inline style. It needs no package, its tests already cover hostile markup, and a parser package would be one more thing that reads hostile input. So M4e adds no HTML package.
- **The one run-time package.** `pdfjs-dist`, already in the lockfile as a development package pinned at 6.5.438 (`app/package.json`), moves to `server`'s run-time packages, still pinned exactly (M4e-3). The image installs with `npm ci --ignore-scripts` (`app/Dockerfile`), so no install script of it runs. An update is a reviewed change to that pin. This is the builder's to approve (AGENTS.md §5).

### Phase 0's security review: the three answers left to this record
ai-buildout.md §6 ("Phase 0's security review") left findings 5, 8, and 9 here. The M4e section of the build plan chose these answers for the builder to confirm, and this record says the same.

- **Finding 5, text a browser doesn't show.** *Chosen for the builder to confirm:* the fetcher still reads it. Text hidden by an attribute or an inline style is dropped today, and text hidden by a class in a style sheet, or drawn invisibly in a PDF, is kept (`html-text.ts`'s opening comment; the hard pairs h13 and h15). The check's panel says "AI reads all of a page’s text, including text a browser may not show." (M4e-8). Dropping invisible PDF text means reading pdf.js's drawing operators, and reading a page's linked style sheets means more fetches, so both wait until the evaluation shows that hidden text moves verdicts.
- **Finding 8, a network-layer guard.** *Chosen for the builder to confirm:* the fetcher has no VPC connector, no Direct VPC egress, no Cloud NAT, and no firewall rule. Its two layers are the address rule, which runs in our code before every connection, and an account with no roles, whose metadata token reaches nothing. Cloud Run services aren't on a VPC network by default ([private networking](https://docs.cloud.google.com/run/docs/securing/private-networking), opened December 11), and our projects have none (`infra/` makes no network), so a private address the rule somehow let through leads to no machine of ours. What a connector would add, and what it would cost, is in "A network guard, and what it costs", below. It costs money every month, so it is the builder's question.
- **Finding 9, the supply chain.** *Chosen for the builder to confirm:* pdf.js runs only in the fetcher, in the child process described above, pinned exactly and installed with no scripts. The fetcher holds no secret, so a parser bug that took over the child, or even the fetcher, would find no key and an account with no roles. The other half of the finding, which provider OpenRouter routes a model to, belongs to record 007.

### A network guard, and what it costs (finding 8)
A Serverless VPC Access connector with a firewall would add one thing: a rule outside our code that refuses private ranges even if the address rule had a bug. To do that, the fetcher would send all its traffic through the connector ("route all traffic"), a firewall rule on the VPC would refuse private and reserved ranges, and a Cloud NAT gateway would carry the rest to the public web, because with all traffic routed nothing leaves for the internet without one ([connectors](https://docs.cloud.google.com/run/docs/configuring/vpc-connectors), opened December 11). Direct VPC egress does the same with no connector to run and is priced for its traffic alone ([connecting to a VPC](https://docs.cloud.google.com/run/docs/configuring/connecting-vpc), opened December 11), but it still needs Cloud NAT to reach the web.

What it wouldn't add: a VPC firewall doesn't apply to a virtual machine's packets to or from the metadata server at 169.254.169.254 or fd20:ce::254 ([VPC firewall rules, "Always allowed traffic"](https://docs.cloud.google.com/firewall/docs/firewalls), opened December 11). That page speaks of virtual machines. No page the agent opened says how Cloud Run's metadata server is reached, so a firewall probably wouldn't stop the fetcher reaching it either, and the account with no roles stays the layer that matters there.

What it costs: a connector runs at least 2 instances all the time, and it can grow but never shrink back ([connectors](https://docs.cloud.google.com/run/docs/configuring/vpc-connectors), opened December 11). It is billed for its instances and for the data sent through it ([Serverless VPC Access](https://docs.cloud.google.com/vpc/docs/serverless-vpc-access), opened December 11). The prices are on [Google's VPC pricing page](https://cloud.google.com/vpc/pricing#serverless-vpc-pricing), which the agent's fetch couldn't load on December 11. *From memory, not checked:* 2 of the smallest instances (`e2-micro`) cost roughly $12 to $15 a month in each project, so about $25 to $30 a month for staging and production together, and Cloud NAT adds an hourly charge for the gateway and a charge for each gigabyte it carries. The builder confirms the figures on that page before choosing. Today the fetcher would scale to zero and cost nothing while idle.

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

### What only staging can show about the fetcher
The tests run the fetcher on a pretend network and never on Cloud Run, so three things wait for real checks on staging after M4e-9's apply:

- **That Cloud Run checks the runner's token on the fetcher.** A read from the runner should succeed, and a request with no token, or with a token for another audience, should be refused before it reaches our code. The builder can try the second with `curl` and no token, which should answer 403.
- **That the fetcher reaches the public web with no connector.** No page the agent opened says in so many words that a Cloud Run service with no VPC setting reaches the internet. The connector page says that with the default setting, traffic to any address that isn't private goes from Cloud Run to the internet without passing through a VPC ([connectors](https://docs.cloud.google.com/run/docs/configuring/vpc-connectors), opened December 11). A real check that reads a public page shows it.
- **The share of class sources read from a data centre.** Phase 0 measured it on a laptop, which is an upper bound, because a site may serve a home address more readily than a data centre (§6, finding 1). `check-report` (M4e-7) prints the share read on staging, by kind and by reason, and the price rests on it.

## Smoke-testing a private service
The deploy's account may deploy and may not call. Two ways, and M4c takes the first:

1. **Don't call the runner from the deploy.** The service's health route says whether the queue is set up, and the smoke test prints it. The real check is a test job on staging after a deploy that touches the runner (AGENTS.md rule 14). No account gains a right.
2. **Give the deploy's account the right to call the runner, and only the runner.** The smoke test then asks the runner's health route with a token for its address. This lets a role do more than before, so it is the builder's to approve.

## Decision
The builder accepted the record on December 21, 2026, as proposed and with no changes:

- **The runner** is the private second service. The deploy doesn't call it, which is the first of the two ways to smoke-test it, so no account gains a right.
- **The fetcher** is the private third service. Its account has no roles, only the runner calls it, and its ceilings stay as written, 8 requests at a time on 1 GiB included.
- **The package** is `pdfjs-dist` 6.5.438, loaded only by the fetcher.
- **No network-layer guard** is added (finding 8).
- **Text that a browser doesn't show** is read, and the check's panel says so (finding 5). Since December 17 a PDF's text that a reader can't see is left out, except on a page that looks like a scan.

The open questions below stay open. None of them stops the release.

## Why
The service is open to everyone, so the question is who checks that a job's request really came from our queue. A private service gives that check to Cloud Run. The runner then has no token code, no key of its own to call with, and no new package, and it can't be reached by a person at all. The same reasoning puts the fetcher in its own service with no rights.

## The order on staging
The apply gives the service its queue settings at once, while the runner stays on Google's sample image until a deploy sets its image and start command. The sample answers 200 to anything, so a test job started in between would be handed to it, counted as delivered, and left queued until the sweep refunds it 30 minutes later. So the order is: merge the pull request that carries M4b and M4c, apply the Terraform on staging, merge the pull request with the deploy's edits straight away, and start a test job only after its deploy has finished. Since December 14 that pull request is 207, which carries the deploy's edits for the runner and for the fetcher, so one apply covers both (`infra/README.md`, "The fetcher and the OpenRouter key").

**Production waits.** The Terraform gives the runner the fake gateway everywhere, and the runner refuses to start with it in production. So pull request 207 changes the staging deploy only. The release learns to deploy the runner in M4e, when a real gateway exists, and production's apply can wait until then. *(December 21: the builder asked for AI in production, so the release's deploy steps for the runner and the fetcher are written, and the builder approved them the same day. The order is in `plans/production-release.md`.)*

## Open questions
- **How many jobs at once.** 4 on an instance and 2 instances are guesses, sized so the runner's database connections stay well under what a small Cloud SQL instance allows. M4e measures a real check's memory and time.
- **The fetcher's memory.** Each PDF child may grow its heap to 256 MB, so 8 PDFs read at once on one instance could pass 1 GiB. *From memory, not checked:* Cloud Run stops an instance that passes its memory limit, with every read on it. Those reads would count as sources not read. M4e-3 doesn't limit how many PDF children run at once. Staging's checks show whether it matters, and the builder decides between fewer requests at a time, more memory, or a limit on children.
- **Staging's database stops every night.** A task delivered then fails, the queue gives up after its third try, and the sweep refunds the job the next time its person reads their job list or the daily job runs. The nightly stop can be switched off for the days a phase is under test.
- **The health route.** The plan asked for the health route to say whether AI is set up, so the smoke test could print it. An existing test (`server/test/health.test.ts`) pins that route's answer exactly, so M4c-4 left the route alone. A person's job list says instead whether test jobs can run. The builder decides whether the health route should change, which is an edit to that test.
- **The existing keys' placeholder.** M4c's startup check refuses `not-set-yet` only for the new AI settings. Doing the same for Resend's key and Google's client secret would be right, but a service that starts today might stop, so it waits for the builder.

## Revisit if
- a test job on staging shows Cloud Tasks can't call the private runner as described;
- a job needs more than 30 minutes;
- jobs are common enough that 2 instances make people wait;
- Google documents a way for a deploy to check a private service without a new right;
- staging shows that the fetcher can't reach the web without a connector, or that Cloud Run lets a call without the runner's token reach it;
- the evaluation shows that text a browser doesn't show moves verdicts (finding 5).

## What the builder decided
*These are the questions as they were put. The builder accepted what the record proposes for each on December 21 ("Decision", above).*

1. **The runner,** after a test job on staging: the private runner as proposed or another option, and which way it is smoke-tested.
2. **The fetcher,** after real checks on staging: a private third service whose account has no roles, called only by the runner until M4h, with the ceilings above.
3. **The package:** `pdfjs-dist` 6.5.438 as a run-time package of `server`, loaded only by the fetcher, in a child process with no environment. M4a's hand-written HTML reader stays, so no other package is added.
4. **The connector question (finding 8):** no network-layer guard, as proposed, or a connector or Direct VPC egress with a firewall and Cloud NAT, at a monthly cost the builder confirms on Google's pricing page.
5. **Hidden text (finding 5):** read it and say so in the panel, as proposed, or drop it before the check.
6. **The fetcher's memory:** whether 8 requests at a time on 1 GiB stays, once staging has shown a real check's memory.
