# 011. How an organization pays for seats in a private space

**Status:** proposed. This is a draft that the builder hasn't accepted, and nothing in it is approved to build. · **Date:** 2026-12-16 (draft) · **Details:** [organization-plans.md](../organization-plans.md) (the strategy), [build-plan.md, M8](../build-plan.md#m8-seats-for-an-organization), [decision record 004](004-auth-better-auth.md), [decision record 008](008-payments.md)

> **This record is a draft.** An agent wrote it on December 16 from live pages, the plans, and the code, for M8-1. It replaces a draft written the same day for schools only, after the builder said: "Don't think of it as a school plan, think of it as an enterprise client plan." Nothing was tried against Stripe, because the agent creates no account and reads no key. No one was contacted. The terms, any data agreement, confidentiality, and tax need a lawyer, and this record names them without deciding them.

## Context
Today the only money Steelman takes is a person buying their own AI credits: three one-time packs through Stripe's hosted Checkout page, with no subscription, no Stripe Customer, and Stripe Tax off (record 008). Each person pays for their own AI, and a space holds no credits (architecture.md Q1, K-04). A space has one Owner, Admins, and Members (G-03). Sign-in is Google or a 6-digit code by email (record 004).

An organization plan is a second way to pay: one buyer pays for several seats in a private space, and the people in it share a pool of credits. The buyer may be a company team, a school or one class, a law firm, a nonprofit, or a public office. Record 008 says it is reopened when "the app sells a subscription or anything other than packs", and a plan is both.

## Options
| Option | For | Against |
|---|---|---|
| **A Stripe subscription with a quantity of seats, by card** (proposed for the first slice) | Every product compared bills seats monthly or yearly. Stripe prorates a change of quantity by itself and renews by itself (**read**, earlier draft). Cancelling ends it with no call | It adds Stripe Billing's fee, 0.7% of its volume (**read**, earlier draft), and the subscription's events and states (`past_due`, `canceled`) to the webhook |
| A plan paid once for a fixed period, through Checkout or a one-off invoice | No subscription, nothing renews by itself, and it reuses 008's Checkout path | Adding seats is a second purchase, and a company expects a monthly bill |
| Invoices only, made by the builder in Stripe's dashboard | No code for the first contract | A buyer waits for the builder, and the app learns of a payment only if the builder records it |

## What is proposed (*for the builder*)
1. **A plan** belongs to one private space and one buyer, the space's Owner or a billing contact the Owner names. It has a number of seats and a start date, and it runs month to month or year to year until it is cancelled.
2. **A seat** is a member of the plan's space, the Owner and Admins included. An Admin adds and removes seats from a seat list. A seat added mid-month is charged pro rata, and a removal takes effect at the next bill, as Notion and Linear do (**read**). When the seats are full, nobody new joins the space until a seat is added.
3. **The price** is $10 a seat a month with 99 credits a seat, and at least 5 seats. That is the $50 pack's price for one credit, and 5 seats bring in what the $50 pack does after Stripe's fee, so the price guard's numbers hold (organization-plans.md, "One recommended price"). The seat's credits move with the cheapest pack.
4. **The pool is the plan's, not a person's.** The ledger gets a second kind of account, the plan's. A member spends from the pool before their own credits, and only on that space's boards. A person's own bought credits are never touched by a plan. Each month's credits last 12 months, as a pack's do.
5. **When a plan ends,** nothing is held hostage. The space, its boards, and everyone's writing stay as they are, readable and downloadable. The pool is no longer refilled, and what is left in it lasts until it expires. Members keep their accounts and their own credits.
6. **When someone leaves,** their writing stays on the boards under their name, as it does today. A board they owned stays open to the space, and the space's Owner or an Admin can take it over. The Owner can hand the space to another member.
7. **What the buyer sees:** the seat list, each seat's credits spent, and the plan's bills. Never anyone's writing, votes, or assessments beyond what their own role already shows.
8. **Tax.** Stripe Tax stays off until a lawyer or accountant says otherwise. A tax-exempt buyer is marked `exempt` on its Customer, and the builder keeps its certificate, because Stripe doesn't check one (**read**, earlier draft).

## What changes in record 004
Nothing for the first customers. The emailed code works for any organization's address, and Google sign-in works for one on Google Workspace. Single sign-on through an organization's own system (SAML) and SCIM stay reasons to revisit 004, built only when a contract asks. Whether Better Auth's single sign-on support would cover them is *from memory* and wasn't checked.

## What changes in record 008
- **"Anything other than packs" is reached,** and this record answers it.
- **A Stripe Customer exists for a plan's buyer,** with its name, billing email, and tax status. A person who buys packs still gets no Customer.
- **New events.** The webhook adds the subscription's and its invoices' events. The exact list is written with the backlog.
- **New key permissions.** The restricted key needs Customers, Subscriptions, and Invoices. That is the builder's step in Stripe (AGENTS.md §5).
- **Refunds.** The 14-day Refund button stays for packs. A plan is refunded by the builder in Stripe's dashboard.

## The school research, kept short
Read on December 16 by the earlier draft. Tools sold for a course charge students $35 a term (Top Hat) or $39 a course (Packback), or let an instructor set $5 to $25 a student (Perusall). Piazza charges an instructor $379 a term for up to 400 students and a department $9,000 a year. Kialo Edu, the closest product to Steelman, is free and funded by a foundation. Notion, Figma, and GitHub are free to students and educators. A school pays against a purchase order with 30 days or more, often by bank transfer or check, which Stripe's `send_invoice` invoices handle with a purchase order number in a custom field. A school may ask for EDUCAUSE's HECVAT questionnaire, an accessibility statement, and a data agreement covering student records under FERPA, which is **for a lawyer**. A class fits the monthly plan by buying the months of its term.

## Read on December 16, 2026
Opened that day by this draft: [Notion pricing](https://www.notion.com/pricing), [Notion members and billing](https://www.notion.com/help/members-and-billing), [Slack pricing](https://slack.com/pricing), [Slack's fair billing policy](https://slack.com/help/articles/218915077-Slacks-fair-billing-policy), [Linear pricing](https://linear.app/pricing), [Linear billing](https://linear.app/docs/billing-and-plans), [Figma pricing](https://www.figma.com/pricing/), [GitHub pricing](https://github.com/pricing), [Claude pricing](https://claude.com/pricing), [ChatGPT pricing](https://chatgpt.com/pricing), and [ChatGPT Business](https://help.openai.com/en/articles/8792828-what-is-chatgpt-business). The earlier school draft opened Kialo Edu, Packback (through the search engine's copy), Perusall, Top Hat, Piazza, Notion and Figma for education, GitHub's Campus Program, and Stripe's pages on quantities, prorations, adjustable quantity in Checkout, collection methods, invoice custom fields, bank transfers, tax-exempt customers, and fees.

## Not confirmed
- How Claude's and ChatGPT's team plans bill a seat added mid-month. Their pages didn't say.
- GitHub's proration, which is *from memory*.
- That a law firm would accept AI providers seeing a board's text, and whether OpenRouter can route only to providers that keep nothing (ai-buildout.md lists this as not checked).
- That Better Auth can sign in through SAML (*from memory*).

## Decision (*for the builder*)
*The builder writes the decision here after answering the four questions in organization-plans.md.*

## Revisit if
- a buyer refuses a plan that renews by itself, or asks to pay by invoice and purchase order;
- a contract demands single sign-on, SCIM, or a learning-system link, which reopens record 004;
- a lawyer finds that a plan's data or an AI provider's access needs terms the design doesn't allow;
- the packs or the measured costs change, so 99 credits for $10 no longer matches the cheapest pack or the price guard.
