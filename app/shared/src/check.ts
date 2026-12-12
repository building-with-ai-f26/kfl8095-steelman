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
// makes the check current again. The board's answers and the check's panel
// both ask checkOutOfDate, and nothing else decides it.
//
// Whether Check is offered for a wording (M4e-6) rests on two more rules
// here, which the start of a check (server/src/runner/jobs.ts) asks and the
// browser can ask of the board's answer: hasReadableSource, and
// checkMayBeAsked.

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
 * Whether a check of a wording may be asked for, given its newest check: when it has none, when that one has no verdict
 * (it read nothing, or every source it read was not enough to judge), or when it is out of date. A current check with
 * a verdict isn't asked for again, so nobody pays twice for the same reading. A check that failed saves no result, so
 * the newest check is the one before it.
 */
export function checkMayBeAsked(newest: { verdict: CheckVerdict; outOfDate: boolean } | undefined): boolean {
  return newest === undefined || newest.verdict === "unread" || newest.outOfDate;
}
