// The slice's spending limit (M4a-2, K-02). Before each request, the money
// spent so far plus that request's worst case must fit under the limit; after
// each answer, OpenRouter's cost is added, or the worst case when it gives
// none. Past the limit the run stops and keeps every row it has.

import { describe, expect, test } from "vitest";
import { splitMarkdownRow } from "../../src/ai/cells.ts";
import { MAX_OUTPUT_TOKENS, worstCaseCost, type ModelPrice } from "../../src/ai/model.ts";
import { parseCsv, TABLE_COLUMNS, toCsv, toMarkdown } from "../../src/ai/slice.ts";
import { fakeNetwork } from "./fake-network.ts";
import { ARTICLE_QUOTE, answer, pair, scriptedSend, slice } from "./slice-support.ts";

// Input is free and output costs $10 a million, so every request's worst case
// is exactly the output cap at that price with a tenth added: $0.044.
const OUTPUT_ONLY: ModelPrice = { id: "example/output-only", name: "Output only", price: { input: 0, output: 10, tiers: [] }, priceFrom: "the test" };
const WORST = ((MAX_OUTPUT_TOKENS * 10) / 1_000_000) * 1.1;
const ARTICLE = "https://ledger.test/article.html";
const three = [pair("p1", ARTICLE), pair("p2", ARTICLE), pair("p3", ARTICLE)];

describe("the spending limit", () => {
  test("M4a-2, K-02: a check that would pass the limit isn't sent, and its row and the rest are not run", async () => {
    expect(worstCaseCost(OUTPUT_ONLY.price, 5000)).toBeCloseTo(WORST, 12);
    const costs = [0.001, 0.04, 0.001];
    const send = scriptedSend((_request, call) => answer({ verdict: "supports", quote: ARTICLE_QUOTE, cost: costs[call] }));
    // After two checks $0.041 is spent, and $0.041 + $0.044 is over $0.08.
    const result = await slice({ pairs: three, models: [OUTPUT_ONLY], limitUsd: 0.08, send });
    expect(send.calls).toHaveLength(2);
    expect(result.rows.map((row) => row.status)).toEqual(["answered", "answered", "not_run"]);
    expect(result.rows[2]!.detail).toBe("The spending limit of $0.08 was reached, so this check wasn't sent.");
    expect(result.stopped).toBe(result.rows[2]!.detail);
    expect(result.spentUsd).toBeCloseTo(0.041, 12);
    expect(result.worstCaseUsd).toBeCloseTo(3 * WORST, 12);
  });

  test("M4a-2, K-02: an answer with no cost counts as its worst case and is marked as unknown", async () => {
    const send = scriptedSend(() => answer({ verdict: "supports", quote: ARTICLE_QUOTE, cost: null }));
    const result = await slice({ pairs: three, models: [OUTPUT_ONLY], limitUsd: 0.08, send });
    expect(send.calls).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ status: "answered", cost_unknown: true, cost_reported_usd: null, cost_usd: null });
    expect(result.spentUsd).toBeCloseTo(WORST, 12);
    expect(result.rows.slice(1).map((row) => row.status)).toEqual(["not_run", "not_run"]);
  });

  test("M4a-2, K-02: an answer with no cost has an empty cost_usd cell in the CSV and the Markdown, not 0", async () => {
    const send = scriptedSend(() => answer({ verdict: "supports", quote: ARTICLE_QUOTE, cost: null }));
    const result = await slice({ pairs: [pair("p1", ARTICLE)], models: [OUTPUT_ONLY], limitUsd: 0.08, send });
    expect(result.rows[0]).toMatchObject({ status: "answered", cost_unknown: true });
    const column = TABLE_COLUMNS.indexOf("cost_usd");
    const csv = parseCsv(toCsv(result.rows));
    expect(csv[0]![column]).toBe("cost_usd");
    expect(csv[1]![column]).toBe("");
    const markdown = toMarkdown(result.rows).trimEnd().split("\n").map(splitMarkdownRow);
    expect(markdown[0]![column]).toBe("cost_usd");
    expect(markdown[2]![column]).toBe("");
  });

  test("M4a-2, K-02: a limit under one check's worst case sends nothing", async () => {
    const send = scriptedSend(() => answer({ verdict: "supports", quote: ARTICLE_QUOTE }));
    const result = await slice({ pairs: three, models: [OUTPUT_ONLY], limitUsd: 0.01, send });
    expect(send.calls).toHaveLength(0);
    expect(result.rows.map((row) => row.status)).toEqual(["not_run", "not_run", "not_run"]);
    expect(result.spentUsd).toBe(0);
  });

  test("M4a-2, K-02: a check that costs more than its worst case stops the run", async () => {
    const send = scriptedSend(() => answer({ verdict: "supports", quote: ARTICLE_QUOTE, cost: 0.05 }));
    const result = await slice({ pairs: three, models: [OUTPUT_ONLY], limitUsd: 5, send });
    expect(send.calls).toHaveLength(1);
    expect(result.stopped).toMatch(/^A check cost \$0\.05, which is more than its worst case of \$0\.0440000, so the run stopped\.$/);
    expect(result.rows.map((row) => row.status)).toEqual(["answered", "not_run", "not_run"]);
  });

  test("M4a-2, K-02: the worst case counts a source's UTF-8 bytes, so a page of emoji isn't undercounted", async () => {
    // A page of 4-byte characters: a guess of one token for every three characters would be about a sixth of its bytes.
    const emoji = "\u{1F600} ".repeat(12_000);
    const net = fakeNetwork({ "emoji.example": ["93.184.215.14"] }, () => ({ status: 200, headers: { "content-type": "text/plain; charset=utf-8" }, chunks: [new TextEncoder().encode(emoji)] }));
    const inputOnly: ModelPrice = { id: "example/input-only", name: "Input only", price: { input: 10, output: 0, tiers: [] }, priceFrom: "the test" };
    const send = scriptedSend(() => answer({ verdict: "not enough to judge" }));
    const result = await slice({ pairs: [pair("e1", "https://emoji.example/page")], models: [inputOnly], limitUsd: 0.4, net, send });
    const textBytes = Buffer.byteLength(emoji.trim(), "utf8");
    const byChars = ((emoji.length / 3) * 10) / 1_000_000;
    expect(byChars).toBeLessThan(0.4);
    expect(result.worstCaseUsd).toBeGreaterThan((textBytes * 10 * 1.1) / 1_000_000);
    expect(send.calls).toHaveLength(0);
    expect(result.rows[0]!.status).toBe("not_run");
  });
});
