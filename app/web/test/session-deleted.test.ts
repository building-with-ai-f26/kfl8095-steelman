import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Access, ArgumentRow, BoardSnapshot, QueuedAction, Standing } from "@steelman/shared";
import { Unreachable, addComment, readBoard, readChanges, renameQuestion, send } from "../src/api.ts";
import type { Answer } from "../src/api.ts";
import { BoardSession, UNDO_MS } from "../src/board/session.ts";

// An open tab on a steelman that its Owner deletes and then restores (I-08;
// the second reader's finding of December 17). The tab keeps asking, less and
// less often, and comes back as it was, with what the reader did still queued.

vi.mock("../src/api.ts", async (importOriginal) => ({ ...(await importOriginal<typeof import("../src/api.ts")>()), readBoard: vi.fn(), readChanges: vi.fn(), send: vi.fn(), addComment: vi.fn(), renameQuestion: vi.fn() }));

const POLL_MS = 3_000;
const MINUTE = 60_000;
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
const changes = { seq: 9, options: [], arguments: [], versions: [], sources: [], order: null, log: [], access, role: "contributor" as const };
const vote: QueuedAction = { kind: "importance", argumentId: "a1", value: 1 };

/** What the service says of the steelman now. */
let standing: "here" | "deleted" | "missing";
let visibility: "visible" | "hidden";
let onVisibility: () => void;
let session: BoardSession;

beforeEach(async () => {
  vi.useFakeTimers();
  standing = "here";
  visibility = "visible";
  vi.stubGlobal("window", { addEventListener: () => undefined, removeEventListener: () => undefined, setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (id: number) => clearTimeout(id) });
  vi.stubGlobal("document", {
    addEventListener: (_name: string, listener: () => void) => (onVisibility = listener),
    removeEventListener: () => undefined,
    get visibilityState() {
      return visibility;
    },
  });
  vi.mocked(readBoard).mockImplementation(async () => (standing === "here" ? snapshot : standing));
  vi.mocked(readChanges).mockImplementation(async () => (standing === "here" ? changes : standing));
  vi.mocked(send).mockImplementation(async (): Promise<Answer> => (standing === "here" ? { status: "done", seq: 9 } : { status: "not_found" }));
  session = new BoardSession("board");
});
afterEach(() => {
  session.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const mock of [readBoard, readChanges, send, addComment, renameQuestion]) vi.mocked(mock).mockReset();
});

/** Deletes the steelman, and lets the open tab learn it. */
async function deleted(): Promise<void> {
  await session.start();
  standing = "deleted";
  await vi.advanceTimersByTimeAsync(POLL_MS);
  expect(session.snapshot().phase).toBe("deleted");
}

describe("a deleted steelman in an open tab", () => {
  test("I-08: it comes back at the next poll once it is restored, with the board that was there", async () => {
    await deleted();
    const { view } = session.snapshot();
    expect(view).not.toBeNull();
    standing = "here";
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(session.snapshot()).toMatchObject({ phase: "ready", question: "Q?", role: "contributor", status: "The steelman is back." });
    expect(session.snapshot().view!.rows.arguments).toEqual(view!.rows.arguments);
  });

  test("I-08: one that was already deleted when the tab opened comes back too", async () => {
    standing = "deleted";
    await session.start();
    expect(session.snapshot()).toMatchObject({ phase: "deleted", view: null });
    standing = "here";
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(session.snapshot().phase).toBe("ready");
    expect(session.snapshot().view).not.toBeNull();
  });

  test("I-08: the tab asks every three seconds for half a minute, then twice a minute for ten minutes, and then stops until the reader comes back to it", async () => {
    await deleted();
    vi.mocked(readChanges).mockClear();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(readChanges).toHaveBeenCalledTimes(10);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(readChanges).toHaveBeenCalledTimes(30);
    await vi.advanceTimersByTimeAsync(3 * 24 * 60 * MINUTE);
    expect(readChanges).toHaveBeenCalledTimes(30);

    standing = "here";
    visibility = "hidden";
    onVisibility();
    visibility = "visible";
    onVisibility();
    await vi.advanceTimersByTimeAsync(0);
    expect(session.snapshot().phase).toBe("ready");
  });

  test("I-08: one that is erased is gone for good: the tab says so, and asks no more", async () => {
    await deleted();
    standing = "missing";
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(session.snapshot()).toMatchObject({ phase: "missing", view: null });
    vi.mocked(readChanges).mockClear();
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(readChanges).not.toHaveBeenCalled();
  });
});

describe("what the reader did on it", () => {
  test("I-08: a vote that meets the deletion waits, and is sent once the steelman is back", async () => {
    await session.start();
    standing = "deleted";
    session.act(vote);
    await vi.advanceTimersByTimeAsync(0);
    expect(session.snapshot()).toMatchObject({ phase: "deleted", waiting: 1, problem: null });
    expect(session.snapshot().mine).toEqual([vote]);
    expect(session.quiet()).toBe(false);
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    // Nothing is sent to a deleted steelman again and again.
    expect(send).toHaveBeenCalledTimes(1);
    standing = "here";
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(send).toHaveBeenCalledTimes(2);
    expect(session.snapshot()).toMatchObject({ phase: "ready", waiting: 0, problem: null });
  });

  test("I-08: an action on something that isn't there, on a steelman that stands, is dropped with its message, as before", async () => {
    await session.start();
    vi.mocked(send).mockResolvedValue({ status: "not_found" });
    session.act(vote);
    await vi.advanceTimersByTimeAsync(0);
    expect(session.snapshot()).toMatchObject({ phase: "ready", waiting: 0, problem: "1 action couldn't be sent." });
  });

  test("I-08: a wording deleted just before stays held: its Undo is still there when the steelman is back, for ten seconds more", async () => {
    await session.start();
    const action: QueuedAction = { kind: "delete", versionId: "v1" } as QueuedAction;
    session.hold({ action: action as never, label: "Deleted.", optionId: "yes", after: null });
    standing = "deleted";
    await vi.advanceTimersByTimeAsync(POLL_MS);
    await vi.advanceTimersByTimeAsync(POLL_MS * 8);
    expect(send).not.toHaveBeenCalled();
    standing = "here";
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(session.snapshot().undo).not.toBeNull();
    await vi.advanceTimersByTimeAsync(UNDO_MS - 1);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(session.snapshot().undo).toBeNull();
  });

  test("I-08, D-01: a comment or a reply that meets the deletion says why it wasn't sent, and not that its wording was removed", async () => {
    await session.start();
    standing = "deleted";
    vi.mocked(addComment).mockResolvedValue({ status: "not_found" });
    expect(await session.addComment("question", "c1", "A comment.")).toBe("The steelman was deleted, so your comment wasn’t sent. It is still in the box.");
    expect(await session.addReply("question", "c0", "c2", "A reply.")).toBe("The steelman was deleted, so your reply wasn’t sent. It is still in the box.");
    expect(session.snapshot().phase).toBe("deleted");
  });

  test("I-08, I-01: a change that isn't queued meets the deletion without a message, since the screen says it", async () => {
    await session.start();
    standing = "deleted";
    vi.mocked(renameQuestion).mockResolvedValue({ status: "not_found" });
    expect(await session.renameQuestion("Q2?")).toBe(false);
    expect(session.snapshot()).toMatchObject({ phase: "deleted", question: "Q?", problem: null });
  });

  test("I-08: a vote waits too when the service can't be reached to say why it wasn't found", async () => {
    await session.start();
    vi.mocked(send).mockResolvedValueOnce({ status: "not_found" });
    vi.mocked(readChanges).mockRejectedValueOnce(new Unreachable("down"));
    session.act(vote);
    await vi.advanceTimersByTimeAsync(0);
    expect(session.snapshot()).toMatchObject({ waiting: 1, offline: true, problem: null });
  });
});
