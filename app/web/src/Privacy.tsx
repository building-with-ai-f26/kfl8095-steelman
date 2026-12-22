// The privacy page (M-07, M1-13): the points plans/architecture.md §7 says it
// must cover once accounts exist, in plain words, with the analytics switch
// the Product Page's privacy page has (docs/privacy.html). Readable signed
// out. Its headings follow GitHub's privacy statement in order and spirit
// (checked on docs.github.com): what's collected, who sees it, who processes
// it, cookies, retention, your choices, children, changes.
//
// The November 28, 2026 version (M3d-37) follows a claim-by-claim audit
// against the code (tests/build-1-manual.md, November 28). It adds section 6
// of plans/reviews/public-spaces-security-review.md with the builder's
// member-list rule (F6), the deletion sentence for M3d-33 (F14), the people a
// board lists (F17), the page addresses logs and PostHog hold (F18), and
// Cloudflare. GitHub's statement (checked live, Nov 28) dates itself at the
// top and doesn't list its changes on the page; this one says what each
// version changed in three sentences, as the backlog asks. The periods it
// states are checked against shared/src/periods.ts and the database's backup
// settings in infra/ (web/test/privacy-periods.test.ts).
//
// The November 29, 2026 version (M3d-45) follows the builder's answers 16 and
// 17 (plans/build-plan.md, Nov 29). It says "steelmen" in place of "boards" in
// every sentence, as the app's New steelman and Your steelmen do, and drops
// "If we restore a backup, every deletion made since the backup was made is
// applied again." until a runbook for restoring a backup exists. No claim
// changes its meaning, so the audit isn't repeated. Changes to this page says
// what this version changed, in one sentence that names no date, so the date
// at the top is the only one to set when it merges.
//
// What it says is the builder's call: it is a draft until they approve it.

import { useEffect, useState } from "react";
import { Switch } from "./Switch.tsx";
import { analyticsStatus, chooseAnalytics, turnOnAnalytics } from "./analytics.ts";
import type { AnalyticsStatus } from "./analytics.ts";
import { TitleBar } from "./BackLink.tsx";

const STATE: Record<AnalyticsStatus, string> = {
  none: "Usage analytics aren’t running here.",
  signal: "Usage analytics are off because your browser asks not to be tracked.",
  on: "Usage analytics are on in this browser.",
  off: "Usage analytics are off in this browser.",
};

export function Privacy() {
  // The page draws after the browser has looked for #questions (Account suspended links there, J-06), so it scrolls to
  // the section itself, as Your account does for #statistics.
  useEffect(() => {
    if (window.location.hash === "#questions") document.getElementById("questions")?.scrollIntoView();
  }, []);
  return (
    <main className="sm-privacy">
      <TitleBar here="/privacy">
        <h1>Privacy</h1>
      </TitleBar>
      <p className="sm-privacy-date">Updated December 21, 2026</p>
      <p className="sm-privacy-lede">This page says what Steelman keeps about you, who can see it, how long Steelman keeps it, and what you can do about it.</p>

      <h2>What we collect</h2>
      <ul>
        <li>We keep your email, the username you choose, and whether you sign in with an emailed code or with Google.</li>
        <li>If you sign in with Google, we also keep the ID that Google gives your account, but not your name or picture.</li>
        <li>One email address has one Steelman account, so signing in with Google opens the account that already uses your Google email.</li>
        <li>We keep when you made your account and whether you have seen the tour.</li>
        <li>We keep whether you were given the example steelman, so that you get it only once.</li>
        <li>Steelman keeps your AI setting, your credit balance, and a record of each time your credits change.</li>
        <li>
          Stripe takes payments for credits. Steelman never sees your card number, and it keeps what you bought, when, what you paid, any refund, and any dispute of the payment with your bank. It tells Stripe the pack, its price, and a
          random code for the purchase, but never your username or email, and Stripe’s page asks for the email its receipt goes to. Steelman also keeps Stripe’s reference for each payment, refund, and dispute, so that
          a refund goes back to the card that paid and a dispute is matched to its purchase. Deleting your account forfeits any unused credits you bought, and the record of each purchase stays
          without your name or email.
        </li>
        <li>We keep the arguments, wordings, context, and sources that you write on the steelmen you join.</li>
        <li>We keep your importance votes, your wording votes, your assessments of whether a wording’s evidence holds up, and your reports.</li>
        <li>We keep the side you agree with on each steelman and your answer to whether the strongest arguments for its case are represented.</li>
        <li>We keep the comments you write on steelmen, until you delete them.</li>
        <li>We keep the steelmen you are on, your role on each, and whether you were invited or came by the steelman’s link.</li>
        <li>We keep the spaces you make, the spaces you join and leave, and when.</li>
        {/* M3e-5: the two email choices. */}
        <li>We keep your two email choices, Replies and Closing soon. Both are on until you turn them off.</li>
        {/* M3e-1: invitations by email. */}
        <li>When an owner invites an email address to a steelman, we keep that address, the role it gives, who sent the invitation, and when.</li>
        <li>When an admin removes you from a space, we keep a record of who removed you and when, and you can’t rejoin that space by yourself until an admin invites you back.</li>
        <li>
          If we suspend your account, you are signed out everywhere and can’t sign in again until we lift the suspension. What you wrote stays on its steelmen. We keep when we suspended your
          account, even after the account is deleted.
        </li>
        <li>
          Each time Steelman emails a code, or tells an address that another account already uses it, it records a hash of that email address and the time, so that it can limit how many emails
          one address gets.
        </li>
        {/* M3e-3: the invitation email's limits. */}
        <li>
          Each time Steelman emails an invitation, it records a hash of that email address and the time, so that one address gets at most 5 invitations an hour. It also records the time alone, so
          that it sends at most 60 invitations a day.
        </li>
        <li>To limit how many codes are sent, Steelman counts the code requests from each network address for an hour, in memory only, and never saves that address.</li>
        <li>We don’t record your IP address or your browser with your sign-in.</li>
        <li>Google Cloud logs each request to Steelman with your IP address, your browser, and the address of the page.</li>
        <li>For each request, Steelman’s own log records only which part of Steelman it asked for, how it ended, and how long it took. It records no IDs.</li>
        <li>When something goes wrong, the log also records the error and where in Steelman’s code it happened. Steelman removes any email address from the errors that sign-in logs.</li>
        <li>When we suspend an account or lift a suspension, our log records its username. When we make a space private, our log records the space’s ID.</li>
        <li>We collect usage analytics unless you turn them off, as Cookies and analytics explains below.</li>
      </ul>

      <h2>Who sees what</h2>
      <ul>
        <li>
          Everyone who can open a steelman sees what you write there, with your username beside it. Your username links to your profile, which shows each signed-in person the arguments, wordings, and sources you added on the steelmen where they have a role.
        </li>
        <li>In a private space, every member sees the usernames of the other members and how many members it has.</li>
        <li>Anyone can make a Steelman account, so anyone can find a public space and join it.</li>
        <li>Every signed-in account sees a public space’s name, about text, canvas, and how many members it has.</li>
        {/* The builder's rule for F6. It holds from M3d-20, which makes public spaces possible and limits the list. */}
        <li>In a public space, only its admins and owner see its member list. Other members see your username only where you write and on the steelmen you are on.</li>
        <li>Everyone in a space opens the steelmen shared with the space, with their history, comments, and the names of the people on them.</li>
        <li>When the owner makes a private space public, everything above opens to anyone who joins, including what members wrote before.</li>
        <li>Your profile shows anyone who joins a public space what you wrote on that space’s steelmen.</li>
        <li>Leaving a space doesn’t remove what you wrote on its steelmen.</li>
        <li>An admin of a space can add you to it by your username without asking you first. You can leave any space you don’t own at any time.</li>
        <li>Your votes and assessments count toward the totals everyone sees, but no one is shown which ones are yours.</li>
        {/* F17: the Share panel lists everyone recorded on the steelman, link joiners included. */}
        <li>Everyone who can open a steelman sees the usernames of everyone on it, whether they were invited or came by its link.</li>
        <li>Everyone who can open a steelman sees its history. The history shows who did what there and when, including when you added each argument and wording. It never shows your votes.</li>
        <li>When you report that a source can’t be opened, everyone who can open that steelman sees that you reported it. The steelman’s history keeps a record of your report even after the report is cleared.</li>
        {/* M4e-7's draft for the AI evidence check, for the builder to approve before it reaches production. */}
        <li>Everyone who can see a wording sees its AI check, including who asked for it.</li>
        {/* M4f-5's draft for AI drafts, for the builder to approve before it reaches production. */}
        <li>
          A wording AI wrote shows who asked for it. Steelman keeps a record of the AI job that wrote it, even after the wording is deleted. If the person who asked deletes their account, the wording shows
          deleted_account instead of their name, and the record of the job stays.
        </li>
        {/* M3e-1 replaces "No one but you sees your email." */}
        <li>
          No one but you sees your email, unless an owner invites you by it. That owner already knows the address, and once you open the steelman, the owner sees your username on it.
        </li>
        <li>Steelman shows you counts of what you wrote, worked out from what it already keeps, and no one else sees them.</li>
      </ul>

      <h2>Who processes it for us</h2>
      <ul>
        <li>
          <b>Google Cloud</b> runs Steelman and its database in the US.
        </li>
        <li>
          <b>Google</b> tells us your email and the ID of your Google account if you sign in with Google.
        </li>
        <li>
          <b>Resend</b> sends the codes you use to sign in or to change your email. When your email changes, Resend also sends your old address a note that names your new one. If you ask to change to an email that another account already uses, Resend emails that address to say so instead of sending a code.
          {/* M3e-3: the invitation email. */} When an owner invites your email address to a steelman, Resend emails you the owner’s username, the steelman’s question, the role, and the steelman’s link.
          {/* M3e-6: the daily email. */} When Replies or Closing soon is on, Resend sends you at most one email a day. It names the person who replied by username, gives the steelman’s question and links, and never quotes a comment.
        </li>
        <li>
          <b>PostHog</b> records usage analytics in the US.
        </li>
        <li>
          <b>Google Fonts</b> serves the page’s fonts. Your browser asks Google for them, so Google sees your IP address.
        </li>
        {/* M4e-7's draft for the AI evidence check, for the builder to approve before it reaches production. */}
        <li>
          When you ask for an AI evidence check, Steelman sends the wording, its steelman’s question and side, and the text of its sources to OpenRouter, which passes them to the company that makes the AI model. Neither receives your email or your account details.
          {/* Record 007, the builder's decision of December 16, 2026: "Use Haiku for checks." */} For the evidence check, that company is Anthropic, which makes Claude Haiku 5.5. OpenRouter may send the text
          to Microsoft or Google instead, because their clouds also run that model. AI drafts check each source they cite in the same way, so one of these companies also receives each draft, its steelman’s question and side, and the text of the sources it cites.
        </li>
        {/* M4f-5's draft for AI drafts, for the builder to approve before it reaches production. */}
        <li>
          When you ask AI for a clearer wording, Steelman sends OpenRouter the steelman’s question, the option’s name, the row’s visible wordings and their context, your note if you wrote one, the text of up to 10
          sources that the top three wordings cite, and the text of up to 3 web pages the search finds. OpenRouter passes them to the company that makes the AI model. Neither receives your email or your account details.
          {/* M4f-10's sentence: privacy sentences publish with the merge (the builder, December 13). It describes the row draft's search, which M4f-8 builds, so it ships with M4f-8. */} When you ask AI for a clearer wording, the model also searches the web with queries made from the steelman’s question,
          the option’s name, the first line of the row’s first wording, and your note, so the search provider receives those queries.
        </li>
        {/* M4g-6's draft for a new argument. */}
        <li>
          When you ask AI for a new argument, Steelman sends OpenRouter the steelman’s question, every option’s name, that side’s arguments and their context, your note if you wrote one, and the text of up
          to 6 web pages the search finds. OpenRouter passes them to the company that makes the AI model. Neither receives your email or your account details. The search uses queries made from the
          steelman’s question, the option’s name, the first line of each argument on that side, and your note, so the search provider receives those queries.
          {/* The builder's decision of December 21, 2026: a draft that finds no source is written without one. */} When a draft with Search on finds no source to use, Steelman also sends what it sends for a draft with
          Search off.
        </li>
        {/* M4g-8's draft for a draft without sources. */}
        <li>
          When you ask AI for a draft with Search off, Steelman sends OpenRouter the steelman’s question, each option’s name, the first wording of every visible argument, the row’s visible wordings when
          the draft is for a row, and your note if you wrote one, and it sends no source text and no search queries.
        </li>
        {/* Record 007, the builder's decision of December 16, 2026: "Stick with Gemini for now." */}
        <li>
          Gemini 4 Hydrogen, which Google makes, writes every AI draft, with Search on or off, so OpenRouter passes what it receives for a draft to Google. None of these requests holds your email or your
          account details.
        </li>
        <li>
          <b>Cloudflare</b> manages our web addresses. If you visit our old address or the www address, Cloudflare sees that visit and sends you on to Steelman.
        </li>
      </ul>
      <p>We don’t sell what we keep about you, and we don’t use it for advertising.</p>

      <h2>Cookies and analytics</h2>
      <p>
        A cookie keeps you signed in. Signing in with Google uses a second cookie for a few minutes while the sign-in runs. These cookies are essential, so there is no switch for them. Deleting your account ends them.
      </p>
      <p>
        Usage analytics send PostHog the pages you view, what you click, your IP address, and screen replays of your visits. A replay shows what was on your screen, such as the steelmen you read, but it
        hides what you type and your email. Replays also hide usernames where steelmen, spaces, profiles, and Your account show them, and they hide space names, comments, sources, and the
        wordings on cards. They show a steelman’s question and the context of a card you open. A replay can still show your username where a message repeats it, such as the request to type it
        before you delete your account. The address of each page you visit goes to PostHog, and it includes the IDs of the steelmen, wordings, comments, and spaces you open. A profile’s address goes without its username.
        PostHog isn’t told who you are. Instead, a random ID groups your visits. The ID is kept in a cookie and in your browser’s storage until you clear this
        site’s data, and it isn’t tied to your account. Your choice to turn analytics off or on is kept in your browser too. We use analytics only to see where people get stuck.
      </p>
      <p>
        While your analytics are on, our service also tells PostHog each time you vote, assess, or save an argument, a wording, or a source, because the browser’s own analytics are sometimes
        blocked. Each of these events says only what was saved and whether it came from the real site, our test site, or a developer’s computer. An event doesn’t say who you are, which steelman it was on, or what you wrote. Each event has its own random
        ID instead of your browser’s ID, so these events can’t be joined to your visits.
      </p>
      <AnalyticsSwitch />
      <p>If your browser sends Global Privacy Control or Do Not Track, Steelman sends nothing to PostHog and doesn’t ask you about analytics.</p>

      <h2>How long we keep it</h2>
      <ul>
        <li>A code for signing in or for a new email works for 10 minutes. Unused codes are deleted each day.</li>
        <li>You stay signed in until 30 days after you last use Steelman.</li>
        <li>We delete each record of an email we sent at the first daily clean-up after the record is 24 hours old.</li>
        <li>
          On our test site, the daily clean-up runs only when the site is updated, so codes, sessions, records of emails, and held usernames can stay there longer than this list says.
        </li>
        <li>Google Cloud keeps request logs, which hold your IP address, your browser, and the address of each page you visit, for 30 days. It keeps Steelman’s own log for 30 days too.</li>
        <li>We keep what you write for as long as the steelman exists.</li>
        {/* I-08: deleting a steelman. The builder approved the sentence as written on December 18. */}
        <li>
          The owner of a steelman can delete it, and then nobody can open it. We keep a deleted steelman for 30 days so that its owner can restore it, and then we erase what everyone wrote on
          it. After that, we keep only a record of who did what on it and when, and of what the AI jobs on it cost, with none of its words. If you delete your account, we erase your deleted
          steelmen right away. A deleted steelman can also stay longer on our test site.
        </li>
        {/* M4e-7's draft for the AI evidence check, for the builder to approve before it reaches production. */}
        <li>Steelman opens the links people cite from its own servers and keeps the text it read for 30 days. Then it deletes the text and keeps the page’s address, status, type, and size, and a fingerprint of the text.</li>
        <li>When two arguments are combined, we keep your earlier importance votes on them for as long as the steelman exists, so the combine can be undone.</li>
        <li>
          We keep daily backups of the database for 14 days and weekly backups for 8 weeks. Something deleted stays in a backup until it expires. The
          database can also be restored to any moment in the last 7 days.
        </li>
        {/* M3e-1 and M3e-2: invitations by email. */}
        <li>
          We keep an invitation by email for 7 days, until that address opens the steelman, or until the owner cancels it, and then we delete it. Deleting your account deletes the invitations you
          sent and the invitations to your email.
        </li>
        <li>We hold a deleted account’s username for 30 days so that no one can take it straight away. After that, anyone can choose it.</li>
        {/* K-04, the builder's decision of December 18: the free credits go to each email address once (migration 0041). The builder approved the sentence as written on December 18. */}
        <li>
          When your account gets its free credits, Steelman keeps a scrambled form of your email address that can’t be turned back into the address. Steelman keeps it after you delete your
          account too, only so that the same address doesn’t get the free credits twice.
        </li>
        <li>When you change your username, Steelman keeps your old one for 30 days so that no one else takes it and links to it still work.</li>
        <li>
          The block that keeps you out of a space ends when an admin invites you back or when you delete your account. The space’s record of changes keeps the removal, even after the space is
          deleted. After you delete your account, that record shows deleted_account instead of you.
        </li>
        <li>PostHog keeps analytics for the period our PostHog plan sets. Analytics aren’t tied to your account, so deleting your account doesn’t delete them.</li>
        <li>Resend keeps records of the emails it sent for a period that Resend sets.</li>
      </ul>

      <h2>Your choices</h2>
      <ul>
        <li>
          <b>Download your data</b> and <b>Delete account</b> are in <a href="/account">Your account</a>. Deleting your account removes your email, your ways of signing in, your votes, your
          assessments, and the text of your comments. It also signs you out everywhere and deletes your reports. What you wrote stays on its steelmen and is credited to deleted_account, so
          other people’s work keeps its context. A steelman you own in a space passes to the space’s owner, or else to its longest-standing admin. Otherwise the steelman passes to its
          longest-standing editor, or else to its longest-standing contributor. If no one can take it, the steelman is deleted with everything on it. A space you own passes to its
          longest-standing admin, or else to the longest-standing member the space invited. A space with no one left to take it is deleted.
        </li>
        <li>You can turn analytics off or on in Cookies and analytics above.</li>
        {/* M3e-5: the two email choices. Invitations and sign-in codes have no switch. */}
        <li>
          <b>Email notifications</b> are in <a href="/account">Your account</a>. Replies emails you once a day when someone replies to your comment, and Closing soon emails you the day before a
          steelman you took part in closes. Each daily email has a link that turns both off without signing in.
        </li>
      </ul>

      <h2>Children</h2>
      <p>Steelman isn’t for children under 13.</p>

      <h2>Changes to this page</h2>
      <p>We date each change at the top of this page, so the date shows when what we keep about you last changed.</p>
      <p>
        This version uses the word steelman throughout, as the rest of Steelman does, and it no longer says what happens to deletions when we restore a backup.
      </p>

      {/* Account suspended links here (J-06). */}
      <h2 id="questions">Questions</h2>
      <p>
        If you have a question, ask Kieran LaMee or <a href="https://github.com/building-with-ai-f26/kfl8095-steelman/issues">open an issue on GitHub</a>.
      </p>
    </main>
  );
}

/** "Usage analytics are on in this browser." with the switch (M4d-11), which the sentence describes. */
function AnalyticsSwitch() {
  const [status, setStatus] = useState<AnalyticsStatus | null>(null);
  useEffect(() => {
    void analyticsStatus().then(setStatus);
  }, []);
  if (status === null) return null;
  const change = async (on: boolean) => {
    if (on) await turnOnAnalytics();
    else chooseAnalytics(false);
    setStatus(await analyticsStatus());
  };
  return (
    <div className="sm-privacy-switch">
      <p id="sm-analytics-state" role="status">
        {STATE[status]}
      </p>
      {status === "on" || status === "off" ? (
        <Switch label="Usage analytics" on={status === "on"} describedBy="sm-analytics-state" onChange={(on) => void change(on)} />
      ) : null}
    </div>
  );
}
