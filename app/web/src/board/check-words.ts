// What a person reads about a wording's AI evidence check (K-02, K-04, C-02,
// M4e-8; plans/ai-buildout.md §4, "When something goes wrong", and §5, "A
// check, when it's ready"). The service sends words such as "dead_link" and
// "already_checking"; each becomes one whole plain sentence here (AGENTS.md
// rule 13), so no prose is stored and nothing the model wrote is ever a
// sentence of ours.

import { MAX_CHECK_SOURCES } from "@steelman/shared";
import type { CheckOutcome, CheckStartAnswer, CheckSummary } from "@steelman/shared";
import { priceChangedSentence, refusalSentence, shortSentence } from "../jobs/words.ts";
import { shortDate } from "../when.ts";
import { WHY } from "./display.ts";

/** What the dot shows: the verdict, or "stale" when the check is out of date. */
export type CheckShown = CheckSummary["verdict"] | "stale";

export const checkShown = (check: CheckSummary): CheckShown => (check.outOfDate ? "stale" : check.verdict);

const VERDICT: Record<CheckShown, string> = {
  supports: "AI says the sources support this wording.",
  partly: "AI says the sources partly support this wording.",
  doesnt: "AI says the sources don’t support this wording.",
  // "Judge", not "read": a check with no verdict may have read every source and found each not enough to judge, or had
  // each quote dropped (shared/src/check.ts wordingVerdict's "unread").
  unread: "AI couldn’t judge any source, so the check cost nothing.",
  // The row's "The sources changed" isn't the whole rule: a new revision of the wording makes it out of date too.
  stale: "The wording or its sources changed after this check, so it’s out of date.",
};

/** What an out-of-date check says, on its robot and as the first line of its panel. */
export const STALE = VERDICT.stale;

/**
 * The robot's name and hint: the verdict in one sentence, how many sources AI couldn't read when it read some, and how
 * many of the wording's `cited` sources it checked when a draft's check read only the pages the draft added.
 */
export function verdictSentence(check: CheckSummary, cited = check.sourcesGiven): string {
  const shown = checkShown(check);
  const unread = shown !== "stale" && shown !== "unread" && check.sourcesUnread > 0 ? ` AI couldn’t read ${check.sourcesUnread} of ${check.sourcesGiven} sources.` : "";
  const some = shown !== "stale" && check.sourcesGiven < MAX_CHECK_SOURCES ? firstSourcesSentence(check.sourcesGiven, cited) : null;
  return VERDICT[shown] + unread + (some === null ? "" : ` ${some}`);
}

/** What the busy robot says while the reader's own check runs. */
export const CHECKING = "AI is checking this wording.";

/** Why the Check button is faded for a role that can't ask. */
export const CHECK_NOT_ALLOWED = "Only people who can vote can ask for an AI check.";

const credits = (n: number) => `${n} ${n === 1 ? "credit" : "credits"}`;

/** The Check button's face, which always shows the price (§5, "Before"). */
export function checkFace(price: number, again: boolean): string {
  return `${again ? "Check again" : "Check"} · ${credits(price)}`;
}

const STILL = " People with access can still assess it.";

/** Why AI couldn't read a source, by the fetcher's reason word (server/src/ai/limits.ts) or the runner's. */
const NOT_READ: Record<string, string> = {
  no_link: "It has no link, so AI couldn’t read it.",
  not_a_web_address: "It has no web link, so AI couldn’t read it.",
  address_refused: "Steelman doesn’t open this kind of address, so AI couldn’t read it.",
  too_many_redirects: "The link redirects too many times, so AI couldn’t read it.",
  blocked: "The site turned AI’s reader away.",
  // A slow page, or a check that ran out of time before it could read or judge this source (server/src/runner/check.ts).
  timeout: "The site took too long to answer, or the check ran out of time, so AI couldn’t judge it.",
  server_error: "The site had an error, so AI couldn’t read it.",
  http_error: "The site refused the request, so AI couldn’t read it.",
  too_big: "The file is too big for AI to read.",
  unsupported_kind: "AI can’t read this kind of file.",
  no_text_layer: "The file holds no text AI can read. It may be a scanned page.",
  sign_in: "The page asks readers to sign in or pay, so AI couldn’t read it.",
  preview: "AI could read only a preview, which isn’t enough to judge.",
  too_little_text: "The page holds too little text for AI to judge.",
  // The check's cost cap left no room to judge this page (server/src/runner/check.ts).
  cost: "The check reached its cost limit, so AI couldn’t judge it.",
  fetcher_failed: "Steelman’s reader didn’t answer, so AI couldn’t read it.",
};

/** One source's outcome in the panel, in one sentence. */
export function sourceSentence(outcome: CheckOutcome, reason: string | null): string {
  switch (outcome) {
    case "supports":
      return "AI says this source supports the wording.";
    case "partly":
      return "AI says this source partly supports the wording.";
    case "doesnt":
      return "AI says this source doesn’t support the wording.";
    case "dead_link":
      return "The link is dead.";
    case "unavailable":
      return "It’s marked unavailable, so AI didn’t read it.";
    case "not_enough":
      return `AI found too little in this source to judge it.${STILL}`;
    case "quote_dropped":
      return `AI’s quote isn’t in this source’s text, so its verdict was dropped.${STILL}`;
    default:
      return (reason !== null && Object.hasOwn(NOT_READ, reason) ? NOT_READ[reason]! : "AI couldn’t read it.") + STILL;
  }
}

/** The name the service sends for an asker who has deleted their account (server/src/account.ts). */
const DELETED_ACCOUNT = "deleted_account";
/** The fake model's name, as a job records it (server/src/runner/gateway.ts FAKE_MODEL). */
const FAKE_MODEL = "fake";

/** Who asked and when (principle 2), in a sentence that starts with a capital whatever the username. */
export function askerSentence(name: string, at: string): string {
  return `This check was asked for by ${name === DELETED_ACCOUNT ? "a deleted account" : name} on ${shortDate(at)}.`;
}

/** Which model answered, or null when none was called (a check that read nothing). The fake model says it isn't real, so a fake verdict on staging isn't taken for one. */
export function modelSentence(model: string): string | null {
  if (!model) return null;
  return model === FAKE_MODEL ? "Steelman’s test model answered, not a real AI model." : `The model was ${model}.`;
}

export const JUDGES_ONLY = "AI judges only what each source says, not whether the source is trustworthy.";
export const HIDDEN_TEXT = "AI reads all of a page’s text, including text a browser may not show.";

/**
 * Said when the wording cites more sources than its check read, or null. A person's check reads the first 10. One that
 * read fewer is an AI draft's, which checked only the pages the draft added, and not the row's sources it carried over.
 */
export function firstSourcesSentence(given: number, cited: number): string | null {
  if (cited <= given) return null;
  return `AI checked ${given < MAX_CHECK_SOURCES ? "" : "the first "}${given} of this wording’s ${cited} sources.`;
}

/** Said when the Check button's start isn't taken, where the person pressed. */
export function checkRefusal(answer: Exclude<CheckStartAnswer, { status: "started" }> | "not_found" | "invalid" | "unreachable", canBuy = false): string {
  if (answer === "not_found") return "Steelman can’t check this wording.";
  if (answer === "invalid" || answer === "unreachable") return answer === "unreachable" ? refusalSentence("unreachable") : "Steelman couldn’t start the check. Try again.";
  if (answer.status === "queue_refused") return "Steelman couldn’t start the evidence check, and your credit came back.";
  switch (answer.reason) {
    case "already_checking":
      return "Someone is already checking this wording. Its result shows beside the evidence meter when it’s done.";
    case "already_checked":
      return "AI has already checked this wording as it stands.";
    case "nothing_changed":
      return "AI couldn’t judge any source, and nothing has changed since that check.";
    case "too_soon":
      return "You can check this wording again an hour after its last check.";
    case "version_deleted":
      return "This wording was deleted, so it can’t be checked.";
    case "version_hidden":
      return "A moderator removed this wording, so it can’t be checked.";
    case "revision_changed":
      return "The wording changed before the check started. Look at it again, then check it.";
    case "no_readable_source":
      // The rule (shared/src/check.ts hasReadableSource) looks at the first MAX_CHECK_SOURCES sources by ID.
      return `None of this wording’s first ${MAX_CHECK_SOURCES} sources has a link AI can read.`;
    case "not_allowed":
      return CHECK_NOT_ALLOWED;
    case "board_closed":
      return WHY.closed.why;
    case "no_access":
      return "You no longer have access to this steelman.";
    case "short":
      return shortSentence(answer.price, answer.balance, canBuy);
    case "new_buyer_limit":
      // server/src/runner/jobs.ts: NEW_BUYER_DAYS (7) after the first paid purchase, bought credits only, by the UTC day.
      return `In the week after your first purchase, you can spend up to ${answer.limit} bought credits a day. Try again tomorrow.`;
    case "kind_paused":
      // The weekly reprice switched the check off because it loses money (M4j-8); the job list then leaves its button out.
      return "Steelman has turned the evidence check off for now, and your credits are untouched.";
    case "price_changed":
      return priceChangedSentence(answer.price);
    case "signed_out":
    case "ai_off":
    case "hourly_limit":
    case "running_limit":
    case "daily_ceiling":
    case "unpaid_limit":
      return refusalSentence(answer, canBuy);
    default:
      return "Steelman couldn’t start the check. Try again.";
  }
}
