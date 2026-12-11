// What the slice writes and what its columns mean (M4a-2, K-02). The run's
// files are written by one function, so a run stopped by the spending limit
// still writes every row it has. A key never reaches a row, a column means one
// thing on every row, and a cost nobody reported isn't written as zero.
// Sources are saved pages and answers are hand-written, with no network.

import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { splitMarkdownRow } from "../../src/ai/cells.ts";
import { htmlToText } from "../../src/ai/html-text.ts";
import { withKeyHidden, type ModelPrice } from "../../src/ai/model.ts";
import { parseCsv, rowCells, TABLE_COLUMNS, toCsv, toMarkdown, writeRun } from "../../src/ai/slice.ts";
import { ARTICLE_QUOTE, MODEL_A, PAGES, answer, pair, scriptedSend, slice } from "./slice-support.ts";

const ARTICLE = "https://ledger.test/article.html";
const OUTPUT_ONLY: ModelPrice = { id: "example/output-only", name: "Output only", price: { input: 0, output: 10, tiers: [] }, priceFrom: "the test" };

describe("the run's files", () => {
  test("M4a-2, K-02: a run stopped by the spending limit writes every row it has to table.csv and table.md, with run.json and each saved text", async () => {
    const send = scriptedSend(() => answer({ verdict: "supports", quote: ARTICLE_QUOTE, cost: 0.03 }));
    const result = await slice({ pairs: [pair("p1", ARTICLE), pair("p2", ARTICLE), pair("p3", ARTICLE), pair("gone", "https://ledger.test/missing.html")], models: [OUTPUT_ONLY], limitUsd: 0.08, send });
    expect(result.stopped).not.toBeNull();

    const dir = mkdtempSync(join(tmpdir(), "ai-slice-run-"));
    writeRun(dir, result, { effort: "low", limitUsd: 0.08 });

    const csv = parseCsv(readFileSync(join(dir, "table.csv"), "utf8"));
    expect(csv).toEqual([[...TABLE_COLUMNS], ...result.rows.map(rowCells)]);
    expect(csv).toHaveLength(5);
    const markdown = readFileSync(join(dir, "table.md"), "utf8").trimEnd().split("\n");
    expect([markdown[0]!, ...markdown.slice(2)].map(splitMarkdownRow)).toEqual(csv);

    const run = JSON.parse(readFileSync(join(dir, "run.json"), "utf8")) as Record<string, unknown>;
    expect(run).toMatchObject({ effort: "low", limitUsd: 0.08, stopped: result.stopped, spentUsd: result.spentUsd, worstCaseUsd: result.worstCaseUsd, textByPair: result.textByPair });

    expect(readdirSync(join(dir, "texts")).sort()).toEqual([...result.texts.keys()].map((hash) => `${hash}.txt`).sort());
    for (const [hash, text] of result.texts) expect(readFileSync(join(dir, "texts", `${hash}.txt`), "utf8")).toBe(text);
  });
});

describe("the key never reaches the table", () => {
  test("M4a-2, K-02: an error whose message holds the key is written with the key taken out, and a timeout still reads as one", async () => {
    const key = "not-a-real-key-0123\nX";
    const thrown = [
      new TypeError(`Headers.append: "Bearer ${key}" is an invalid header value.`),
      Object.assign(new Error(`The request with ${key} timed out.`), { name: "TimeoutError" }),
    ];
    const send = withKeyHidden(
      scriptedSend((_request, call) => thrown[call]!),
      key,
    );
    const result = await slice({ pairs: [pair("p1", ARTICLE), pair("p2", ARTICLE)], send });
    expect(result.rows.map((row) => [row.status, row.failure_kind])).toEqual([
      ["failed", "error"],
      ["failed", "aborted"],
    ]);
    expect(result.rows[0]!.detail).toBe('The request failed: Headers.append: "Bearer [key]" is an invalid header value..');
    for (const text of [toCsv(result.rows), toMarkdown(result.rows)]) {
      expect(text).not.toContain("not-a-real-key");
      expect(text).not.toContain("0123");
    }
  });
});

describe("each column means one thing", () => {
  test("M4a-2, K-02: text_chars is the length of the page's text that the reading rule judged, read or not", async () => {
    const send = scriptedSend(() => answer({ verdict: "not enough to judge" }));
    const result = await slice({ pairs: [pair("p1", ARTICLE), pair("p2", "https://ledger.test/empty.html"), pair("p3", "https://ledger.test/missing.html")], send });
    const article = htmlToText(readFileSync(join(PAGES, "article.html"), "utf8"));
    expect(result.rows[0]!.text_chars).toBe(article.text.length);
    const empty = result.rows[1]!;
    expect(empty.not_read_reason).toBe("too_little_text");
    expect(empty.detail).toBe(`The page has ${empty.text_chars} characters of text, which is under the minimum of 600.`);
    expect(result.rows[2]!.text_chars).toBe(0);
  });

  test("M4a-2, K-02: a request that never got an answer has no tokens and no computed cost, rather than zeros", async () => {
    const result = await slice({ pairs: [pair("p1", ARTICLE)], send: scriptedSend(() => new Error("socket hang up")) });
    expect(result.rows[0]).toMatchObject({ status: "failed", input_tokens: null, output_tokens: null, reasoning_tokens: null, cost_computed_usd: null, cost_unknown: true });
    const cells = parseCsv(toCsv(result.rows))[1]!;
    for (const column of ["input_tokens", "cost_computed_usd"] as const) expect(cells[TABLE_COLUMNS.indexOf(column)]).toBe("");
  });

  test("M4a-2, K-02: a dropped verdict keeps the note that OpenRouter's cost is far from the computed one", async () => {
    // 1,200 tokens in and 150 out at $1 and $5 a million cost $0.00195, and OpenRouter says $0.0004.
    const result = await slice({ pairs: [pair("p1", ARTICLE)], models: [MODEL_A], send: scriptedSend(() => answer({ verdict: "supports", quote: "Road injuries fell", cost: 0.0004 })) });
    expect(result.rows[0]!.status).toBe("dropped");
    expect(result.rows[0]!.detail).toBe(
      "The verdict was dropped because its quote isn't in the saved text as the rule requires. OpenRouter's cost of $0.0004 is more than a tenth away from the $0.00195000 its tokens cost at the price used.",
    );
  });

  test("M4a-2, K-02: each progress message is a sentence", async () => {
    const messages: string[] = [];
    await slice({ pairs: [pair("p1", ARTICLE)], models: [MODEL_A], send: scriptedSend(() => answer({ verdict: "supports", quote: ARTICLE_QUOTE })), onProgress: (message) => messages.push(message) });
    expect(messages.at(-1)).toBe("The check of p1 with example/model-a was answered.");
  });
});
