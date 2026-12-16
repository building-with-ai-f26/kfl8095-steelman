// How the service sends email: sign-in codes, and the emails for changing an
// account's email (M2-8c): a code to the new address, a note to an address
// another account already uses, and a note to the old address afterwards.
// From M3e-3, invitations by email to a steelman.
//
// Locally (`npm run dev`) codes are printed to the terminal instead of sent
// (plans/architecture.md §6). The tests keep them in memory. Deployed, they
// go through Resend (M1-14a), by its HTTP API: no package needed.
//
// The weekly margin report goes to the builder the same way (K-04, M4j-3;
// payments/report-email.ts), from the daily job and the operator job. It is
// its own small interface, so the sign-in senders don't have to carry it.

import { CODE_LASTS_MINUTES } from "@steelman/shared";

export interface EmailSender {
  sendSignInCode(to: string, code: string): Promise<void>;
  /** The code that makes `to` an account's new email (M2-8c). */
  sendEmailChangeCode(to: string, code: string): Promise<void>;
  /** Sent instead of that code when another account already uses `to`, so the form doesn't say who has an account. */
  sendEmailInUse(to: string): Promise<void>;
  /** To the old address, once an account's email has changed (as Notion). */
  sendEmailChanged(to: string, newEmail: string): Promise<void>;
  /** An invitation by email to a steelman (M3e-3, H-01): who invited them, the question, the role, and the link. */
  sendInvite(to: string, invite: InviteEmail): Promise<void>;
  /** The daily email of replies and closing soon (M3e-6, L-07), with List-Unsubscribe headers that call `unsubscribe`. */
  sendDigest(to: string, digest: DigestEmail): Promise<void>;
}

/** The daily email (M3e-6): its text, and the one-click address its List-Unsubscribe header names (RFC 8058). */
export interface DigestEmail {
  subject: string;
  text: string;
  unsubscribe: string;
}

/** What an invitation email carries (M3e-3), as Google's sharing email does: no message of the inviter's own. */
export interface InviteEmail {
  /** The inviter's username. */
  inviter: string;
  question: string;
  role: "viewer" | "voter" | "contributor" | "editor";
  /** The board's own link. */
  link: string;
}

/** What each role lets the invited person do, as the email says it. */
const YOU_CAN = { viewer: "view", voter: "vote", contributor: "contribute", editor: "edit" } as const;

/**
 * Whether a mail app could turn any of an owner's text into a link (the second reader's finding on M3e-3): a scheme,
 * "www.", an email address, or a bare domain such as evil.test. Steelman's own emails then leave the text out, so no
 * one can send a link from Steelman's address. Letters of any script count, and so does each dot IDNA reads as a dot.
 * It errs toward leaving text out ("Node.js" and "fine.Really" count): a question loses nothing but its words in the
 * email. It lets through a Chinese or Japanese name after 。, such as 例子。中国, since that is how a sentence ends there. Usernames can't trip it, since they hold
 * only letters, digits, and underscores (USERNAME).
 */
export function mayBecomeLink(text: string): boolean {
  // NFKC makes a full-width dot "." and a half-width "｡" into "。".
  const plain = text.normalize("NFKC");
  return (
    /\b[a-z][a-z0-9+.-]*:\/\//i.test(plain) ||
    /\b(mailto|tel|sms|javascript|data|file|ftp):/i.test(plain) ||
    /\bwww[.。]/iu.test(plain) ||
    /\S@\S/.test(plain) ||
    // A domain in any script: a letter, digit, or hyphen, a dot, then two letters, as in evil.test, пример.рф, or 例子.中国.
    /[\p{L}\p{N}-]\.\p{L}{2}/u.test(plain) ||
    // IDNA's ideographic full stop is a dot too, but in Chinese and Japanese it ends a sentence, so it counts only before
    // two letters of a script that doesn't use it that way, as in evil。com.
    /[\p{L}\p{N}-]。(?![\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}])\p{L}{2}/u.test(plain)
  );
}

/**
 * The invitation email's subject and text (M3e-3), copied from Google's sharing email: every line a full sentence. A
 * question a mail app could turn into a link is left out (mayBecomeLink).
 */
export function inviteEmail({ inviter, question, role, link }: InviteEmail): { subject: string; text: string } {
  const what = mayBecomeLink(question) ? "a steelman" : `“${question}”`;
  return {
    subject: `${inviter} invited you to a steelman`,
    text: `${inviter} invited you to ${what} on Steelman. You can ${YOU_CAN[role]}.\n\n${link}\n\nSign in with this email address to open it.\n\nIf you don’t know ${inviter}, you can ignore this email.\n`,
  };
}

/** Sends the weekly margin report to the builder (M4j-3). Its lines become the email's paragraphs. */
export interface MarginReportSender {
  sendMarginReport(to: string, subject: string, lines: readonly string[]): Promise<void>;
}

/** For `npm run dev` only: prints the code where the builder can see it. Never for a deployed service, whose output is its logs. */
export const terminalEmail: EmailSender = {
  async sendSignInCode(to, code) {
    console.log(`\n  Sign-in code for ${to}: ${code}\n  (printed, not emailed: this is npm run dev)\n`);
  },
  async sendEmailChangeCode(to, code) {
    console.log(`\n  Code to make ${to} an account's email: ${code}\n  (printed, not emailed: this is npm run dev)\n`);
  },
  async sendEmailInUse(to) {
    console.log(`\n  To ${to}: another account asked to use this email, which already has an account\n  (printed, not emailed: this is npm run dev)\n`);
  },
  async sendEmailChanged(to, newEmail) {
    console.log(`\n  To ${to}: this account's email is now ${newEmail}\n  (printed, not emailed: this is npm run dev)\n`);
  },
  async sendInvite(to, invite) {
    const { subject, text } = inviteEmail(invite);
    console.log(`\n  To ${to}: ${subject}\n\n${text}\n  (printed, not emailed: this is npm run dev)\n`);
  },
  async sendDigest(to, { subject, text }) {
    console.log(`\n  To ${to}: ${subject}\n\n${text}\n  (printed, not emailed: this is npm run dev)\n`);
  },
};

/** How long a code works, as the email says: the same constant sign-in.ts and the privacy page use (M3d-37). */
const CODE_LASTS = `${CODE_LASTS_MINUTES} minutes`;

/**
 * Sends Steelman's emails through Resend's API (resend.com/docs/api-reference/emails/send-email).
 * A refusal is an error that names neither the address nor the code, since errors reach the logs.
 */
export function resendEmail({ apiKey, from, fetch: send = fetch }: { apiKey: string; from: string; fetch?: typeof fetch }): EmailSender & MarginReportSender {
  async function email(to: string, subject: string, text: string, refused: string, headers?: Record<string, string>): Promise<void> {
    const response = await send("https://api.resend.com/emails", {
      method: "POST",
      // A Resend that doesn't answer mustn't hold the person's sign-in for minutes.
      signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ from, to: [to], subject, text, ...(headers ? { headers } : {}) }),
    });
    if (!response.ok) throw new Error(`${refused}: ${response.status}`);
  }
  return {
    sendSignInCode: (to, code) =>
      email(
        to,
        `Your Steelman sign-in code: ${code}`,
        `Your code to sign in to Steelman is ${code}.\n\nIt works for ${CODE_LASTS}. If you didn’t ask for it, you can ignore this email: nobody can sign in without the code.\n`,
        "Resend refused the sign-in email",
      ),
    sendEmailChangeCode: (to, code) =>
      email(
        to,
        `Your code to confirm your new Steelman email: ${code}`,
        `Enter ${code} on Steelman to make this your account’s email.\n\nIt works for ${CODE_LASTS}. If you didn’t ask for it, you can ignore this email: no account’s email changes without the code.\n`,
        "Resend refused the email",
      ),
    sendEmailInUse: (to) =>
      email(
        to,
        "You already have a Steelman account with this email",
        "Someone asked to change their Steelman account’s email to this one, but this email already has its own Steelman account. If that was you, sign in with this email instead. If it wasn’t, you can ignore this email.\n",
        "Resend refused the email",
      ),
    sendEmailChanged: (to, newEmail) =>
      email(to, "Your Steelman email changed", `The email for your Steelman account is now ${newEmail}. If you didn’t make this change, reply to this email.\n`, "Resend refused the email"),
    sendInvite: (to, invite) => {
      const { subject, text } = inviteEmail(invite);
      return email(to, subject, text, "Resend refused the invitation email");
    },
    // One-click unsubscribe (RFC 8058), as Resend's guide and Gmail's sender guidelines ask of a regular email.
    sendDigest: (to, { subject, text, unsubscribe }) =>
      email(to, subject, text, "Resend refused the daily email", { "List-Unsubscribe": `<${unsubscribe}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }),
    sendMarginReport: (to, subject, lines) => email(to, subject, `${lines.join("\n\n")}\n`, "Resend refused the margin report's email"),
  };
}
