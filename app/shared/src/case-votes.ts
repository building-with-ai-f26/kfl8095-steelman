// The two votes on a side's whole case (B-10, B-08, M5-2), as the reader sees
// them at once: the totals the service last sent, with the reader's own
// queued presses applied in the order the queue keeps them, as the service
// will apply them when they're sent.
//
// One row per person per steelman: agreeing with a side moves the thumbs-up
// from any other side and takes back the answer there; taking it back takes
// the answer with it; an answer counts only on the side the reader agrees with.

import type { CaseVotes, OptionRow } from "./api.ts";
import { enqueue } from "./queue.ts";
import type { QueuedAction } from "./queue.ts";

/** A press of the thumbs-up or of Yes or No on a side's header. */
export type CaseVotePress = Extract<QueuedAction, { kind: "agreement" | "strongest" }>;

const NONE: CaseVotes = { agree: 0, yes: 0, no: 0, myAgree: false, myStrongest: null };

/** Each side's totals and the reader's own votes, by option ID, after the reader's queued presses. */
export function caseVotesShown(options: readonly OptionRow[], mine: readonly QueuedAction[]): Record<string, CaseVotes> {
  const shown: Record<string, CaseVotes> = Object.fromEntries(options.map((option) => [option.id, { ...(option.caseVotes ?? NONE) }]));
  const withdraw = (votes: CaseVotes) => {
    votes.agree--;
    if (votes.myStrongest === true) votes.yes--;
    if (votes.myStrongest === false) votes.no--;
    votes.myAgree = false;
    votes.myStrongest = null;
  };
  for (const action of mine) {
    if (action.kind !== "agreement" && action.kind !== "strongest") continue;
    const votes = shown[action.optionId];
    if (!votes) continue;
    if (action.kind === "agreement") {
      if (action.agree === votes.myAgree) continue;
      if (!action.agree) withdraw(votes);
      else {
        for (const other of Object.values(shown)) if (other.myAgree) withdraw(other);
        votes.agree++;
        votes.myAgree = true;
      }
    } else if (votes.myAgree && action.strongest !== votes.myStrongest) {
      if (votes.myStrongest === true) votes.yes--;
      if (votes.myStrongest === false) votes.no--;
      if (action.strongest === true) votes.yes++;
      if (action.strongest === false) votes.no++;
      votes.myStrongest = action.strongest;
    }
  }
  return shown;
}

/**
 * The queue after the reader presses the thumbs-up, or Yes or No, on a side (B-10, M5-2). `options` are the sides as
 * the service last sent them. Every queued vote states its result, so the queue leaves the service where the screen
 * shows the reader, whatever the service held before and in whatever order the queue is sent:
 *
 *   * moving the thumbs-up from Y to X queues Y's answer taken back, Y's agreement taken back, and X's agreement;
 *   * taking the thumbs-up back from X queues X's answer taken back and X's agreement taken back, so that agreeing with X
 *     again, which replaces the take-back in the queue, still leaves no answer, as it does online;
 *   * an answer counts only on the side the reader agrees with on the screen;
 *   * a press that changes nothing on the screen queues nothing.
 *
 * A Yes or a No the service then refuses because the reader no longer agrees is dropped without an error (droppedQuietly).
 */
export function pressCaseVote(queue: readonly QueuedAction[], options: readonly OptionRow[], press: CaseVotePress): QueuedAction[] {
  const shown = caseVotesShown(options, queue);
  const side = shown[press.optionId];
  if (!side) return [...queue];
  if (press.kind === "strongest") return side.myAgree && side.myStrongest !== press.strongest ? enqueue(queue, press) : [...queue];
  if (press.agree === side.myAgree) return [...queue];
  if (!press.agree) return enqueue(enqueue(queue, { kind: "strongest", optionId: press.optionId, strongest: null }), press);
  let next = [...queue];
  for (const [id, votes] of Object.entries(shown)) {
    if (id === press.optionId || !votes.myAgree) continue;
    next = enqueue(next, { kind: "strongest", optionId: id, strongest: null });
    next = enqueue(next, { kind: "agreement", optionId: id, agree: false });
  }
  return enqueue(next, press);
}
