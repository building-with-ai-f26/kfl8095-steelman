// The AI mark carries a draft's search counts (M4f-9, K-01), only when its
// job searched (M4f-8), so a draft from before keeps the mark it had.

import { expect, test } from "vitest";
import { aiMarkOf } from "../src/ai-mark.ts";

const job = (counts: Record<string, unknown>) => ({ kind: "wording_draft", model: null, createdAt: new Date("2026-12-15T12:00:00Z"), counts });

test("M4f-9, K-01: a job that searched gives the mark its searches, new pages read, and citations kept", () => {
  expect(aiMarkOf(job({ wordings: 1, sources: 1, sourcesRead: 1, searches: 1, newPagesRead: 3, citationsKept: 1 })).counts).toEqual({ wordings: 1, sources: 1, sourcesRead: 1, searches: 1, newPagesRead: 3, citationsKept: 1 });
});

test("M4f-9, K-01: a job from before the search gives the mark the counts it had", () => {
  expect(aiMarkOf(job({ wordings: 1, sources: 1, sourcesRead: 1 })).counts).toEqual({ wordings: 1, sources: 1, sourcesRead: 1 });
});

test("M4f-9, K-01: a job that records the new pages its model cited gives the mark that count too", () => {
  expect(aiMarkOf(job({ wordings: 1, sources: 1, sourcesRead: 1, searches: 1, newPagesRead: 3, citations: 0, citationsKept: 0 })).counts).toEqual({ wordings: 1, sources: 1, sourcesRead: 1, searches: 1, newPagesRead: 3, citations: 0, citationsKept: 0 });
});
