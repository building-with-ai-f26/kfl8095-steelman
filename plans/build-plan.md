# Steelman build plan

**Status:** draft for review (Nov 11, 2026), revised the same day by an independent review (M0's backlog, machine-checked "done when", no previews); the builder approved the revisions that day. Goes with [architecture.md](architecture.md); feature IDs are from [features.csv](features.csv). On December 10 the builder asked for finished items to be compressed: each finished milestone keeps its items' rows, marks, and feature IDs, and the full text is in Git history (`git show 4defc82:plans/build-plan.md`).

## How to read this

- **Each milestone ships something people can use.**
- **Agents build it, one backlog item at a time, mostly unattended** (architecture.md §8). A milestone's **backlog** is its ordered list of items, each one pull request. An item in a backlog is approved to build; anything else needs the builder first. M0's backlog is below. Each later milestone's backlog is written when the one before it finishes, as its own pull request for the builder to approve, because by then the code will say more than a guess made today.
- **"Done when" has two parts.** *Machine:* tests that run on every pull request, so an agent knows by itself whether it's finished. *Person:* the few checks only a human can make, batched at the end of the milestone.
- **Who merges** (Q18): the builder merges M0's pull requests. From M1, a pull request merges itself when every check is green and it touches nothing protected; production releases always wait for the builder.
- **Sized by scope, not hours** (Q2). Size is a rough count of pull requests, each small enough to explain (AGENTS.md rule 2).
- **Running cost** is per month, for hosting only. AI is paid by users through credits (Q1). Figures marked *unverified* in architecture.md are estimates.
- **Order inside the MVP:** the riskiest part first (M0), then the core loop for one group (M1), then what launch needs (M2). T3 follows in five parts, M3a to M3e.

## Overview

| Milestone | Ships | Features | Size | Hosting cost |
|---|---|---|---|---|
| **M0. The risky slice** (Build 2) | Two browsers on one laptop voting on the same board; held-still order, the pill, Update, offline queue; the test suite everything later depends on | B-01, B-02, B-03, B-05, M-02; first part of M-01 | 7 PRs | $0 (local) |
| **M1. One group, for real** | Pod 6 builds a steelman together at `app.steelman-argument.com` | All of T1, plus the privacy parts of M-07 and M-08 | 14 PRs | ~$15–20 |
| **M2. Ready to launch** | Other pods and classes can join; moderation, phones, accessibility, the list | The rest of T2 | 12 PRs | ~$15–20 |
| **M3a. Structure and history** | Combine, separate, undo, history | A-07, A-10, C-02, C-03, J-03, J-04, J-05 | ~8 PRs | unchanged |
| **M3b. Conversation and sharing** | Comments, invites by username, closing a board | B-06, D-01, F-02, H-01, I-01, I-05 | 14 PRs | unchanged |
| **M3d. Feel, finding, and the address** | Cards that shuffle, columns you can hide, a polished app, an icon, the bare address, search, your statistics, usernames that can change, profiles, and private and public spaces; then map contours on the canvas, a canvas that drifts as you scroll, boards that draw themselves when they open, Home on a canvas, a sign-in map that tours the spaces' colors, communities to explore, and hex keys for the two axes | M-05, M-15, A-01, A-02, A-03, A-04, A-05, A-06, A-08, A-10, B-01, B-02, B-05, B-06, E-01, E-03, E-04, E-05, E-07, E-08, G-01, G-02, G-03, G-04, G-05, G-07, H-02, J-05, L-01, L-03, L-04, L-09, M-02, M-06, M-07, M-08, M-13, M-14, B-07, E-06, J-06 | 47 PRs | unchanged; more if the re-review before public spaces asks for T4's load balancer |
| **M3f. Cleanups** | Checks that pass or fail for a reason, a true feature audit, and a tidy repository and prototype | — | ~5 PRs | $0 |
| **M3c. AI evidence check, paid by credits** | Space admins buy credits; boards that turn it on get AI checks | K-01, K-02, K-04 | ~8 PRs | +~$0–2; AI and payment fees passed on |
| **M3e. Invitations and email** | Invitations by email, the daily email, and notification settings | H-01, H-05, L-07, M-07 | 6 PRs | unchanged; Resend's $20 plan if email passes 100 a day |
| *Before public communities (T4)* | *Not planned in detail* | *G-xx, A-09, H-04, I-02–I-04, …* | — | *~$100–200* |

---

## M0. The risky slice (Build 2, due Nov 16)

**Shipped:** the riskiest part first. Two browsers on one laptop vote on the same board, every reader's order holds still until they press Update, and a simulation and a soak run check the rules.

| # | Item |
|---|---|
| M0-1 ✅ done | **Toolchain and the one command** |
| M0-2 ✅ done | **The rules** |
| M0-3 ✅ done | **Schema and invariants** |
| M0-4 ✅ done | **The write path and the API** |
| M0-5 ✅ done | **The simulation** |
| M0-6 ✅ done | **The board screen** |
| M0-7 ✅ done | **Soak run and the guards** |

**Cost:** $0.

---

## M1. One group, for real (T1)

**Ships:** the core loop, deployed, for Pod 6.

| # | Item |
|---|---|
| M1-1 ✅ done | **Mutation testing** |
| M1-2 ✅ done | **Sign-in by email code, sessions, usernames** (L-01) |
| M1-3 ✅ done | **Google sign-in, through a fake provider** (L-01) |
| M1-4 ✅ done | **The sign-in screens** (L-01) |
| M1-5 ✅ done | **Roles and link sharing** (H-02) |
| M1-6 ✅ done | **New steelman** (F-01) |
| M1-7 ✅ done | **Links** (M-06) |
| M1-8 ✅ done | **Sources, on the server** (C-01) |
| M1-9 ✅ done | **Card details: evidence, credibility, assessing** (A-02, B-03, B-04, C-01) |
| M1-10 ✅ done | **The card menu** (A-12) |
| M1-11 ✅ done | **Strongest case** (E-01) |
| M1-12 ✅ built, waiting for the builder | **Download your data and Delete account** (M-07) |
| M1-13 ✅ drafted, waiting for the builder | **The privacy page and analytics on the app** (M-07, M-08) |
| M1-14 (split Nov 16: a, the service in a container ✅ built; b, Terraform ✅ applied Nov 17; c, the workflows ✅ built; d, the monthly restore test, split off Nov 17: it needs a production account that may clone and delete databases) | **Infrastructure and delivery** |

**Still open:** M1-14d, the monthly restore test. It needs a production account that may clone and delete databases (architecture.md, "Do the backups work?").

**Done Nov 14.** What the infrastructure (M1-14) and Google sign-in need. None of it is secret: Google's client secrets and Resend's API keys are kept by the builder, and reach the service through Secret Manager.

| | Staging | Production |
|---|---|---|
| GCP project (billing linked) | `steelman-staging` (1072423828337) | `steelman-production` (1029089358609) |
| Google OAuth client ID | `1072423828337-8lva9oad7kqnae9gbsahds99d2m9qr5h.apps.googleusercontent.com`, also used locally | `1029089358609-f0m56dpc56ulpq5vm0l5nct16klg2ope.apps.googleusercontent.com` |
| Its redirect addresses | `http://localhost:5173/api/auth/callback/google`, `https://staging.steelman-argument.com/api/auth/callback/google` | `https://app.steelman-argument.com/api/auth/callback/google`, and `https://steelman-argument.com/api/auth/callback/google` once the move in M3d-12 is made |

Google's consent screen is in Testing, so only the test users added there can sign in with Google until it's published. Search Console has verified `steelman-argument.com`, and Resend has verified it for sending (from `send.steelman-argument.com`, through Cloudflare). GitHub: `main` requires the two `npm run check` jobs and the protected-files check's "builder approval" status (a pending status rather than a failed run since Nov 15), auto-merge is on, and the `production` environment needs the builder's approval. The DNS records for Cloud Run come with M1-14, when the services exist.

**Cost:** about $15–20 a month: production Cloud SQL ~$9–10 (not yet confirmed from Google's pricing page), Cloud Run ~$0–5, staging's database stopped except around deploys (~$2), domain ~$1, Resend and PostHog free tiers.

---

## M2. Ready to launch (T2)

**Ships:** a version you can open to other pods and classes.

| # | Item |
|---|---|
| M2-1 ✅ done | **Viewer and Editor, and the full matrix** (H-03) |
| M2-2 ✅ done (split Nov 17: a, faded controls; b, the people list) | **Roles on the screen** (H-03, H-02) |
| M2-3 ✅ done | **Report** (J-01) |
| M2-4 ✅ done | **Hide and restore** (J-02) |
| M2-5 ✅ done | **"Edited", with the votes before** (A-06, Q22) |
| M2-6 ✅ done | **Rate limits** (architecture.md §7) |
| M2-6a ✅ done | **Make the sign-in email limit hold under concurrency** (L-01) |
| M2-7 ✅ done | **The list** (E-03) |
| M2-8 (split Nov 21: a, Sign out and the analytics switch, ✅ done; b, the ways in, as Notion (Nov 22: no Connect or Disconnect), ✅ done; c, change email, its design approved Nov 22, as Notion, with a note to the old address, ✅ built, waiting for the builder) | **The account card** (L-04, M-07) |
| M2-9 ✅ done | **The tour** (L-02) |
| M2-10 ✅ done | **Phones** (M-03) |
| M2-11 ✅ done | **Accessibility, every screen** (M-04) |
| M2-12 ✅ done | **Server events** (M-08, M-07) |
| M2-13 ✅ done | **Review the deployment trust boundary** (M1-14 follow-up) |

**Cost:** unchanged, about $15–20 a month.

---

## M3. Enhance (T3), in six parts

Each part ships on its own. M3a and M3b came first. On November 24 the builder set the order of the rest: M3d, then M3e, then M3c, which is last because it involves money. On December 1 the builder moved M3c ahead of M3e. On December 10 the builder added M3f, cleanups, to come before M3c's app work, and asked to explore M3c's AI features in the prototype first.

### M3a. Structure and history

| # | Item |
|---|---|
| M3a-1 ✅ built | **A way back from every screen** (M-13, a new feature row, next to M-06 links) |
| M3a-2 ✅ built | **Options: add, rename, delete** (A-07) |
| M3a-3 ✅ built | **Can't open it?** (C-02) |
| M3a-4 ✅ built | **History** (J-03) |
| M3a-5 ✅ designed | **Combine and separate: the design** (A-10) |
| M3a-6 ✅ built | **Combine and separate on the service** (A-10, J-05) |
| M3a-7 ✅ built | **Combine and separate on the board** (A-10, J-05) |
| M3a-8 ✅ built | **Undo a combine from History** (J-04) |
| M3a-9 ✅ built | **A friendlier "no access" screen** (H-02, M-06) |

### M3b. Conversation and sharing

| # | Item |
|---|---|
| M3b-1 ✅ done | **Question wording hints** (F-02) |
| M3b-2 ✅ done | **Board settings: rename the question** (I-01) |
| M3b-3 ✅ done | **Closing on the service: now, at a set time, and reopening** (I-05) |
| M3b-4 ✅ done | **Closing in the simulation** (I-05) |
| M3b-5 ✅ done | **The closed board for readers** (I-05) |
| M3b-6 ✅ done | **The Owner's closing controls in Settings** (I-05) |
| M3b-7 ✅ done | **Invite by username, and Remove** (H-01) |
| M3b-8 ✅ done | **Comments on the service: the table, adding, and deleting your own** (D-01, M-07) |
| M3b-9 ✅ done | **Replies, resolving, and the limit, on the service** (D-01) |
| M3b-10 ✅ done | **Comments reach every reader** (D-01) |
| M3b-11 ✅ done | **The speech bubbles and the comments panel: read and add** (D-01) |
| M3b-12 ✅ done | **Reply, resolve, and delete your own comment, on the board** (D-01) |
| M3b-13 ✅ done | **Links to a comment** (D-01, M-06) |
| M3b-14 ✅ done | **Hide and restore a comment** (D-01, J-02) |

**Not in M3b, noted while writing this:** "Look around first", which would let signed-out people read; asking the owner for access from the no-access card (H-04, T4), so that card keeps its wording; a closing date on New steelman, so a board gets one only from Settings; reporting a comment (J-01's gap stays, and it needs a table of its own); editing your own comment, @mentions, and assigning (Google Docs has all three; the prototype and the comment entity have none); the comment count on the list; username suggestions, a way to leave a board, and anyone but the Owner inviting; changing who has access on a closed board, and hiding a comment on one, which the policy refuses until the board is reopened; Space, How it runs, and Who's weighed in in Settings (T4); deleting a board, which is in no feature list (the audit); the decision record, "Decided:" on the list, and decision emails (I-06, T5); the double-barreled hint and a dismiss control on hints; the fading vote words. Two things found on the way: Share's "Link to this steelman" copies the open version's address, not the board's (`Sharing.tsx`), where Google Docs' Copy link always copies the document's; and the privacy page promises to tell signed-in people when a change affects what is kept, but the app has no way to do that yet (M3b-8 asks the builder).

**Cost:** unchanged.

### M3d. Feel, finding, and the address

**Standing decisions.** These decisions from November 24 and 26 still shape the app:
- The settle curve is approved, with an overshoot of about 4 percent, a little more than the 2 percent first proposed.
- Only Update reorders the board. When the reader presses Update (the pill that reshuffles the board), the cards move to the new order. Other people's votes never move a card on their own, so M-02's held-still order stays. The reader's own add, delete, combine, and separate add no new reordering. Their motion in M3d-4 and M3d-7 only animates the layout change that the app already makes at that moment today, and it waits on question 7.
- No card travels across rows or columns. Combining and separating settle in place, inside one column (M3d-7).
- Spaces have settings, and a space's owner chooses whether it is private or public. Each space has one Owner, the person who created it, as each board has one Owner. No one can demote or remove the Owner, and only the Owner changes the space's visibility, as only a board's Owner changes General access. Admins manage the members. A private space is found and opened only by its members. Any signed-in Steelman account can find a public space and join it. Signed-out reading stays out.
- Any signed-in account may create a space.
- Any signed-in account may open a person's profile. A profile lists only contributions on boards where the viewer already has a role, through a `board_member` row (including the one recorded when the viewer first opened a board by its link) or through a space (M3d-18 onward). A board the viewer could reach only by a link they haven't opened never appears, so nothing on a private or link-only board leaks.
- Usernames can change, and that is built before profiles (M3d-15).
- Spaces have an Owner, Admins, and Members. A Moderator role waits for public communities.
- No one but the person sees points or counts of the votes they earned (L-05).
- Cards still move for the reader's own add, delete, combine, and separate, as they do today; only other people's changes wait for Update.
- For the look, the builder chose map contours (style idea 1), a canvas that drifts as you scroll (4), a board that draws itself when it opens (5), Home and a space's page on a canvas (8), a sign-in page on a map that tours the spaces' colors, communities to explore on Home, and a hex key for the importance axis, with an equivalent still to be designed for the articulation axis.
- The builder didn't choose a landform for each space (2), terrain shaped by votes (3), a ripple when someone votes (6), the space's color on the dark headers (7), the display cut of the serif (9), an example board beside the sign-in form, choosing your own canvas, canvas tiles in a light sidebar, the evidence strip, banner miniatures, and the scale-bar, wedge, rank-number, and wire treatments of the axes.

| # | Item |
|---|---|
| M3d-1 ✅ done | **The app's icon** (M-05) |
| M3d-2 ✅ done | **A motion system: a settle curve, play, FLIP, and wires that follow** (M-15) |
| M3d-3 ✅ done | **Cards shuffle into the new order on Update** (B-05, M-02, M-15) |
| M3d-4 ✅ done | **Cards arrive, and your deleted version gives up its place** (A-03, A-05, A-06, J-05, M-15) |
| M3d-5 ✅ done | **Rows unfold and fold, and card details open and close** (A-04, A-02, M-15) |
| M3d-6 ✅ done | **Hide a column, or show only one** (A-08, M-15) |
| M3d-7 ✅ done | **Combining and separating settle in place** (A-10, J-05, M-15) |
| M3d-8 ✅ done | **A vote presses, the number rolls, and others' changes are marked on Update** (B-01, B-02, B-06, M-02, M-15) |
| M3d-9 ✅ done | **Board and Strongest case zoom, and a board opens from its miniature** (E-07, E-01, M-15) |
| M3d-10 ✅ done | **A polish pass on the board** (A-01, A-02, M-14, M-15) |
| M3d-11 ✅ done | **A polish pass on Home, New steelman, Your account, and the privacy page** (E-03, L-04, M-13, M-15) |
| M3d-12 ✅ done | **Production at steelman-argument.com, drafted** (M-08, M-06) |
| M3d-13 ✅ done | **Search and sort your steelmen, with comment counts** (E-03, E-04, E-05) |
| M3d-14 ✅ done | **Your statistics, shown only to you** (L-09) |
| M3d-15 ✅ done | **Change your username** (L-04) |
| M3d-16 ✅ done | **Profiles, with bylines that link to them** (L-03, L-04) |
| M3d-17 ✅ done | **Spaces on the service: create, members, roles, and the private setting** (G-03, G-04) |
| M3d-18 ✅ done | **Boards in a space: "Everyone in the space"** (G-04, G-05, H-02, M-07) |
| M3d-19 ✅ done | **Spaces on screen: the sidebar, the space card, and finding boards in your space** (G-01, G-02, G-05, E-08) |
| M3d-20 ✅ done | **Public spaces: find them and join** (G-07, G-01, G-05) |
| M3d-21 ✅ done | **Map contours on the canvas** (M-05, G-02, A-01) |
| M3d-22 ✅ done | **The canvas drifts as you scroll** (M-15, A-01) |
| M3d-23 ✅ done | **A board draws itself when it opens** (M-15, A-01, E-07) |
| M3d-24 ✅ done | **Home and a space's page on their canvas** (E-03, E-06, G-02, G-05) |
| M3d-25 ✅ done | **Sign-in on a map that tours the spaces** (L-01, M-05, G-02) |
| M3d-26 | **Communities to explore on Home** (G-07, E-03, G-05) |
| M3d-27 ✅ done | **Hex keys for importance and articulation** (B-06, B-07) |
| M3d-28 ✅ done | **Better Auth past its change-email advisory** (L-04, L-01) |
| M3d-29 ✅ done | **Browsers always come back over https** (M-07) |
| M3d-30 ✅ done | **Smaller downloads, and a real limit on the database disk** (M-06) |
| M3d-31 ✅ done | **Staging deletes what it promises to delete** (M-07) |
| M3d-32 ✅ done | **One email address, one account** (L-01, L-04) |
| M3d-33 ✅ done | **Deleting an account hands spaces and boards to the right people** (M-07, G-04) |
| M3d-34 ✅ done | **Only a public space's Admins put boards in it, and a board leaves with its Owner** (G-05, H-02, G-04) |
| M3d-35 ✅ done | **Removal from a space sticks** (G-04, G-07) |
| M3d-36 ✅ done | **The builder can suspend an account and make a space private** (J-06, a new row; L-01) |
| M3d-37 ✅ done | **A new version of the privacy page, checked against what the app does** (M-07, M-08) |
| M3d-38 ✅ done | **An invite makes someone who joined by themselves an heir** (G-04, M-07) |
| M3d-39 ✅ done | **A space deleted with its Owner keeps no member rows** (M-07, G-04) |
| M3d-40 ✅ done | **Share tells the truth when a board's Owner isn't in its space** (H-02, G-05) |
| M3d-41 ✅ done | **Remove from a space asks first** (G-04, G-07) |
| M3d-42 ✅ done | **Better Auth's own routes refuse a suspended account's session** (J-06, L-01) |
| M3d-43 ✅ done | **A board can't stay shared with a space that goes public** (G-07, G-05) |
| M3d-44 ✅ done | **A public space's Home offers New steelman only to people who can post there** (G-05, G-07) |
| M3d-45 ✅ done | **The privacy page says "steelmen" and promises nothing about restores** (M-07, M-08) |
| M3d-46 ✅ done | **Terraform sets how long request logs are kept** (M-07) |
| M3d-47 ✅ done | **A QR code for "Anyone with the link"** (H-02) |

**Still open: M3d-26, communities to explore on Home.** It comes after M3d-20 (public spaces, Find spaces, and Join), and it waits for what the security re-review puts before it, which Needs the builder lists. When you belong to fewer than three spaces, Home shows "Communities to explore" after the list. It shows up to three public spaces you haven't joined, most members first, taken from M3d-20's Find spaces answer. Each is a card with its canvas as a banner (contours from M3d-21 where the canvas has them), its name, its about text, its member count, and M3d-20's Join button. A "Find spaces" link after the cards opens M3d-20's list. Joining puts the space in the sidebar and its boards in the list without a reload, and that card leaves. The section goes once you belong to three spaces, and it doesn't show when no public space is left to join. Before its tests are written, the row compares GitHub's "Explore repositories" and Reddit's community suggestions (rule 12; from memory, check live) and names what it takes from each. No new service route is needed

- **Acceptance tests:** Browser (`e2e/explore-communities.spec.ts`, G-07 and E-03), with two people: someone in one space sees up to three public spaces they haven't joined, most members first, and never a private space; Join adds the space to the sidebar and its boards to the list, and its card leaves; in three spaces, or with no public space left, there is no section; the PostHog recorder sees no space names; the accessibility scan passes at 1280 and 375 px; the section works by keyboard
- **Needs the builder:** Waits for M3d-20, and so for M3d-28 to M3d-37. The re-review (`plans/reviews/public-spaces-security-review.md`, Nov 27) also puts these before this row, and none of them is planned yet: the load balancer with Cloud Armor, the full new-member holds, a privacy review by someone qualified or the builder's written waiver, usernames and space names that can't pose as Steelman (F23), and the agent's narrower GitHub token with the guard's switch to `pull_request_target` (F27). Replacing the saved Home screenshots that change is the builder's

**Not in M3d, noted while writing this:**
- Signed-out reading, community rules and moderators (G-06), the Moderator role, join requests, new-member holds and spam checks, and any directory of boards you haven't joined. These would be a future G-09 and E-09. They stay under "Before public communities", unless the re-review in M3d-20 brings one forward.
- Space links, and space invitations by email. Space invitations by email would come with M3e.
- Handing a space's ownership to someone else by choice. Ownership passes only when the Owner deletes their account (M3d-17).
- Points (L-05), the Hot and Top sorts, presence (L-08), drafts (F-03), and the "Your drafts" rail.
- Any change that lets other people's votes move cards before Update, and any card that travels across rows or columns. The builder ruled both out on Nov 24.
- The zero-downtime path for the move to steelman-argument.com.
- The dark-tab icon on the docs pages.

### M3f. Cleanups

> **Added December 10** at the builder's request. These come before M3c's app work. Each row is small, and the five share one pull request when they're built (AGENTS.md rule 2).

**Why.** Checks that fail at random slow every change, and AI work will add more of them. The nightly run hasn't passed since November 27, and its mutation job has been cancelled at its 60-minute limit every night since December 6. The feature audit still calls five core features "Partly built", and the repository and the prototype hold work that is finished, abandoned, or only simulated.

**Marks.** An item is marked `✅ done`, the only mark the guards read.

| # | Item | Builds | Acceptance tests (machine) | Needs the builder |
|---|---|---|---|---|
| M3f-1 | **Browser tests that don't fail at random** | On December 7, a pull request that changed only the Product Page failed two browser tests: "a reload of Your account keeps where it leads back to" (`e2e/way-back.spec.ts`) in the Docker job, and "an answer to a question asked before your Undo was sent doesn't bring your earlier assessment back" (`e2e/card-details.spec.ts`) in the offline job. In both, the page or browser had closed mid-test. The agent finds the cause in the app or in the shared test setup and fixes it there. Retrying, skipping, or loosening a test isn't a fix (rule 9) | Each of the two tests passes 30 times in a row with `--repeat-each=30` on Linux, in both CI jobs' configurations. `npm run check` passes | **Only if** the fix has to change an existing test. Then the pull request says why, and the builder decides |
| M3f-2 | **A nightly run that finishes** | The mutation job runs past its 60-minute limit (issues 132 and 193). The agent measures where the time goes and makes the run finish inside the limit, for example by mutating only the files that changed since the last full run or by splitting the run into parallel jobs. The mutation score threshold stays where it is | A manual run of `nightly.yml` finishes with every job green. The run's summary still lists the score and the missed breaks. Issues 132 and 193 are closed with a link to that run | No |
| M3f-3 | **A feature audit that matches the app** | Twenty-five rows in `features.csv` aren't marked Built. The five core rows still marked "Partly built" are F-01, H-02, L-01, M-01, and M-02, and the others are E-03, H-03, M-04, M-07, and M-15. For each, the agent compares the row with the app. A row becomes Built when nothing is missing, and otherwise its `design_gaps` names what is. `plans/feature-audit.xlsx` is rebuilt with `scripts/build-feature-audit.py` | Every changed row has today's `changed` date and an `evidence` entry in `tests/build-1-manual.md`. `npm run check` passes, including the feature-to-test guard | **Only** for a change of `tier` or `complexity`, which the agent proposes and doesn't make |
| M3f-4 | **Branches that are merged or gone** | Five remote branches never merged into `main`: `class-resubmit`, `m1-11-strongest-case`, `m3d-39-deleted-space-members`, `product-page-calm`, and `space-canvas-polish`. For each, the agent checks whether its changes reached `main` another way (`git cherry`) and lists what it would lose | The pull request lists each branch with what reached `main` and what didn't | **Yes.** The builder says which branches to delete, because deleting a branch with unmerged work is on the Ask me first list |
| M3f-5 | **A prototype that says what's simulated** | The prototype simulates request access (H-04), who's weighed in (I-07), presence (L-08), and the AI features (K-02, K-03, K-04), and it has two tools that only the prototype needs (H-07, M-10). The AI features stay, because the builder explores AI there first. The agent proposes, for each of the rest, whether it stays as a labeled demo or goes. Anything that stays says on screen that it is simulated | `python3 scripts/sync-prototype.py` runs clean, and the checks in `tests/build-1-manual.md` pass for the prototype | **Yes.** The builder decides which simulated features go |

**Done when (machine):** all five rows are marked done, `npm run check` passes twice in a row on the same commit, and a manual nightly run is green.

**Cost:** $0.

### M3e. Invitations and email

**Features:** H-01 (inviting by email: an invitation is kept until that address signs in, and taken up when it opens the board), H-05 (an invitation arrives as an email, and there is no landing screen), L-07 (email notifications: invitations, replies, and closing soon; sent without Cloud Tasks), M-07 (what is kept about invited addresses and email choices).

**Why here.** These six rows were M3b-15 to M3b-20. On November 24 the builder moved them after M3d, because invitations by email and the daily email matter less than M3d's work. M3e comes after M3d-12's draft merges, but it doesn't wait for the builder's apply: its emails carry whatever `APP_ORIGIN` production has, and old app.* links forward for good (Q13), so an email sent before the move still lands. On December 1 the builder moved M3e after M3d-26 and M3c, because invitations by email and the daily email matter less than communities to explore and the AI evidence check. M3c's strategy is settled with the builder first, and it may be built out in the prototype before the app. M3b's overview row lost H-05 and L-07 at the same time. They have no named tests yet, so the feature guard (`feature-tests.ts`) would have failed `npm run check` as soon as M3b-1 to M3b-14 were all done.

**Backlog.** Written with M3b's backlog on November 24, 2026, and moved here the same day. The rows' text is unchanged except their IDs: M3b-15 became M3e-1, M3b-16 became M3e-2, M3b-17 became M3e-3, M3b-18 became M3e-4, M3b-19 became M3e-5, and M3b-20 became M3e-6. M3b-7's references to M3b-15 to M3b-18 now mean M3e-1 to M3e-4, and its M3b-18 is M3e-4. M3b's rules still hold. Each item is one pull request, and its acceptance tests are written first and seen to fail, in new test files. A later item never changes text, order, or a count that an earlier item's tests hold. The migrations take the next free numbers after M3d's, and the acceptance tests keep their feature IDs. These items change what is kept about people, so they come in this order, each as late as what it builds on allows: an invited person's address, the emails, the notification settings, and the daily email with its Terraform change. The Owner's Share screenshots are full-page, so they can change in M3e-4.

L-07's screens and emails and the pending invitation have no design in the prototype. They are designed in the app by copying the products each row names, because the builder's standing answer for design questions (Nov 22) is to copy credible products and keep going. Each row shows its wording on the pull request, raises its feature's readiness and rewrites its design_gaps in `features.csv`, and the builder tries them in one batch at the end.

The architecture changes that M3b's backlog approved for these rows stay approved but unbuilt. They are §2's `invite` table and the three `account` columns, §4's email inside the request and from the daily job, and §7's limits, unsubscribe link, and retention rows. M3b's backlog also listed the privacy page's new lines for these rows (then M3b-15, M3b-17, M3b-19, and M3b-20, now M3e-1, M3e-3, M3e-5, and M3e-6) for one approval. Each row adds its lines when its data first exists, and stops only if the wording has to change.

An agent can't sign in on staging, because sign-in there sends a real code to a real inbox. After each merge the agent opens staging and records what a signed-out request can show (rule 14). The signed-in checks, and the settings each depends on, are batched into "Done when (person)".

| # | Item | Builds | Acceptance tests (machine) | Needs the builder |
|---|---|---|---|---|
| M3e-1 | **Invitations by email, kept until that address signs in** (H-01, M-07) | The same `POST …/invites` takes an email address. A migration adds the `invite` table architecture §2 names: a service-made `id`, `board_id`, `email`, `role`, `invited_by`, `invited_at`, with one pending invitation per address per board. The address is never looked up: every email invitation is saved as pending and answered the same whether or not an account has that address, as GitHub keeps an invitation pending under the address. Only the Owner's people answer lists pending invitations, by address. The Owner changes a pending invitation's role or cancels it. The change row `invite_sent` holds the role and no address, because the log can't be scrubbed later. Download your data lists the invitations you sent under a top-level `invitations` key; deleting your account, or a board, deletes them. The privacy page says that an invitation keeps the invited address, the role, and who sent it, and for how long, and that an owner who invites you by email sees your username on the board once you open it; its sentence "No one but you sees your email." changes to say so. SECURITY.md's list of what is stored gains invitations. Nothing is emailed and nothing is taken up yet | New files. Inviting an address with no account and one with an account gives the same answer and the same pending row, and adds no member; the same address twice is one invitation, and a new role replaces the old; the Owner's people answer lists pending invitations, and an Editor's and a Viewer's hold no address (`people.test.ts` untouched); cancel removes it, and cancelling another board's is not found; the matrix for invite, change, and cancel; a closed board refuses all three; no change row and no request log line holds the address; a malformed or over-long address is refused. Export, account deletion, and board deletion; the deletion role can do exactly that and no more. Browser: the privacy page's new lines | **Yes**: keeping the address of someone with no account changes what is collected. The builder says yes or no to that when approving this backlog, and the row waits without that yes; the privacy page's lines are confirmed on the pull request. `schema-shape.test.ts`'s list of tables gains `invite` |
| M3e-2 | **An invitation is taken up when that address opens the board** (H-01) | A pending invitation becomes a member row (`joined_via` invite) when a signed-in person with that confirmed email opens that board's link, in one statement inside `letIn`, with no token and no Accept step (Google Docs, Notion, and Figma let the invited address in as soon as it signs in; check live). It is not taken up when the person only reads their list, so the Owner can't learn which username an address has unless its holder opens the board, which is what the email asks them to do. Taking one up never lowers a role and never touches the Owner's row: a member invited at a lower or equal role keeps theirs and keeps it when the link is turned off. An invitation lasts 7 days, as GitHub's do (from memory; check live), and the daily job deletes older ones in a function of its own | `server/test/api/invite-accept.test.ts`, with the sign-in support's real codes and the Google stand-in: a first sign-in by code, and by Google, then opening the board gives the invited role and lists the board; reading the list alone takes up nothing; another address gets nothing; an unconfirmed email takes up nothing; an existing account gets in when it next opens the board; changing your email to an invited address takes it up on the next open; a link member, a named member at a higher role, and the Owner's own address each keep the role they had; the role stays when the link is turned off; two requests at once make one member row; an invitation past 7 days isn't taken up and the daily job deletes it, with `dailyCleanUp`'s own answer unchanged (`daily.test.ts` untouched) | Nothing beyond M3e-1's yes. The pull request says again that the Owner sees the username once the person opens the board |
| M3e-3 | **The invitation email, and its limits** (H-01, L-07) | `sendInvite` on `EmailSender` (Resend, the terminal, the test outbox), in plain text like the sign-in email. Subject: "maya.chen invited you to a steelman". Body: "maya.chen invited you to “<question>” on Steelman. You can vote.", then the board's link, "Sign in with this email address to open it.", and "If you don’t know maya.chen, you can ignore this email." It carries who invited you, the question, and the role, as Google's sharing email does (check live), so there is no landing screen (H-05). Every email invitation is sent, with no Notify box and no message (GitHub's invitations carry none, and a message would let anyone send their own words from Steelman's address); inviting by username sends nothing; a changed role sends no second email. The email is sent inside the request after the invitation is saved, and awaited, as sign-in codes are. The sender is handed to the app beside sign-in's settings; a service running without one (the test-user mode) saves the invitation and answers that the email wasn't sent. Two limits in Postgres, in `sign_in.sent_email` with no schema change: 5 invitation emails an hour to one address, counted under a hash of "invite " and the address, so invitations can never use up an address's sign-in codes; and 60 emails a day across the service under one fixed key, counting invitations and the daily email only, never sign-in or email-change emails. The daily job deletes those rows after 24 hours, which is the budget's own window. The privacy page's Resend line gains invitations and what they carry. SECURITY.md's limits and the Product Page's stack and cost tables are updated | With the outbox and `useSignIn`, in new files: one email per email invitation, to that address, with the inviter's username, the question, the role, and the board's link, and no code; inviting by username, the same address again, and a changed role send nothing; the sixth invitation email to one address in an hour is held, across two service instances and under concurrent requests, and an address at that limit still gets five sign-in codes; at the day's budget the invitation is saved and the answer says the email wasn't sent, while sign-in codes still go; the daily clean-up run inside the day leaves the budget's count as it was; when the sender refuses, or there is none, the invitation is saved and no log line holds the address; every line of the email is a full sentence. With a fake fetch: Resend is sent the subject and text. Browser: the privacy page's Resend line | Nothing to wait for: sending in the request and the two limits are settled by this backlog's approval (§4 and §7), and the email's wording, copied from Google's sharing email, is shown on the pull request with the privacy line. Invitations share Resend's free 100 a day with sign-in codes. **Person**: on staging, one invitation to an address the builder names arrives (rule 14); it needs Resend's key and sender there, which sign-in already uses |
| M3e-4 | **Inviting by email on Share** (H-01, H-05) | On Share: the field's placeholder becomes the prototype's "Username or email" (its name stays "Add people"); a pending invitation is the prototype's row (a mail icon in a dashed avatar, the address, and "Invited", as Notion labels it), with its role menu and a button "Cancel invitation" at the row's end, as Remove is. The whole pending row carries `ph-no-capture`, and no sentence on screen or in the status line names an address, so no invited address reaches PostHog. Sentences: success, "An invitation was sent. They can vote once they sign in with that address."; a malformed address, "That email address doesn’t look right. Check it and try again."; the same address and role again, "That address already has an invitation."; a new role, "The invitation now says they can vote."; the email refused or held, "The invitation is saved, but the email wasn’t sent. Copy the link and send it yourself."; cancelled, "The invitation was cancelled.", with focus in the Add people field. On a closed board the pending row's controls fade as the others do. The emailed link is the board's own: signed out it shows only Sign in (M1-7), then the board at the invited role, or the no-access card (M3a-9) under another account. The prototype's landing and Preview aren't built | Browser, with real sign-in (`e2e/invite-email.spec.ts`, titles naming H-01 and H-05): the Owner invites an address and it shows as pending; each sentence under Builds shows and is read out; signed out, the emailed link shows only Sign in and asks nothing about the board; the invited person signs in with a code and lands on the board able to do what the role allows, and the Owner's list then shows their username; a cancelled invitation leaves that address with the no-access card, and focus is in the field after Cancel; arrowing through the pending role menu never cancels; someone who isn't the Owner sees no pending addresses; with the PostHog recorder, nothing sent holds the address, and the pending row carries `ph-no-capture`; the scan with a pending row at 1280 and 375 px, and a new saved screenshot of it (`invite.spec.ts` untouched) | Nothing, unless the run shows a saved Share screenshot changed by the new placeholder; the pull request says which, and replacing one is the builder's |
| M3e-5 | **Email notification settings, and the unsubscribe link** (L-07, M-07) | A migration adds two columns to `account`, `email_replies` and `email_closing`, both on by default, as GitHub subscribes you to what you take part in (read live for this backlog's map). `GET` and `PUT /api/account/notifications`, apart from `GET /api/account`, whose answer an existing test holds exactly. On Your account, only for an account with an email (the demo's test people have none), a group "Email notifications" after "Sign in with", with two rows in the Usage analytics pattern (On or Off, "Turn off" or "Turn on"): "Replies", "Steelman emails you once a day when someone replies to your comment.", and "Closing soon", "Steelman emails you the day before a steelman you took part in closes." Download your data gains a top-level `emailNotifications`. The unsubscribe link carries one sealed value for an account and a kind, made with `node:crypto` under a key derived from the service's existing sign-in secret, with nothing stored; a log or PostHog that sees the link can't read an account from it. `POST /api/unsubscribe` needs no session and no Origin, takes the one-click form body mail providers send (RFC 8058; Resend's guide and Gmail's sender guidelines) through Fastify's own `addContentTypeParser` on that one route, with no new package, turns that one setting off, and answers a blank 200 for a good or a bad link. The `/unsubscribe` page, readable signed out, changes nothing until its button is pressed, because mail scanners open links. Analytics never start on it, and it takes the sealed value out of the address once read, so PostHog gets no page view that could tie a visitor to an account. It first asks the service what the link is for: "Stop reply emails?", "Steelman stops emailing you about replies to your comments.", "Stop emails", then "Reply emails are off." and a link to Your account; a link the service can't read shows "This link doesn’t work. You can change your email settings in Your account." and never says that anything changed. A service without sign-in settings answers 404 on both routes. Nothing is sent yet. Invitations and sign-in codes have no switch (the audit). The privacy page names the two choices | API, in a new file with `useSignIn`: a new account and one from before the migration both read on; `PUT` changes one and leaves the other; sent twice it changes nothing the second time; signed out is 401; a `PUT` from another origin is refused; the export carries the choice; `GET /api/account` is unchanged. A good link turns off only its kind; a wrong, cut-short, or other kind's link changes nothing and still answers 200; a form-encoded `POST` with no cookie and no Origin works; a deleted account's link does nothing; the account's ID can't be read from the link. The migration applies as an upgrade. Browser, on the `site` fixture: both rows show On; Turn off shows Off, announces its sentence, and survives a reload; an account with no email sees no group; the unsubscribe page signed out, where opening it alone leaves the setting on and the button turns it off; a bad link shows its sentence; with the PostHog recorder, opening and using the page, then following its link to Your account, sends nothing that holds the link; keyboard only; the scan on both screens at 1280 and 375 px | **Yes**: the two choices are a new thing kept about a person, and on by default is a new use of every account's email, so the privacy page's lines are confirmed on the pull request. The sealed link is a new way to authorise a write (§7's amendment), keyed from the existing sign-in secret; the builder may prefer a secret of its own, which Terraform would make. Cloud Run's own request log holds the sealed link for 30 days. The screen's wording, copied from GitHub's notification settings and the app's analytics row, is shown on the pull request |
| M3e-6 | **The daily email: replies and closing soon** (L-07) | `sendDigest` on `EmailSender`, in plain text, with the `List-Unsubscribe` and `List-Unsubscribe-Post` headers. `sendDigests` runs after `dailyCleanUp` in the daily Cloud Run job, without changing what `dailyCleanUp` returns. For each account with an email and a setting on, at most one email a day (the audit's digest, to stay inside Resend's free 100 a day): replies by other people to their comments since the last email (`account.digest_sent_at`, a new column), on boards they can still open, leaving out hidden and deleted replies and replies whose wording or option is gone; and boards they took part in (asked, wrote, voted, or commented, the prototype's rule) that close within a day and aren't closed. Its lines: "lin.zhao replied to your comment on “<question>”." with the comment's link, and "“<question>” closes on Nov 30 at 22:00 UTC." with the board's link; the service knows no reader's time zone, so it names one (the audit asks for the zone). It quotes no comment text, because text in an inbox outlives Hide and deletion (GitHub and Google Docs do quote, and the builder may choose that). The footer says why you get the email and links to the unsubscribe page and Your account. It stays inside M3e-3's daily budget and logs counts only. The job skips the email and logs a warning when its settings are missing. Terraform gives the daily job Resend's key, the sender, the origin, and the sign-in secret that seals the unsubscribe link; it adds no IAM, API, or new secret. The privacy page says Resend also sends the daily email, and how to stop it. SECURITY.md and the Product Page's stack and cost tables are updated. Decisions (I-06, T5), @mentions, and an email per event are left out | A new API test file with the test clock and the outbox: a reply gives one email on the next run and none on the run after; your own reply gives none; a setting turned off gives none of that kind while the other still arrives; someone removed from the board gets none; a hidden or deleted reply, and one on a deleted wording, are left out; a deleted account gets none; replies on two boards make one email; a board closing in 20 hours is included once, and one closing in 30 hours not yet; a closed board is left out; at the budget the rest wait for the next run and the log counts them; a second run in a row sends nothing new; the log holds no address; the email carries both headers, its unsubscribe link turns off that kind, and every line is a full sentence; `daily.test.ts` stays untouched. The Terraform check passes. Browser: the privacy page's new lines | **Yes**: the builder applies the Terraform change to staging and then production, and it hands the sign-in secret to the daily job, which holds only the database's address today. Sending from the daily job and not Cloud Tasks is settled by this backlog's approval (§4). The privacy page's lines and the email's wording are confirmed on the pull request. **Person**: staging has no daily schedule, so after the apply the builder runs `gcloud run jobs execute steelman-daily --project steelman-staging --region us-central1 --wait` while its database is up, and confirms that the email arrives (rule 14) |

**Not in M3e, noted while writing this:** the prototype's invite landing and its Preview (H-05), since the invitation email carries what the landing showed and a signed-out link still shows nothing; a Notify box with a message, emailing an account holder who is added by username, and a way to refuse an invitation; the in-app inbox (L-06, T4), an email per event, and replying by email; space invitations by email; Cloud Tasks, which waits for M3c's evidence check.

**Done when (machine):** every new action passes its role matrix for all seven personas; an invitation by email becomes membership only when that confirmed address opens the board, and no change row, log line, or PostHog event holds an address; with both notification settings off, the outbox receives only invitations and sign-in codes; the accessibility scan passes on every new screen at 1280 and 375 px; every M3e feature has a test named with its ID.

**Done when (person):** in one batch at the end, on staging, signed in: the builder invites a second address of their own by email, and the email arrives (staging has Resend's key and sender) and opens the board at the invited role; after the Terraform apply gives the daily job its four settings, the daily email arrives in a real inbox, and its unsubscribe link and the mail provider's one-click button both turn it off.

**Cost:** unchanged, because nothing is sent through Cloud Tasks; if the builder keeps Cloud Tasks instead, it stays inside its free tier at this scale (*unverified*). Resend may need its $20 plan if invitations and the daily email pass 3,000 emails a month or 100 a day.

### M3c. AI evidence check, paid by credits

> **December 1:** the builder moved M3c ahead of M3e. Its strategy is talked through with the builder first, and it may be built out in the prototype (`docs/prototype/`) before any app work. The plan below is the November one and isn't approved as a backlog yet.

**Features:** K-01 (the ochre visual language), K-02 (evidence check), K-04 (credits and a space's budget; moved to T3, Q9).

**Builds:** the credit ledger; Stripe Checkout for credit packs and its webhook; the evidence check as a Cloud Tasks job, saved against the version revision; the guarded fetcher for sources; the model provider's spend limit set; privacy page updated (Stripe, the model provider).

**Done when (machine, with stored Stripe messages and recorded model answers; then once by hand on staging):** a space admin buys a credit pack in Stripe's test mode; an evidence check runs, costs the shown credits, and shows its verdict, basis, and limits; with no credits left, the button is disabled with the "Out of AI credits" note; AI is off on a new board by default.

**Cost:** hosting barely changes. Every model call and every Stripe fee is covered by the credits users buy; pricing the credit packs to cover both is a product decision for M3c.

---

## Before public communities (T4, not planned in detail)

Infrastructure that has to be in place first, whatever T4's features turn out to be:

- the global load balancer instead of domain mapping, with Cloud Armor rate limiting (architecture.md §6, §7);
- new-member holds and spam checks;
- a larger database and 2+ Cloud Run instances; server-sent events if polling passes ~100 requests a second;
- the privacy page reviewed by someone qualified.

Expected hosting cost: about $100–200 a month.
