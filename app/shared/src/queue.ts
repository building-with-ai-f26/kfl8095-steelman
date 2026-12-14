// What the offline queue keeps (plans/architecture.md §3). While offline,
// the browser holds the reader's actions in memory and sends them, in
// order, when it's back.
//
// Every write says what the result should be, so for votes and assessments
// the queue keeps only the latest choice per item. The latest goes where it
// was made, after anything it might depend on (an assessment of a revision
// the reader's own queued edit creates, say). Things written are all kept.

import type { WriteAnswer } from "./api.ts";

export type QueuedAction =
  | { kind: "importance"; argumentId: string; value: 1 | -1 | null }
  | { kind: "articulation"; versionId: string; value: 1 | -1 | null }
  | { kind: "assess"; versionId: string; rev: number; supported: boolean | null }
  /** The thumbs-up on a side's whole case (B-10, B-08, M5-2): agree with this side, moving it from any other, or take it back. */
  | { kind: "agreement"; optionId: string; agree: boolean }
  /** The answer to "Are the strongest arguments for the case represented here?" on a side the reader agrees with (B-10, M5-2): Yes, No, or none. */
  | { kind: "strongest"; optionId: string; strongest: boolean | null }
  | { kind: "addArgument"; id: string; optionId: string; versionId: string; wording: string; context: string }
  | { kind: "addWording"; argumentId: string; id: string; wording: string; context: string }
  | { kind: "edit"; versionId: string; baseRev: number; wording: string; context: string }
  | { kind: "delete"; versionId: string }
  /** A new source on a wording (C-01). What it backs up and its limits aren't asked for (the builder, Nov 14), so they go empty. */
  | { kind: "addSource"; versionId: string; id: string; name: string; locator: string; finding: string }
  /** An edit sends the whole source, the fields the screens don't show included, as they were. */
  | { kind: "editSource"; sourceId: string; name: string; locator: string; finding: string; backsUp: string; limits: string }
  /** Takes a source off a wording; it stays on the board. */
  | { kind: "uncite"; versionId: string; sourceId: string };

/** Which item a choice is about, for the kinds where only the latest counts. */
function choiceKey(action: QueuedAction): string | null {
  if (action.kind === "importance") return `importance:${action.argumentId}`;
  if (action.kind === "articulation") return `articulation:${action.versionId}`;
  if (action.kind === "assess") return `assess:${action.versionId}`;
  // The two votes on a side's case are kept per side (B-10, M5-2). A press on the board goes through pressCaseVote
  // (case-votes.ts), which also states every side the reader leaves as taken back.
  if (action.kind === "agreement") return `agreement:${action.optionId}`;
  if (action.kind === "strongest") return `strongest:${action.optionId}`;
  return null;
}

/**
 * Whether a queued action the service refused is dropped without telling the reader (B-10, M5-2): a Yes or a No to
 * "Are the strongest arguments for the case represented here?" refused because the reader no longer agrees with that side, as when they moved their
 * thumbs-up in another window before this one was sent; and a take-back of either vote refused because the side was
 * deleted, which a move to another side replaces anyway. (Taking an answer back where the reader doesn't agree is
 * already done, not refused.)
 */
export function droppedQuietly(action: QueuedAction, answer: WriteAnswer | { status: "not_found" | "invalid" }): boolean {
  if (answer.status !== "refused") return false;
  if (action.kind === "strongest" && answer.reason === "not_agreed") return true;
  const takeBack = (action.kind === "strongest" && action.strongest === null) || (action.kind === "agreement" && !action.agree);
  return takeBack && answer.reason === "option_deleted";
}

export function enqueue(queue: readonly QueuedAction[], action: QueuedAction): QueuedAction[] {
  const key = choiceKey(action);
  const kept = key === null ? queue : queue.filter((queued) => choiceKey(queued) !== key);
  return [...kept, action];
}
