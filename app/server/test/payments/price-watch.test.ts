import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { MODELS, OPENROUTER_MODELS_URL } from "../../src/ai/model.ts";
import { LIST_UNREADABLE, watchPrices } from "../../src/payments/price-watch.ts";
import type { WatchedModel } from "../../src/payments/price-watch.ts";

// The check on each model's list price (K-04, M4j-2; plans/build-plan.md,
// M4j). watchPrices reads OpenRouter's public list of models through an
// injected fetch and compares it with the gateway's table in model.ts. It
// says one sentence for each model whose input, output, or search price moved
// by more than 10% either way, and one for each model missing from the list.
// A list that can't be read gives one sentence and never throws. With no
// model named it watches the whole table, and with one named only that one.
// No network: every answer is a copy of the hand-written list in fixtures/.

type Listed = { id: string; name: string; pricing: Record<string, unknown> };
const RECORDED = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "openrouter-models.json"), "utf8")) as { data: Listed[] };

/** A fresh copy of the recorded list, changed by `edit`. */
function listWith(edit: (data: Listed[]) => void = () => {}): { data: Listed[] } {
  const copy = structuredClone(RECORDED);
  edit(copy.data);
  return copy;
}

/** Dollars per million tokens as OpenRouter writes them: dollars per token, as a string. */
const perToken = (perMillion: number) => String(perMillion / 1_000_000);

/** A fetch that answers with this body and status, and remembers what it was asked. */
function fakeFetch(answer: { status?: number; body?: string; json?: unknown; throws?: Error }) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    calls.push({ url: String(url), init });
    if (answer.throws) throw answer.throws;
    return new Response(answer.body ?? JSON.stringify(answer.json), { status: answer.status ?? 200, headers: { "content-type": "application/json" } });
  };
  return Object.assign(fetch, { calls });
}

const model = (id: string): WatchedModel => {
  const found = MODELS.find((candidate) => candidate.id === id);
  if (!found) expect.fail(`The table has no ${id}`);
  return found;
};

describe("the check on each model's list price", () => {
  test("M4j-2, K-04: the recorded list at the table's prices gives no sentence, and the list is read once, with no key", async () => {
    const fetch = fakeFetch({ json: listWith() });
    expect(await watchPrices({ fetch, named: [] })).toEqual([]);
    expect(fetch.calls).toHaveLength(1);
    expect(fetch.calls[0]!.url).toBe(OPENROUTER_MODELS_URL);
    expect(JSON.stringify(fetch.calls[0]!.init?.headers ?? {})).not.toMatch(/authorization/i);
  });

  test("M4j-2, K-04: a price 11% higher and one 11% lower each give a sentence, and one 9% higher gives none", async () => {
    const list = listWith((data) => {
      const set = (id: string, field: string, perMillion: number) => (data.find((entry) => entry.id === id)!.pricing[field] = perToken(perMillion));
      set("anthropic/claude-opus-5.5", "prompt", 4 * 1.11);
      set("anthropic/claude-sonnet-5.5", "prompt", 2 * 0.89);
      set("google/gemini-4-hydrogen", "completion", 7.5 * 1.09);
    });
    const sentences = await watchPrices({ fetch: fakeFetch({ json: list }), named: [] });
    expect(sentences).toHaveLength(2);
    expect(sentences).toContain("Claude Opus 5.5's input price on OpenRouter moved from $4.00 to $4.44 a million tokens, which is 11% more.");
    expect(sentences).toContain("Claude Sonnet 5.5's input price on OpenRouter moved from $2.00 to $1.78 a million tokens, which is 11% less.");
    expect(sentences.join(" ")).not.toContain("Hydrogen");
  });

  test("M4j-2, K-04: a model whose input and output both moved gives one sentence that says both", async () => {
    const list = listWith((data) => {
      const hydrogen = data.find((entry) => entry.id === "google/gemini-4-hydrogen")!;
      hydrogen.pricing.prompt = perToken(1.8);
      hydrogen.pricing.completion = perToken(9);
    });
    expect(await watchPrices({ fetch: fakeFetch({ json: list }), named: ["google/gemini-4-hydrogen"] })).toEqual([
      "Gemini 4 Hydrogen's input price on OpenRouter moved from $1.50 to $1.80 a million tokens, which is 20% more, and its output price moved from $7.50 to $9.00 a million tokens, which is 20% more.",
    ]);
  });

  test("M4j-2, K-04: a search price that moved by more than 10% is said, once the table gives the model one", async () => {
    const withSearch: WatchedModel = { ...model("google/gemini-4-hydrogen"), searchUsd: 0.01 };
    const list = listWith((data) => (data.find((entry) => entry.id === withSearch.id)!.pricing.web_search = "0.02"));
    expect(await watchPrices({ fetch: fakeFetch({ json: list }), named: [], table: [withSearch] })).toEqual([
      "Gemini 4 Hydrogen's search price on OpenRouter moved from $0.01 to $0.02 a search, which is 100% more.",
    ]);
    // The same list against the table as committed, which gives no model a search price, says nothing about searches.
    expect(await watchPrices({ fetch: fakeFetch({ json: list }), named: [] })).toEqual([]);
  });

  test("M4j-2, K-04: a model the table has as free that the list now charges for is said, and one free in both says nothing", async () => {
    const free: WatchedModel = { ...model("google/gemini-4-hydrogen"), price: { input: 0, output: 0, tiers: [] } };
    // Free in the list too, but for an input price of 50¢ a million tokens.
    const charging = listWith((data) => {
      const entry = data.find((listed) => listed.id === free.id)!;
      entry.pricing.prompt = perToken(0.5);
      entry.pricing.completion = "0";
    });
    expect(await watchPrices({ fetch: fakeFetch({ json: charging }), named: [], table: [free] })).toEqual([
      "Gemini 4 Hydrogen's input price is free in the gateway's table, and OpenRouter's list now charges $0.50 a million tokens for it.",
    ]);
    const freeToo = listWith((data) => {
      const entry = data.find((listed) => listed.id === free.id)!;
      entry.pricing.prompt = "0";
      entry.pricing.completion = "0";
    });
    expect(await watchPrices({ fetch: fakeFetch({ json: freeToo }), named: [], table: [free] })).toEqual([]);
  });

  test("M4j-2, K-04: a model missing from the list is named", async () => {
    const list = listWith((data) => data.splice(data.findIndex((entry) => entry.id === "openai/gpt-6-luna"), 1));
    expect(await watchPrices({ fetch: fakeFetch({ json: list }), named: [] })).toEqual(["GPT-6 Luna isn't on OpenRouter's list of models, so its price wasn't checked."]);
  });

  test("M4j-2, K-04: a listed model with no usable price says so", async () => {
    const list = listWith((data) => (data.find((entry) => entry.id === "anthropic/claude-haiku-5.5")!.pricing.prompt = "free"));
    expect(await watchPrices({ fetch: fakeFetch({ json: list }), named: [] })).toEqual([
      "OpenRouter's list gives no usable price for Claude Haiku 5.5, so its price wasn't checked.",
    ]);
  });

  test("M4j-2, K-04: a list that fails to load, answers 500, holds malformed JSON, or holds no list gives the one sentence and never throws", async () => {
    for (const answer of [{ throws: new TypeError("fetch failed") }, { status: 500, json: { error: "down" } }, { body: "{ not json" }, { json: { models: [] } }]) {
      expect(await watchPrices({ fetch: fakeFetch(answer), named: [] }), JSON.stringify(answer)).toEqual([LIST_UNREADABLE]);
    }
    expect(LIST_UNREADABLE).toBe("Steelman couldn't read OpenRouter's list of models, so no model's list price was checked.");
  });

  test("M4j-2, K-04: with no model named it watches the whole table, and with one named it watches only that one", async () => {
    // Every model's output price is 50% higher.
    const list = listWith((data) => {
      for (const entry of data) entry.pricing.completion = String(Number(entry.pricing.completion) * 1.5);
    });
    const all = await watchPrices({ fetch: fakeFetch({ json: list }), named: [] });
    expect(all).toHaveLength(MODELS.length);
    for (const priced of MODELS) expect(all.some((sentence) => sentence.startsWith(`${priced.name}'s output price`)), priced.name).toBe(true);
    // An empty name, as the check's model is until record 007 names one, names nothing.
    expect(await watchPrices({ fetch: fakeFetch({ json: list }), named: [""] })).toHaveLength(MODELS.length);

    const one = await watchPrices({ fetch: fakeFetch({ json: list }), named: ["google/gemini-4-hydrogen"] });
    expect(one).toEqual(["Gemini 4 Hydrogen's output price on OpenRouter moved from $7.50 to $11.25 a million tokens, which is 50% more."]);
  });

  test("M4j-2, K-04: a named model that the gateway's table doesn't hold is said in a sentence", async () => {
    expect(await watchPrices({ fetch: fakeFetch({ json: listWith() }), named: ["example/unrelated-model"] })).toEqual([
      "The model example/unrelated-model has no price in the gateway's table, so its list price wasn't checked.",
    ]);
  });

  test("M4j-2, K-04: every sentence is a whole sentence", async () => {
    const list = listWith((data) => {
      data.splice(0, 1);
      for (const entry of data) entry.pricing.prompt = String(Number(entry.pricing.prompt) * 0.5);
    });
    const sentences = [...(await watchPrices({ fetch: fakeFetch({ json: list }), named: [] })), LIST_UNREADABLE];
    for (const sentence of sentences) expect(sentence, sentence).toMatch(/^[A-Z][^]*\.$/);
  });
});
