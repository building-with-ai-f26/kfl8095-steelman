// The terms (M-11): what the sign-in card's sentence asks people to agree to.
// Readable signed out, at /terms, drawn as the privacy page is. A draft by an
// agent for the builder to review: it is not legal advice, and what it says is
// the builder's call. Each [BUILDER: …] is a fact only the builder can give.
//
// Its order and plain-language approach follow GitHub's Terms of Service
// (sections from accounts to changes, with plain words throughout), Wikimedia's
// Terms of Use (a list of what not to do, and moderation by the people who run
// each page), Anthropic's Consumer Terms and OpenAI's Terms of Use (AI can be
// wrong, and the person answers for what they post), and Figma's terms
// (prepaid credits that expire). All were read live on December 18, 2026.
// Their sentences aren't copied, and the liability sections are in plain
// sentences rather than capitals.
//
// What it says about credits follows plans/ai-buildout.md §7 and record 008,
// and its numbers are checked against the code (test/terms-numbers.test.ts).
// The sections on AI and credits say that they apply only where Steelman
// offers them, because production has neither yet.

import { TitleBar } from "./BackLink.tsx";

const ISSUES = "https://github.com/building-with-ai-f26/kfl8095-steelman/issues";

export function Terms() {
  return (
    <main className="sm-legal">
      <TitleBar here="/terms">
        <h1>Terms</h1>
      </TitleBar>
      <p className="sm-legal-date">Updated December 18, 2026</p>
      <p className="sm-legal-lede">
        These terms are the agreement between you and Steelman. They say what you may do on Steelman, what we may do with what you post, how credits work, and what we are and aren’t responsible for.
      </p>
      <p>
        In these terms, “we” and “us” mean [BUILDER: the legal name of the person or company that runs Steelman], who runs Steelman as a class project. “You” means the person who uses
        Steelman.
      </p>
      <p>
        By signing in to Steelman, you agree to these terms. The <a href="/privacy">privacy page</a> says what we keep about you and why.
      </p>

      <h2>Who can use Steelman</h2>
      <ul>
        <li>You must be at least 13 years old to use Steelman.</li>
        <li>If you are under 18, you need a parent’s or guardian’s permission to buy credits.</li>
        <li>If we have suspended your account, you may not make another account to keep using Steelman.</li>
      </ul>

      <h2>Your account</h2>
      <ul>
        <li>You sign in with a code that we email to you or with your Google account, so you have no Steelman password to keep.</li>
        <li>Anyone who can read your email can sign in as you, so keep your email account secure.</li>
        <li>You are responsible for everything done with your account. If you think someone else has used it, tell us as Questions below explains.</li>
        <li>Use one account. Don’t make more accounts to vote twice, to get more free credits, or to get around a limit.</li>
        <li>Choose a username that doesn’t pretend to be another person, an organization, or Steelman.</li>
      </ul>

      <h2>What you post</h2>
      <ul>
        <li>You own what you write on Steelman, including your arguments, wordings, context, sources, comments, and the names and descriptions of your spaces.</li>
        <li>
          So that Steelman can work, you give us permission to store, copy, show, and format what you post, worldwide and without payment. We use this permission only to run Steelman, which
          includes showing what you post to the people who can open the steelman or space where you posted it.
        </li>
        <li>
          Everyone who can open a steelman may quote what you wrote there, write a new wording of your argument, combine your argument with a similar one, and vote on it. That is how a
          steelman finds the strongest case, and you agree to it when you post.
        </li>
        <li>When someone on a steelman asks for AI, what is written on that steelman may be sent to the AI providers that the privacy page names.</li>
        <li>Anyone with a Steelman account can join a public space and read what is posted there.</li>
        <li>
          This permission lasts while what you posted stays on Steelman. If you delete your account, your arguments, wordings, and sources stay on their steelmen, credited to deleted_account,
          so the permission continues for them.
        </li>
        <li>Post only what you have the right to post. When you use someone else’s words, quote only what you need and say where they came from.</li>
        <li>We don’t sell what you post, and we don’t use it for advertising.</li>
      </ul>

      <h2>Rules for taking part</h2>
      <p>Steelman exists to find the strongest case for each side of a question, so argue in good faith. Don’t use Steelman to do any of these things.</p>
      <ul>
        <li>Don’t harass, threaten, or bully anyone, and don’t attack people for who they are.</li>
        <li>Don’t post spam or advertising, and don’t post the same thing over and over.</li>
        <li>Don’t share someone’s private information, such as their address or phone number, without their permission.</li>
        <li>Don’t pretend to be someone else, and don’t mislead people about who wrote something.</li>
        <li>Don’t post anything illegal, any sexual content involving minors, or anything that infringes someone’s copyright or other rights.</li>
        <li>Don’t link to malware or to pages that are meant to trick people.</li>
        <li>Don’t invite people by email who wouldn’t expect to hear from you, because Steelman’s email to them names you.</li>
        <li>Don’t try to get into accounts, steelmen, or spaces that aren’t open to you, and don’t try to get around Steelman’s limits.</li>
        <li>Don’t overload Steelman, and don’t use scripts or bots to make accounts, post, or vote.</li>
      </ul>

      <h2>Reports and moderation</h2>
      <ul>
        <li>Anyone who can open a steelman can report a wording or a comment on it as spam, abuse, off topic, or something else.</li>
        <li>The owner and editors of a steelman can hide a wording or a comment with a reason, and they can restore it later. Everyone else sees that it was hidden and why.</li>
        <li>An admin of a space can remove a member from it.</li>
        <li>Owners, editors, and admins are people who use Steelman, not our staff. We aren’t responsible for how they run their steelmen and spaces.</li>
        <li>
          We can hide or remove anything that breaks these terms or the law, and we can suspend an account that breaks them. A suspended account can’t sign in, and what it wrote stays on its
          steelmen.
        </li>
        <li>If you think something on Steelman infringes your copyright, tell us as Questions below explains.</li>
      </ul>

      <h2>AI</h2>
      <p>
        This section applies only where Steelman offers AI, which it doesn’t do everywhere yet. The owner of a steelman or a space can turn AI off there, and you can turn it off for yourself
        in <a href="/account">Your account</a>.
      </p>
      <ul>
        <li>Where AI is on, you can ask it to check whether a wording’s sources support it, or to draft a new wording or argument.</li>
        <li>
          AI can be wrong. A check can misread a source, and a draft can say something false or cite a source that doesn’t back it up. Read the sources yourself before you rely on what AI
          says.
        </li>
        <li>
          AI’s work is always labelled. Everyone who can see an AI check sees who asked for it, and an AI draft shows the name of the person who asked for it with a mark that says AI wrote
          it.
        </li>
        <li>An AI draft posts at once under your name, so you answer for it as you do for what you write yourself. If a draft is wrong, edit it or delete it.</li>
        <li>The owner and editors of a steelman can hide an AI draft with the reason AI draft.</li>
        <li>We claim no ownership of what AI writes for you, and the rules in What you post apply to it as they do to your own writing.</li>
        <li>Don’t use AI on Steelman to make anything that these terms don’t allow.</li>
        <li>
          Steelman limits how much AI each person can use in an hour, and how much AI all of Steelman can use in a day. When the daily limit is reached, AI stops for everyone until the next
          day, including people who bought credits.
        </li>
      </ul>

      <h2>Credits and payments</h2>
      <p>This section applies only where Steelman sells credits, which it doesn’t do everywhere yet.</p>
      <ul>
        <li>Credits pay for AI. Each AI button shows its price in credits before you start, and you pay the price it shows.</li>
        <li>Every new account gets 25 free credits once. Free credits are spent before credits you buy, they don’t expire, and they are never paid out as money.</li>
        <li>
          You buy credits in packs, and Buy credits in Your account shows each pack’s price in US dollars and how many credits it holds. Stripe’s page takes your payment, and Steelman never
          sees your card number.
        </li>
        <li>Credits have no cash value. You can’t sell them, give them to another account, or exchange them for money, except through a refund below.</li>
        <li>
          For 14 days after you buy a pack, you can refund the credits from it that you haven’t used, with Refund in Your account. You get back the share of what you paid that matches the
          unused credits, on the card that paid. You can make at most 3 refunds in 30 days. If you need another refund, ask us.
        </li>
        <li>Credits you have used are never refunded. If a job fails, or you stop it, its credits come back to you.</li>
        <li>Credits you buy expire 12 months after you buy them, and expired credits aren’t refunded.</li>
        <li>
          If your bank reverses a payment, or the payment is refunded another way, we take back the credits it bought. If you have already spent them, your balance can go below zero, and AI
          stops for you until you buy more. While a payment is disputed with your bank, you can’t refund it in Steelman.
        </li>
        <li>We may limit how many credits one person can buy in a day.</li>
        <li>We may change the packs and their prices. A change applies only to packs bought after it.</li>
        <li>We may change how many credits an AI action costs. A lower price applies at once, and a higher price applies only 30 days after we announce it in Steelman.</li>
        <li>
          If you delete your account, every credit left in it is lost, including credits you bought, and nothing is refunded. Before you delete your account, refund any pack that is still
          within its 14 days.
        </li>
        <li>If a payment reaches us after its account was deleted, we refund it in full.</li>
        <li>If we stop selling AI or close Steelman, we refund the unused credits you bought that haven’t expired.</li>
      </ul>

      <h2>Deleting content and accounts</h2>
      <ul>
        <li>You can delete a wording or a comment you wrote, and we erase its text.</li>
        <li>The owner of a steelman can delete it, and then nobody can open it. The owner can restore it for 30 days, and after that we erase what everyone wrote on it.</li>
        <li>
          You can delete your account in Your account at any time. Deleting it erases your email, your votes, your assessments, and the text of your comments. Your arguments, wordings, and
          sources stay on their steelmen, credited to deleted_account.
        </li>
        <li>You can download a copy of your data in Your account before you delete it.</li>
        <li>
          The <a href="/privacy">privacy page</a> lists everything that deleting removes and keeps. Something deleted can stay in our backups until they expire.
        </li>
      </ul>

      <h2>Suspending and ending accounts</h2>
      <ul>
        <li>You can stop using Steelman at any time.</li>
        <li>We can suspend or end your account if you break these terms, if the law requires it, or if your account puts other people or Steelman at risk.</li>
        <li>When we can, we tell you why. If you think we made a mistake, tell us as Questions below explains.</li>
        <li>If we end your account for a reason other than a break of these terms, we refund the unused credits you bought that haven’t expired.</li>
      </ul>

      <h2>A class project</h2>
      <ul>
        <li>Steelman is a class project that one person runs, and it is still being built.</li>
        <li>Features can change or go away, Steelman can stop working for a while, and data can be lost.</li>
        <li>We don’t promise that Steelman will be available at any time or for any length of time.</li>
        <li>If we decide to close Steelman, we tell you in Steelman at least 30 days before, so that you can download your data.</li>
      </ul>

      <h2>Disclaimers</h2>
      <p>Read this section and the next one carefully, because they limit what we are responsible for.</p>
      <ul>
        <li>As far as the law allows, we provide Steelman as it is and as it is available, without any promise that it is accurate, complete, secure, or free of errors.</li>
        <li>
          The arguments, votes, scores, and AI checks on Steelman are people’s views and AI’s estimates, not facts that we vouch for. Don’t rely on them alone for medical, legal, financial,
          or other important decisions.
        </li>
        <li>We aren’t responsible for what other people post, or for the websites that sources link to.</li>
      </ul>

      <h2>Limits of liability</h2>
      <ul>
        <li>As far as the law allows, we aren’t liable for indirect losses that come from using Steelman, such as lost profits, lost data, or harm to your reputation.</li>
        <li>As far as the law allows, the most we owe you for all claims about Steelman is what you paid us in the 12 months before the claim, or $50 if that is more.</li>
        <li>Some places don’t allow these limits. Where your local law gives you rights that these terms can’t take away, those rights still apply.</li>
      </ul>

      <h2>Changes to these terms</h2>
      <ul>
        <li>We may change these terms, and we date each change at the top of this page.</li>
        <li>When a change takes away a right you have or adds a cost, we tell you in Steelman at least 30 days before it applies. Other changes apply when we post them.</li>
        <li>If you keep using Steelman after a change applies, you agree to the new terms. If you don’t agree, stop using Steelman, and you can delete your account.</li>
      </ul>
      <p>This is the first version of these terms.</p>

      <h2>Law and disputes</h2>
      <ul>
        <li>These terms are governed by the laws of [BUILDER: the state or country whose law governs these terms].</li>
        <li>Any dispute about Steelman goes to the courts of [BUILDER: the place whose courts hear disputes], unless the law where you live lets you bring it there.</li>
        <li>If a court finds that part of these terms can’t be enforced, the rest still applies.</li>
        <li>If we don’t enforce part of these terms at once, we can still enforce it later.</li>
      </ul>

      <h2 id="questions">Questions</h2>
      <p>
        If you have a question about these terms, want to report something that breaks them, or think we made a mistake, ask Kieran LaMee, email [BUILDER: an email address for questions and
        legal notices], or <a href={ISSUES}>open an issue on GitHub</a>.
      </p>
    </main>
  );
}
