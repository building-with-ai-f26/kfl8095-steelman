# Sponsor Memo — Invest, Maintain, or Sunset

**Due:** Monday, Dec 14, 2026 at noon, New York time\
**Product:** Steelman ([steelman-argument.com](https://steelman-argument.com)) · [Product Page](https://building-with-ai-f26.github.io/kfl8095-steelman/)\
**Builder:** Kieran LaMee

---

## 1. Executive Call: `INVEST`
I recommend that we invest in Steelman. Four people outside the class used the live app without help, and I fixed all six problems their sessions showed. The app costs about $12–18 a month to run for a class of 30. We don't yet know whether people find it useful for real decisions, so the next step is to give it to real groups and see whether they come back. After that, I would look at AI features and ways to make money from it.

---

## 2. Real Usage & Evidence
- **Users & sessions (with PostHog evidence):** In its first week, November 7–13, PostHog recorded 12 visitors and 27 sessions on the Product Page. In Build 4, I gave four people outside the class one goal: "Help collaborate on this argument on steelman-argument.com." I didn't coach them. All four started. I didn't set up a PostHog funnel, so I can't say how many finished, and I would add one first. In the replays, Google sign-in worked for everyone. The longest session lasted almost 16 minutes, with 90 clicks and 518 keystrokes on the shared board. A replay from December 5 shows someone using the live app after the fixes.
- **What worked in their hands:** Testers signed in with Google on their phones and opened the shared board. The longest session shows a tester writing on the board.
- **Where they got stuck or what broke:** The replays and my follow-up questions showed six problems. Three mattered most. No sign-in code arrived by email. On a phone, nothing showed which wording ranked best. Two steps of the tour described the votes wrongly. All six are fixed on steelman-argument.com.

---

## 3. Total Cost of Ownership (TCO) & Unit Economics
The build cost about $92 and took 56–66 hours of my time.

| Cost Category | Actual Spend | Notes |
| :--- | :--- | :--- |
| **Coding Agent / Build Tokens** | `$72.50` | This is my share of Claude's $20 and $100 monthly plans for the weeks I built. Build 1 used a ChatGPT Pro plan I already had. |
| **Runtime Inference / API Calls** | `$0` | The app doesn't call a paid AI service. A vote costs about $0.001 per 1,000 beyond Google Cloud's free tier. |
| **Hosting & Infrastructure** | `$19` | Google Cloud cost about $3 a week from November 17. The domain costs $10 a year. Email, analytics, and tests run on free plans. |
| **Builder Hours** | `56–66 hrs` | I estimated these from the times of my messages and pull requests. Build 2 took the longest, about 24 hours. |
| **Total Sprint Cost** | **`$92` + `56–66 hrs`** | |

For a class of 30, hosting costs about $12–18 a month, or about $0.50 for each active person. A vote costs almost nothing, so the cost of a completed task is mostly that fixed monthly cost. A busy public community would need a bigger database and more servers, which would cost about $100–200 a month.

---

## 4. What Broke (and How You Recovered)
- **Sign-in codes weren't emailed for at least 15 days.** The testers' replays stopped at "Check your email," and Resend's log showed that it refused the sender address. I changed the sender to sign-in@steelman-argument.com, and codes now arrive. The tests missed this because they never send a real email. Since then, I check each change on the staging site after it deploys.
- **Analytics weren't on in the live app.** I built and tested them, but the deployed app never got the PostHog key, so PostHog recorded nothing from it until an audit on November 22. I added the key, and checking staging after each deploy is now a rule.
- **A production update stopped at the uptime check.** An alert policy still used the old check. I deleted the policy and created it again, and then the update finished.
- **Browser tests fail at random.** Most failures came from a port clash or timing, and one test run took 15 hours. I fix each one as it appears. On December 7, two random failures still blocked a change that only touched the Product Page.
- **Rollback works.** On staging, moving traffic back to the previous version took 19 seconds.

---

## 5. Risks & Next 30 Days
**Risks**
- **Operational:** I'm the only person who builds and runs the app, and nobody is on call. Random test failures can hold up a change for an hour.
- **Security:** I sized the security for a class. Before more people use it, I need to write the terms that sign-in mentions and review security again for public spaces, moderation, and abuse.
- **Cost:** Google's budget alerts warn me but don't stop spending. An AI feature would need a spending limit set with the AI provider. A large public community would raise hosting to about $100–200 a month.

**30-day plan**
1. **Week 1:** I write the terms, review security again, and add a PostHog funnel that follows people from opening a board to voting and sharing.
2. **Weeks 1–2:** I send Steelman to a few professors to use in a class discussion, and I post on LinkedIn to invite people to try it.
3. **Weeks 2–4:** I watch who comes back and where people stop, talk to a few of them, and fix what they run into.
4. **Week 4:** I decide what to build next based on what I learned. The options are AI help, such as checking whether a source supports an argument, and ways to make money, such as ads or paid credits.
