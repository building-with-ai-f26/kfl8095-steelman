// The AI mark carries how many of a draft's attached pages support its wording
// only partly (K-01, K-03; the builder's decision of December 17), and only
// when its job recorded some, so every other mark stays as it was.

import { expect, test } from "vitest";
import { aiMarkOf } from "../src/ai-mark.ts";

const job = (kind: string, counts: Record<string, unknown>) => ({ kind, model: null, createdAt: new Date("2026-12-17T12:00:00Z"), counts });

test("K-01, K-03: a job that attached pages that partly support its wording gives the mark that count, for a row's draft and a side's", () => {
  expect(aiMarkOf(job("wording_draft", { searches: 1, newPagesRead: 3, citations: 2, citationsKept: 2, citationsPartly: 1 })).counts).toMatchObject({ citationsKept: 2, citationsPartly: 1 });
  expect(aiMarkOf(job("argument_draft", { searches: 1, pagesRead: 3, citations: 2, citationsKept: 2, citationsPartly: 1 })).counts).toMatchObject({ newPagesRead: 3, citationsKept: 2, citationsPartly: 1 });
  expect(aiMarkOf(job("wording_draft", { searches: 1, newPagesRead: 3, citations: 2, citationsKept: 2 })).counts).not.toHaveProperty("citationsPartly");
});
