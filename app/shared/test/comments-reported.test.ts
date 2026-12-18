import { expect, test } from "vitest";
import { openCount, reportedThread } from "../src/index.ts";
import type { BoardRows, CommentRow } from "../src/index.ts";

// A resolved thread with an open report stays in view for a moderator (J-01,
// J-02, D-01; the class simulation of December 17), so a rude comment can't
// be tucked under "1 resolved" out of an Editor's sight. Only an Editor or
// the Owner is sent a comment's reports, so for anyone else nothing changes.

let made = 0;
const comment = (id: string, extra: Partial<CommentRow> = {}): CommentRow => ({
  id,
  optionId: null,
  versionId: null,
  parentId: null,
  authorId: "ben",
  authorName: "ben",
  body: `Comment ${id}`,
  createdAt: new Date(Date.UTC(2026, 11, 17, 12, made++)).toISOString(),
  resolved: false,
  deleted: false,
  hidden: false,
  changedSeq: 1,
  ...extra,
});
const rows = (comments: CommentRow[]): BoardRows => ({ options: {}, arguments: {}, versions: {}, sources: {}, comments: Object.fromEntries(comments.map((c) => [c.id, c])) });
const REPORTED = { count: 1, reasons: { abuse: 1 } };

test("J-01, D-01: a resolved thread whose first comment has an open report counts as open, with its replies", () => {
  const held = rows([comment("q1", { resolved: true, reports: REPORTED }), comment("q1r1", { parentId: "q1" }), comment("q2", { resolved: true })]);
  expect(openCount(held, "question")).toBe(2);
});

test("J-01, D-01: so does a resolved thread with a reported reply", () => {
  const held = rows([comment("q1", { resolved: true }), comment("q1r1", { parentId: "q1", reports: REPORTED })]);
  expect(openCount(held, "question")).toBe(2);
  expect(reportedThread({ comment: held.comments.q1!, replies: [held.comments.q1r1!] })).toBe(true);
});

test("J-01, D-01: a hidden comment's reports are resolved by hiding it, so without reports a resolved thread stays resolved", () => {
  const held = rows([comment("q1", { resolved: true, hidden: true }), comment("q2", { resolved: true })]);
  expect(openCount(held, "question")).toBe(0);
  expect(reportedThread({ comment: held.comments.q1!, replies: [] })).toBe(false);
});
