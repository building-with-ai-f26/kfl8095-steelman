import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Access, BoardChanges, BoardSnapshot, Standing } from "@steelman/shared";
import { readBoard, readChanges, setAccess } from "../src/api.ts";
import type { Answer } from "../src/api.ts";
import { BoardSession, POLL_MS } from "../src/board/session.ts";

// What the board's session keeps of `spaceClosed` (H-02, G-05, M3d-40; the
// builder's Nov 29 answer 6). The service tells the board's Owner alone, on
// the snapshot and on each answer about changes, while no one can open the
// board through its space. The session takes it from each answer, so Share's
// hint changes while the board is open. A choice of Invited only or the link
// clears it, and a refused choice puts back what the service last accepted.

vi.mock("../src/api.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/api.ts")>()),
  readBoard: vi.fn(),
  readChanges: vi.fn(),
  setAccess: vi.fn(),
}));

// Once the Owner has left the space, the service reads the access as invited (M3d-34).
const invited: Access = { general: "invited", linkRole: "voter" };
const link: Access = { general: "link", linkRole: "voter" };
const snapshot = (closed: boolean): BoardSnapshot & Standing => ({
  board: { id: "board", question: "Q?", closed: false, seq: 5 },
  options: [{ id: "yes", name: "Yes", position: 1, deleted: false, changedSeq: 1 }],
  arguments: [],
  versions: [],
  sources: [],
  order: { arguments: { yes: [] }, versions: {} },
  access: invited,
  role: "owner",
  ...(closed ? { spaceClosed: true as const } : {}),
});
const changes = (closed: boolean): BoardChanges & Standing => ({
  seq: 5,
  options: [],
  arguments: [],
  versions: [],
  sources: [],
  order: null,
  log: [],
  access: invited,
  role: "owner",
  ...(closed ? { spaceClosed: true as const } : {}),
});

/** A promise and the function that settles it. */
function later<T>(): { promise: Promise<T>; resolve(value: T): void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => (resolve = settle));
  return { promise, resolve };
}

async function opened(closed: boolean): Promise<BoardSession> {
  vi.mocked(readBoard).mockResolvedValue(snapshot(closed));
  const session = new BoardSession("board");
  await session.start();
  return session;
}

beforeEach(() => {
  vi.useFakeTimers();
  // The session runs in a browser; outside one it needs only timers and listeners.
  const listeners = { addEventListener: () => undefined, removeEventListener: () => undefined };
  vi.stubGlobal("window", { ...listeners, setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (id: number) => clearTimeout(id) });
  vi.stubGlobal("document", { ...listeners, visibilityState: "visible" });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.mocked(readBoard).mockReset();
  vi.mocked(readChanges).mockReset();
  vi.mocked(setAccess).mockReset();
});

test("H-02, G-05: an answer about changes that says the space lets no one in sets it, and a later one without it clears it", async () => {
  const session = await opened(false);
  expect(session.snapshot().spaceClosed).toBe(false);

  // The Owner leaves the space, or an Admin removes them, while the board is open.
  vi.mocked(readChanges).mockResolvedValue(changes(true));
  await vi.advanceTimersByTimeAsync(POLL_MS);
  expect(session.snapshot().spaceClosed).toBe(true);

  // An invite brings the Owner back.
  vi.mocked(readChanges).mockResolvedValue(changes(false));
  await vi.advanceTimersByTimeAsync(POLL_MS);
  expect(session.snapshot().spaceClosed).toBe(false);
  session.stop();
});

test("H-02, G-05: a choice the service refuses puts back that the space lets no one in", async () => {
  vi.mocked(setAccess).mockResolvedValue({ status: "refused", reason: "not_allowed" });
  const session = await opened(true);
  expect(session.snapshot().spaceClosed).toBe(true);

  await session.share(link);

  expect(session.snapshot().access).toEqual(invited);
  expect(session.snapshot().spaceClosed).toBe(true);
  session.stop();
});

test("H-02, G-05: after the service accepts one choice and refuses the next, the accepted choice is shown and the space is no longer the setting", async () => {
  const first = later<Answer>();
  vi.mocked(setAccess).mockReturnValueOnce(first.promise).mockResolvedValueOnce({ status: "refused", reason: "not_allowed" });
  vi.mocked(readChanges).mockReturnValue(new Promise(() => undefined));
  const session = await opened(true);

  const sharing = session.share(link);
  // A second change made while the first is on its way.
  void session.share(invited);
  first.resolve({ status: "done", seq: 6 });
  await sharing;

  expect(session.snapshot().access).toEqual(link);
  expect(session.snapshot().spaceClosed).toBe(false);
  session.stop();
});
