// Shared pieces for the slice tests (M4a-2). Answers are hand-written in the
// shape OpenRouter documents, never recordings, and sources are the saved
// pages in fixtures/pages, served for names ending in .test, so nothing here
// touches a real network or needs a key.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { CheckRequest, ModelPrice, Send, Verdict } from "../../src/ai/model.ts";
import { runSlice, withSavedPages, type Pair, type SliceInput } from "../../src/ai/slice.ts";
import { fakeNetwork, reply, steppingClock } from "./fake-network.ts";

export const PAGES = fileURLToPath(new URL("./fixtures/pages/", import.meta.url));

/** A quote of 22 words that is in article.html word for word. */
export const ARTICLE_QUOTE = "Road injuries fell by a third in one district last year after the town council lowered the speed limit on residential streets";

/** A saved answer from fixtures/openrouter, which are hand-written in OpenRouter's documented shape. */
export function savedAnswer(name: string): { status: number; json: unknown } {
  const file = JSON.parse(readFileSync(new URL(`./fixtures/openrouter/${name}.json`, import.meta.url), "utf8")) as { status: number; json: unknown };
  return { status: file.status, json: file.json };
}

/** A hand-written answer in OpenRouter's chat completions shape. A cost of null leaves usage.cost out. */
export function answer(options: { verdict: Verdict | string; quote?: string; basis?: string; cost?: number | null; model?: string; promptTokens?: number; completionTokens?: number }) {
  const usage: Record<string, unknown> = {
    prompt_tokens: options.promptTokens ?? 1200,
    completion_tokens: options.completionTokens ?? 150,
    total_tokens: (options.promptTokens ?? 1200) + (options.completionTokens ?? 150),
    completion_tokens_details: { reasoning_tokens: 40 },
  };
  if (options.cost !== null) usage.cost = options.cost ?? 0.0004;
  return {
    status: 200,
    json: {
      id: "gen-handwritten-0001",
      provider: "Example Provider",
      model: options.model ?? "example/model",
      object: "chat.completion",
      choices: [
        {
          index: 0,
          finish_reason: "stop",
          native_finish_reason: "stop",
          message: {
            role: "assistant",
            content: JSON.stringify({ verdict: options.verdict, quote: options.quote ?? "", basis: options.basis ?? "The source states the figure the wording gives.", limits: "" }),
            refusal: null,
          },
        },
      ],
      usage,
    },
  };
}

/** A send that answers from a script and keeps every request it was given. */
export function scriptedSend(script: (request: CheckRequest, call: number) => { status: number; json: unknown } | Error): Send & { calls: CheckRequest[] } {
  const calls: CheckRequest[] = [];
  return Object.assign(
    async (request: CheckRequest) => {
      const result = script(request, calls.length);
      calls.push(request);
      if (result instanceof Error) throw result;
      return result;
    },
    { calls },
  );
}

/** Two pretend models with simple prices, so the tests can work the spending out by hand. */
export const MODEL_A: ModelPrice = { id: "example/model-a", name: "Model A", price: { input: 1, output: 5, tiers: [] }, priceFrom: "the test" };
export const MODEL_B: ModelPrice = { id: "example/model-b", name: "Model B", price: { input: 2, output: 10, tiers: [] }, priceFrom: "the test" };

export function pair(pairId: string, source: string, label: Verdict | null = "supports", wording = "Lowering the speed limit cut road injuries by a third in one district."): Pair {
  return { pairId, wording, source, label, labelBy: "builder", kind: "", hardKind: "" };
}

/** Saved pages for .test names, and a pretend network where every other name doesn't resolve. */
export function savedNetwork() {
  const other = fakeNetwork({}, () => reply(500));
  return { net: withSavedPages(PAGES, other), other };
}

let tags = 0;
export function countingTags(): () => string {
  return () => (tags += 1).toString(16).padStart(18, "0");
}

export function slice(input: Partial<SliceInput> & Pick<SliceInput, "pairs" | "send">) {
  return runSlice({
    models: [MODEL_A],
    effort: "low",
    limitUsd: 5,
    net: savedNetwork().net,
    clock: steppingClock(),
    newTag: countingTags(),
    ...input,
  });
}
