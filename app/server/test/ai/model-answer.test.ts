// The request to a model and the reading of its answer (M4a-2, K-02). The
// prompt is fixed and holds no one's text; the wording and the source go
// between tags that carry a random value; every request sets the effort, the
// output cap, the schema, and the routing; and prices are checked against
// OpenRouter's list, never going below the table.

import { describe, expect, test } from "vitest";
import {
  ANSWER_SCHEMA,
  CHECK_PROMPT,
  MAX_OUTPUT_TOKENS,
  MODELS,
  PROVIDER_ROUTING,
  buildCheckRequest,
  checkPrices,
  readCheckAnswer,
  worstCaseCost,
} from "../../src/ai/model.ts";
import { ARTICLE_QUOTE, answer, pair, savedAnswer, scriptedSend, slice } from "./slice-support.ts";

describe("the request", () => {
  test("M4a-2, K-02: every request sets the effort, the output cap, a strict schema, and routing that refuses providers that keep inputs", () => {
    const request = buildCheckRequest({ model: "example/model-a", wording: "A wording.", sourceText: "A source.", finalUrl: "https://a.test/x", effort: "low", tag: "abc" });
    expect(request).toMatchObject({
      model: "example/model-a",
      max_tokens: MAX_OUTPUT_TOKENS,
      reasoning: { effort: "low" },
      provider: { require_parameters: true, data_collection: "deny" },
      response_format: { type: "json_schema", json_schema: { strict: true, schema: ANSWER_SCHEMA } },
      stream: false,
    });
    expect(PROVIDER_ROUTING).toEqual({ require_parameters: true, data_collection: "deny" });
    expect(request.messages[0]).toEqual({ role: "system", content: CHECK_PROMPT });
    expect(request.messages[1]!.content).toBe("<wording_abc>\nA wording.\n</wording_abc>\n\n<src_abc>\nAddress: https://a.test/x\n\nA source.\n</src_abc>");
  });

  test("M4a-2, K-02: the tag comes from the caller, and a source that holds the first tag drawn forces a second draw", async () => {
    const drawn = ["aaaaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbbbb"];
    const send = scriptedSend(() => answer({ verdict: "not enough to judge" }));
    const wording = "The page mentions src_aaaaaaaaaaaaaaaaaa somewhere.";
    await slice({ pairs: [pair("p1", "https://ledger.test/article.html", null, wording)], newTag: () => drawn.shift() ?? "cccccccccccccccccc", send });
    const user = send.calls[0]!.messages[1]!.content;
    expect(user.startsWith("<wording_bbbbbbbbbbbbbbbbbb>\n")).toBe(true);
    expect(user.endsWith("</src_bbbbbbbbbbbbbbbbbb>")).toBe(true);
    expect(send.calls[0]!.messages[0]!.content).not.toContain("src_");
  });
});

describe("reading the answer", () => {
  test("M4a-2, K-02: an answer gives its verdict, quote, basis, tokens, cost, and where it ran", () => {
    expect(readCheckAnswer(200, answer({ verdict: "supports", quote: ARTICLE_QUOTE, cost: 0.0012 }).json)).toEqual({
      kind: "answer",
      verdict: "supports",
      quote: ARTICLE_QUOTE,
      basis: "The source states the figure the wording gives.",
      limits: "",
      answerCut: false,
      usage: { inputTokens: 1200, outputTokens: 150, reasoningTokens: 40, reportedUsd: 0.0012 },
      endpoint: { provider: "Example Provider", responseModel: "example/model", generationId: "gen-handwritten-0001" },
    });
  });

  test("M4a-2, K-02: each kind of failure reads as its own outcome, and a key limit stops the run", () => {
    expect(readCheckAnswer(200, savedAnswer("refusal").json)).toMatchObject({ kind: "failed", failureKind: "refused" });
    expect(readCheckAnswer(403, savedAnswer("moderation-403").json)).toMatchObject({ kind: "failed", failureKind: "refused" });
    expect(readCheckAnswer(200, savedAnswer("length").json)).toMatchObject({ kind: "failed", failureKind: "length" });
    expect(readCheckAnswer(200, savedAnswer("error-in-200").json)).toMatchObject({ kind: "failed", failureKind: "error" });
    expect(readCheckAnswer(503, savedAnswer("no-route-503").json)).toMatchObject({ kind: "failed", failureKind: "no_route" });
    expect(readCheckAnswer(402, savedAnswer("key-limit-402").json)).toMatchObject({ kind: "stop" });
    expect(readCheckAnswer(403, { error: { message: "A guardrail budget was reached.", metadata: { limit_source: "guardrail" } } })).toMatchObject({ kind: "stop" });
    expect(readCheckAnswer(500, {})).toMatchObject({ kind: "failed", failureKind: "error" });
  });

  test("M4a-2, K-02: a basis longer than its cap is cut and the answer says so, and a missing cost is null, never zero", () => {
    const long = answer({ verdict: "partly", quote: ARTICLE_QUOTE, basis: "x".repeat(900), cost: null });
    const outcome = readCheckAnswer(200, long.json);
    expect(outcome).toMatchObject({ kind: "answer", answerCut: true, usage: { reportedUsd: null } });
    if (outcome.kind === "answer") expect(outcome.basis).toHaveLength(400);
  });
});

describe("prices", () => {
  const list = (pricing: Record<string, { prompt: string; completion: string }>) => ({ data: Object.entries(pricing).map(([id, price]) => ({ id, pricing: price })) });

  test("M4a-2, K-02: the table holds at least one model, each with a unique OpenRouter id, a name, a source for its price, positive prices, and tiers that rise", () => {
    expect(MODELS.length).toBeGreaterThan(0);
    const ids = MODELS.map((model) => model.id);
    expect(new Set(ids).size).toBe(ids.length);
    const positive = (value: number) => Number.isFinite(value) && value > 0;
    for (const model of MODELS) {
      expect(model.id, model.id).toMatch(/^[a-z0-9-]+\/[a-z0-9][a-z0-9.:-]*$/);
      expect(model.name.trim(), model.id).not.toBe("");
      expect(model.priceFrom.trim(), model.id).not.toBe("");
      expect(positive(model.price.input) && positive(model.price.output), model.id).toBe(true);
      let previous = 0;
      for (const tier of model.price.tiers) {
        expect(positive(tier.input) && positive(tier.output), model.id).toBe(true);
        expect(tier.minPromptTokens, model.id).toBeGreaterThan(previous);
        previous = tier.minPromptTokens;
      }
    }
  });

  test("M4a-2, K-02: the table holds Gemini 4 Hydrogen at OpenRouter's price, and the spending limit counts it", async () => {
    const hydrogen = MODELS.find((model) => model.id === "google/gemini-4-hydrogen");
    expect(hydrogen).toMatchObject({ name: "Gemini 4 Hydrogen", price: { input: 1.5, output: 7.5, tiers: [] } });
    expect(worstCaseCost(hydrogen!.price, 0)).toBeGreaterThan(0);
    // One check's worst case is at least the output cap at $7.50 a million, so a limit just under that sends nothing.
    const send = scriptedSend(() => answer({ verdict: "supports", quote: ARTICLE_QUOTE }));
    const under = ((MAX_OUTPUT_TOKENS * 7.5) / 1_000_000) * 1.1;
    const result = await slice({ pairs: [pair("h1", "https://ledger.test/article.html")], models: [hydrogen!], limitUsd: under, send });
    expect(send.calls).toHaveLength(0);
    expect(result.rows.map((row) => row.status)).toEqual(["not_run"]);
    expect(result.worstCaseUsd).toBeGreaterThan(under);
  });

  test("M4a-2, K-02: a live price above the table is used and said, a lower one never lowers the price, and a missing model is named", () => {
    const [opus, sonnet, haiku] = MODELS;
    const checked = checkPrices([opus!, sonnet!, haiku!], list({ "anthropic/claude-opus-5.5": { prompt: "0.000006", completion: "0.00003" }, "anthropic/claude-sonnet-5.5": { prompt: "0.000001", completion: "0.000005" } }));
    expect(checked.missing).toEqual(["anthropic/claude-haiku-5.5"]);
    expect(checked.models[0]!.price).toMatchObject({ input: 6, output: 30 });
    expect(checked.models[1]!.price).toMatchObject({ input: 2, output: 10 });
    expect(checked.notes).toHaveLength(2);
    expect(checked.notes[0]).toBe(
      "OpenRouter lists anthropic/claude-opus-5.5 at $6 in and $30 out per million tokens, against $4 and $20 in the table, so the higher of each is used.",
    );
  });

  test("M4a-2, K-02: a lower or missing long-prompt tier in the list never lowers the price, and a different tier is said", () => {
    const haiku = MODELS[2]!;
    const lower = checkPrices([haiku], {
      data: [{ id: haiku.id, pricing: { prompt: "0.0000001", completion: "0.0000005", overrides: [{ min_prompt_tokens: 100000, prompt: "0.0000002", completion: "0.000001" }] } }],
    });
    expect(worstCaseCost(lower.models[0]!.price, 150_000)).toBeCloseTo(worstCaseCost(haiku.price, 150_000), 12);
    expect(lower.notes).toEqual([
      "OpenRouter lists anthropic/claude-haiku-5.5 at a different price for prompts of 100000 tokens or more than the table does, so the higher price at each length is used.",
    ]);
    const later = checkPrices([haiku], {
      data: [{ id: haiku.id, pricing: { prompt: "0.0000001", completion: "0.0000005", overrides: [{ min_prompt_tokens: 200000, prompt: "0.0000006", completion: "0.000003" }] } }],
    });
    expect(worstCaseCost(later.models[0]!.price, 150_000)).toBeCloseTo(worstCaseCost(haiku.price, 150_000), 12);
    expect(worstCaseCost(later.models[0]!.price, 250_000)).toBeCloseTo(((252_000 * 0.6 + 4000 * 3) / 1_000_000) * 1.1, 12);
    const same = checkPrices([haiku], {
      data: [{ id: haiku.id, pricing: { prompt: "0.0000001", completion: "0.0000005", overrides: [{ min_prompt_tokens: 100000, prompt: "0.0000005", completion: "0.0000025" }] } }],
    });
    expect(same.notes).toEqual([]);
    expect(same.models[0]!.price.tiers).toEqual(haiku.price.tiers);
  });

  test("M4a-2, K-02: the worst case uses the higher tier once a prompt could reach it", () => {
    const haiku = MODELS[2]!.price;
    expect(worstCaseCost(haiku, 10_000)).toBeCloseTo(((12_000 * 0.1 + 4000 * 0.5) / 1_000_000) * 1.1, 12);
    expect(worstCaseCost(haiku, 100_000)).toBeCloseTo(((102_000 * 0.5 + 4000 * 2.5) / 1_000_000) * 1.1, 12);
  });
});
