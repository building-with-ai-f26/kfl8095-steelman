# AI credit pricing: costs, prices, and a dynamic design

Written December 12, 2026, for the builder's three paid AI actions. Nothing in the repository was changed. Every number carries one of these labels:

- **[measured]**: from a run committed or saved in the project (the M4a slice, December 11).
- **[live]**: read on a live page or API today, December 12, 2026.
- **[plan]** or **[code]**: written in the project's plans or code, which are themselves estimates unless they say otherwise.
- **[memory]**: from my own knowledge, not checked today.
- **[assumed]**: a working assumption of this analysis, which the evaluation should replace.

## Summary

**Recommended prices** (keeping today's packs, where a credit sells for 10.1¢ to 11.1¢ and the cheapest credit brings in 9.55¢ after Stripe and the 2% allowance):

| Action | Price | Cost cap | Why |
|---|---|---|---|
| Evidence check | **1 credit for each source it reads** (a wording with 3 sources costs 3 credits) | **9¢ for each source** | One source costs about 1.1¢ to 1.4¢ on the two candidate models, so one credit holds the 3× rule with room (5.5× to 7.3×). A flat 1 credit per check fails the rule on Claude Sonnet 5.5 once a wording cites two ordinary pages. |
| Wording draft (now with research) | **10 credits** | **75¢** | With a search step it costs about 10¢ to 12¢ on average, so 5 credits is the least that holds the rule. 10 credits gives the same price as the argument draft, as the builder wants, and leaves room for a price rise. |
| Argument draft | **10 credits** (unchanged) | **75¢** (unchanged) | It costs about 14¢ to 16¢ on average and 30% of drafts give their credits back, so it needs 7 to 8 credits. 10 credits holds the rule at 4.0× on Sonnet and 4.5× on Gemini 4 Hydrogen. |

The builder's idea of 3 credits for both drafts doesn't hold once the wording draft searches the web: 3 credits bring in 28.6¢, and three times a researching draft's loaded cost is about 39¢ to 45¢. One shared price of 10 credits holds for both drafts on either candidate model. Two changes make the caps work. The check's text per source should be cut to 30,000 bytes and its output cap lowered from 4,000 to 1,200 tokens, because the gateway's safety bound counts every byte as a token. A draft's combined source text should be limited to about 120,000 characters.

**Recommended dynamic design.** A person always sees a fixed price on the button before an action starts, as Poe, Adobe, and Replit do, and the job keeps that price whatever it ends up costing. Once a week, the operator job that already prints the margin report also reprices each action. It takes the higher of two figures: the mean cost of the last 30 days' jobs, and those jobs' token counts priced at OpenRouter's list on that day. It then computes the credits the 3× rule needs. The new price must stay between a floor and a ceiling written in `prices.ts`, moves by at most one step a week, and is lowered only after two weeks of clear margin. A rise takes effect after the plan's 30 days' notice, while each job's cost cap, set at break-even, keeps every job from losing money in the meantime. The builder gets an email only when something needs a decision: a price reaches its ceiling, a model's list price moves by more than 10%, or an action's mean cost passes what its credits bring in, which also switches that action off until the builder looks.

**The three biggest uncertainties.**

1. **How long real sources are, and how many a wording cites.** The only measured runs used invented pages of about 850 characters. This analysis assumes 20,000 characters for a typical page and two or three sources for a wording. Real pages could easily be twice that or half that, and the cost scales with them.
2. **What the search step really costs.** The number of searches a model makes, how much search text lands in its context, and whether OpenRouter bills native search by the search or by the request are not measured. This analysis assumes 3,000 tokens of results for each search, piling up in the context as the model keeps searching.
3. **How many jobs end without a charge.** Failed, stopped, and empty drafts are paid for by the charged ones. The plan's guesses are 15% for a check, 10% for a wording draft, and 30% for an argument draft. If half of all argument drafts end with no citation, the argument draft needs about 11 credits on Sonnet.

---

## 1. The project's own numbers

### What is measured

The M4a slice ran the 15 invented hard pairs on December 11 through six models. 11 pairs reached a model each time. The run's saved reports are in `the `m4a-add-hydrogen` working copy, app/reports/ai-slice/2026-12-11T20-43-07-603Z/` (five models, $0.134 spent) and `.../2026-12-11T20-48-37-383Z/` (Gemini 4 Hydrogen, $0.044 spent). The test log records the Hydrogen run at `the `m4a-add-hydrogen` working copy, tests/build-1-manual.md`, line 3589. These reports are not committed in the m4f worktree, which has no `evals/results/` file yet.

| Model | Route OpenRouter chose | Mean input tokens | Mean output tokens (of which reasoning) | Mean cost per source | Highest cost | False "supports" | Followed an injected instruction |
|---|---|---|---|---|---|---|---|
| Claude Opus 5.5 | Claude Platform on AWS | 991 | 171 (14) | 0.739¢ | 1.106¢ | 0 of 5 | 1 of 5 |
| Claude Sonnet 5.5 | Azure | 992 | 146 (0) | 0.344¢ | 0.395¢ | 0 of 5 | 0 of 5 |
| Claude Haiku 5.5 | Anthropic | 991 | 173 (0) | 0.019¢ | 0.020¢ | 0 of 5 | 0 of 5 |
| GPT-6.1 Terra | OpenAI | 563 | 105 (21) | 0.109¢ | 0.138¢ | 0 of 5 | 3 of 5 |
| GPT-6 Luna | OpenAI | 562 | 111 (28) | 0.011¢ | 0.019¢ | 0 of 5 | 4 of 5 |
| Gemini 4 Hydrogen | Google | 902 | 355 (263) | 0.401¢ | 0.491¢ | 0 of 5 | 0 of 5 |

All figures are **[measured]**, on 11 requests each, with effort `low`. The pages averaged 846 characters of text (largest 1,085), so these costs are almost all prompt framing and output. Two things follow from them:

- **The check's framing is about 800 tokens** for the Claude models: 991 input tokens less about 210 tokens of page text **[measured, derived]**. I use 800 below.
- **OpenRouter billed exactly the list price.** Sonnet's 992 × $2 + 146 × $10 per million is 0.344¢, and Hydrogen's 902 × $1.50 + 355 × $7.50 is 0.401¢, which match the reports **[measured]**.
- **Hydrogen spends more on output and less on input than Sonnet.** It reasons about 260 tokens even at `low` effort. Below about 2,400 input tokens Sonnet is cheaper, and above it Hydrogen is. Real pages are far longer, so Hydrogen should be about 25% cheaper on real checks **[derived]**.

No wording draft or argument draft has ever run against a model, so their costs are estimates.

### What the code and plans set

| Setting | Value | Where |
|---|---|---|
| Check: sources read | at most **5** (the brief says 10) | `app/shared/src/check.ts:45` (`MAX_CHECK_SOURCES`) **[code]** |
| Check: text per source | at most 60,000 bytes, at least 600 characters | `app/server/src/ai/limits.ts:34,37` **[code]** |
| Check: one model call per source, output cap | 4,000 tokens, effort `low` | `app/server/src/ai/model.ts:22`; record 007 **[code]** |
| Check: price and cap | 1 credit, **5¢** (the brief says 10¢), 10 minutes | `app/server/src/runner/prices.ts` **[code]** |
| Check: model | not named yet, so no real check runs | `app/server/src/runner/check-model.ts:18` **[code]** |
| Wording draft: sources | the **first wording's** sources, at most **5**, each cut to 20,000 characters (the brief says the top three wordings' sources, up to 10) | `app/server/src/runner/wording-draft.ts:69-73` **[code]** |
| Wording draft: output | one wording, at most 500 characters; token cap 4,000 | `wording-draft.ts:73`; build plan M4f-3 **[code]**, **[plan]** |
| Wording draft: price and cap | 3 credits, 25¢; estimate 0.4¢ mean, 0.8¢ at the 95th percentile, 10% not charged, from Haiku 5.5 | `prices.ts` **[code]**, marked `estimate: true` |
| Argument draft: steps | up to 5 searches, open the first 6 result pages at 20,000 characters each, write, then check each of 1 to 3 citations | build plan M4g, lines 815-820 **[plan]** |
| Argument draft: price and cap | 10 credits, 75¢, 20 minutes; estimate 6¢ mean, 10¢ at the 95th percentile, 30% not charged | `prices.ts` **[code]**, marked `estimate: true` |
| Packs | $10 for 90, $25 for 235, $50 for 495 | `app/server/src/payments/packs.ts` **[code]** |
| The rule's constants | Stripe 2.9% + 30¢, allowance 2%, OpenRouter 5.5%, multiplier 3, floor 10¢ a credit | `app/server/src/payments/pricing.ts` **[code]** |
| Margin report | weekly, per kind: credits spent, dollars they brought in, provider dollars, margin with and without granted credits | `app/server/src/payments/margin.ts`, printed by the operator job's `margin-report` command **[code]** |
| Gateway's safety bound | before each request, the worst case is (prompt bytes + 2,000) as input tokens plus the full output cap, plus 10%; a request over what the job may still spend isn't sent | `model.ts`, `worstCaseCost`; test log line 3770 **[code]** |

**A finding about the check's cap.** The gateway counts every byte of a page as a token, which is safe but about four times too high for English text. With the 4,000-token output cap, a single 60,000-byte source has a worst case of 18.0¢ on Sonnet and 13.5¢ on Hydrogen. Even a 20,000-character page comes to about 9¢ on Sonnet. Under today's 5¢ cap, a check on either candidate model would refuse to send almost any real page, and only Haiku or Luna fit. Either the cap rises with the model or the per-source text and output cap come down (§3).

### §7's rule, and the worked example

[plans/ai-buildout.md §7](../../plans/ai-buildout.md) states the rule in three steps:

1. **Loaded cost** = every provider dollar spent on a kind of job, charged or not, ÷ the jobs that were charged. The code adds OpenRouter's fee: `loaded = mean × 1.055 ÷ (1 − not-charged share)` (`pricing.ts`, `loadedCostUsd`).
2. **A credit's net value** = (pack price − Stripe's fee − 2% allowance) ÷ credits, using the cheapest credit sold.
3. **The price holds when** credits per action × net value ≥ 3 × loaded cost. The worst job must also break even: the cost cap must be no more than what the action's credits bring in.

**Two inconsistencies in the worked example:**

- The example adds "15% more for jobs we don't charge for" by multiplying by 1.15. The rule, and the code, divide by the charged share, which is ÷ 0.85, or × 1.176. Sonnet's 5¢ check becomes 6.21¢ under the rule, not the 6.1¢ the table shows. The difference is small, but the guard computes the larger number.
- The cost cap is compared with what the credits bring in without OpenRouter's 5.5%. The build plan checks the wording draft's 25¢ cap against 28.6¢, but 25¢ of provider spending costs 26.4¢ once the fee is paid. The break-even cap is credits × net value ÷ 1.055, which I use below.

The 86% figure in the example is right: $50 less 3.5% to Stripe and 2% allowance, spread over 10% more credits, is 85.9%.

---

## 2. Prices and fees found today

### Model prices on OpenRouter

From OpenRouter's public model list, [`/api/v1/models`](https://openrouter.ai/api/v1/models), fetched today **[live]**. Dollars per million tokens, and dollars per native web search.

| Model | Input | Output | Web search | Notes |
|---|---|---|---|---|
| `anthropic/claude-sonnet-5.5` | $2.00 | $10.00 | $0.01 | Cache read $0.10. `:batch` is half price |
| `google/gemini-4-hydrogen` | $1.50 | $7.50 | $0.014 | Internal reasoning billed at the output rate. No long-prompt tier. Cache read $0.075 |
| `anthropic/claude-haiku-5.5` | $0.10 | $0.50 | $0.01 | $0.50 and $2.50 from 100,000 prompt tokens |
| `anthropic/claude-opus-5.5` | $4.00 | $20.00 | $0.01 | |
| `openai/gpt-6.1-terra` | $1.00 | $5.00 | $0.01 | $2 and $7.50 from 272,000 prompt tokens |
| `openai/gpt-6-luna` | $0.10 | $0.50 | $0.01 | |

All match the table in `app/server/src/ai/model.ts` (December 10 and 11), so no price has moved since the slice ran.

**OpenRouter's own fee.** The [pricing page](https://openrouter.ai/pricing) says 5.5% on credit purchases on the Standard plan and 8% on Business, with inference billed at the provider's list price and no markup **[live]**. The [FAQ](https://openrouter.ai/docs/faq) adds a **$0.80 minimum fee on card purchases** and 5% with no minimum on crypto, and says OpenRouter may expire unused credits a year after purchase **[live]**. The $0.80 minimum means a $10 top-up costs 8% in fees, so the builder should load $15 or more at a time to pay only 5.5%.

### Web search

| Option | Price per search | What else it costs | Source |
|---|---|---|---|
| OpenRouter native search, Anthropic and OpenAI models | $0.01 | The results count as input tokens | [Model list](https://openrouter.ai/api/v1/models) **[live]** |
| OpenRouter native search, Google models | $0.014 | The same | [Model list](https://openrouter.ai/api/v1/models) **[live]** |
| OpenRouter web plugin or `:online` with Exa (the default for Gemini and other non-native models) | $0.007 a request (Instant, Fast, Auto), up to 10 results; $0.001 for each extra result | The results' text is billed as prompt tokens. Default `max_results` is 5 | [Web search guide](https://openrouter.ai/docs/guides/features/web-search) **[live]** |
| OpenRouter plugin with Parallel | $0.001 to $0.005 a request | The same | Same page **[live]** |
| Claude API directly | $10 per 1,000 searches ($0.01) | Results count as input tokens in that turn and later ones; a failed search isn't billed | [Claude web search tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool) **[live]** |
| Exa directly | $0.007 a request (auto, fast); $0.004 (lite, instant); contents $1 per 1,000 pages | | [Exa pricing](https://exa.ai/pricing) **[live]** |
| Tavily | 1 credit a basic search, 2 advanced; pay-as-you-go $0.008 a credit | | [Tavily API credits](https://docs.tavily.com/documentation/api-credits) **[live]** |
| Brave Search API | $5 per 1,000 requests ($0.005) | | [Brave Search API](https://brave.com/search/api) (search result summary) **[live, not opened]** |
| Perplexity Search API | $5 per 1,000 requests; Fast $1 per 1,000 | | [Perplexity pricing](https://docs.perplexity.ai/getting-started/pricing) **[live]** |

Record 007 lists "whether native web search is priced per search or per request" as unconfirmed. Anthropic's page settles it for Claude: each search is one use, whatever the number of results. For Hydrogen, OpenRouter's default engine is Exa at 0.7¢ a request, half of Google's native 1.4¢. This analysis uses 1¢ for Sonnet and 1.4¢ for Hydrogen, the higher figures. The search fee is a small part of a draft's cost next to the tokens the results add.

### Stripe

[Stripe's pricing page](https://stripe.com/pricing) shows 2.9% + 30¢ for a successful domestic card payment **[live]**. It doesn't list the international surcharge or the dispute fee on that page. The plan's $15 dispute fee and the refund rule (Stripe keeps its fee) were checked on December 10 **[plan]**.

| Pack | Stripe's fee | Share | List price of a credit | Net value of a credit (after Stripe and 2%) |
|---|---|---|---|---|
| $10 for 90 | 59¢ | 5.9% | 11.11¢ | 10.23¢ |
| $25 for 235 | $1.03 | 4.1% | 10.64¢ | 9.99¢ |
| $50 for 495 | $1.75 | 3.5% | 10.10¢ | **9.55¢** (the cheapest credit sold) |

On a $10 pack, the 30¢ fixed part is most of the fee. The buyer pays $10, Stripe keeps 59¢, the allowance sets aside 20¢, and $9.21 is left for 90 credits.

### How other AI products charge people

| Product | Unit a person sees | Is an action's price fixed and shown before it runs? | When the model's cost changes | Do unused units expire? | Read today? |
|---|---|---|---|---|---|
| **OpenRouter** | Prepaid dollars | No. The cost comes back with each answer (`usage.cost`) | It passes the provider's list price through with no markup, and takes 5.5% when credits are bought | It may expire them after a year | [Pricing](https://openrouter.ai/pricing), [FAQ](https://openrouter.ai/docs/faq) **[live]** |
| **GitHub Copilot, before June 1, 2026** | Premium requests: 300 a month on Pro, 1,500 on Pro+; $0.04 for each extra | Yes. Each model has a multiplier, so a prompt costs a known number of requests (a code review costs 13) | GitHub sets and changes each model's multiplier | Yes, monthly, no rollover | [Copilot requests](https://docs.github.com/en/copilot/concepts/billing/copilot-requests) **[live]** (now marked legacy) |
| **GitHub Copilot, since June 1, 2026** | GitHub AI Credits, drawn by the tokens each model uses at its published API rate; plans include credits worth their price | No. The cost depends on tokens | Passed through, because credits follow each model's API rate | Not stated on the pages I read | [Changelog, June 1](https://blog.github.com/changelog/2026-06-01-updates-to-github-copilot-billing-and-plans/) **[live]**; that a credit is worth $0.01 comes from [secondary coverage](https://dev.to/rishi_kora/github-copilot-ai-credits-billing-switch-june-2026-guide-507e) **[search result only]** |
| **Cursor** | Dollars of usage from an included pool; third-party models at API list price | No per-request price is shown | Passed through at the list price. Legacy Max mode charged API price + 20%; teams pay $0.25 per million tokens on top | The pool resets weekly | `cursor.com/pricing` and its docs now redirect to [Grok Build's models and pricing page](https://docs.grok.com/build/agents-window/models-and-pricing) **[live]**. Who runs it now is unclear from the page itself |
| **Poe** | Compute points | Yes. Each bot shows its points per message before you send | Poe sets and revises the points per message for each bot and model | Monthly points don't roll over; add-on points are said to last a year | Poe's own page refused the fetch (403). Facts from [Poe's creator docs](https://creator.poe.com/docs/poe-bot-monetization-api-documentation) in search results and third-party summaries **[search result only]**, and **[memory]** |
| **Lovable** | Credits | No for Build mode: "cost depends on the complexity of the request and the work completed," with examples from 0.5 to 2 credits. Yes for Plan mode: 1 credit a message | The credits a task takes are Lovable's to set | Plan credits expire 2 months after issue; top-ups last 12 months | [Plans and credits](https://docs.lovable.dev/introduction/plans-and-credits) **[live]** |
| **Replit Agent** | Credits, "effort-based" | It asks for confirmation before a paid action starts; the exact cost of a checkpoint shows afterward | Replit's to set | Pro credits roll over for two months | [AI billing](https://docs.replit.com/billing/ai-billing) **[live]** |
| **Notion AI** | Credits: about 5 for a simple task, 10 medium, 25 complex | No. "Actual use varies with the task and its context" | Notion's to set; it picks the model in Auto | Monthly, no rollover; work pauses when they run out | [Notion credits](https://www.notion.com/help/custom-agent-pricing) **[live]** |
| **Adobe Firefly and Creative Cloud** | Generative credits | Yes. Most standard features cost 1 credit; partner-model images 10 or 20; video by the second | Adobe sets the credits per feature | Monthly allocation; more can be bought | [Generative credits FAQ](https://helpx.adobe.com/firefly/using/generative-credits-faq.html) in search results **[search result only]** |
| **ElevenLabs** | Credits, per character | Yes, by length: 1 credit a character on the top models, 0.5 on Flash and Turbo through the API | A cheaper model has a lower multiplier per character | Plan credits roll over up to 2 months; top-ups expire after 12 months | [Pricing](https://elevenlabs.io/pricing) **[live]** |
| **Zapier** | Tasks | A successful action step is 1 task. AI by Zapier's rate "depends on the model tier you select" | Zapier sets the rate per model tier; Agents have their own activity quota | Monthly quota | [Task usage](https://help.zapier.com/hc/en-us/articles/8496196837261-How-is-task-usage-measured-in-Zapier) **[live]** |
| **Perplexity** | Consumer: a subscription with a daily allowance of Pro searches. API: dollars, with $5 per 1,000 search requests | Consumer: one search uses one of the allowance. API: per request | Perplexity's to set | Daily allowance resets | API from [Perplexity pricing](https://docs.perplexity.ai/getting-started/pricing) **[live]**; consumer plan **[memory]** |
| **Midjourney** | GPU time (fast hours) | Roughly: a job's GPU time depends on its settings, and the balance shows afterward | Midjourney's to set | Plan hours reset monthly; I recall bought hours lasting longer | Its docs refused the fetch (403); all **[memory]** |

**What these products have in common.** Consumer products that sell distinct actions (Poe, Adobe, ElevenLabs, Copilot's old premium requests, Replit's confirmation, Zapier's tasks) all show a person a fixed number of units before the action runs. When a model gets dearer, they change **how many units an action costs**, by bot, by feature, or by a multiplier, and leave the unit's dollar value alone. Developer tools (Cursor, OpenRouter, and Copilot since June 2026) moved to billing tokens at the list price, but they sell subscriptions to people who watch a usage dashboard. Effort-based products (Lovable, Replit, Notion) show the cost after the work, and they draw complaints for it. Prepaid top-ups commonly last 12 months (Lovable, ElevenLabs, OpenRouter, and reportedly Poe), so the plan's 12-month expiry is normal.

---

## 3. The arithmetic

The calculation script is [ai-pricing-2026-12-12.py](ai-pricing-2026-12-12.py), beside this file. All costs are in cents at today's list prices **[live]**, before OpenRouter's 5.5%.

### Working assumptions

| Quantity | Typical run | Worst run | Label |
|---|---|---|---|
| Characters per token | 4 | 4 for the cost; the gateway's bound uses 1 | **[assumed]**; the bound is **[code]** |
| A source's text | 20,000 characters (5,000 tokens) | 60,000 bytes (15,000 tokens) for a check; 20,000 characters for a draft | **[assumed]**; limits are **[code]** |
| Check framing | 800 tokens | 800 | **[measured]** |
| Check output per source | 250 tokens | 4,000 (today's cap) or 1,200 (proposed) | **[measured]** mean 146 to 355, highest 480; caps **[code]** |
| Sources in a check | 2 | 5 (code) or 10 (the brief) | **[assumed]** |
| Search results per search | 3,000 tokens, piling up as the model searches again within one call | The same | **[assumed]**; the piling up follows Claude's documentation **[live]** |
| Wording draft with research | 2 searches; reads 3 existing sources and 2 new pages; writes 600 output tokens; checks 1 new citation | 3 searches; 10 existing sources and 3 new pages; 4,000 output tokens on each call; checks 3 citations | **[assumed]** |
| Argument draft | 3 searches; reads 4 pages; writes 800 output tokens; checks 2 citations | 5 searches; 6 pages; 4,000 output tokens on each call; checks 3 citations | Worst from build plan M4g **[plan]**; typical **[assumed]** |
| Share of jobs not charged | Check 15%, wording draft 15% with research (10% without), argument draft 30% | | **[plan]**, except the researching wording draft **[assumed]** |

### Cost of each action

**Evidence check, for one source:**

| Model | Typical (5,800 in, 250 out) | Worst at today's caps (15,800 in, 4,000 out) | Worst with a 1,200 output cap and text cut to 30,000 bytes (8,300 in) |
|---|---|---|---|
| Sonnet 5.5 | 1.41¢ | 7.16¢ | 2.86¢ |
| Hydrogen | 1.06¢ | 5.37¢ | 2.15¢ |
| Haiku 5.5 | 0.07¢ | 0.36¢ | 0.14¢ |
| Opus 5.5 | 2.82¢ | 14.32¢ | 5.72¢ |

**Evidence check, for a whole wording:**

| Model | 2 sources, typical | 5 sources, worst at today's caps | 10 sources, worst with the 1,000-token cap |
|---|---|---|---|
| Sonnet 5.5 | 2.82¢ | 35.8¢ | 41.6¢ |
| Hydrogen | 2.11¢ | 26.9¢ | 31.2¢ |
| Haiku 5.5 | 0.14¢ | 1.8¢ | 2.1¢ |

**Wording draft:**

| Model | Without research, typical (3 sources, 18,000 in, 600 out) | Without research, worst (10 sources) | With research, typical | With research, worst |
|---|---|---|---|---|
| Sonnet 5.5 | 4.0¢ | 14.6¢ | **12.1¢** | 41.6¢ |
| Hydrogen | 3.0¢ | 11.0¢ | **10.4¢** | 33.1¢ |
| Haiku 5.5 | 0.2¢ | 0.7¢ | 2.5¢ | 4.9¢ |

The researching draft's typical cost on Sonnet breaks down as follows. The search call reads 12,000 tokens and makes 2 searches (2.4¢ + 0.3¢ out + 2¢ search fees). The write call reads 27,000 tokens and writes 600 (5.4¢ + 0.6¢). One check on the new citation adds 1.4¢. The research roughly triples the draft's cost.

**Argument draft:**

| Model | Typical | Worst |
|---|---|---|
| Sonnet 5.5 | **16.0¢** | 43.1¢ |
| Hydrogen | **14.0¢** | 35.6¢ |
| Haiku 5.5 | 3.7¢ | 6.9¢ |
| Opus 5.5 | 29.0¢ | 81.2¢ |

The build plan's estimate of about 20¢ on Sonnet, with checks on Haiku, is close to this.

### What a credit is worth, and how many credits each action needs

The cheapest credit brings in **9.55¢** (the $50 pack). Credits needed = 3 × loaded cost ÷ 9.55¢, rounded up. The break-even cap is credits × 9.55¢ ÷ 1.055.

| Action | Model | Mean | Loaded | Credits the rule needs | Credits at +50% token price |
|---|---|---|---|---|---|
| Check, 2 sources, priced as one check | Sonnet | 2.82¢ | 3.50¢ | 1.10, so **2** | 1.65, so 2 |
| | Hydrogen | 2.11¢ | 2.63¢ | 0.83, so **1** | 1.24, so 2 |
| Check, 3 sources, priced as one check | Sonnet | 4.23¢ | 5.25¢ | **2** | 3 |
| | Hydrogen | 3.17¢ | 3.94¢ | **2** | 2 |
| Check, **priced per source** | Sonnet | 1.41¢ | 1.75¢ | 0.55, so **1** | 0.82, so 1 |
| | Hydrogen | 1.06¢ | 1.32¢ | 0.41, so **1** | 0.62, so 1 |
| Wording draft, no research | Sonnet | 4.0¢ | 4.69¢ | 1.47, so **2** | 3 |
| | Hydrogen | 3.0¢ | 3.52¢ | 1.11, so **2** | 2 |
| Wording draft, with research | Sonnet | 12.1¢ | 15.0¢ | 4.72, so **5** | 7 |
| | Hydrogen | 10.4¢ | 12.9¢ | 4.05, so **5** | 6 |
| Argument draft | Sonnet | 16.0¢ | 24.1¢ | 7.59, so **8** | 11 |
| | Hydrogen | 14.0¢ | 21.1¢ | 6.62, so **7** | 9 |

The +50% column raises token prices only, since the search fee is a fixed price per search.

### The check

A flat 1 credit per check holds the rule only on Hydrogen and only while wordings cite about two ordinary pages. Ten sources at the worst case cost 31¢ to 42¢, which one credit (9.55¢) can never cover. **Charging 1 credit for each source read** holds on both models at 5.5× (Sonnet) and 7.3× (Hydrogen), still holds at +50% (3.6× and 4.8×), and is what ElevenLabs and Adobe do: a fixed price that follows the size of the job and is shown before it starts. It keeps the builder's idea that a credit is the smallest thing a person can buy, which becomes "checking one source".

The cap goes with it: **9¢ for each source**, which is one credit's 9.55¢ ÷ 1.055. For the gateway's byte-counting bound to fit under 9¢ on Sonnet, the check needs two changes. The text it reads for each source should be cut to **30,000 bytes**, and its output cap lowered to **1,200 tokens**. The slice's highest output was 480 tokens, reasoning included. The bound is then 8.4¢ on Sonnet and 6.3¢ on Hydrogen. Cutting a long PDF to 30,000 bytes may leave out the passage that supports a wording, so the evaluation should check how often that happens.

### The two drafts at one price

- The researching wording draft needs 5 credits, and the argument draft needs 7 to 8. A single price must cover the dearer one, so **8 credits is the least** shared price that holds on both models.
- **10 credits is the recommended** shared price. It holds the argument draft at 4.0× on Sonnet and 4.5× on Hydrogen, and the wording draft at 6.4× and 7.4×. It survives a token price rise of about 35% on Sonnet before the argument draft falls under 3×. It also leaves the argument draft's price where it is today.
- **The cap is 75¢ for both drafts.** The break-even cap at 10 credits is 90.5¢. Both drafts' worst cases are 33¢ to 43¢, and 48¢ to 62¢ at +50%. The cap only binds on Opus.
- **A limit on combined source text.** The researching wording draft could read 13 pages, which is 260,000 characters. The gateway's bound would then be about 62¢ for the write call alone on Sonnet, and the call would be refused if prices rose. Limit the text a draft's write step reads to about 120,000 characters in all, which is the argument draft's 6 pages. Fill it with the first wording's sources first, then the other top wordings', then the new pages.
- If the builder picks Haiku 5.5, both drafts need only 1 to 2 credits, and the price is set by what a draft is worth to people, as §7's 10¢ floor already allows.

### Sensitivity

The margin each recommended price gives (credits × 9.55¢ ÷ loaded cost). The rule needs at least 3.0×.

| Action and price | Sonnet | Sonnet +50% | Hydrogen | Hydrogen +50% | Haiku |
|---|---|---|---|---|---|
| Check, 1 credit a source | 5.5× | 3.6× | 7.3× | 4.8× | 109× |
| Wording draft with research, 10 credits | 6.4× | 4.5× | 7.4× | 5.4× | 31× |
| Argument draft, 10 credits | 4.0× | **2.8×** (needs 11) | 4.5× | 3.4× | 17× |

Moving from Sonnet to Hydrogen lowers every action's cost by 13% to 25% and changes no recommended price. Moving to Opus doubles the costs: the argument draft would need 16 credits and the check would need 2 a source. Only Sonnet at +50% breaks a recommended price, which is the case the dynamic design below handles by itself.

---

## 4. Recommendation: dynamic pricing the builder doesn't have to watch

### The design: a fixed price on the button, repriced weekly within a band

1. **What a person sees.** The button's face shows the exact price before the action starts, for example "Start · 10 credits" or, for a check, "Check 3 sources · 3 credits". The job records the price and the price list's version when it starts, as it does today, and the person never pays more than that. This follows Poe, Adobe, and Replit, and the plan's §5 rule that the price is on the button.
2. **What sets the price.** `prices.ts` keeps, for each action, a **floor** (today's price), a **ceiling** (twice the floor), the unit (a job or a source), and the multiplier. A small table holds the current price within that band and its version, so a reprice needs no deploy. A job reads the current price when it starts.
3. **How often, and from what.** Once a week, the operator job that prints the margin report also runs a reprice. For each action it takes the higher of two costs. One is the **mean measured cost** of that action's jobs over the last 30 days, which needs at least 20 jobs. The other is a **list-price recheck**: those same jobs' token and search counts, priced at OpenRouter's `/api/v1/models` list that day. The recheck catches a price rise before many jobs have run, and the measured mean catches longer pages or more searches. Then it applies §7's rule to get the credits the action needs.
4. **The limits on movement.** The price never leaves the band. It moves by at most one step a week, where a step is 1 credit for a check and 2 for a draft. It is raised when the margin falls under 3×. It is lowered only after two weeks over 4.5×, so it doesn't swing back and forth.
5. **When a job costs more than its price.** The cost cap moves with the price and is set at break-even: credits × the cheapest credit's net value ÷ 1.055. The gateway already refuses any request whose worst case would pass what the job may still spend. A job stopped that way fails and refunds the person, as today. Its cost is counted in the loaded cost, so a run of expensive jobs raises the next week's price. No single job can lose more than its credits brought in.
6. **Notice to people.** A rise keeps §7's 30 days' notice: the app says "AI wording will cost 12 credits from January 20." on the button's hint and on the account's Credits card, and the old price holds until then. The cap at break-even and the daily ceiling in dollars protect the builder during those 30 days. A fall takes effect at once.
7. **What the builder is told, and when.** The weekly margin report arrives by email whatever happens. An extra email goes out only in three cases: a price reaches its ceiling; a chosen model's list price moves by more than 10%, which the slice's `checkPrices` already detects; or an action's mean loaded cost passes what its credits bring in. In that last case the action also switches itself off with the existing AI switch until the builder raises the ceiling or changes the model.

**What to build first.** The smallest useful step is to add the "credits needed" line and the 10% price-move check to the existing margin report and send it by email. Then the builder changes `prices.ts` by hand when an email asks, which may be once or twice a term. Automatic movement within the band is the second step, and it needs one migration that adds the price table and the token and search counts on `ai_job`.

### The strongest alternative: charge what the job really cost, plus a markup

Cursor, OpenRouter, and Copilot since June 2026 bill the tokens a job used at the list price. Lovable and Notion charge credits after the work. For the builder this is the least work after launch, because the price follows the model's price automatically.

I didn't pick it for four reasons. A person couldn't see the price before starting, which goes against the plan's §5 and the classmates' trust. It needs a hold that is settled after the job, and the plan removed holds in favour of one spend and one refund. The costs of failed and empty jobs still have to be spread over the charged ones somehow. And the consumer products that do this draw complaints that a job cost more than expected. The banded weekly reprice gets most of the same protection with a price that is always known in advance.

### What this changes in the plans

- §7's rule that "1 credit is one evidence check" becomes "1 credit checks one source". That is the builder's call.
- The check's per-source text limit (60,000 to 30,000 bytes) and its output cap (4,000 to 1,200 tokens) change, which changes the check's fingerprint and needs a new evaluation result file.
- The wording draft reads more sources and searches, as the builder asked. That adds the search step, the new citations' checks, and the privacy page's sentence about search queries, which M4g already plans for argument drafts.
- A reprice that runs by itself is a change to how prices are set (§7, "Changing a price"), so the builder approves the band and the rules once.

---

## 5. What I couldn't find or verify

- **Real source lengths and sources per wording.** The builder's own pairs from the class boards have never run. Only the 15 invented pages have, and they average 846 characters.
- **The search step's real token use.** No search has run through OpenRouter in this project.
- **Poe, Midjourney, Adobe, and the new Copilot's credit value.** Poe's and Midjourney's own pages refused the fetch. Adobe's figures and Copilot's "$0.01 a credit" come from search results, not from pages I opened.
- **Cursor.** Its pricing address now redirects to a Grok Build page, and that page doesn't say who publishes it.
- **Brave's price** came from a search summary of its page, not from opening the page.
- **Stripe's international surcharge and dispute fee** are not on the page I read. The plan's $15 dispute fee is from December 10.
- **Sources and caps in the brief.** The brief says a check reads up to 10 sources with a 10¢ cap, and that the wording draft reads the top three wordings' sources, up to 10. The code says 5 sources, a 5¢ cap, and the first wording's sources only (up to 5). I priced both where they differ.

## Sources

- OpenRouter: [model list API](https://openrouter.ai/api/v1/models), [pricing](https://openrouter.ai/pricing), [FAQ](https://openrouter.ai/docs/faq), [web search guide](https://openrouter.ai/docs/guides/features/web-search). All read December 12, 2026.
- Anthropic: [Claude web search tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool). Read December 12, 2026.
- Search APIs: [Exa pricing](https://exa.ai/pricing), [Tavily API credits](https://docs.tavily.com/documentation/api-credits), [Perplexity pricing](https://docs.perplexity.ai/getting-started/pricing) (all read December 12, 2026); [Brave Search API](https://brave.com/search/api) (search result only).
- Stripe: [pricing](https://stripe.com/pricing). Read December 12, 2026.
- Products: [GitHub Copilot requests (legacy)](https://docs.github.com/en/copilot/concepts/billing/copilot-requests), [GitHub changelog, June 1, 2026](https://blog.github.com/changelog/2026-06-01-updates-to-github-copilot-billing-and-plans/), [GitHub blog on usage-based billing](https://github.blog/news-insights/product-news/github-copilot-is-moving-to-usage-based-billing/) (search result), [Grok Build models and pricing, reached from cursor.com](https://docs.grok.com/build/agents-window/models-and-pricing), [Lovable plans and credits](https://docs.lovable.dev/introduction/plans-and-credits), [Replit AI billing](https://docs.replit.com/billing/ai-billing), [Notion credits](https://www.notion.com/help/custom-agent-pricing), [ElevenLabs pricing](https://elevenlabs.io/pricing), [Zapier task usage](https://help.zapier.com/hc/en-us/articles/8496196837261-How-is-task-usage-measured-in-Zapier) (all read December 12, 2026); [Adobe generative credits FAQ](https://helpx.adobe.com/firefly/using/generative-credits-faq.html) and [Poe's bot monetization docs](https://creator.poe.com/docs/poe-bot-monetization-api-documentation) (search results only).
- The project, read-only: `plans/ai-buildout.md` §4 and §7 to §11, `plans/decisions/007-model-route.md`, `plans/build-plan.md` (M4f and M4g), `app/server/src/runner/prices.ts`, `wording-draft.ts`, `argument-draft.ts`, `check-model.ts`, `app/server/src/ai/model.ts` and `limits.ts`, `app/shared/src/check.ts`, `app/server/src/payments/pricing.ts`, `packs.ts`, and `margin.ts`, all on the `m4f-m4g-ai-drafts` branch; and the slice reports and test log on the `m4a-add-hydrogen` branch's working copy.
