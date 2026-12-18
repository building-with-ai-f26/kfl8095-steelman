import { describe, expect, test } from "vitest";
import { reportedThread } from "../src/index.ts";
import type { CommentRow } from "../src/index.ts";

// A deleted comment's reports don't keep its resolved thread open (J-01,
// D-01; the second reader, December 17): data left from before the service
// resolved them can't hold a thread among the open ones for every moderator.

const row = (over: Partial<CommentRow>): CommentRow =>
  ({ id: "c1", optionId: null, versionId: null, parentId: null, authorId: "a", authorName: "a", body: null, createdAt: "2026-11-16T12:00:00.000Z", resolved: true, deleted: false, hidden: false, changedSeq: 1, ...over }) as CommentRow;

describe("reportedThread", () => {
  test("J-01, D-01: a deleted first comment's reports don't count, and a live reply's still do", () => {
    const reports = { count: 1, reasons: { abuse: 1 } };
    expect(reportedThread({ comment: row({ deleted: true, reports }), replies: [] })).toBe(false);
    expect(reportedThread({ comment: row({}), replies: [row({ id: "c2", parentId: "c1", deleted: true, reports })] })).toBe(false);
    expect(reportedThread({ comment: row({ deleted: true }), replies: [row({ id: "c2", parentId: "c1", reports })] })).toBe(true);
  });
});
