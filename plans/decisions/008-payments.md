# 008. How payments are taken

**Status:** proposed. This is a draft that waits for a test-mode purchase and refund on staging, and the builder decides. · **Date:** 2026-12-11 (draft) · **Details:** [ai-buildout.md §4, "Credits, step by step"](../ai-buildout.md#credits-step-by-step), [§6](../ai-buildout.md#6-security), [§7](../ai-buildout.md#7-payments), [§12](../ai-buildout.md#12-what-stays-with-the-builder), [§13, answers 23 and 24](../ai-buildout.md#13-the-builders-decisions-and-whats-still-open), and the build plan's [M4d](../build-plan.md#m4d-ai-buying-credits)

> **This record is a draft.** The agent wrote what can be known before a Stripe account exists: the context, the options, the builder's two choices of December 11, and what Stripe's documentation and library said that day. Nothing here was tried against Stripe, because the agent creates no account and reads no key. The sections marked *for the builder* stay open until the builder buys and refunds a pack in test mode on staging.

## Context
The builder funded no trial when this was written, so a person needed credits of their own before the evidence check reached them. Since December 17 every account starts with 25 free credits (below). M4d sells three one-time packs ($10, $25, and $50), with no subscription. Each paid purchase must add its credits exactly once, however many times Stripe sends the news. A refund or a dispute at Stripe must take the credits back. A person can refund their own unused credits within 14 days with a Refund button in the app. No card number, expiry, or security code ever reaches our servers, so the card form must be Stripe's and not ours.

The app is one Fastify service whose every route parses its body as JSON today, with a strict Content Security Policy (`form-action 'self'`, scripts only from its own site and PostHog). It has its own clock, which tests replace.

## Options
| Option | For | Against |
|---|---|---|
| **Stripe's hosted Checkout page, called through Stripe's Node library** (chosen) | The browser leaves for Stripe's page, so the card never touches our page and the security headers need no Stripe entries. Stripe maintains the signature check, and its test helper signs a body the same way, so a test can fake a whole event with no account. The library brings its own types for every object | One run-time package in the image, maintained by Stripe, which changes its API version with each release. A test fakes Stripe through the library's HTTP client option, which the library's source has and its README doesn't document |
| The same hosted page, called with plain HTTPS requests | No new package. Two form-encoded requests (create a session, create a refund) are short, and Node already has `fetch` and HMAC | We write and maintain the signature check (the header's format, the timing-safe comparison, the tolerance, several `v1` signatures during a secret roll), and a test can only prove it agrees with our own signer. We also write the types and the form encoding of nested fields |
| Stripe's embedded form or Elements on our own page | The person never leaves the app | The card form runs inside our page, so the security headers must admit Stripe's scripts, frames, and API host, and Stripe.js is loaded from Stripe's site at run time. It adds work in the browser and a larger target to protect, for a class project that sells three packs |

## What the builder decided on December 11
**Stripe's library, pinned to one exact version.** The app uses `stripe` at exactly `23.3.0` (released December 8, 2026), which is built for API version `2026-11-18.endive`. The app passes that API version explicitly, so a library upgrade and an API upgrade are one reviewed change. *The agent had recommended plain HTTPS requests with no package.* The cost is one more run-time package in the image. It is MIT-licensed, supports Node 20 and later (so Node 22), and declares no dependencies of its own. It sends Stripe telemetry by default, and the app turns that off.

**A Refund button in the app, within 14 days of a payment.** *The agent had recommended that the builder refund by hand in Stripe's dashboard.* The cost is that the app now moves money back to a buyer without the builder looking. The design limits what that can do. A refund always names the purchase's own payment, so the money can only go back to the payment that was made. Stripe refuses a refund larger than what is still unrefunded on that payment, and the app asks only for the unused share, so a refund is never more than was paid. The secret key the app holds can create refunds, so a stolen key could refund past payments too. It still couldn't send money anywhere but back to those payments.

## How it works
This summarises backlog rows M4d-3 to M4d-6.

1. **The purchase comes first.** `POST /api/account/purchases` writes a `credit_purchase` row as started, with the pack, credits, and cents. Only then does it ask Stripe for a Checkout session in payment mode, with the price written into the request, so nothing is set up in Stripe's dashboard. The session carries only the purchase's random ID, as `client_reference_id` and in metadata. The route answers the address of Stripe's page, and the browser goes there with `window.location`, not by a form post.
2. **Credits arrive from the webhook only.** `POST /api/stripe/webhook` reads the raw bytes of the body with its own parser, so no other route changes. The library checks the signature on those bytes with Stripe's five minutes of tolerance, measured against the app's clock rather than the computer's. A session adds credits only when it is paid and its amount, currency, and mode (test or live) match the purchase and the environment. The event's ID and the purchase's state are written in one transaction with the ledger row, so each event counts once and each purchase pays out once.
3. **A refund the person asks for takes the credits first.** In one transaction the app locks the person's credit account, works out the unused credits, and writes a `reversal` row and a `credit_refund` row. After the commit it asks Stripe to refund the unused share of the cents, with the refund row's ID as the idempotency key. If Stripe refuses, one `adjustment` row returns the credits. Stripe's later event for this refund is matched by that ID and takes nothing a second time.
4. **Stripe's own refunds and disputes take a share back.** A refund made in Stripe's dashboard takes the same share of the purchase's credits, rounded up, and the balance may go below zero. A dispute takes back the purchase's credits, and a dispute the builder wins gives them back once.
5. **A dispute blocks the Refund button,** because Stripe allows no refund outside the dispute while one is open.
6. **Deleting an account refunds nothing.** Unused bought credits are written off with the granted ones, as OpenRouter and Google do, and the Delete account dialog says how many are lost and offers Refund first. A payment that arrives after its account was deleted is refunded in full, since the app keeps no money for an account that no longer exists. The builder decided this on December 12; M4d had first refunded on deletion.

## What the audit of December 16 changed
A cold read of this plan against the code found four gaps in payments. The builder approved the fixes that day.

- **A payment whose event never comes.** Credits arrived only from the webhook, so a buyer could pay and get nothing if events stopped reaching the service. The service now asks Stripe about a purchase still started after a minute, when its buyer opens their purchases and when the service starts (`app/server/src/payments/recover.ts`). It runs the webhook's own checks, adds the credits once, and prints the alert line `stripe_payment_recovered`. The payment then counts from when its charge was made. A payment under a minute old is left to the webhook. One that Stripe has already refunded or disputed adds no credits, and the alert asks the builder to settle it.
- **A bank's inquiry.** An inquiry opens as a dispute does and closes as `warning_closed`. That now gives the credits back, as winning a dispute does. A refund made in Stripe's dashboard while the inquiry was open takes its share of the credits then. If an inquiry closes and the same dispute is lost later, the builder gets an alert.
- **Refunds over and over.** Stripe keeps its fee on each refund. One person now gets at most 3 refunds in 30 days, not counting any that failed, and the builder makes any others in Stripe's dashboard.
- **Selling credits with AI off.** Terraform refuses `payments_on` in production while `ai_model_on` is off.

*Not confirmed:* that Stripe sends `charge.dispute.closed` for `warning_closed`, what it sends when a closed inquiry becomes a dispute, and that the restricted key's write permission for Checkout Sessions also reads them (it already needs read access to Charges). All three need a test in Stripe's sandbox.

## What a failed AI call counts as (December 17)
The audit of December 16 also limited one person's unpaid AI jobs to 50¢ a day, and left one thing open: an outage records each call at its worst case, so a few failed jobs could use up that limit though nothing was spent. The builder asked for the fix on December 17 ("Yes fix the problems.").

- **It counts as nothing** when OpenRouter turned the call away before any work (400, 401, 402, 403, 404, and 429), or when no connection was made. If such an answer does report a cost, that cost counts.
- **It still counts its worst case** when the call may have run: a timeout, a connection dropped after sending, a 408, a 5xx, and an error inside a 200. So an outage that answers with a 5xx still uses up a person's 50¢.
- **Someone who makes calls fail on purpose is still limited.** A person may start 20 jobs an hour, 5 of them drafts, whatever becomes of them, and since December 21 may have at most 3 at once. Each start needs the credits, and each running job counts at its cap toward the $5 a day. A draft that fails after a paid search still counts the search.
- **The builder hears when the key fails.** A 401, or a 403 about the key, and a key or account out of money each print one line with a fixed sentence, the job, and the status. An alert on each emails the builder at most once a day. A moderation flag or a guardrail, which a person's own text can cause, prints nothing.

*Read on December 17:* OpenRouter's page says that requests that fail before processing return a status other than 200, and that a model that writes nothing may still be billed for its prompt ([errors](https://openrouter.ai/docs/api/reference/errors-and-debugging)). *Not confirmed:* the page doesn't say in so many words that each of these six statuses is free, so compare the key's usage with the jobs' costs after the first one.

## Every account starts with 25 free credits (December 17)
The builder decided on December 17: "I think we should give everyone like 25 credits by default on account creation." This replaces their choice of no free credits on December 10.

**How an account gets them.** Sign-in gives them just before it makes a session, for an emailed code and for Google. Nobody can use an account without a session, so a sign-up that stops halfway gets them at the next try. The database holds an index that allows one starting row for each account, so two requests at once can't double them. Migration 0036 gave the same 25 to each account that was there, except suspended ones, which get them at their first sign-in once they are unsuspended. Deleted accounts, test accounts with no email, and the two stand-ins get none. An account that the old version makes while the new one is being deployed gets them at its next sign-in, or when its session is renewed, which happens once a day while the person uses the site.

**The row.** It is a `grant` that the account's own person caused. The builder's grants name the operator stand-in or nobody. It is not a new reason, because the version already running can't work out whose credits are left when it meets a reason it doesn't know.

**The rule: free credits are spent first, they don't expire, and they are never money.** The ledger already worked this way for the builder's grants, so nothing about refunds, expiry, or disputes changed.

- A refund sends back the unused share of one purchase, so free credits are never in it, and they stay after it.
- A failed job gives each credit back to where it came from.
- A dispute takes the purchase's own credits first. It takes free credits only for bought ones that were already spent.

| Product | What it does | Read or from memory |
|---|---|---|
| Stripe's billing credits | When priority and expiry are equal, promotional grants are used before paid ones | Read on December 17 ([billing credits](https://docs.stripe.com/billing/subscriptions/usage-based/billing-credits)) |
| OpenAI's API | Free credits are used before bought ones, and a disputed or refunded payment removes the matching credits | Read on December 17 ([prepaid billing](https://help.openai.com/en/articles/8264644-setting-up-and-managing-prepaid-api-billing)) |
| Anthropic's API | Free credits may come at sign-up, have no cash value, aren't refundable, and expire after a year unless they say otherwise. The page doesn't say which are used first | Read on December 17 ([credit terms](https://www.anthropic.com/legal/credit-terms)) |

Steelman's differ in one way: they don't expire. An expiry would need a new rule in the ledger and another sentence on the account page.

**What 25 credits cost the builder,** from the costs in `prices.ts`, before OpenRouter's 5.5%:

| Spent on | On average | At the caps |
|---|---|---|
| 25 evidence checks | About 6¢ with 2 sources each, and 32¢ with 10 each | $2.38 (25 × 9.5¢) |
| 25 drafts without sources | 16¢ to 24¢ | $2.25 (25 × 9¢) |
| 4 drafts with sources and 1 check | 17¢ to 21¢ | $2.26 (4 × 54¢ and 9.5¢) |

Jobs that fail or are stopped give their credits back, so they aren't in that table. They can cost 50¢ a day for each account, day after day, without using the credits up. Before December 17 only someone with credits could do that.

**Someone who makes many accounts.** Nothing stops a person from having two accounts. What limits it today:

- Each account needs an address that receives a code, or a Google account. One address has one account, but Gmail's dotted and plus-tagged forms count as different addresses.
- One network may ask for 30 codes an hour on each running copy of the service, and Resend's free plan sends 100 emails a day. Google sign-ups have no such limit.
- An account may start 20 jobs an hour, 5 of them drafts, and since December 21 it may have at most 3 queued or running at once.
- All models together may cost $5 a day, about $158 a month with OpenRouter's fee. This is the real limit on the money. Two accounts at the caps, or ten accounts failing on purpose, could use up a day, and then AI stops until the next day for everyone, people who paid included.

**Deleting an account and signing up again gives 25 more,** because deletion erases the address and nothing remembers it. The simplest fix is to keep a keyed hash of a deleted account's address and give that address no second grant. It changes what is kept about people, so the builder decides, and the privacy page would have to say it.

**December 18: built.** The builder decided: "The free credit limit should really just be 25. Deleting and re-creating an account shouldn't give more, though I doubt people would abuse that in real life." Migration 0041 keeps `start_credit_address`: HMAC-SHA-256 of the address in its one form (trimmed, NFKC, lower case), keyed with the sign-in secret, and the day, with no account ID. The row is written in the transaction that gives the credits, and Delete account can't touch it. An account that had its credits before then gets its row at its next session; one deleted before that has none, so its address can get 25 once more. Rotating the sign-in secret makes every row useless, so each address could then get 25 again. The privacy page says it in How long we keep it.

**Not built, and listed for the builder:** one grant for all forms of a Gmail address, a most for the free credits given in a day, and a smaller daily ceiling for jobs paid with free credits, so that they can't stop the people who paid.

## What Stripe is told about a person
The app sends Stripe the pack's name, its price in cents, the currency, the purchase's random ID, and the two addresses to come back to. It sends no username, email, account ID, or IP address of ours. Stripe's own page asks the buyer for an email (Checkout asks for one when the app supplies none) and the card details, and Stripe may ask for billing details and gather its own fraud signals (which fields it asks for was not checked). With guest checkout Stripe creates no Customer object for the buyer. The app stores Stripe's session and payment IDs on the purchase, and nothing Stripe collected.

## Checked on December 11
A fact sheet written that day from Stripe's pages and library is the source for this list. The agent writing this record re-opened five of the pages the design leans on most, marked *re-opened*.

- **The library.** The latest release is 23.3.0 of December 8, 2026; its `package.json` says MIT, Node 20 and later, and no dependencies; and its compiled API version is `2026-11-18.endive` ([package.json](https://raw.githubusercontent.com/stripe/stripe-node/master/package.json), [changelog](https://raw.githubusercontent.com/stripe/stripe-node/master/CHANGELOG.md), [registry entry](https://registry.npmjs.org/stripe), [apiVersion.ts](https://github.com/stripe/stripe-node/blob/master/src/apiVersion.ts)). The README advises pinning the library and upgrading the two together, describes telemetry and the `telemetry: false` option, and gives an 80-second default timeout ([README](https://raw.githubusercontent.com/stripe/stripe-node/master/README.md)).
- **Retries inside the library disagree.** The README says one automatic retry by default, while the source's default is 2 ([PlatformFunctions.ts](https://github.com/stripe/stripe-node/blob/master/src/platform/PlatformFunctions.ts)). The app sets `maxNetworkRetries` itself. The library makes up an idempotency key for every POST when the caller gives none ([RequestSender.ts](https://github.com/stripe/stripe-node/blob/master/src/RequestSender.ts)).
- **A fake for tests.** The constructor takes an `httpClient`, and `Stripe.createFetchHttpClient(fetch)` accepts any `fetch` function, so a test can answer Stripe's requests in the process ([stripe.core.ts](https://github.com/stripe/stripe-node/blob/master/src/stripe.core.ts), [FetchHttpClient.ts](https://github.com/stripe/stripe-node/blob/master/src/net/FetchHttpClient.ts)).
- **The signature and the app's clock** (*re-opened, confirmed*). `constructEvent` takes the body, the header, the secret, a tolerance in seconds, a crypto provider, and `receivedAt` in milliseconds. The default tolerance is 300 seconds, and `receivedAt` replaces `Date.now()` in the age check. `generateTestHeaderString` signs a test body, with its timestamp in seconds ([Webhooks.ts](https://github.com/stripe/stripe-node/blob/master/src/Webhooks.ts)).
- **The raw body.** Any change to the body makes verification fail. The header holds `t` and one or more `v1` signatures, and other entries are ignored. A tolerance of zero turns the age check off and must not be used ([webhooks](https://docs.stripe.com/webhooks)).
- **Stripe's retries of an event** (*re-opened, confirmed*). In live mode Stripe tries for up to three days with exponential backoff. In a sandbox it tries three times over a few hours. Each try is signed again with a new timestamp. Any 2xx is success, and a redirect is a failure. Events may arrive twice and in any order, so the app keeps each event's ID ([webhooks](https://docs.stripe.com/webhooks)).
- **Thin or snapshot.** A new event destination asks for Thin (which Stripe recommends) or Snapshot, and a snapshot destination also takes an API version. Checkout's events are in the snapshot catalogue ([webhooks](https://docs.stripe.com/webhooks), [event types](https://docs.stripe.com/api/events/types)).
- **Creating a session.** `mode: payment` takes one-time payments, the hosted page is the default, `success_url` is required for it, `client_reference_id` holds up to 200 characters, and a session expires after 24 hours unless set from 30 minutes up. Without `customer_email`, Checkout asks the buyer for one. With `customer_creation: if_required`, no Customer is made for a one-time payment ([create a session](https://docs.stripe.com/api/checkout/sessions/create), [metadata](https://docs.stripe.com/api/metadata)).
- **The events for a payment.** Fulfilment handles `checkout.session.completed` and `checkout.session.async_payment_succeeded`, checks `payment_status`, and must fulfil once even when called twice at the same moment. Only delayed payment methods complete as unpaid. With a webhook for the completed event, the hosted page waits up to 10 seconds for it before sending the buyer back ([fulfillment](https://docs.stripe.com/checkout/fulfillment), [session object](https://docs.stripe.com/api/checkout/sessions/object)).
- **Refunds.** A refund names a charge or a PaymentIntent and can't exceed what remains unrefunded. Partial refunds can repeat up to the original amount. Card refunds usually succeed at once but can fail later with `refund.failed`. Stripe keeps its processing fee ([create a refund](https://docs.stripe.com/api/refunds/create), [refund object](https://docs.stripe.com/api/refunds/object), [refunds guide](https://docs.stripe.com/refunds)). `refund.created` names the new refund, while `charge.refunded` gives only the running total ([charge object](https://docs.stripe.com/api/charges/object)).
- **No refund during a dispute** (*re-opened, confirmed*). Stripe's page says: "You can't issue a refund outside the dispute process while the dispute is open." A full refund settles an inquiry with no dispute fee ([how disputes work](https://docs.stripe.com/disputes/how-disputes-work)). A dispute names its charge always and its PaymentIntent only sometimes, and one payment can have more than one dispute ([dispute object](https://docs.stripe.com/api/disputes/object)). A lost dispute can rarely turn into a late win.
- **Dispute fees.** In the US a dispute costs $15 that isn't returned, and countering it costs $15 more, returned on a win ([dispute fees](https://support.stripe.com/questions/june-2025-pricing-updates-for-disputes)).
- **Keys.** Secret keys start `sk_`, restricted keys `rk_`, sandbox keys carry `_test_`, and live keys `_live_`. A live secret key is shown once. Stripe recommends one restricted key for each service ([keys](https://docs.stripe.com/keys)). The webhook secret starts `whsec_` and differs between test and live ([webhooks](https://docs.stripe.com/webhooks)).
- **A restricted key's permissions** (*re-opened, partly confirmed*). The reference maps creating and reading Checkout sessions to `checkout_session_write` and `checkout_session_read`, and reading, updating, and cancelling refunds to `charge_read` and `charge_write`. It has **no row** for creating a refund (`POST /v1/refunds`) ([permissions reference](https://docs.stripe.com/keys/permissions-reference)).
- **Selling credits** (*re-opened, confirmed*). Stripe's restricted-businesses list puts stored value in its restricted group, where Stripe approves case by case, and says: "Seller-maintained stored value or credits may be subject to limits." ([restricted businesses](https://stripe.com/legal/restricted-businesses)).
- **Receipts and tax.** Receipts are switched on in the dashboard and need no Customer object. Test payments never send automatic receipts ([receipts](https://docs.stripe.com/receipts)). Stripe Tax collects only where the account has a registration ([tax in Checkout](https://docs.stripe.com/tax/checkout/page)). Tax Basic costs 0.5% of each payment, and a US card payment costs 2.9% plus 30¢ ([pricing](https://stripe.com/pricing)).
- **Testing.** The card 4242 4242 4242 4242 pays, other published cards make a dispute or a refund that fails, and live mode must never be tested with real cards ([testing](https://docs.stripe.com/testing)).
- **Security headers.** Stripe lists Checkout's entries for pages that frame or script it ([security guide](https://docs.stripe.com/security/guide)). A redirect to the hosted page loads nothing from Stripe into our page.

## Not confirmed
- **The permission for creating a refund.** The reference has no row for it. By the pattern of the other refund rows it is `charge_write`, which also lets a key update charges. The builder confirms it by creating the restricted key and making one test refund with it.
- **How long Stripe remembers an idempotency key.** From memory it is 24 hours ([idempotent requests](https://docs.stripe.com/api/idempotent_requests), not opened). If so, the daily job's second try of an unanswered refund may come too late for the key to protect it. The page itself confirms the time, and M4d-6 should look for an existing refund with the refund row's ID in its metadata before sending again.
- **That a redirect needs no new security header.** CSP's `connect-src` and `frame-src` don't govern a top-level navigation, and a `form-action 'self'` policy may block a form post that redirects to Stripe in some browsers (from memory). The app's plan to set `window.location` avoids both. M4d-7's browser test confirms it.
- **That a sandbox restricted key starts `rk_test_`.** The keys page names `rk_live_` and not `rk_test_`. The builder sees the prefix when creating the key, and M4d-3's startup check accepts both shapes until then.
- **That a refund made in the dashboard sends the same events as one made through the API.** Both create Refund objects, and the guide doesn't say the events are identical. A test-mode dashboard refund confirms it. *Confirmed on December 16:* a $5 refund of a $10 test payment, made in the sandbox dashboard, reached the app, and the app took back 45 of the 90 credits.
- **Whether a reversal (a refund within about 2 hours) returns Stripe's fee.** The guide doesn't say clearly. The margin report treats the fee as kept.
- **Card-only payments.** Card payments are `paid` at completion by inference from the fulfilment guide. The app still checks `payment_status` and handles the later success event.
- **Events carry `livemode`,** from memory ([event object](https://docs.stripe.com/api/events/object), not opened). The session itself carries it, which the app reads.
- **Fastify's raw-body parser for one route,** from memory. M4d-4's test that every other route still parses as before confirms it.

## What only a real test-mode purchase can confirm (*for the builder*)
1. Create the restricted key with the permissions below, set both secrets on staging, turn `payments_on` on, and apply.
2. Buy the $10 pack with 4242 4242 4242 4242. Confirm that Stripe's page shows the pack and price, that it asks for an email, and that the browser comes back to the account page.
3. Confirm that the webhook answered 2xx in Stripe's event deliveries, and that the credits arrived once.
4. In Stripe's dashboard, resend the `checkout.session.completed` event. Confirm that the credits didn't change.
5. Spend one credit on a test job, then press Refund. Confirm that Stripe shows a refund of the unused share against the same payment, and that the restricted key was allowed to make it.
6. Buy again, and refund part of the payment from Stripe's dashboard. Confirm that the app took the matching share of credits. *Done on December 16: $5 of $10 took back 45 of 90 credits.*
7. Buy with Stripe's dispute test card. Confirm that the credits went back, that the Refund button is gone, and what winning the dispute with the test evidence does. *Done on December 16, except winning the dispute: the 235 credits went back 16 seconds after the payment, and the Refund button was gone.*
8. Turn the webhook endpoint off in Stripe, buy a pack, and wait a minute. Confirm that opening the account page adds the credits once and that the alert arrives. Turn the endpoint back on.
9. Buy with Stripe's inquiry test card, and close the inquiry. Confirm that the credits come back.
10. Leave Stripe's page without paying. Confirm that nothing was added and that the purchase later shows as expired.

## Settings the builder chooses in Stripe
- **The webhook endpoint:** a **Snapshot** destination (not Thin, which `constructEvent` doesn't read), on API version `2026-11-18.endive`, at `https://staging.steelman-argument.com/api/stripe/webhook`. Its events are the eight the service reads (`WEBHOOK_EVENTS` in `app/server/src/payments/webhook.ts`): `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired`, `refund.created`, `refund.updated`, `refund.failed`, `charge.dispute.created`, and `charge.dispute.closed`, and nothing else. A delayed payment that fails (`checkout.session.async_payment_failed`) needs no event: the purchase was never paid, so it adds no credits.
- **The restricted key:** Checkout Sessions write and Charges write (for refunds), and nothing more. The service also reads Checkout Sessions (December 16), which write access should cover. Add a read permission only if a later item retrieves another object. Name the key for the service, and add an access policy to the live key.
- **Emailed receipts:** turn on "Successful payments" and "Refunds" under the business's customer emails. This needs the business's public details, among them a privacy policy address. Refund emails may not reach a guest buyer, because Stripe sends them only to a Customer with an email.
- **Stripe Tax: off.** Turning it on would take tax settings, a registration in each place the builder must collect, a tax code for the credits, `automatic_tax` on each session, a billing address on Stripe's page, and 0.5% of each payment. With no registration it collects nothing.
- **Test mode or a sandbox:** staging uses the account's test mode or a sandbox made for it. Either way its keys carry `_test_`, its secret differs from live, and its events retry only three times. Live mode waits for the builder's release.

## Open questions
- **The law on prepaid credits that expire, and on sales tax.** Credits that expire after 12 months may fall under gift-card or consumer law, and digital goods may be taxed in some states. Stripe's list doesn't settle either. Someone qualified reads both before live payments.
- **The terms of service before classmates use test mode.** Test mode moves no real money, so terms may not be needed for staging. The builder decides whether classmates may try it before the terms exist.
- **Stripe's real fee for each payment.** The margin report uses the published 2.9% and 30¢. Reading the real fee from each payment's balance transaction needs another read permission and another request. The estimate is wrong for international cards and for reversals.
- **The new-buyer limit.** A cap on what a new buyer can spend in their first week is left to M4e, when there is something to spend credits on.
- **A dispute the builder loses.** The credits are already gone, and the $15 is lost. Whether a lost dispute should also suspend the account, or block future purchases, is open.

## Decision (*for the builder*)
*The builder writes the decision here after a test-mode purchase and refund on staging: the hosted page with Stripe's library as proposed, the exact version, and the restricted key's permissions as created.*

## Revisit if
- a test-mode purchase or refund on staging doesn't behave as described above;
- Stripe deprecates the library's top-level accessors or changes `constructEvent` in a release the app moves to;
- Stripe limits or refuses the account because it sells credits;
- the law read before live payments rules out expiry or calls for tax;
- the app sells a subscription or anything other than packs;
- refunds from the button are abused, or disputes become common.
