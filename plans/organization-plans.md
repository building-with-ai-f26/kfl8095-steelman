# Seats for an organization: a strategy note

> **This note is a draft that the builder hasn't accepted, and nothing in it is approved to build.** An agent wrote it on December 16, 2026 for M8-1 in [build-plan.md](build-plan.md), after the builder said that day: "Don't think of it as a school plan, think of it as an enterprise client plan. It could be a company or a school or a law firm or a whatever. Someone who wants several seats in a private space." It replaces an earlier draft written for schools only, and keeps that draft's school research in [decision record 011](decisions/011-organization-plans.md). The agent contacted no one. In this note, **read** marks something a live page said on December 16, *from memory* marks what wasn't checked, and everything else is the agent's inference.

## The idea

One buyer pays for several seats in a private space. The buyer may be a team in a company, a school or one class, a law firm, a nonprofit, or a public office. The people in the space use Steelman as they do today, and their AI is paid from one pool that the buyer funds. Everyone outside a plan keeps the free app and buys their own credits, as now.

## What the app has, and what a plan would need

**What exists today** (read in the code on `main`, December 16):
- **Private spaces with three roles.** An Owner makes the space private or public, and Admins rename it, add people by username, remove members, and switch a member between Admin and Member (`app/shared/src/policy.ts`, `SPACE_POLICY`). The Owner can't leave, and nobody can take over the Owner's role.
- **Invitations by email, but only to a board.** The `invite` table (migration 0033) names a board, a role, and an address, and it lasts 7 days. A space takes people by username only.
- **AI switches at three levels.** A space has `ai_on`, `ai_checks`, and `ai_drafts`, a board has `ai_on`, and a person has `ai_on` (migration 0022).
- **Credits for each person only.** `credit_account` is keyed by account, and a space holds none (architecture.md Q1, decided December 10). Packs are one-time Stripe Checkout payments with no Stripe Customer and Stripe Tax off (decision record 008).
- **A change log for a space.** `space_change` records members added, roles changed, AI switched, and similar events. As far as the code shows, no screen lists it.
- **Download your data and account deletion,** for one person at a time.

**What is missing:**
- A **plan** that belongs to a space, with a buyer, a start, and an end.
- A **seat count**, and a **seat list** where an Admin adds and removes people, including by email address.
- A **shared pool of credits** that members spend before their own, which changes the rule that a space holds no credits.
- A **billing contact,** a Stripe Customer, **invoices** or receipts the buyer can download, and a subscription or invoice path in record 008.
- **What happens when a plan ends.** Nothing should be held hostage: the space, its boards, and everyone's writing stay readable and exportable, and only the pool stops being refilled.
- **Who owns content when someone leaves.** Today a board in a space opens to the space only while its Owner is still a member (`app/server/src/access.ts`, M3d-34), so a departing employee's boards drop out of the team's view. An organization would want the space's Owner or Admins to take over such a board, and an Owner who can hand the space to someone else.
- **An export of a whole space,** which a buyer leaving Steelman would ask for.

## How credible products sell seats

Read live on December 16, 2026, except where marked.

| Product | Seat price (monthly / yearly) | Minimum | Adding and removing seats | Shared AI | Admin controls | Education or nonprofit |
|---|---|---|---|---|---|---|
| Notion | Plus $10, Business $20 a seat a month; "save up to 20%" yearly (**read**) | None stated | An added member is charged pro rata; a removal takes effect next cycle, and a paid seat can be refilled free until then (**read**) | Business includes 1,500 Standard credits a seat a month (**read**) | SAML, SCIM, and audit log on Enterprise (**read**) | Plus free to one student or educator (**read**) |
| Slack | Pro $8.75 / $7.25, Business+ $18 / $15 a user a month (**read**) | None stated | Pro rata for added members; inactive members (28 days) are credited back (**read**) | AI tiers by plan (**read**) | SAML on Business+ (**read**) | Discounts on application (**read**) |
| Linear | Basic $10, Business $16 a user a month yearly (**read**) | None stated | Monthly: added users wait for next month and removals get no credit. Yearly: pro rata charges and credits (**read**) | Some agents billed by use (**read**) | SAML, SCIM, audit log on Enterprise only (**read**) | 75% off for university staff and nonprofits (**read**) |
| Figma | Professional full seat $16; Organization $55, yearly only (**read**) | None stated | Organization charges yearly up front and prorates added seats (earlier draft, **read** December 16) | Each seat has monthly AI credits; extra credits are shared by the team (**read**) | SCIM on Enterprise (**read**) | Free to schools (**read**) |
| GitHub | Team $4, Enterprise $21 a user a month (**read**) | None stated | Prorated (*from memory*) | Shared Actions minutes by plan (**read**) | SAML on Enterprise; audit log on all (**read**) | Free to students, teachers, and schools (**read**) |
| Claude | Team standard $25 / $20 a seat; Enterprise $20 a seat plus use at API rates (**read**) | Team 2 to 150; Enterprise 20 (**read**) | Not read | Team pools up to $500 of API credit a month; Enterprise sets spend limits (**read**) | SSO on Team; SCIM, audit log, and retention on Enterprise (**read**) | A university-wide plan, priced on request (**read**) |
| ChatGPT | Business $25 / $20 a seat (**read**, help center) | One seat (**read**) | Not stated (**read**) | Workspace credits beyond the included use (**read**) | Not stated on the pages read | Up to 75% off for nonprofits; Edu priced on request (**read**) |

**What this says for Steelman.** Every product prices a seat by the month, offers yearly billing, and keeps single sign-on, SCIM, and an audit log for its top tier. Adding a seat is charged pro rata, and removing one takes effect at the next bill. AI is increasingly sold as credits that a workspace shares, which is what Steelman already sells. Schools usually pay nothing for collaboration tools, and a course tool is the exception (the school research is in record 011).

## One recommended price

**$10 a seat a month, with 99 credits a seat in the space's shared pool, and at least 5 seats.** Yearly billing is the same price paid for 12 months at once, with no discount.

The arithmetic, from `app/server/src/payments/packs.ts` and `pricing.ts`:
- **Never more per credit than a pack.** The cheapest credit sold is the $50 pack's: 5,000¢ ÷ 495 = 10.10¢. A seat sells 1,000¢ ÷ 99 = 10.10¢, the same.
- **The AI is covered by the rule in the code.** The price guard requires each job's cost cap to be no more than what its credits bring in after Stripe's 2.9% and 30¢ and the 2% allowance. The tightest cap is the evidence check's 9.5¢ for 1 credit. Five seats bring in 5,000 − 145 − 30 − 100 = 4,725¢ for 495 credits, which is 9.545¢ a credit, exactly the $50 pack's figure, so every cap and the 3× multiplier hold as they do today. One seat alone would bring in 9.30¢ a credit, under the 9.5¢ cap, which is why there is a minimum. Three seats would bring in 9.505¢, too close to the cap.
- **What a seat costs us.** If every credit hit its job's cost cap, 99 credits would cost $9.41 against the $9.45 a seat brings in. At the estimated averages in `prices.ts`, 99 credits spent on researched drafts cost about $1.30 to $2.10.
- **A yearly discount isn't possible on these terms.** Two months free would sell a credit for 8.4¢, under the 9.5¢ cap.

Each number assumes the placeholder packs and the estimated costs in `prices.ts`. Record 007's evaluation replaces both before production, and the seat's credits would move with the cheapest pack.

**A monthly seat is a better base than a school term, and the agent agrees with the coordinator.** A month fits a company, a firm, and a nonprofit, needs no school calendar, and ends by cancelling. **A class that needs one term** buys 4 months and cancels, or pays for 4 months at once. Its space and boards stay when the plan ends.

**Why a buyer pays the same rate as packs.** People don't each buy a $10 pack to use part of it, the pool lets a heavy user borrow a light user's share, one person pays, and the buyer gets the seat list and the controls. Steelman earns from the AI margin the multiplier already builds in, not from a seat fee.

## What different buyers ask for

| Need | When | Why |
|---|---|---|
| Terms of use and an order form (M-11) | **First customer** | Nobody pays without terms. **For a lawyer** |
| A privacy page true for plans, saying the buyer sees the seat list and credit counts, never anyone's writing | **First customer** | The privacy page must stay true (AGENTS.md) |
| Receipts and invoices with the buyer's name | **First customer** | Every product compared gives them |
| What happens when a plan ends, and a space export | **First customer** | Data is never held hostage |
| A data processing agreement, and the list of processors (Google Cloud, Resend, Stripe, PostHog, the AI provider) | Later, when a company or school asks | Common in company purchases (*from memory*). **For a lawyer** |
| Confidentiality for a law firm: that AI providers see a board's text, retain nothing, and don't train on it | Later, before a firm uses AI | Privilege may depend on it. **For a lawyer.** ai-buildout.md lists routing only to providers that don't train as *not checked* |
| An audit log an Admin can read | Later | `space_change` is a start |
| A security questionnaire (a company's own, or a school's HECVAT) | Later | Needs the re-review below first |
| Single sign-on (SAML), SCIM, a data retention setting, a learning-system link | Only if a contract asks | Every product compared keeps them for its top tier |

## The security level

The project's security is set for a class trial. The November 18 review of the deployment trust boundary ([deployment-trust-boundary.md](reviews/deployment-trust-boundary.md)) kept three known gaps "for the class trial" and says to review again before access widens beyond the class. Public spaces had their own re-review on November 27. **Selling seats to an outside organization widens access, so it waits for a new security review,** and for production payments, which today wait on record 008's sandbox steps and record 007's measured prices. A first slice on staging with Stripe's test mode doesn't widen access, so it can come first.

## A first slice, for staging with Stripe's test mode

These are **drafts** in [build-plan.md](build-plan.md), M8, and they wait for the builder's answers below. A space's Owner buys a plan with a test card, sees the seat list and the pool, and cancels. No real customer is involved.

## The builder's decisions

1. **The price.** Recommendation: $10 a seat a month, 99 pooled credits a seat, at least 5 seats, and yearly at the same rate.
2. **Who takes a seat.** Recommendation: every member of the plan's space, the Owner and Admins included, as Notion and Slack count them; a seat added is charged pro rata, and a removal takes effect at the next bill.
3. **The pool.** Recommendation: members spend the pool before their own credits, only in that space, and each month's credits last 12 months as a pack's do, even after the plan ends.
4. **How a buyer pays first.** Recommendation: a Stripe subscription by card in test mode, which reopens record 008, with invoices and purchase orders left until a buyer asks.
