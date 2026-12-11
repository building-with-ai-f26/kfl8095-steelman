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
