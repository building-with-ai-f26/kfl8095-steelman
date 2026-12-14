import { describe, expect, test } from "vitest";
import { caseVotesShown, droppedQuietly, pressCaseVote } from "@steelman/shared";
import type { CaseVotePress, CaseVotes, OptionRow, QueuedAction } from "@steelman/shared";

// The two votes on a side's whole case (B-10, M5-2): "I agree with this case"
// (the thumbs-up, which is also declaring the side you support, B-08) and
// "Are the strongest arguments for the case represented here?", Yes or No, offered only on
// the side the reader agrees with. One row per person per steelman: agreeing with another
// side moves the thumbs-up and takes back the answer on the side left.

const NONE: CaseVotes = { agree: 0, yes: 0, no: 0, myAgree: false, myStrongest: null };
const option = (id: string, caseVotes: Partial<CaseVotes> = {}): OptionRow => ({ id, name: id, position: 1, deleted: false, changedSeq: 1, caseVotes: { ...NONE, ...caseVotes } });
const agree = (optionId: string, value = true): CaseVotePress => ({ kind: "agreement", optionId, agree: value });
const answer = (optionId: string, strongest: boolean | null): CaseVotePress => ({ kind: "strongest", optionId, strongest });
/** The queue after the reader's presses, starting from the sides as the service last sent them. */
const pressed = (options: OptionRow[], ...presses: CaseVotePress[]) => presses.reduce((queue, press) => pressCaseVote(queue, options, press), [] as QueuedAction[]);
const two = () => [option("a"), option("b")];

describe("the totals a reader sees after their own presses", () => {
  test("M5-2, B-10, B-08: agreeing with a side counts the reader on it", () => {
    const start = [option("a", { agree: 2 }), option("b")];
    const shown = caseVotesShown(start, pressed(start, agree("a")));

    expect(shown.a).toEqual({ agree: 3, yes: 0, no: 0, myAgree: true, myStrongest: null });
    expect(shown.b).toEqual(NONE);
  });

  test("M5-2, B-10: a Yes, then a No, on the side the reader agrees with", () => {
    const start = [option("a", { agree: 1, yes: 4, no: 1 }), option("b")];

    expect(caseVotesShown(start, pressed(start, agree("a"), answer("a", true))).a).toEqual({ agree: 2, yes: 5, no: 1, myAgree: true, myStrongest: true });
    expect(caseVotesShown(start, pressed(start, agree("a"), answer("a", true), answer("a", false))).a).toEqual({ agree: 2, yes: 4, no: 2, myAgree: true, myStrongest: false });
    expect(caseVotesShown(start, pressed(start, agree("a"), answer("a", false), answer("a", null))).a).toEqual({ agree: 2, yes: 4, no: 1, myAgree: true, myStrongest: null });
  });

  test("M5-2, B-10: an answer on a side the reader doesn't agree with counts for nothing", () => {
    const start = [option("a", { agree: 1, yes: 1 }), option("b")];
    const shown = caseVotesShown(start, pressed(start, answer("a", true)));

    expect(shown.a).toEqual({ agree: 1, yes: 1, no: 0, myAgree: false, myStrongest: null });
  });

  test("M5-2, B-10, B-08: moving the thumbs-up to another side takes back the answer on the side left", () => {
    // The service already has the reader on A with a Yes.
    const start = [option("a", { agree: 3, yes: 2, no: 1, myAgree: true, myStrongest: true }), option("b", { agree: 1 })];

    const shown = caseVotesShown(start, pressed(start, agree("b")));

    expect(shown.a).toEqual({ agree: 2, yes: 1, no: 1, myAgree: false, myStrongest: null });
    expect(shown.b).toEqual({ agree: 2, yes: 0, no: 0, myAgree: true, myStrongest: null });
  });

  test("M5-2, B-10, B-08: taking the thumbs-up back takes the answer with it", () => {
    const start = [option("a", { agree: 3, yes: 2, no: 1, myAgree: true, myStrongest: false }), option("b")];

    const shown = caseVotesShown(start, pressed(start, agree("a", false)));

    expect(shown.a).toEqual({ agree: 2, yes: 2, no: 0, myAgree: false, myStrongest: null });
  });

  test("M5-2, B-10, B-08: agree with A, agree with B, take B back shows agreeing with nothing", () => {
    const start = [option("a", { agree: 1 }), option("b", { agree: 1 })];
    const shown = caseVotesShown(start, pressed(start, agree("a"), agree("b"), agree("b", false)));

    expect(shown.a).toEqual({ ...NONE, agree: 1 });
    expect(shown.b).toEqual({ ...NONE, agree: 1 });
  });

  test("M5-2, B-10: taking back a thumbs-up on a side the reader doesn't agree with changes nothing", () => {
    const start = [option("a", { agree: 1, myAgree: true }), option("b")];

    expect(caseVotesShown(start, pressed(start, agree("b", false)))).toEqual({ a: { ...NONE, agree: 1, myAgree: true }, b: NONE });
  });

  test("M5-2, B-10: an option the service sent without the votes counts as none", () => {
    const bare: OptionRow = { id: "a", name: "a", position: 1, deleted: false, changedSeq: 1 };

    expect(caseVotesShown([bare], [])).toEqual({ a: NONE });
  });
});

describe("the two votes in the offline queue", () => {
  test("M5-2, M-02, B-10, B-08: from nothing, agree with A, agree with B, take B back leaves both sides taken back", () => {
    const queue = pressed(two(), agree("a"), agree("b"), agree("b", false));

    expect(queue).toEqual([answer("a", null), agree("a", false), answer("b", null), agree("b", false)]);
    expect(caseVotesShown(two(), queue)).toEqual({ a: NONE, b: NONE });
  });

  test("M5-2, M-02, B-10, B-08: agreeing with B while the service has the reader on A states A's answer and agreement taken back", () => {
    const start = [option("a", { agree: 1, yes: 1, myAgree: true, myStrongest: true }), option("b")];

    expect(pressed(start, agree("b"))).toEqual([answer("a", null), agree("a", false), agree("b")]);
  });

  test("M5-2, M-02, B-10, B-08: on A with a Yes, then B, then A again, the queue clears the Yes and ends agreeing with A", () => {
    const start = [option("a", { agree: 1, yes: 1, myAgree: true, myStrongest: true }), option("b")];

    const queue = pressed(start, agree("b"), agree("a"));

    expect(queue).toEqual([answer("a", null), answer("b", null), agree("b", false), agree("a")]);
    expect(caseVotesShown(start, queue).a).toEqual({ agree: 1, yes: 0, no: 0, myAgree: true, myStrongest: null });
  });

  test("M5-2, M-02, B-10: from nothing, agree with A and Yes on A sends the agreement before the Yes", () => {
    expect(pressed(two(), agree("a"), answer("a", true))).toEqual([agree("a"), answer("a", true)]);
  });

  test("M5-2, M-02, B-10: taking the thumbs-up back states the answer on that side taken back, before the agreement", () => {
    expect(pressed(two(), agree("a"), answer("a", true), agree("a", false))).toEqual([answer("a", null), agree("a", false)]);
  });

  test("M5-2, M-02, B-10, B-08: on A with a Yes, taking A back and agreeing again leaves A with no answer, as it does online", () => {
    const start = [option("a", { agree: 1, yes: 1, myAgree: true, myStrongest: true }), option("b")];

    const queue = pressed(start, agree("a", false), agree("a"));

    expect(queue).toEqual([answer("a", null), agree("a")]);
    expect(caseVotesShown(start, queue).a).toEqual({ agree: 1, yes: 0, no: 0, myAgree: true, myStrongest: null });
  });

  test("M5-2, M-02, B-10: the latest answer on a side replaces the earlier one", () => {
    expect(pressed(two(), agree("a"), answer("a", true), answer("a", false))).toEqual([agree("a"), answer("a", false)]);
  });

  test("M5-2, M-02, B-10: a press that changes nothing on the screen queues nothing", () => {
    expect(pressed(two(), answer("a", true))).toEqual([]);
    expect(pressed(two(), agree("a", false))).toEqual([]);
    expect(pressed(two(), agree("a"), agree("a"))).toEqual([agree("a")]);
  });

  test("M5-2, M-02, B-10: other actions in the queue are kept, in order", () => {
    const vote: QueuedAction = { kind: "importance", argumentId: "x", value: 1 };

    expect(pressCaseVote([vote], two(), agree("a"))).toEqual([vote, agree("a")]);
  });

  test("M5-2, M-02, B-10: a take-back refused because the reader no longer agrees, or because the side was deleted, is dropped without an error", () => {
    expect(droppedQuietly(answer("a", true), { status: "refused", reason: "not_agreed" })).toBe(true);
    expect(droppedQuietly(answer("a", null), { status: "refused", reason: "option_deleted" })).toBe(true);
    expect(droppedQuietly(agree("a", false), { status: "refused", reason: "option_deleted" })).toBe(true);
    // A Yes, No, or thumbs-up refused for a deleted side, and any other refusal, is still said.
    expect(droppedQuietly(answer("a", true), { status: "refused", reason: "option_deleted" })).toBe(false);
    expect(droppedQuietly(agree("a"), { status: "refused", reason: "option_deleted" })).toBe(false);
    expect(droppedQuietly(agree("a", false), { status: "refused", reason: "board_closed" })).toBe(false);
    expect(droppedQuietly(answer("a", true), { status: "done", seq: 4 })).toBe(false);
  });
});
