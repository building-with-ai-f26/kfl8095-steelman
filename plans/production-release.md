# The next production release

**Status:** prepared on December 21, 2026. Nothing here has been run.

Production has run commit `c3fb914` since December 18 (pull requests 199 to 253; the test log has that release). This release carries pull requests 254 to 256 and the one that adds this list. The builder asked for it on December 21: "Okay let's deploy the AI material to prod." It turns on evidence checks and AI drafts, and live payments stay off.

Every step is the builder's, and the commands run from the repository's root. They come from [infra/README.md](../infra/README.md), [AGENTS.md](../AGENTS.md) §4, and `release.yml`, with production's names in place of staging's. A command marked **(new)** isn't in those files.

**The order matters.** Merging changes nothing in production. The apply shows AI's switches and credits at once, and only the release puts the runner in place that does the work. So have the release ready before you apply, and start it straight after.

## Decide first

1. **The key's limit (decided: $20).** It is the only hard cap on what AI can spend, and it protects only if it never resets. The app allows about $5 a day, so $20 could be used up in four busy days. You can raise it on OpenRouter's page at any time without changing the key.
2. **Record 010 is still a draft.** The build plan's gate for the real model (M4e) asks for it to be decided before production. It describes the private runner and fetcher that staging has used since December 14. If you accept it, say so, and the agent records your words.
3. **Who can reach AI.** Anyone can sign up, and each email address gets 25 free credits once. One person with many addresses can still use up the $5 a day for everyone.

## The steps

Don't start between 3:15 and 4:00 in the morning Eastern, when the daily job runs (08:30 UTC), or on Sunday between 4:45 and 5:30, when the weekly export runs (10:00 UTC). The migration could wait behind either one, and the site would wait behind it.

**1. Merge the pull request, and wait for staging.** Then check that staging has everything.

```bash
git checkout main && git pull
```
```bash
gh run list --workflow deploy-staging.yml --limit 1
```

You should see `completed success` beside this merge. The release copies whatever image staging serves at that moment.

Then check that the release deploys the runner and the fetcher **(new)**.

```bash
grep -c 'gcloud run deploy steelman-\(runner\|fetcher\)' .github/workflows/release.yml
```

You should see `2`. **Stop** if you see anything else, because the merge left out the release's edit. A release without it turns green while the runner stays on Google's sample image, so AI shows and no job runs.

**2. Make production's OpenRouter key.** You did this on December 21: the key is `steelman-production`, with a limit of $20. One thing is left. On <https://openrouter.ai/settings/keys>, open the key and check that its limit never resets. A limit that resets each day, week, or month allows another $20 every time. Also check that the account holds at least $20 of credit, because staging's key spends from the same account.

For a new key later, use the same name and limit, leave the reset off, and copy the key before you close the page, because OpenRouter shows it once.

**3. Put the key in its secret.** You did this on December 21, so skip it unless you make a new key. Run the command, paste the key at its prompt, and press Return. The prompt shows nothing as you paste.

```bash
read -rs "k?Paste the key, then press Return: "; printf %s "$k" | tr -d '[:space:]' | gcloud secrets versions add openrouter-api-key --project=steelman-production --data-file=-; unset k
```

You should see `Created version [2] of the secret [openrouter-api-key].`, or a higher number.

**4. Ask OpenRouter whether the stored key works, and whether its limit resets.** On December 21 the key worked, with a limit of $20 and $20 left. That check didn't show the reset, so run this one. It prints the key's limits and never the key, and it costs nothing.

```bash
gcloud secrets versions access latest --secret=openrouter-api-key --project=steelman-production | sed 's/^/Authorization: Bearer /' | curl -s -H @- https://openrouter.ai/api/v1/key | python3 -c 'import json,sys; d=json.load(sys.stdin).get("data"); print("The key works. Its limit is $%s, $%s is left, and its reset is %s." % (d["limit"], d["limit_remaining"], d.get("limit_reset", "not given")) if d else "OpenRouter refused the key.")'
```

Go on only when it prints `The key works. Its limit is $20, $20 is left, and its reset is None.` **Stop** unless the reset is `None`, and turn the reset off on OpenRouter's page first. If it is `not given`, look on that page instead. **Stop** too if the limit is `$None`, which means the key has no limit. The apply can't catch a bad key in production, because the runner there is still Google's sample image and reads no key.

**5. Check that PostHog's key is in your production settings file.** An apply with an empty key would turn analytics off.

```bash
grep -c '^posthog_key *= *"phc_' infra/production/terraform.tfvars
```

You should see `1`.

**6. Write down the version to go back to, before the apply.** This version has no AI settings, so going back to it also turns AI off.

```bash
gcloud run revisions list --service steelman --project steelman-production --region us-central1
```

Note the name of the one marked `yes` under ACTIVE. On December 18 it was `steelman-00018-fad`. Then get its image, and note that too:

```bash
gcloud run revisions describe REVISION --project steelman-production --region us-central1 --format 'value(spec.containers[0].image)'
```

**7. Make the Terraform plan and read it.** If Google asks you to sign in, run `gcloud auth application-default login` first.

```bash
terraform -chdir=infra/production init
```
```bash
terraform -chdir=infra/production plan -out=plan.tfplan
```

You should see `Plan: 0 to add, 2 to change, 0 to destroy.` The count is read from the code and from December 18's apply, not from a run. The two changes are:

- **`module.steelman.google_cloud_run_v2_service.app`** gains `AI_QUEUE`, `AI_RUNNER_URL`, and `AI_TASKS_ACCOUNT`, and its version name goes to `null`. The runner's address may show as `(known after apply)`.
- **`module.steelman.google_cloud_run_v2_service.runner`** changes `AI_GATEWAY` from `fake` to `openrouter`, and gains `OPENROUTER_API_KEY`, which names the secret and not its value.

**Stop** if the plan adds, destroys, or replaces anything, changes a third resource, removes `POSTHOG_KEY`, adds a name that starts with `STRIPE_`, or gives `OPENROUTER_API_KEY` to anything but the runner. A note that the address's certificate status changed outside Terraform is expected.

**8. Apply it, and go straight to step 9.**

```bash
terraform -chdir=infra/production apply plan.tfplan
```

You should see `Apply complete! Resources: 0 added, 2 changed, 0 destroyed.` From this moment the version that already runs shows credits, AI's switches, and Check, and no drafts. AI starts off on every steelman, so a check can start only where an Owner has just turned it on. A check started now never runs, and its credit comes back the next time the person's page asks about their jobs, once 30 minutes have passed. If the apply stops with a 409 on the service, AI isn't showing yet: follow "The version-name line a plan shows after a deploy" in the README.

**9. Release.** Start the run, then approve it on the repository's Actions page.

```bash
gh workflow run release.yml --repo building-with-ai-f26/kfl8095-steelman
```

You should see every step turn green, with two new ones that deploy the runner and the fetcher. The last release took a little over 2 minutes, and this one takes a little longer.

**If the release stops before its last step,** nobody is sent to the new version, but AI's controls show and nothing runs a check. Turn AI off at once by sending everyone to the version from step 6:

```bash
gcloud run services update-traffic steelman --project steelman-production --region us-central1 --to-revisions REVISION=100
```

A failure at "Deploy the AI job runner" means that the runner refused to start. Its log says why in one sentence **(new)**:

```bash
gcloud logging read 'resource.type="cloud_run_revision" AND resource.labels.service_name="steelman-runner"' --project steelman-production --freshness=1h --limit 10 --format='value(timestamp,textPayload)'
```

Fix what it names, and run the release again. A release that passes sends everyone to the newest version, with AI on.

**If it stops at its last step,** "Send everyone to the new version, and give the daily and operator jobs their image", look at which command failed. That step moves everyone first and then updates the two jobs. If a job's update failed, the new version already serves with AI working, and only that job has the old image. Leave the traffic alone, and run the release again. If the first command failed, nobody was moved, so send everyone to the version from step 6 as above.

A check that was started and never ran is refunded by the daily job at 3:30 in the morning Eastern once AI is hidden or rolled back. The 30 minutes in step 8 hold only while AI is on, when the page itself asks about the person's jobs.

## Check production afterwards

1. Run the smoke test from `app/`. It should say "Smoke test passed at https://steelman-argument.com."

   ```bash
   npx tsx server/src/smoke-cli.ts https://steelman-argument.com
   ```

2. Ask what AI the service starts. The answer should hold `"ai":{"checks":true,"drafts":true}` and a PostHog key that starts with `phc_`.

   ```bash
   curl -s https://steelman-argument.com/api/config
   ```

3. Check that the runner uses the real gateway. This should print `openrouter`.

   ```bash
   gcloud run services describe steelman-runner --project steelman-production --region us-central1 --format=json | python3 -c 'import json,sys; print([e["value"] for e in json.load(sys.stdin)["spec"]["template"]["spec"]["containers"][0]["env"] if e["name"]=="AI_GATEWAY"][0])'
   ```

4. Check that the runner and the fetcher run Steelman's image. Both should print the same address, which starts with `us-central1-docker.pkg.dev/steelman-production/steelman/app@sha256:`.

   ```bash
   gcloud run services describe steelman-runner --project steelman-production --region us-central1 --format='value(spec.template.spec.containers[0].image)'
   ```
   ```bash
   gcloud run services describe steelman-fetcher --project steelman-production --region us-central1 --format='value(spec.template.spec.containers[0].image)'
   ```

5. Open Your account. It should show the AI switch, which starts on, and your credits, with no Buy credits.
6. Make a private steelman, and turn AI on in its Settings, since it starts off. Settings should show no Test job.
7. **Try a check** (1 credit). Write a wording with one source that is a public web page, and press Check. The result should name Claude Haiku 5.5 and quote the page.
8. **Try both kinds of draft.** Ask for a clearer wording of that argument with Search off (1 credit). Then ask for a new argument with Search on (6 credits), which can take a few minutes. It should post with its sources attached. If it ends without a source it could use, the credits come back, which is also right.
9. **Read what the jobs cost.** Each line should say `done`, with a model and a cost above zero.

   ```bash
   gcloud logging read 'resource.labels.service_name="steelman-runner" AND jsonPayload.message="The runner ran a job."' --project=steelman-production --freshness=1h --limit=10 --format='value(timestamp,jsonPayload.status,jsonPayload.reason,jsonPayload.model,jsonPayload.costUsd)'
   ```

   A check of one page should cost under 1¢, a draft with Search off about 1¢, and a draft with Search on about 4¢ to 7¢. **Turn AI off** (below) if a job costs more than its cap: 9.5¢, 9¢, and 54¢. Then compare the sum with the key's usage on OpenRouter's page.
10. Open https://steelman-argument.com/terms signed out. The sign-in card should link to it.
11. The next day, after 3:30 in the morning Eastern, read the daily job's log. `aiJobsFailed` should be 0, or the number of checks started between the apply and the release.

    ```bash
    gcloud logging read 'resource.type="cloud_run_job" AND resource.labels.job_name="steelman-daily"' --project steelman-production --limit 5 --format='value(textPayload,jsonPayload)'
    ```

Then add a dated entry to `tests/build-1-manual.md` with the plan's count and what you saw. Turn on live payments only after step 7 has passed, and only at their own gate.

## Turn AI off fast

**To stop all spending,** disable the key `steelman-production` on <https://openrouter.ai/settings/keys>. The page still shows AI. Every job then fails and gives its credits back, and you get one email a day about it.

**To hide AI and refuse every new job,** take the queue's settings off the service. It takes about a minute.

```bash
gcloud run services update steelman --project steelman-production --region us-central1 --remove-env-vars AI_QUEUE,AI_RUNNER_URL,AI_TASKS_ACCOUNT
```

Jobs that were already queued still finish. A job that dies is refunded by the daily job, and not after 30 minutes, because with AI hidden nothing else looks for dead jobs. Later releases keep AI hidden, and the next Terraform apply shows it again. After a rollback or a failed release this command changes nothing people see, because the traffic is pinned to one version: send it to the version from step 6 instead.

**Two ways that don't work.** The runner refuses `AI_GATEWAY=fake` in production. Applying `ai_model_on = false` fails at the runner for the same reason, leaves AI showing, and stops every later release. `infra/README.md` ("Real AI in production") says more.

## Roll back

Send everyone back to the version from step 6. It takes seconds, and the old version works with the new database.

```bash
gcloud run services update-traffic steelman --project steelman-production --region us-central1 --to-revisions REVISION=100
```

Then give both jobs the image from step 6:

```bash
gcloud run jobs update steelman-daily --project steelman-production --region us-central1 --image "IMAGE" --quiet
```
```bash
gcloud run jobs update steelman-operator --project steelman-production --region us-central1 --image "IMAGE" --quiet
```

- **AI goes off with it.** The version from step 6 has no queue settings, so it shows no AI and starts no job. Results and drafts that people already have stay.
- **The version that the apply made is different.** It has the same old code with AI's settings, and it would be listed as the one right after step 6's. Going back to that one keeps checks on and hides drafts, because the old code still refuses drafts in production. That is safe too, once the release has deployed the runner.
- **The runner and the fetcher keep the new image,** and that is safe. The runner's code is the same in both versions, and jobs already queued finish and save as usual. **Never send the runner back to an earlier version.** Its earlier ones are Google's sample image, which answers every job and runs none.
- **A job that dies during a rollback** is refunded by the daily job, and not after 30 minutes, because the version from step 6 doesn't look for dead jobs.
- **A rollback doesn't stop spending** on jobs that are already queued or running. Disable the key for that.
- The database stays as it is, because migrations only go forward. While the old version serves, a new account isn't added to the list of addresses that had free credits until it next signs in after the next release.
- The next release sends everyone to the newest version again, with AI on.

## What limits the spending

| Limit | Amount |
|---|---|
| The key's own limit on OpenRouter | $20 in all, as long as it never resets (steps 2 and 4). It is the hard one |
| Everyone together | $5 a day (UTC), counting each queued or running job at its cap: 9.5¢ for a check, 9¢ for a draft with Search off, and 54¢ with Search on. The next start is refused, and you get an email. One UTC day can reach about $10, because jobs started before midnight stop counting toward the new day when they end |
| One person's starts | 20 jobs an hour, 5 of them drafts |
| One person's jobs at once | 3 queued or running, on every steelman together. Three drafts with Search on hold $1.62 of the day's $5 while they run |
| One person's unpaid jobs | 50¢ a day of jobs that failed or were stopped, and then no more starts that day. It starts again every day, so about ten accounts could use up the $5 for everyone, every day, and keep their credits |
| Free credits | 25 for each email address, once ever. Nobody can buy more while payments are off |

At the measured costs, one person's 25 credits cost about 32¢ if they all go to checks of 10 sources, and about 20¢ if they go to drafts with Search on. The budget alert of $25 a month covers Google only, and not OpenRouter.

## What the release changes

| What a person notices | Pull requests |
|---|---|
| Check on a wording with a web source, AI drafts of a wording and of an argument, the AI switches, and credits on Your account. | This one, and the parts of 208 to 251 that were hidden |
| Terms at `/terms`, linked from the sign-in card and the first page. | 256 |
| An email address gets the 25 free credits once, even after its account is deleted and made again. The privacy page says so. | 255 |

Pull request 254 only records the last release. People who joined before now already have their 25 credits, which show for the first time. AI is off on every steelman and space until its Owner turns it on, so nothing is sent to a model before that.

### The database

One migration runs, `0041`. It makes one empty table, `start_credit_address`, and changes no other table and no existing row. The old version keeps working, because it never reads the new table.

### What the apply changes

| | Production today | After the apply |
|---|---|---|
| The app | No AI settings | `AI_QUEUE`, `AI_RUNNER_URL`, and `AI_TASKS_ACCOUNT` |
| `steelman-runner` | `AI_GATEWAY=fake`, on Google's sample image | `AI_GATEWAY=openrouter` and the key, still on the sample image until the release |

Everything else AI needs has been in place since December 18: the queue, the fetcher, the accounts, the deploy account's right to act as both services, and ten alerts by email.

## What stays off

| What | What keeps it off |
|---|---|
| Live payments | `payments_on = false`, so there is no Buy button and no webhook. Turn it on only once a check has finished in production, and at the build plan's gate for live payments (M4d). |
| The test job | The code refuses it where `APP_ENVIRONMENT` is `production`, because it runs a fake model. |
| Connected agents (M4h), communities on Home (M3d-26), and seats (M8) | They aren't built. |

## Still open

**Decision records.** 010 (the runner and the fetcher) is a draft, and this release depends on it ("Decide first"). 008 (payments), 009 (agents), and 011 (seats) are drafts that this release doesn't need.

**The terms.** Two approved sentences read oddly once AI is on in production. "This section applies only where Steelman offers AI, which it doesn't do everywhere yet" will be true nowhere. The section with the 25 free credits says that it applies only where Steelman sells credits, which production doesn't. New wording waits for the builder.

**The Product Page.** `docs/index.html` now says that the AI evidence check and AI drafts run in the app. GitHub Pages publishes it when the pull request merges, so the page is ahead of production until you release. It also still says that the terms are unwritten, which stopped being true with pull request 256.

**Security.** Before access widens beyond the class, the reviews ask for a load balancer with Cloud Armor, full holds on new members, a privacy review by someone qualified or your written waiver, names that can't pose as Steelman (F23), a narrower GitHub token for agents and a stricter protected-files check (F27), and no administrator bypass on releases (F28).

**Other gaps:**

- Three copies of the app and two of the runner hold at most 19 database connections, of about 22 that the smallest database leaves usable. During a release the old and new versions both hold some, so a busy moment could still run out.
- There is no switch that keeps AI off in production across Terraform applies ("Turn AI off fast").
- The daily job's log after December 18's release wasn't recorded.
- Restoring a database backup would bring back steelmen that were deleted forever after it was made, and a restore has never been tested (M1-14d).

## What couldn't be confirmed

- What Terraform holds for production. The plan's count assumes that nothing was applied or changed by hand since December 18.
- That Cloud Tasks reaches the runner and the runner reaches the fetcher in production. Staging's do, with the same Terraform, and steps 7 and 8 of the checks prove it.
