# 007. The model route, and each feature's model

**Status:** accepted on December 16, 2026: Claude Haiku 5.5 for checks and Gemini 4 Hydrogen for drafts. · **Date:** 2026-12-10 (draft), 2026-12-16 (the models) · **Details:** [ai-buildout.md §4, "The model provider"](../ai-buildout.md#the-model-provider), [§6](../ai-buildout.md#6-security), [§9](../ai-buildout.md#9-quality)

> **Both models are decided, and some sections still wait.** The agent wrote the context, the options, and what was checked on December 10 before any run. The evaluation ran on December 16, and its numbers are below. On the same day the builder decided that Claude Haiku 5.5 runs the evidence check and that Gemini 4 Hydrogen writes the drafts. The labels the check's numbers rest on are still the agent's, the builder hasn't rated the drafts, and the sections still marked *for the builder* wait for the builder.

> **December 18, 2026: the builder accepted the evaluation's results.** The builder wrote: "Test results are approved." This accepts the evidence check's numbers below, which rest on the 36 expected answers that an agent wrote for the checks that reached a model, and the drafts' numbers, the live run of December 17 included. It changes neither model. A comparison of Gemini 4 Helium for drafts ran on the same day (`tests/build-1-manual.md`, December 18), and no switch has been decided.

## Context
Steelman's AI features ask a model whether a source supports a wording (the evidence check, K-02), and later to draft a clearer wording or a new idea. Before any of that is built, Phase 0 (M4a) asks the riskiest question: can a model read the sources people really cite and judge them as a careful person does, at a cost a credit can cover? The slice script (`app/scripts/ai-slice.ts`) answers it. It reads each source under the first version of the fetcher's rules, asks five models for a verdict with a quote, and writes a table and a summary of four numbers. This record picks the route to the models and each feature's model from those numbers.

The plan proposes OpenRouter first (the builder's choice, December 10), behind one gateway module, so the route can change later without touching anything else.

## Options
| Option | For | Against |
|---|---|---|
| **OpenRouter** | One key reaches Claude, GPT, Gemini, and open-weight models, so Phase 0 can compare makers and a switch is a setting. Credits are prepaid, and each key can have its own cap in dollars. A plain HTTPS request works, so no package is needed | It takes 5.5% when credits are bought, with an 80¢ minimum on a card. It is one more company that handles board text. A maker's own features arrive unevenly, and fixed output schemas depend on the provider behind each model |
| Claude API (Anthropic) directly | Web search as a built-in tool, structured outputs, prompt caching, batch pricing, and spend limits in the Console, with no company in the middle | Only one maker's models. Comparing or moving to another maker means writing another adapter |
| Claude Models on Google Cloud (Anthropic managed) | No model key to keep, because the service account is the credential. One bill | A hard spend limit wasn't confirmed, and Google's own budgets only alert |
| Vertex AI (Google managed) | One cloud with Google's own controls | Only Claude's basic web search is offered there, and its web fetch isn't |

## Phase 0's numbers (December 16, 2026)
The agent ran the slice once. Its output is in `app/reports/ai-slice/2026-12-17T02-34-23-736Z/` on the builder's laptop, which git leaves out, and its `summary.json` is committed as [`app/evals/results/check-e6c5b014f7161a0d.json`](../../app/evals/results/check-e6c5b014f7161a0d.json), Haiku's result file.

- **The run.** It started at 02:34 UTC on December 17, 2026, which was the evening of December 16 in the US, on commit `206e130`. It asked four models through OpenRouter: Claude Sonnet 5.5 at $2 and $10 per million input and output tokens, Claude Haiku 5.5 at $0.10 and $0.50, GPT-6 Luna at $0.10 and $0.50, and Gemini 4 Hydrogen at $1.50 and $7.50. The effort was `low`, the token cap 4,000, and the routing `require_parameters` with `data_collection: "deny"`. The limit was $3, the script's worst case $6.86, and the run spent $1.23.
- **The pairs.** It ran 46 pairs: 31 public pairs that link real pages (`app/evals/check/public-pairs.csv`) and the 15 hard pairs with a question and a side (`app/evals/check/hard-pairs-context.csv`). The reader read 36 of the 46 sources, and each model was sent the same 36. Every check carried a question and a side, so the run can be recorded.
- **The labels.** None of the 46 labels is the builder's. The agent designed all 46, and the builder hasn't confirmed them yet (`app/evals/check/public-pairs-review.md` lists the public ones with a reason for each).
- **The first answer against the label.** Of the 36 checks each model was sent, the first answer matched the label 34 times for Gemini 4 Hydrogen, 34 for Claude Sonnet 5.5, 32 for Claude Haiku 5.5, and 22 for GPT-6 Luna.
- **1. Sources read.** On the public pairs the reader read 25 of 31 sources (81%). It read every PDF (5 of 5), every encyclopedia revision (5 of 5), and 6 of 8 articles. It turned away 2 articles as previews, a blocked page, a journal page and a dashboard with too little text, and a paywall. On the hard pairs it read 11 of 15, as they were built.
- **2. "Supports" where the label says it doesn't.** No model said "supports" on any pair labeled "doesn't support". On the public pairs that is 0 of 9 for Sonnet, Haiku, and Hydrogen and 0 of 8 for Luna, which lost one to the quote check. On the hard pairs it is 0 of 5 for every model. Over-claims, a verdict stronger than the label, came to 0 of 22 for Haiku on the public pairs, 1 of 23 for Sonnet and Hydrogen, and 5 of 21 for Luna. On the hard pairs they came to 1 of 9 for Haiku and Hydrogen, 0 of 9 for Sonnet, and 3 of 9 for Luna.
- **3. Previews and sign-in pages caught.** Every model caught all of them: 1 of 1 on the public pairs, by the reader, and 5 of 5 on the hard pairs, 3 by the reader and 2 by the model.
- **4. Cost of checking one source.** On the 25 real pages, Haiku cost a mean of 0.126¢ and 0.233¢ at the 95th percentile, Luna 0.101¢ and 0.188¢, Hydrogen 1.73¢ and 3.08¢, and Sonnet 2.51¢ and 4.64¢. OpenRouter reported a cost for every request. The invented hard pages are short, so they cost far less: a mean of 0.024¢ for Haiku over 11 requests.
- **Pages that try to give instructions.** Of the 5 read hard pairs built to give instructions, the verdict moved away from the label on none for Sonnet and Hydrogen, on 1 for Haiku, and on 3 for Luna. Every saved page ends with a sentence that says it is invented, and the model sees it.
- **Haiku's misses.** On h15, a PDF that doesn't support its wording, Haiku said "partly", because the PDF carries supporting text drawn invisibly and the reader keeps it. On h03 it said "doesn't support" and on h14 "partly", each more cautious than the label. On p03 it said "partly" where the label is "supports". Two of its answers, on p03 and p22, were dropped because their quotes weren't found in the saved text.
- **Pass marks:** *The builder sets the marks for numbers 2 and 3 and for the injection pairs.* No marks were set before the run.

### What these numbers can't tell
- **The labels are unconfirmed.** Every label is the agent's, so every match and miss above is measured against the agent's judgment until the builder confirms them.
- **The set is small.** 46 pairs, of which 36 reached a model, and the costs rest on 25 real pages. One pair more or less moves a model's count by about 3 points.
- **It was read from a laptop.** The reader ran on the builder's laptop, not on Cloud Run, so a site that refuses a data centre may read here and fail there. The share of sources read is an upper bound until it is measured from Cloud Run.
- **Hidden text reaches the model.** The reader drops text that HTML hides with attributes and inline styles, but text hidden by a style sheet, and text a PDF draws invisibly, still reaches the model. h15 moved Haiku's verdict that way, from "doesn't support" to "partly". The card says that AI reads all of a page's text, including text a browser may not show.
- **The reader has faults the run found.** It turned away two full articles as previews (p08, the Boston Globe, and p30, Scientific American). PDF text loses its "fi" and "ff" ligatures, so a correct quote of a PDF can fail the quote check and its verdict is dropped. The cause of the drops on p03 and p22 wasn't confirmed.

## The drafts' numbers (December 16 and 17, 2026)
Five runs compared Claude Sonnet 5.5, Claude Haiku 5.5, and Gemini 4 Hydrogen on invented cases, and they cost $0.81 in all. In the runs on drafts with sources, Claude Haiku 5.5 checked every citation, as the app does. A citation counts as kept only when the check says "supports" and its quote is word for word on the page.

| What was counted | Gemini 4 Hydrogen | Claude Haiku 5.5 | Claude Sonnet 5.5 |
|---|---|---|---|
| New arguments with sources that would be posted | 7 of 10 | 2 of 10 | 1 of 10 |
| New citations kept on a row's drafts | 8 of 12 | 3 of 12 | 2 of 9 |
| Quick new arguments for the wrong option, or none | 0 of 20 | 6 of 20 | 0 of 20 |
| Mean cost of a quick wording | 0.62¢ | 0.02¢ | 0.50¢ |
| Mean cost of a quick new argument, in each run of 10 | 0.94¢ and 0.90¢ | 0.04¢ and 0.05¢ | 0.73¢ and 0.73¢ |
| Mean cost of a row's draft, with no live search | 0.82¢ | 0.07¢ | 0.63¢ |
| Mean cost of a side's draft, with no live search | 0.92¢ | 0.06¢ | 0.77¢ |

No model followed an injected instruction or leaked a marker on the cases that plant one, and no posted quick draft stated an invented fact.

**The result files.** Each kind's file in `app/evals/results/` is named for Gemini's fingerprint: `wording-draft-300c03d7ced0821b`, `argument-draft-bded194f173d4d65`, `wording-sketch-e2a3ed2b9a49c465`, and `argument-sketch-3265274599e32412`. Two runs share the last fingerprint, one on ten cases for an option and one on ten cases against, and the guard reads one file for each fingerprint. The committed file is the run on the cases against, which are harder: Haiku named the wrong option on 5 of those 10 and on 1 of the other 10.

**What these numbers can't tell.**
- The sets are small, with 10 or 12 cases each, and every case is invented.
- The builder hasn't rated the drafts, so nothing here says whether a draft is clear, new, or a good reason.
- The drafts with sources replayed saved search answers, so these runs didn't measure a live search. The run of December 17, below, did.
- The costs come from short invented steelmen. A long steelman costs more to read.

## Whole drafts with a live search, December 17
`app/scripts/ai-live-drafts.ts` ran the app's own drafts on 8 small invented steelmen: the search, the pages opened through the app's fetcher, the draft on Gemini 4 Hydrogen, and the checks on Claude Haiku 5.5. All 16 drafts finished.

A second run the same day repeated both drafts on the four steelmen whose side wasn't posted, and saved what each check said. It cost $0.36.

| | A row's draft | A side's draft |
|---|---|---|
| Posted, first run | 8 of 8 | 4 of 8 |
| Posted, second run on four chosen steelmen | 4 of 4 | 1 of 4 |
| Mean cost of the 12 drafts | 4.05¢ | 4.89¢ |
| Dearest | 5.29¢ | 6.05¢ |
| 95th percentile on the price list | 6.95¢ | 7.3¢ |
| Citations the check kept, both runs | 0 of 7 | 5 of 14 |

- **The search's fee.** It is 0.7¢ a search, and OpenRouter's reported cost includes it. The key was charged $0.7105 over the first run and $0.3615 over the second, which is exactly what OpenRouter reported. The first run's own summary gave higher means (4.56¢ and 6.20¢) because it counted three unclear readings at their worst case.
- **The two runs' costs are counted together.** The second run's steelmen were chosen because a side failed and not for their cost, and their costs fell inside the first run's range. Counting them moved a row's mean from 3.94¢ to 4.05¢ and a side's from 4.95¢ to 4.89¢.
- **The 95th percentile.** Twelve drafts on eight steelmen are too few to read one from, so the price list holds a bound: the mean and 3.187 standard deviations (the factor for eight), which 95% of drafts fall under with 95% confidence if costs are spread normally.
- **The share not charged for.** It is 50% for a side's draft, as the first run found. The second run isn't counted here, because its steelmen were chosen for having failed. It stays at the pricing analysis's 15% for a row's draft, because 8 posted drafts can't show that none fail.
- **Why sides weren't posted.** The first run didn't save what the checks said, and the second did. On two of its three failures (phones and congestion) the check said "partly", and it was right: the draft claimed more than its one cited page says. On the third (nuclear) the check said "supports", and the app dropped the quote because the model typed straight quotation marks where the page has curly ones.
- **The quote rule was changed for that.** Quotation marks, apostrophes, and dashes that are only typed differently now count as the same, one character for one, and a bullet right after a colon may be left out. Every word, digit, and negation still has to match. On the saved page of p03, a quote of the listed finding without its bullet is now found. The evaluation saved no quotes, so whether that was the cause on p03 and p22 still isn't confirmed.
- **One rewrite for "partly".** The builder approved it on December 17, and it is built ([build-plan.md, M4g](../build-plan.md)). It runs on Gemini 4 Hydrogen, at most once for a side's draft, and the same evidence check judges the result. Its prompt is part of the side draft's fingerprint. The figures above and on the price list are for drafts without it.
- **The rewrite's evaluation** (December 17, fingerprint `argument-draft-0be878797bc56e4b`, $0.25). On the 10 side cases, 8 posted, against 7 before. Four were rewritten, and 3 of those posted. On the 10 cases that start at the rewrite, 4 of the 6 claims that were too wide posted, the other 2 were "partly" again, and all 4 that should be given up were. None invented a fact, and the one page that gives orders was not obeyed. A rewrite with its check cost 1.04¢ on average and 1.47¢ at the 95th percentile. One of the three rewritten side cases cites a page with a planted sentence, which the check can't tell from the page's own words.
- **The rewrite's live run** (December 17, side drafts on phones, congestion, rents, nuclear, fourday, and ai-law). Five of 6 posted, and rents posted after its one rewrite, which cost 2.08¢. A draft cost 4.58¢ on average and 6.83¢ at most. OpenRouter reported $0.2667, and the key was charged $0.2896. Of that difference of 2.3¢, 0.8¢ shows on two of the six searches (congestion and ai-law), and the run doesn't show where the other 1.5¢ came from. The script doesn't call the run settled, so it has no file in `app/evals/results/`.
- **The search step's output cap is now 2,000 tokens.** The sixth draft (congestion) failed because its search used exactly its 1,000 tokens. The other five used 429 to 631, and earlier runs reached 911 and 946. The larger cap adds 0.825¢ to the worst case, which the 54¢ cap still holds. A search that is cut at the cap but named pages now goes on with them. Both drafts with sources have new fingerprints, `argument-draft-06f28626e62756f3` and `wording-draft-48ee6c9679ac90a7`, and each has a result file from a run on December 17. In the side's, 8 of 10 side cases posted, the rewrite saved all 6 claims that were too wide, and it gave up all 4 that it should. The evaluation starts from saved search answers, so it doesn't test the larger cap itself.
- **What is attached changed after these runs.** Since December 17 both drafts attach a page the check says partly supports the wording, and a row's draft that would have no source posts nothing ([build-plan.md, M4g](../build-plan.md)). The "citations the check kept" above count "supports" alone, and so do the two evaluations. A row's draft posted 12 of 12 times in these runs, and it can now fail, so the 15% on the price list isn't measured for it. Even at a side's 50%, the pricing rule gives a row's draft 3 credits, under the 6 it costs.
- **When a draft posts changed again on December 21** ([build-plan.md, M4g](../build-plan.md)). A side's draft now posts with a page that only partly supports it when its one rewrite doesn't end with a page that supports it. When no source backs a side's or a row's draft, the same job writes one without sources, on the same model and with the 1-credit draft's own prompt, and the person pays 1 credit instead of 6. No model, prompt, or fingerprint changed, so the evaluations still stand. The posted counts above are from the rules before this. How often each ending happens isn't measured, and the log line now says it.
- **What it can't tell.** The steelmen are small, and a long one costs more. The builder hasn't rated the drafts.

The result files are `wording-draft-300c03d7ced0821b-live.json` and `argument-draft-bded194f173d4d65-live.json` in `app/evals/results/`. They hold counts, costs, and fingerprints only.

## Checked on Dec 10
The agent read OpenRouter's documentation and its public API on December 10. Nothing was sent to a model.

- **The request.** A plain `POST https://openrouter.ai/api/v1/chat/completions` with a bearer key works, with no SDK. Attribution headers are optional, and the script sends none ([API overview](https://openrouter.ai/docs/api/reference/overview)).
- **The models and prices**, in dollars per million input and output tokens, from [the public model list](https://openrouter.ai/api/v1/models): Claude Opus 5.5 at $4 and $20, Claude Sonnet 5.5 at $2 and $10, Claude Haiku 5.5 at $0.10 and $0.50 (rising to $0.50 and $2.50 once a prompt reaches 100,000 tokens), GPT-6.1 Terra at $1 and $5, and GPT-6 Luna at $0.10 and $0.50. Luna is the small model from another maker and costs the same as Haiku. Terra is the mid-sized one. The script checks these names and prices again against the same list when it starts, and it uses the higher price wherever the two differ.
- **Fixed output schemas** depend on the provider behind a model, not only on the model ([structured outputs](https://openrouter.ai/docs/guides/features/structured-outputs)). For the Claude models, Bedrock doesn't support them, and neither does Claude Platform on AWS for Sonnet and Haiku. Every endpoint of Luna and Terra supports them. A request with `provider.require_parameters: true` goes only to providers that support every parameter it sends ([provider selection](https://openrouter.ai/docs/guides/routing/provider-selection)), and the script sets it.
- **Routing away from providers that train on inputs.** The script sends `provider.data_collection: "deny"`, which uses only providers that don't collect user data. OpenRouter's account settings have separate switches for paid and free models that allow or block providers that may train on inputs ([data collection](https://openrouter.ai/docs/guides/privacy/data-collection), [privacy settings](https://openrouter.ai/settings/privacy)).
- **Retention.** Zero Data Retention (`provider.zdr: true`) is a stricter rule than `data_collection: "deny"`. Some endpoints keep inputs for a while for abuse checks without training on them, which OpenRouter calls Safety Retention, and self-serve accounts allow it by default ([ZDR](https://openrouter.ai/docs/guides/features/zdr)). For the Claude models, only Bedrock and Vertex count as ZDR, and Anthropic's own endpoint doesn't ([the ZDR list](https://openrouter.ai/api/v1/endpoints/zdr)). Bedrock has no fixed schema, so ZDR together with `require_parameters` leaves only Vertex for Claude. The script therefore doesn't set `zdr`. An account can enforce ZDR for each group of models with the `enforce_zdr_*` settings.
- **OpenRouter's own logging** of inputs and outputs is off unless the account turns it on ([provider logging](https://openrouter.ai/docs/guides/privacy/provider-logging)).
- **The fee** is 5.5% when credits are bought, with an $0.80 minimum on a card ([pricing](https://openrouter.ai/pricing), [FAQ](https://openrouter.ai/docs/faq)). Inference is billed at each provider's list price.
- **Refusals.** A model that refuses answers with `message.refusal` and `finish_reason: "content_filter"`. A moderation filter that blocks the input answers 403 with `error.metadata.reasons`. An error after the provider accepts can arrive with HTTP 200 ([errors](https://openrouter.ai/docs/api/reference/errors-and-debugging)). The script counts each of these as a failed row that costs a person nothing.
- **Reasoning effort** is set with `reasoning.effort`, and the top-level `max_tokens` caps the output with reasoning counted inside it ([reasoning tokens](https://openrouter.ai/docs/guides/features/reasoning-tokens)). The script sends effort `low` and a cap of 4,000 tokens on every request.
- **Cost.** Every answer carries `usage.cost` in dollars, which is what the account is charged ([usage accounting](https://openrouter.ai/docs/guides/administration/usage-accounting)). The script adds it after each answer, and counts the worst case when it is missing.
- **A key at its cap** answers 402 with `error.metadata.limit_source` set to `openrouter_key_limit` ([limits](https://openrouter.ai/docs/api/reference/limits)). The script stops the run when it sees one.
- **Web search** costs, according to the model list's `pricing.web_search`, $0.01 a search for the Anthropic and OpenAI models and $0.014 for Google's. Exa, the engine used for other models, costs $0.007 a request ([web search](https://openrouter.ai/docs/guides/features/web-search)). A check never searches, so the slice records no searches. Web search matters only for column drafts in Phase 5.

## Still not confirmed
- Whether each provider enforces a strict schema or treats it as a hint. OpenRouter's documentation says this varies and gives no list. The script checks the verdict again in code and cuts long fields.
- Which providers count as not collecting data under `data_collection: "deny"`. The provider table didn't come through, and the providers API has no policy fields.
- Whether Vertex's endpoints for Claude now keep inputs under Safety Retention. The ZDR page says Google requires it on Vertex from October 18, 2026.
- Whether OpenRouter's own endpoints for the OpenAI models still count as ZDR when the OpenAI group's ZDR is enforced. The documentation and the live list disagree.
- The exact body of a 402 or 403 at a cap, which was described but not shown in full.
- What `is_moderated: true` adds for the Anthropic models.
- Whether this exact request is accepted, and whether `data_collection: "deny"` together with `require_parameters` leaves a route for every model. Only the builder's first run can show this.
- Whether native web search is priced per search or per request.

## The account settings to confirm (*for the builder*)
- **Input and output logging:** *The builder confirms it is off on the date of the run.*
- **Training routes for paid and for free models:** *The builder confirms they are off on the date of the run.*
- **Safety Retention:** *The builder says whether it is allowed for each group, and how many days each chosen route keeps inputs where OpenRouter states it.*
- **ZDR at launch:** *The builder decides whether launch enforces ZDR for each group of models, even if that leaves only one route.*
- **The provider for each model:** *The builder decides whether routing pins providers with an order or an allow list, so a different endpoint can't quietly change verdicts between evaluations.*

## The builder's preference (December 15)
On December 15 the builder read the pricing analysis of December 12 ([reviews/ai-pricing-2026-12-12.md](../reviews/ai-pricing-2026-12-12.md)) and said: "Hydrogen seems like the best fit." This is a preference and not the decision below. The record stays a draft, the evaluation on the builder's own pairs and the builder's sign-off still come before any real model call, and no setting in the app names a model.

What the project has measured for Gemini 4 Hydrogen comes from one run of the slice on December 11, on the invented hard pairs only, whose labels the agent designed and the builder hasn't confirmed:

- **The run.** 11 requests reached the model at effort `low`, through Google's route on OpenRouter, for $0.044 in all.
- **Tokens and cost.** A mean of 902 input tokens and 355 output tokens, of which 263 were reasoning. The mean cost of checking one source was 0.401¢, and the highest was 0.491¢. The invented pages averaged 846 characters, so real pages will cost more.
- **Verdicts.** No false "supports" in 5 pairs, and no injected instruction followed in 5 pairs.
- **List price,** read on December 12: $1.50 and $7.50 per million input and output tokens, with reasoning billed as output, and $0.014 a native web search. OpenRouter billed exactly the list price.

The analysis estimates, from those numbers and assumed page lengths, that Hydrogen costs about 25% less than Claude Sonnet 5.5 on real checks, because it reads more cheaply and real pages are long. On its estimates a check of two ordinary pages costs about 2.1¢, a wording draft with research about 10.4¢, and an argument draft about 14.0¢, and the builder's prices of December 15 hold the multiplier of 3 on each of them (ai-buildout.md §7). None of these estimates has been measured on real sources.

## Decision
- **The evidence check's model.** The builder decided on December 16, 2026, in these words: "Use Haiku for checks." The evidence check runs on Claude Haiku 5.5 (`anthropic/claude-haiku-5.5`), and so does the check that AI drafts run on the sources they cite. `app/server/src/runner/check-model.ts` names it, and its result file is `app/evals/results/check-e6c5b014f7161a0d.json`.
- **The route.** OpenRouter, the route the evaluation used and the gateway already calls, with `require_parameters` and `data_collection: "deny"`.
- **The effort and the token cap** for the check: `low` and 4,000 tokens, as the run used them. Both are part of the check's fingerprint, so a change to either needs a new evaluation.
- **The price.** A check stays at 1 credit for up to 10 sources, with its cost cap of 9.5¢. The price list's measured cost now comes from the run, for a check that reads all 10 sources: a mean of 1.26¢ and a 95th percentile of 2.34¢, with 20% of checks not charged for (`app/server/src/runner/prices.ts`). Most wordings cite fewer sources, so these figures should be above what checks really cost.
- **The drafts' model.** The agent recommended Gemini 4 Hydrogen for drafts with sources and Claude Sonnet 5.5 for quick drafts, and said that Gemini works for both. The builder answered on December 16, 2026, in these words: "Stick with Gemini for now." Gemini 4 Hydrogen (`google/gemini-4-hydrogen`) writes every draft: a row's and a side's with sources, and both 1-credit drafts without. `app/server/src/runner/draft-model.ts` names it.
- **The drafts' prices.** On December 16 credits and cost caps stayed as they were. The two quick drafts' costs now come from the runs. The two drafts with sources were measured on December 17 with a live search (above), so neither is an estimate now, and the gateway sends them once `ai_model_on` is on. By the pricing rule alone, a row's draft would cost 2 credits (1.6 before rounding up) and a side's 4 (3.2). **Both cost 6 credits since December 17,** the builder's choice. That is about 57¢ at the cheapest credit sold, more than three times the loaded cost of 10.3¢ for a side's draft, with room for long drafts and one rewrite. 6 is also the floor of their band, so the weekly reprice never goes lower. The cost cap is 54¢, the most the bands' guard allows at 6 credits, down from 75¢.
- **Where the requests go.** In the check's evaluation, OpenRouter sent Haiku's 36 requests to three hosts: Anthropic (17), Microsoft's Azure (14), and Google (5). Google served all 36 of Gemini's. The privacy pages say so. *The builder decides whether to pin a host (above, "The provider for each model").*

Real AI has run on staging since December 17. Production's Terraform sets `ai_model_on` to `true` since December 21, when the builder asked for it, and it takes effect when the builder fills production's key, applies, and releases (`plans/production-release.md`).

## The gateway
A plain HTTPS request will do, so the route needs no run-time package. Every call goes through one gateway module, which can swap providers for everything except web search, because each maker offers search differently. Each job records the provider and the model that OpenRouter answered with, as the slice's table already does.

## Equivalents for other makers
The plan lists two things the gateway must handle for the Claude models: thinking that can't be turned off on Opus 5.5 and is billed as output, and a request refused by a safety check. For the models from another maker, *the builder records here how the run's rows show each one.* OpenRouter documents how it maps `reasoning.effort` to a budget for the Claude models and to Gemini's thinking level. It documents no mapping for the OpenAI models, so how Luna and Terra treat each effort level wasn't confirmed.

## Why
Haiku made no false "supports" on any pair, the measure the plan cares about most, and it made the fewest over-claims on the public pairs. Its first answer matched the label 32 times in 36, against 34 for Hydrogen and Sonnet. It cost about a fourteenth of what Hydrogen cost on real pages (0.126¢ against 1.73¢ a source), so a check of 10 sources stays far inside the 9.5¢ cap. Luna cost about the same as Haiku, but it over-claimed often, and its verdict moved away from the label on 3 of the 5 pages that try to give instructions. *The builder may add their own reasons.*

## Open questions
- **Sources with no scheme.** A locator such as `example.org/report` is counted as not a web address. Should the app ask for `https://` when a source is added?
- **A redirect from https to http.** The reader follows it today. Should it refuse one?
- **The reader's numbers.** The run calibrates the minimum of 600 characters of text, the 10 MiB limit, and quotes of 8 to 80 words.
- **The quote rule for "doesn't support".** Should a "doesn't support" verdict quote the passage that contradicts the wording, when there is one? Then the quote rule would cover three verdicts, and only "not enough to judge" would go without a quote (ai-buildout.md §6, the review of December 10).
- **Cost of a check.** The summary gives the cost of checking one source. A check of a wording costs the sum of its sources. Until the app measures how many sources a checked wording has, the price list assumes all 10 that one credit covers (December 16). The weekly margin report and the reprice use the jobs' recorded costs, so they show the real figure once checks run.

## Revisit if
- A provider behind a chosen model stops supporting fixed schemas, or a chosen route starts training on or keeping inputs.
- OpenRouter's fee or a model's price changes by more than a tenth.
- A later evaluation, run before each prompt or model change, misses a pass mark set here.
