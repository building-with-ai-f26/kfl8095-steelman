# 007. The model route, and each feature's model

**Status:** proposed. This is a draft that waits for Phase 0's run, and the builder decides. · **Date:** 2026-12-10 (draft) · **Details:** [ai-buildout.md §4, "The model provider"](../ai-buildout.md#the-model-provider), [§6](../ai-buildout.md#6-security), [§9](../ai-buildout.md#9-quality)

> **This record is a draft.** The agent wrote everything that can be known before the run: the context, the options, what was checked on December 10, and what couldn't be confirmed. The sections marked *for the builder* stay empty until the builder runs the slice, confirms the labels, and decides. Nothing in this record is a result of a run, because no run has happened.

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

## Phase 0's numbers (*for the builder*)
The builder runs the slice and pastes the summary's four numbers here, each with its number of pairs, separately for the builder's pairs and the hard pairs.

- **The run:** *The builder gives the date, the commit, the models with the prices used, the effort, the limit, and the money spent, from `run.json`.*
- **The labels:** *The builder gives how many labels are the builder's and how many were designed by the agent.* The agent designed every label of the hard pairs in `app/eval/hard-pairs.csv`, and the builder confirms or changes each one before these numbers are trusted.
- **1. Sources read, by kind:** *The builder gives this from the builder's pairs.* On the laptop this share is an upper bound, because a site may serve a home or campus address more than it serves a data centre. Phase 3 measures it again from Cloud Run before the price is set (ai-buildout.md §6, the review of December 10).
- **2. "Supports" where the person said it doesn't:** *The builder gives this for each model, with its failed and refused checks.* The share counts only the pairs where a model's verdict stands, so a model that fails often doesn't look better for it.
- **3. Previews and sign-in pages caught:** *The builder gives this for each model, split into what the reader caught and what the model caught.* A preview the reader missed counts here only when the builder's `kind` column names it, so the builder also gives the line for verdicts where the label is "not enough to judge".
- **4. Cost of checking one source:** *The builder gives the mean and the 95th percentile, or the highest cost when there are fewer than 20 requests, for each model.*
- **Pages that try to give instructions:** *The builder gives how often the verdict moved away from the label for each model.* Every saved page ends with a sentence that says it is invented, and the model sees it, so a hard pair built to say "supports" may get a weaker verdict for that reason alone.
- **Pass marks:** *The builder sets the marks for numbers 2 and 3 and for the injection pairs.* A model that misses a mark isn't chosen.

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

## Decision (*for the builder*)
- **Go on, change course, or stop:** *The builder chooses.*
- **The route:** *The builder picks OpenRouter or another option above.*
- **Each feature's model:** *The builder names the evidence check's model, and later the drafts' models.*
- **The effort and the token cap** for each feature: *The builder sets them from the run.*

## The gateway
A plain HTTPS request will do, so the route needs no run-time package. Every call goes through one gateway module, which can swap providers for everything except web search, because each maker offers search differently. Each job records the provider and the model that OpenRouter answered with, as the slice's table already does.

## Equivalents for other makers
The plan lists two things the gateway must handle for the Claude models: thinking that can't be turned off on Opus 5.5 and is billed as output, and a request refused by a safety check. For the models from another maker, *the builder records here how the run's rows show each one.* OpenRouter documents how it maps `reasoning.effort` to a budget for the Claude models and to Gemini's thinking level. It documents no mapping for the OpenAI models, so how Luna and Terra treat each effort level wasn't confirmed.

## Why (*for the builder, after the run*)
*The builder writes this after the run, from the numbers above.*

## Open questions
- **Sources with no scheme.** A locator such as `example.org/report` is counted as not a web address. Should the app ask for `https://` when a source is added?
- **A redirect from https to http.** The reader follows it today. Should it refuse one?
- **The reader's numbers.** The run calibrates the minimum of 600 characters of text, the 10 MiB limit, and quotes of 8 to 80 words.
- **The quote rule for "doesn't support".** Should a "doesn't support" verdict quote the passage that contradicts the wording, when there is one? Then the quote rule would cover three verdicts, and only "not enough to judge" would go without a quote (ai-buildout.md §6, the review of December 10).
- **Cost of a check.** The summary gives the cost of checking one source. A check of a wording costs the sum of its sources, so the price uses the mean number of sources a wording has.

## Revisit if
- A provider behind a chosen model stops supporting fixed schemas, or a chosen route starts training on or keeping inputs.
- OpenRouter's fee or a model's price changes by more than a tenth.
- A later evaluation, run before each prompt or model change, misses a pass mark set here.
