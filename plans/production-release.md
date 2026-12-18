# The next production release

**Status:** prepared on December 17, 2026, updated the same evening for pull requests 243 to 251, and on December 18 for 253. Nothing here has been run.

Production has run commit `07d029f` since December 6. This release brings it to what staging serves. Every step is the builder's, and the commands run from the repository's root. They come from [infra/README.md](../infra/README.md), [AGENTS.md](../AGENTS.md) §4, and `release.yml`, with production's names in place of staging's. A command marked **(new)** isn't in those files.

## Decide first

1. **AI's controls are hidden in production (decided).** Since pull request 251, the page shows AI and credits only where the service can start an AI job. Production has no queue, so it shows none, and `/api/config` there has no `ai`. Credits are still given, hidden.
2. **Does this release widen access beyond the class?** It adds a public first page, link previews, and invitations to any email address. The reviews ask for more work before access widens ("Still open" below).

## The steps

Don't start between 3:15 and 4:00 in the morning Eastern, when the daily job runs (08:30 UTC), or on Sunday between 4:45 and 5:30, when the weekly export runs (10:00 UTC). The migrations could wait behind either one, and the site would wait behind them.

**1. Bring your checkout up to date.** On December 16 a staging plan was made from a checkout 61 commits behind, and it missed the new settings.

```bash
git checkout main && git pull
```

You should see "Already up to date." or a fast-forward. If Git refuses because of a file you changed, stop and sort that file out first.

**2. Check that staging has everything (new).**

```bash
gh run list --workflow deploy-staging.yml --limit 1
```

You should see `completed success` beside the last merge. The release copies whatever image staging serves at that moment.

**3. Check that PostHog's key is in your production settings file (new).** Terraform sets the key from this file. The README's template leaves it empty, and an apply with an empty key would turn analytics off.

```bash
grep -c '^posthog_key *= *"phc_' infra/production/terraform.tfvars
```

You should see `1`. If you see `0`, put the public key from `docs/analytics.js` in `posthog_key` before you go on.

**4. Make the Terraform plan and read it.** If Google asks you to sign in, run `gcloud auth application-default login` first.

```bash
terraform -chdir=infra/production init
```
```bash
terraform -chdir=infra/production plan -out=plan.tfplan
```

You should see about `Plan: 34 to add, 3 to change, 0 to destroy.` The count is read from the code, not from a run. It is 35 if the 30-day log setting of November 29 was never applied.

- The 3 changes are the app's service (it gains `APP_ENVIRONMENT`, and its version name goes to `null`), the `steelman-daily` job, and the `steelman-operator` job.
- **Stop** if the plan destroys or replaces anything, removes `POSTHOG_KEY`, or adds `AI_QUEUE`, `STRIPE_SECRET_KEY`, or `OPENROUTER_API_KEY` to anything.

**5. Apply it.** The old version keeps running, with one more setting that it ignores.

```bash
terraform -chdir=infra/production apply plan.tfplan
```

You should see `Apply complete!`. If it stops with "Permission denied on secret", plan and apply again. If it stops with a 409 on the service, the site still serves: follow "The version-name line a plan shows after a deploy" in the README.

Then check that analytics are still on **(new)**.

```bash
curl -s https://steelman-argument.com/api/config
```

You should see the PostHog key, which starts with `phc_`.

**6. Write down the version to go back to.**

```bash
gcloud run revisions list --service steelman --project steelman-production --region us-central1
```

Note the name of the one marked `yes` under ACTIVE. Then get its image, and note that too:

```bash
gcloud run revisions describe REVISION --project steelman-production --region us-central1 --format 'value(spec.containers[0].image)'
```

**7. Release.** Start the run, then approve it on the repository's Actions page.

```bash
gh workflow run release.yml --repo building-with-ai-f26/kfl8095-steelman
```

You should see every step turn green. The last release took about 8 minutes. If the migrations or the smoke test fail, the old version keeps serving and there is nothing to roll back.

## Check production afterwards

1. Run the smoke test from `app/`. It should say "Smoke test passed at https://steelman-argument.com."

   ```bash
   npx tsx server/src/smoke-cli.ts https://steelman-argument.com
   ```

2. Read the service's settings.

   ```bash
   gcloud run services describe steelman --project steelman-production --region us-central1 --format 'value(spec.template.spec.containers[0].env)'
   ```

   `APP_ENVIRONMENT` should be `production`, and `POSTHOG_KEY` and `APP_ORIGIN=https://steelman-argument.com` should be there. No name should start with `AI_` or `STRIPE_`.

3. Open https://steelman-argument.com signed out, on a computer and a phone. The first page should show, its questions should roll, and Sign in should lead to `/sign-in`.
4. Sign in with Google, and once with a code by email. Open a steelman, vote, and press the thumbs-up on one side.
5. Sign up with an address that production has never seen. Home should show the hot dog steelman. Delete it, press Undo, delete it again, and restore it from Recently deleted.
6. On a steelman of your own, add a sentence to Context in Settings. A chevron under the question should open it, and it should be closed again after a reload. Remove it afterwards.
7. Open Your account. Email notifications should show two switches, and nothing should say AI or credits.

   ```bash
   curl -s https://steelman-argument.com/api/config
   ```

   It should show the PostHog key and no `ai`.
8. Invite an email address of your own from Share. The email should arrive, and its link should let you in. No invitation has been opened from a real inbox yet.
9. Send yourself the weekly report, which proves the jobs' email settings. It should arrive in your inbox.

   ```bash
   gcloud run jobs execute steelman-operator --project steelman-production --region us-central1 --args=margin-report,--email --wait
   ```

10. The next day, after 3:30 in the morning Eastern, read the daily job's log **(new)**.

   ```bash
   gcloud logging read 'resource.type="cloud_run_job" AND resource.labels.job_name="steelman-daily"' --project steelman-production --limit 5 --format='value(textPayload,jsonPayload)'
   ```

   One line should say `daily email` with counts, and none should say that the daily email is skipped. If someone replied to your comment the day before, the email should arrive with Gmail's Unsubscribe button, and that button should turn both settings off.

Then add a dated entry to `tests/build-1-manual.md` with the plan's count and what you saw.

## Roll back

Send everyone back to the version from step 6. It takes seconds, and the old version works with the new database.

```bash
gcloud run services update-traffic steelman --project steelman-production --region us-central1 --to-revisions REVISION=100
```

That doesn't change the daily job, which would keep sending emails whose unsubscribe page the old version doesn't have. Give both jobs the image from step 6 too:

```bash
gcloud run jobs update steelman-daily --project steelman-production --region us-central1 --image "IMAGE" --quiet
```
```bash
gcloud run jobs update steelman-operator --project steelman-production --region us-central1 --image "IMAGE" --quiet
```

- The database stays as it is, because migrations only go forward. Nothing needs to be undone in Terraform.
- The old version doesn't know the new tables. An account deleted while it serves would leave its case votes, invitations, and comment reports behind, and would hand a steelman its Owner had deleted to someone else, so keep a rollback short.
- The next release sends everyone to the newest version again.

## What the release changes

| What a person notices | Pull requests |
|---|---|
| A first page at the address, with an example, rolling questions, and link previews. The sign-in card moves to `/sign-in`. | 234, 240 |
| Invitations by email, two email settings, and a daily email of replies and steelmen closing soon. Both settings start on. | 230 |
| Two votes on a side's whole case: a thumbs-up and a hexagon. | 216 |
| A calmer board: rows open smoothly, the plus stands alone, History and Settings are icons, menus are shorter, and statistics are drawn. | 239, 242, 219 |
| Matching pills and a split question line on a phone, and steadier updates while you write. | 205, 231 |
| A new account starts with its own example steelman, "Does a hot dog count as a sandwich?". An older account that is on no steelman gets one at its next sign-in. | 249 |
| An Owner can delete a steelman, restore it for 30 days, or delete it forever. | 250 |
| Continue with Google works once, and a Google sign-in that doesn't finish says to try again. | 251 |
| The first page moves down by itself after five idle seconds. | 248 |
| The hexagon's hint says what it means. | 245 |
| Longer privacy pages. AI and credits stay hidden until AI is on. | 226, 251 |
| An Owner can add context under the question, which opens with a chevron. | 253 |
| Someone can report a comment, and only the thread's author, the author of what it's on, or an Editor or Owner can resolve it. | 253 |
| A hidden wording shows only its note until a moderator presses it, Settings lies over the board instead of squeezing it, and several small fixes for phones and closed steelmen. | 253 |

Nobody can use these in production yet: evidence checks, AI drafts, buying credits, and prices that follow costs (208 to 211, 223 to 225, 229, 233, 235, 237, 238, 243, 246, 247, and the AI parts of 248). The rest change plans, checks, the Product Page, the prototype, or staging (199 to 203, 207, 212, 214, 215, 217, 218, 220, 221, 227, 236, 244).

### The database

Eighteen migrations run, `0022` to `0040`. There is no `0028`, on purpose.

- **One writes to existing accounts.** `0036` gives every account with an email 25 credits, once. They can't be spent while AI is off, and they count against the $5 a day once it is on.
- **They only add.** They make 13 tables, and add columns, indexes, and triggers to `board`, `space`, `account`, `option`, `version_revision`, and the new tables. `0039` adds the question's context to `board`, and `0040` makes `comment_report`. None drops or rewrites anything.
- **The old version keeps working.** It never reads the new columns or tables. The new triggers on `version_revision` act only on a wording that names an AI job, which the old version never writes.
- **The lock is short.** All eighteen run in one transaction, which blocks reads of steelmen until it ends. On a laptop with 50,000 invented wordings the first thirteen took a tenth of a second, and the last five weren't timed. Production's small machine will be slower, and its time wasn't measured.
- **If one fails, none is kept.**

### What the apply adds

| | Production today | After the apply |
|---|---|---|
| The app | No `APP_ENVIRONMENT` | `APP_ENVIRONMENT=production` |
| `steelman-daily` (every day, 08:30 UTC) | Cleans up only | Also gets `APP_ORIGIN`, `BETTER_AUTH_SECRET`, `RESEND_API_KEY`, `EMAIL_FROM`, and `MARGIN_REPORT_TO`, for the daily email and Monday's report |
| `steelman-operator` | The database only | Also gets `RESEND_API_KEY`, `EMAIL_FROM`, and `MARGIN_REPORT_TO` |
| Secrets | Six | Three more, `stripe-secret-key`, `stripe-webhook-secret`, and `openrouter-api-key`, each holding the placeholder |
| AI's parts | None | A queue, a runner, and a fetcher. They are private, they sit idle on Google's sample image, and they cost nothing while idle |
| Alerts by email | Uptime and budget | Ten more, about AI jobs, OpenRouter's key, and payments |

The code reads no other setting that production lacks. `AI_QUEUE`, `AI_RUNNER_URL`, `AI_TASKS_ACCOUNT`, `AI_GATEWAY`, `AI_FETCHER_URL`, `OPENROUTER_API_KEY`, and Stripe's two belong to AI and payments, which stay off. No new schedule, webhook, or email domain is needed: the emails leave from `steelman-argument.com`, as sign-in codes do. Without the apply the release still works, but the daily email and Monday's report are never sent.

## What stays off

| What | What keeps it off |
|---|---|
| Real AI | `ai_model_on = false` in `infra/production/main.tf`, so the app gets no queue and every AI start answers 404. The release doesn't deploy the runner or the fetcher, and the runner refuses the fake model in production. |
| AI drafts | The code also refuses every draft where `APP_ENVIRONMENT` is `production`, so drafts need a code change as well as `ai_model_on`. |
| Live payments | `payments_on = false`, so there is no Buy button and no webhook. Terraform refuses `payments_on` there without `ai_model_on`, and the app refuses to start on a placeholder or a test key. |
| Connected agents (M4h), communities on Home (M3d-26), and seats (M8) | They aren't built. |

## Still open

**Decision records.** 007 is accepted. 008 (payments), 009 (agents), 010 (the runner and the fetcher), and 011 (seats) are drafts, and this release needs none of them. The apply does create 010's idle parts in production before you have decided it.

**Security.** The review of public spaces has nothing open that blocks this release if access stays with the class. Before it widens, the two reviews ask for a load balancer with Cloud Armor, full holds on new members, a privacy review by someone qualified or your written waiver, names that can't pose as Steelman (F23), a narrower GitHub token for agents and a stricter protected-files check (F27), and no administrator bypass on releases (F28). The names, the check, the load balancer, and the bypass are as they were, and the rest wasn't checked. No review covers the new invitations and daily email beyond their second readers.

**Staging checks that the test log doesn't have:**

- Five of the nine UI notes (239): the "?" for sources, New steelman without its Yes or No hint, the shorter option menu, the statistics tiles, and Strongest case.
- Smooth rows (242), and the steadier updates while you write (231).
- An invitation opened from a real inbox, and the daily email, which staging never sends.
- The hot dog steelman as a new account gets it (249), and deleting a steelman by a person (250).
- The first page on a real phone, where it also moves down by itself, and a link preview pasted into a message.
- A real AI draft whose sources are attached as evidence (248), a lost payment, and a bank's inquiry. These matter only before AI and payments are on.

**Before payments or real AI in production:**

- Several accounts could use up the $5 a day with free credits, and an account that is deleted and made again gets 25 more. A smaller daily limit for free credits would fix both.

**Other gaps:**

- A press on History did nothing once in a test on December 17, and its cause isn't known (the test log).
- Restoring a database backup would bring back steelmen that were deleted forever after it was made.
- A restore from a backup has never been tested (M1-14d).
- The sign-in page says people agree to Steelman's Terms, and no terms exist (M-11).
- `infra/README.md` and `SECURITY.md` still say that production is at `app.steelman-argument.com`. It moved, and the old address forwards.

## What couldn't be confirmed

- What Terraform holds for production, whether the November 29 log setting was applied, and whether `terraform.tfvars` has the PostHog key. The live site does send the key today.
- Whether production's Google sign-in is still in Testing, where only listed people can use it (build plan, M1). Look at the OAuth consent screen in `steelman-production` before you invite people to the new first page.
- How many people will get the first daily email. It looks back 25 hours, and it goes only to people with a new reply or a steelman that is about to close.
