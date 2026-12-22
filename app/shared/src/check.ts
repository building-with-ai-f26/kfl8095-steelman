// The evidence check's words and its one rule for "out of date" (K-02,
// M4e-7; plans/ai-buildout.md §4, "How AI output joins the board", rule 4, and
// the M4e backlog's choices).
//
// A check is out of date when the wording has a newer revision than the one it
// read, or when a source it read is now marked unavailable. A source it didn't
// read (a dead link, one it couldn't read, or one already marked unavailable)
// leaves it current when someone marks it, because the check offered that. A
// change of a source's link gives every wording that cites it a new revision
// (sources.ts editSource), so the revision rule covers it. Clearing a mark
// makes the check current again. checkOutOfDate is the rule, and nothing else
// decides it.
//
// Whether Check is offered for a wording (M4e-6) rests on two more rules
// here, which the start of a check (server/src/runner/jobs.ts) asks and the
// browser can ask of the board's answer: hasReadableSource, and
// checkMayBeAsked, which reads how the newest check stands (checkStanding).

import { webLink } from "./inputs.ts";

/** A check's verdict on a wording: supported, partly, not supported, or no source read. */
export type CheckVerdict = "supports" | "partly" | "doesnt" | "unread";

/** What a check found for one source it was given. */
export type CheckOutcome = "supports" | "partly" | "doesnt" | "not_enough" | "dead_link" | "not_read" | "unavailable" | "quote_dropped";

/** The outcomes of a source the check read. A dropped quote was read, but its verdict was dropped. */
export const CHECK_READ_OUTCOMES: readonly CheckOutcome[] = ["supports", "partly", "doesnt", "not_enough", "quote_dropped"];

export const checkRead = (outcome: string): boolean => (CHECK_READ_OUTCOMES as readonly string[]).includes(outcome);

/** What decides whether a check is out of date: the revision it read, the wording's revision now, and each source it was given as it stands now. */
export interface CheckFreshness {
  checkedRev: number;
  currentRev: number;
  sources: readonly { outcome: string; unavailable: boolean }[];
}

/** Whether a check no longer describes the wording as it stands. */
export function checkOutOfDate({ checkedRev, currentRev, sources }: CheckFreshness): boolean {
  return currentRev !== checkedRev || sources.some((source) => source.unavailable && checkRead(source.outcome));
}

/** The most sources one check reads, for its 1 credit whatever the number: the first ones in the order the board lists them, by the source's ID. */
export const MAX_CHECK_SOURCES = 10;

/**
 * Whether a check of a wording would have a source to read: one of the first 10 sources its revision cites, by ID, has
 * a web link and isn't marked unavailable. A check reads no other source, so Check isn't offered without one.
 *
 * "By ID" is JavaScript's comparison of the IDs' characters. The runner (server/src/runner/check.ts) takes its first 10
 * in SQL with `collate "C"`, which compares bytes: for IDs, which are written in base64url's ASCII letters, digits,
 * `-`, and `_`, the two orders are the same. A language collation would sort mixed case and `-` and `_` another way.
 */
export function hasReadableSource(cited: readonly { id: string; locator: string; unavailable: boolean }[]): boolean {
  const first = [...cited].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0)).slice(0, MAX_CHECK_SOURCES);
  return first.some((source) => !source.unavailable && webLink(source.locator.trim()) !== null);
}

/**
 * Every way a source can end with no verdict, sorted once (K-02; the builder's decision of December 21): whether the
 * cause stays the same however often AI asks, or may pass with time. A key is the outcome's word or, for a source that
 * wasn't read (`not_read`), the reason's. server/test/runner/check-endings.test.ts fails when the fetcher
 * (server/src/ai/limits.ts) or the runner (server/src/runner/check.ts) gains a reason that isn't sorted here.
 */
export const CHECK_ENDINGS: Readonly<Record<string, "stays" | "may_pass">> = {
  // The source itself: its link or its file is what it is until someone changes it, which is a new revision.
  no_link: "stays",
  not_a_web_address: "stays",
  address_refused: "stays",
  dead_link: "stays",
  too_many_redirects: "stays",
  too_big: "stays",
  unsupported_kind: "stays",
  no_text_layer: "stays",
  too_little_text: "stays",
  // The site's answer to an automated reader. The fetcher counts a 429 as blocked, and never tries it again.
  blocked: "stays",
  http_error: "stays",
  sign_in: "stays",
  preview: "stays",
  // Marked unavailable by a person. checkStanding asks whether the mark has been cleared since.
  unavailable: "stays",
  // AI read the page, and the next check would judge the same saved text.
  not_enough: "stays",
  // The page's worst-case cost against the check's cap, worked out from its length, so the same page never fits.
  cost: "stays",
  // AI misquoted the page, so code dropped its verdict. Asked again, it may quote the page correctly.
  quote_dropped: "may_pass",
  // A slow or failing site, a check that ran out of time (the pages it did read are kept), or a reader that was down.
  timeout: "may_pass",
  server_error: "may_pass",
  fetcher_failed: "may_pass",
  // The steelman was deleted while the page was read, and it can be restored. No result is saved with it.
  steelman_deleted: "may_pass",
};

/** How long after a check whose cause may pass another may be asked for (the builder's decision of December 21). */
export const CHECK_AGAIN_AFTER_MS = 60 * 60_000;

/** One source a check was given: its outcome, the reason word of one that wasn't read, and the source as it stands now. */
export interface CheckedSource {
  outcome: string;
  reason: string | null;
  unavailable: boolean;
  locator: string;
}

/** How a source with no verdict ended, as a key of CHECK_ENDINGS. */
const endingOf = ({ outcome, reason }: Pick<CheckedSource, "outcome" | "reason">): string => (outcome === "not_read" ? (reason ?? outcome) : outcome);

/** The one ending that every source of a check with no verdict shares, a key of CHECK_ENDINGS, and how many sources there were. */
export interface SharedEnding {
  ending: string;
  sources: number;
}

/** The ending these sources share, or undefined when they ended for different causes. */
export function sharedEnding(sources: readonly Pick<CheckedSource, "outcome" | "reason">[]): SharedEnding | undefined {
  const [ending, ...others] = new Set(sources.map(endingOf));
  return ending === undefined || others.length > 0 ? undefined : { ending, sources: sources.length };
}

/** How a wording's newest check stands now, for the board's answers and the start of the next check. */
export interface CheckStanding {
  outOfDate: boolean;
  /**
   * Only for a current check with no verdict: from when another may be asked for, as an ISO string, or null when asking
   * again can't help until the wording or its sources change. Left out when a check may be asked for now.
   */
  askAgain?: string | null;
  /** Only for a current check with no verdict whose every source ended for one cause: that cause. */
  why?: SharedEnding;
}

/**
 * How a check stands: whether it is out of date and, when it gave no verdict, why, and whether and when asking again
 * can help. It can't while every source ended for a cause that stays, and it can an hour after the check when any
 * cause may pass. A source that the check skipped as unavailable, whose mark has been cleared since, is one AI has
 * never tried, so it may be asked for now. A reason that isn't sorted counts as one that may pass.
 */
export function checkStanding({ verdict, checkedRev, currentRev, at, sources }: { verdict: CheckVerdict; checkedRev: number; currentRev: number; at: Date; sources: readonly CheckedSource[] }): CheckStanding {
  const outOfDate = checkOutOfDate({ checkedRev, currentRev, sources });
  if (outOfDate || verdict !== "unread") return { outOfDate };
  const why = sharedEnding(sources);
  const standing = { outOfDate, ...(why ? { why } : {}) };
  if (sources.some((source) => source.outcome === "unavailable" && !source.unavailable && webLink(source.locator.trim()) !== null)) return standing;
  return sources.every((source) => CHECK_ENDINGS[endingOf(source)] === "stays")
    ? { ...standing, askAgain: null }
    : { ...standing, askAgain: new Date(at.getTime() + CHECK_AGAIN_AFTER_MS).toISOString() };
}

/** A wording's newest check, as checkMayBeAsked asks about it: the board's answer carries the same fields. */
export type NewestCheck = { verdict: CheckVerdict } & CheckStanding;

/**
 * Whether a check of a wording may be asked for, given its newest check: when it has none, when that one is out of date,
 * or when it gave no verdict and asking again can help (checkStanding). A current check with a verdict isn't asked for
 * again, so nobody pays twice for the same reading, and neither is one whose every source would end the same way. A
 * check that failed saves no result, so the newest check is the one before it. `now` is the service's time. Without it, a
 * wait isn't over.
 */
export function checkMayBeAsked(newest: NewestCheck | undefined, now?: Date): boolean {
  if (newest === undefined || newest.outOfDate) return true;
  if (newest.verdict !== "unread" || newest.askAgain === null) return false;
  return newest.askAgain === undefined || (now !== undefined && now.getTime() >= Date.parse(newest.askAgain));
}
