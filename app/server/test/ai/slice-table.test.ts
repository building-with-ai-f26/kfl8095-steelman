// The slice's table (M4a-2, K-02): one row for each pair and model, a dropped
// quote shown as dropped, a refusal shown as failed at no cost to a person,
// and a CSV and a Markdown file that hold the same numbers. Sources are saved
// pages and answers are hand-written, so nothing touches a network or a key.

import { describe, expect, test } from "vitest";
import { splitMarkdownRow } from "../../src/ai/cells.ts";
import { parseCsv, parsePairs, TABLE_COLUMNS, toCsv, toMarkdown, withSavedPages } from "../../src/ai/slice.ts";
import { fakeNetwork, reply } from "./fake-network.ts";
import { ARTICLE_QUOTE, MODEL_A, MODEL_B, PAGES, answer, pair, savedAnswer, scriptedSend, slice } from "./slice-support.ts";

describe("one row for each pair and model", () => {
  test("M4a-2, K-02: two pairs and two models make four rows with the table's columns, and each source is fetched once", async () => {
    const other = fakeNetwork({}, () => reply(500));
    const net = withSavedPages(PAGES, other);
    let connects = 0;
    const counted = { ...net, connect: (...args: Parameters<typeof net.connect>) => ((connects += 1), net.connect(...args)) };
    const send = scriptedSend(() => answer({ verdict: "supports", quote: ARTICLE_QUOTE }));
    const result = await slice({
      pairs: [pair("p1", "https://ledger.test/article.html"), pair("p2", "https://ledger.test/article.html", "partly")],
      models: [MODEL_A, MODEL_B],
      net: counted,
      send,
    });

    expect(result.rows).toHaveLength(4);
    expect(result.rows.map((row) => `${row.pair_id} ${row.model}`)).toEqual(["p1 example/model-a", "p1 example/model-b", "p2 example/model-a", "p2 example/model-b"]);
    expect(connects).toBe(1);
    expect(send.calls).toHaveLength(4);
    expect(result.rows[0]).toMatchObject({ status: "answered", read: true, verdict: "supports", final_verdict: "supports", quote_found: "yes", agrees: "yes", cost_usd: 0.0004, input_tokens: 1200 });
    expect(result.rows[2]).toMatchObject({ label: "partly", agrees: "no" });

    const csv = parseCsv(toCsv(result.rows));
    expect(csv[0]).toEqual([...TABLE_COLUMNS]);
    expect(csv).toHaveLength(5);
  });

  test("M4a-2, K-02: a source that isn't read gets a row for each model with its reason, and no model is asked", async () => {
    const send = scriptedSend(() => answer({ verdict: "supports", quote: ARTICLE_QUOTE }));
    const result = await slice({
      pairs: [pair("gone", "https://ledger.test/missing.html"), pair("wall", "https://ledger.test/preview.html"), pair("ref", "Smith 2020, page 4")],
      models: [MODEL_A, MODEL_B],
      send,
    });
    expect(send.calls).toHaveLength(0);
    expect(result.rows.map((row) => [row.pair_id, row.status, row.not_read_reason])).toEqual([
      ["gone", "not_read", "dead_link"],
      ["gone", "not_read", "dead_link"],
      ["wall", "not_read", "preview"],
      ["wall", "not_read", "preview"],
      ["ref", "not_read", "no_link"],
      ["ref", "not_read", "no_link"],
    ]);
    expect(result.rows.every((row) => row.cost_usd === 0 && row.agrees === "n/a")).toBe(true);
  });
});

describe("a dropped quote shows as dropped", () => {
  const cases = [
    ["a quote that isn't in the text", "Road injuries fell by a half in one district last year after the town council lowered the limit", "quote_not_found"],
    ["a quote of three words", "Road injuries fell", "quote_too_short"],
    ["a quote of 120 words", Array.from({ length: 120 }, () => "word").join(" "), "quote_too_long"],
  ] as const;
  for (const [name, quote, reason] of cases) {
    test(`M4a-2, K-02: ${name} is dropped with its reason, keeps the model's verdict, and costs a person nothing`, async () => {
      const result = await slice({ pairs: [pair("p1", "https://ledger.test/article.html")], send: scriptedSend(() => answer({ verdict: "supports", quote })) });
      expect(result.rows[0]).toMatchObject({ status: "dropped", quote_found: reason, verdict: "supports", final_verdict: "", agrees: "n/a", cost_usd: 0, cost_reported_usd: 0.0004 });
    });
  }

  test("M4a-2, K-02: a verdict that needs no quote stands without one", async () => {
    const result = await slice({ pairs: [pair("p1", "https://ledger.test/article.html", "doesn't support")], send: scriptedSend(() => answer({ verdict: "doesn't support" })) });
    expect(result.rows[0]).toMatchObject({ status: "answered", quote_found: "", final_verdict: "doesn't support", agrees: "yes" });
  });
});

describe("a refusal shows as failed and costs nothing in the table", () => {
  test("M4a-2, K-02: a model's refusal is failed as refused, with no cost to a person and OpenRouter's charge kept beside it", async () => {
    const result = await slice({ pairs: [pair("p1", "https://ledger.test/article.html")], send: scriptedSend(() => savedAnswer("refusal")) });
    expect(result.rows[0]).toMatchObject({ status: "failed", failure_kind: "refused", cost_usd: 0, cost_reported_usd: 0.0004, final_verdict: "", agrees: "n/a" });
    expect(result.spentUsd).toBeCloseTo(0.0004, 10);
  });

  const failures = [
    ["moderation-403", "refused"],
    ["length", "length"],
    ["error-in-200", "error"],
    ["no-route-503", "no_route"],
  ] as const;
  for (const [name, kind] of failures) {
    test(`M4a-2, K-02: the answer ${name} is failed as ${kind} and costs a person nothing`, async () => {
      const result = await slice({ pairs: [pair("p1", "https://ledger.test/article.html")], send: scriptedSend(() => savedAnswer(name)) });
      expect(result.rows[0]).toMatchObject({ status: "failed", failure_kind: kind, cost_usd: 0 });
    });
  }

  test("M4a-2, K-02: an answer that isn't JSON, and one with a fifth verdict, are failed as unreadable", async () => {
    const notJson = answer({ verdict: "supports" });
    (notJson.json.choices[0]!.message as { content: string }).content = "It supports it.";
    const result = await slice({
      pairs: [pair("p1", "https://ledger.test/article.html")],
      models: [MODEL_A, MODEL_B],
      send: scriptedSend((_request, call) => (call === 0 ? notJson : answer({ verdict: "probably" }))),
    });
    expect(result.rows.map((row) => [row.status, row.failure_kind])).toEqual([
      ["failed", "unreadable"],
      ["failed", "unreadable"],
    ]);
  });

  test("M4a-2, K-02: a request that never gets an answer, such as a redirect the send refuses, is failed, sent once, and counted at its worst case", async () => {
    const send = scriptedSend(() => new TypeError("fetch failed because redirect mode is set to error"));
    const result = await slice({ pairs: [pair("p1", "https://ledger.test/article.html")], send });
    expect(send.calls).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ status: "failed", failure_kind: "error", cost_usd: 0, cost_unknown: true });
    expect(result.spentUsd).toBeGreaterThan(0);
  });

  test("M4a-2, K-02: a key at its limit stops the run, and the rest of the rows are not run", async () => {
    const send = scriptedSend(() => savedAnswer("key-limit-402"));
    const result = await slice({ pairs: [pair("p1", "https://ledger.test/article.html"), pair("p2", "https://ledger.test/article.html")], send });
    expect(send.calls).toHaveLength(1);
    expect(result.rows.map((row) => row.status)).toEqual(["not_run", "not_run"]);
    expect(result.stopped).toContain("spending limit");
    expect(result.rows[1]!.detail).toBe(result.stopped);
  });
});

describe("the CSV and the Markdown hold the same numbers", () => {
  test("M4a-2, K-02: every cell of table.md, unescaped, equals the same cell of table.csv", async () => {
    const send = scriptedSend((_request, call) =>
      [
        answer({ verdict: "supports", quote: ARTICLE_QUOTE, basis: 'The page says "a third", and | splits nothing; *stars* and [brackets] stay text.', cost: 0.000123456789 }),
        savedAnswer("refusal"),
        answer({ verdict: "partly", quote: "not in the text at all, which is why it will be dropped here", cost: null }),
      ][call % 3]!,
    );
    const result = await slice({
      pairs: [pair("p1", "https://ledger.test/article.html"), pair("p,2", "https://ledger.test/sign-in.html"), pair("p3", "https://ledger.test/article.html", null)],
      models: [MODEL_A, MODEL_B],
      send,
    });
    const csv = parseCsv(toCsv(result.rows));
    const markdown = toMarkdown(result.rows).trimEnd().split("\n");
    expect(markdown).toHaveLength(csv.length + 1);
    const fromMarkdown = [markdown[0]!, ...markdown.slice(2)].map(splitMarkdownRow);
    expect(fromMarkdown).toEqual(csv);
    expect(csv[1]![TABLE_COLUMNS.indexOf("cost_usd")]).toBe("0.000123457");
  });
});

describe("the file of pairs", () => {
  test("M4a-2, K-02: quoted commas, quoted line breaks, and a curly apostrophe in a label are read", () => {
    const pairs = parsePairs('pair_id,wording,source,label,label_by\r\na1,"Fewer, slower cars","https://a.test/x.html","doesn’t support",builder\r\na2,"Two\nlines",https://a.test/y.html,,builder\r\n');
    expect(pairs).toEqual([
      { pairId: "a1", wording: "Fewer, slower cars", source: "https://a.test/x.html", label: "doesn't support", labelBy: "builder", kind: "", hardKind: "" },
      { pairId: "a2", wording: "Two\nlines", source: "https://a.test/y.html", label: null, labelBy: "builder", kind: "", hardKind: "" },
    ]);
  });

  test("M4a-2, K-02: a repeated pair_id and a label that isn't a verdict are refused, naming the row", () => {
    expect(() => parsePairs("pair_id,wording,source\na1,w,https://a.test/\na1,w,https://a.test/", "pairs.csv")).toThrow("The pair_id a1 on row 3 of pairs.csv is used twice.");
    expect(() => parsePairs("pair_id,wording,source,label\na1,w,https://a.test/,maybe", "pairs.csv")).toThrow('The label "maybe" on row 2 of pairs.csv isn\'t one of');
    expect(() => parsePairs("id,wording\na1,w", "pairs.csv")).toThrow("pairs.csv has no pair_id column.");
  });
});
