import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Access, ArgumentRow, BoardSnapshot, Standing } from "@steelman/shared";
import { Unreachable, readBoard, readChanges, send } from "../src/api.ts";
import type { Answer } from "../src/api.ts";
import { BoardSession } from "../src/board/session.ts";

// The regular question "what has changed?" (M-02) and the reader's own write (M3f-1). A write the service takes is
// followed at once by its own question, so a regular one that comes due while the write is on its way waits for it,
// rather than going out beside it. Before, the two went out together, and the browser test "an answer to a
// question asked before your Undo was sent doesn't bring your earlier assessment back" (e2e/card-details.spec.ts)
// failed at random whenever the three-second poll came due during its vote.

vi.mock("../src/api.ts", async (importOriginal) => ({ ...(await importOriginal<typeof import("../src/api.ts")>()), readBoard: vi.fn(), readChanges: vi.fn(), send: vi.fn() }));

/** How often the board asks for changes (session.ts). */
const POLL_MS = 3_000;
const access: Access = { general: "link", linkRole: "contributor" };
const argument: ArgumentRow = { id: "a1", optionId: "yes", createdSeq: 2, importance: 1, importanceVoters: 1, deleted: false, mergedInto: null, changedSeq: 2, myVote: null };
const snapshot: BoardSnapshot & Standing = {
  board: { id: "board", question: "Q?", closed: false, seq: 5 },
  options: [{ id: "yes", name: "Yes", position: 1, deleted: false, changedSeq: 1 }],
  arguments: [argument],
  versions: [],
  sources: [],
  order: { arguments: { yes: ["a1"] }, versions: { a1: [] } },
  access,
  role: "contributor",
};
const noChanges = { seq: 6, options: [], arguments: [], versions: [], sources: [], order: null, log: [], access, role: "contributor" as const };

function later<T>(): { promise: Promise<T>; resolve(value: T): void; reject(error: unknown): void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.useFakeTimers();
  const listeners = { addEventListener: () => undefined, removeEventListener: () => undefined };
  vi.stubGlobal("window", { ...listeners, setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (id: number) => clearTimeout(id) });
  vi.stubGlobal("document", { ...listeners, visibilityState: "visible" });
  vi.mocked(readBoard).mockResolvedValue(snapshot);
  // Each question is answered at once, with nothing new.
  vi.mocked(readChanges).mockImplementation(async () => noChanges);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.mocked(readBoard).mockReset();
  vi.mocked(readChanges).mockReset();
  vi.mocked(send).mockReset();
});

test("M-02: a regular poll that comes due while your vote is on its way waits, and the vote's own question is the only one asked", async () => {
  const vote = later<Answer>();
  vi.mocked(send).mockReturnValueOnce(vote.promise);
  const session = new BoardSession("board");
  await session.start();

  session.act({ kind: "importance", argumentId: "a1", value: 1 });
  await vi.advanceTimersByTimeAsync(POLL_MS * 2);
  expect(vi.mocked(readChanges)).not.toHaveBeenCalled();

  vote.resolve({ status: "done", seq: 6 });
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.mocked(readChanges)).toHaveBeenCalledTimes(1);
  session.stop();
});

test("M-02: with nothing on its way, the board still asks every three seconds", async () => {
  const session = new BoardSession("board");
  await session.start();

  await vi.advanceTimersByTimeAsync(POLL_MS);
  expect(vi.mocked(readChanges)).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(POLL_MS);
  expect(vi.mocked(readChanges)).toHaveBeenCalledTimes(2);
  session.stop();
});

test("M-02: after a write that couldn't reach the service, the regular poll goes on, so the board learns when it's back", async () => {
  const vote = later<Answer>();
  // Back online, the vote is sent again and taken.
  vi.mocked(send).mockReturnValueOnce(vote.promise).mockResolvedValue({ status: "done", seq: 6 });
  const session = new BoardSession("board");
  await session.start();

  session.act({ kind: "importance", argumentId: "a1", value: 1 });
  await vi.advanceTimersByTimeAsync(POLL_MS);
  vote.reject(new Unreachable());
  await vi.advanceTimersByTimeAsync(0);
  expect(session.snapshot().offline).toBe(true);

  await vi.advanceTimersByTimeAsync(POLL_MS);
  expect(vi.mocked(readChanges)).toHaveBeenCalled();
  session.stop();
});

test("M-02: a write that never answers holds the regular poll back only a few times, and then the board asks anyway", async () => {
  vi.mocked(send).mockReturnValueOnce(new Promise<Answer>(() => undefined));
  const session = new BoardSession("board");
  await session.start();

  session.act({ kind: "importance", argumentId: "a1", value: 1 });
  await vi.advanceTimersByTimeAsync(POLL_MS * 3);
  expect(vi.mocked(readChanges)).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(POLL_MS);
  expect(vi.mocked(readChanges)).toHaveBeenCalledTimes(1);
  // And it keeps asking every three seconds while the write still hangs.
  await vi.advanceTimersByTimeAsync(POLL_MS);
  expect(vi.mocked(readChanges)).toHaveBeenCalledTimes(2);
  session.stop();
});

test("M-02: in a hidden tab, the polls held back for a write don't count, so the tab still asks twenty times before it stops", async () => {
  const listeners = { addEventListener: () => undefined, removeEventListener: () => undefined };
  vi.stubGlobal("document", { ...listeners, visibilityState: "hidden" });
  const vote = later<Answer>();
  vi.mocked(send).mockReturnValueOnce(vote.promise);
  const session = new BoardSession("board");
  await session.start();
  const HIDDEN_POLL_MS = 30_000;

  session.act({ kind: "importance", argumentId: "a1", value: 1 });
  // Two regular polls come due while the vote is on its way, and wait.
  await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS * 2);
  expect(vi.mocked(readChanges)).not.toHaveBeenCalled();
  vote.resolve({ status: "done", seq: 6 });

  // A hidden tab asks twenty times, every thirty seconds, then stops. The vote's own question is one of them.
  await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS * 30);
  expect(vi.mocked(readChanges)).toHaveBeenCalledTimes(20);
  session.stop();
});
