// Sending the 1-credit drafts through OpenRouter (M4g-7, K-03, K-04). The
// drafts' gateway sends a wording sketch and an argument sketch the way it
// sends the researched drafts, behind the same gates: a model named for the
// kind (which the guard allows only with a committed evaluation result for
// that exact fingerprint), a price that isn't an estimate, a job started for
// that fingerprint, and a worst case within what the job may still spend.
// Every answer here is hand-written in OpenRouter's documented shape and
// comes through a fake fetch. Nothing touches the network or holds a real key.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { MODELS, OPENROUTER_URL } from "../../src/ai/model.ts";
import {
  ARGUMENT_SKETCH_PROMPT,
  ARGUMENT_SKETCH_SCHEMA,
  DRAFTS,
  WORDING_SKETCH_PROMPT,
  WORDING_SKETCH_SCHEMA,
  draftFingerprint,
  draftResultFileName,
  draftWorstCaseCost,
  buildSketchRequest,
  sketchUser,
  type DraftRequest,
  type SketchRequestInput,
} from "../../src/runner/draft-model.ts";
import { draftRoutes, openRouterDraftsGateway } from "../../src/runner/openrouter-drafts.ts";
import type { GatewayRequest } from "../../src/runner/gateway.ts";
import type { OpenRouterFetch } from "../../src/runner/openrouter.ts";
import { PRICE_LIST } from "../../src/runner/prices.ts";
import { SKETCH_VIEW_MAX } from "../../src/runner/sketch.ts";

const KEY = "stand-in-for-the-key-in-these-tests";
const TAG = "abcdefabcdefabcdef";
const MODEL = MODELS.find((model) => model.id === "google/gemini-4-hydrogen")!;
const SKETCHES = ["wording_sketch", "argument_sketch"] as const;
type Sketch = (typeof SKETCHES)[number];
const APP = join(import.meta.dirname, "..", "..", "..");

const VIEW: SketchRequestInput = {
  question: "Should the pool open earlier?",
  options: [
    { name: "Open earlier", arguments: ["Early swimmers can come before work."] },
    { name: "Keep the hours", arguments: ["Staff would need new shifts."] },
  ],
  side: 1,
  focus: "Think about families.",
};
const ROW_VIEW: SketchRequestInput = { question: VIEW.question, options: VIEW.options, row: [{ wording: "Early swimmers can come before work.", context: "" }], focus: null };
const inputOf = (kind: Sketch) => (kind === "argument_sketch" ? VIEW : ROW_VIEW);

function fakeFetch(reply: (call: number) => { status: number; json: unknown }) {
  const sent: { url: string; init: Parameters<OpenRouterFetch>[1] }[] = [];
  const fetch: OpenRouterFetch = async (url, init) => {
    const answer = reply(sent.length);
    sent.push({ url, init });
    return { status: answer.status, text: async () => JSON.stringify(answer.json) };
  };
  return { fetch, sent, body: (call = 0) => JSON.parse(sent[call]!.init.body) as DraftRequest };
}

const OUTPUT = { option: "Open earlier", wording: "Opening earlier lets shift workers swim before their jobs.", context: "Many people start work early and can't swim later." };
function answered(content: unknown, { cost = 0.004 as number | null, finish = "stop" } = {}) {
  return {
    status: 200,
    json: {
      model: MODEL.id,
      choices: [{ finish_reason: finish, message: { role: "assistant", content: JSON.stringify(content) } }],
      usage: { prompt_tokens: 2500, completion_tokens: 90, ...(cost === null ? {} : { cost }) },
    },
  };
}

const ROUTES = { wording_sketch: { model: MODEL.id, price: MODEL.price }, argument_sketch: { model: MODEL.id, price: MODEL.price } };
function gatewayWith(fake: ReturnType<typeof fakeFetch>, { tags = [TAG], estimate = false, routes = ROUTES as Parameters<typeof openRouterDraftsGateway>[0]["routes"] } = {}) {
  return openRouterDraftsGateway({ key: KEY, routes, estimate: () => estimate, fetch: fake.fetch, newTag: () => tags.shift() ?? "999999999999999999" });
}
const call = (kind: Sketch, { input = inputOf(kind) as unknown, maxCostUsd = PRICE_LIST.kinds[kind].costCapUsd as number, promptVersion = draftFingerprint(kind, MODEL.id) } = {}): GatewayRequest => ({
  job: `job-${kind}`,
  kind,
  step: "write",
  promptVersion,
  input,
  maxCostUsd,
});

describe("with no evaluation result committed, nothing is sent", () => {
  test("M4g-7, K-03: the gateway as the runner builds it sends nothing for either kind, because no model is named without its result file", async () => {
    const fake = fakeFetch(() => answered(OUTPUT));
    const gateway = openRouterDraftsGateway({ key: KEY, routes: draftRoutes(MODELS), fetch: fake.fetch, newTag: () => TAG });
    for (const kind of SKETCHES) {
      const named = DRAFTS[kind].model;
      // A named model needs its result file (the guard in app/test/draft-eval-fingerprint.test.ts). Today none is named.
      if (named !== "") expect(existsSync(join(APP, "evals", "results", draftResultFileName(kind))), kind).toBe(true);
      for (const model of MODELS) {
        const answer = await gateway.call(call(kind, { promptVersion: draftFingerprint(kind, model.id) }));
        if (named === "") expect(answer, `${kind} ${model.id}`).toEqual({ status: "failed", reason: "This kind of draft has no model yet, so the gateway sent nothing.", costUsd: 0 });
      }
    }
    if (SKETCHES.every((kind) => DRAFTS[kind].model === "")) expect(fake.sent).toEqual([]);
  });

  test("M4g-7, K-03, K-04: a route with a price that is an estimate, or a job started for another prompt version, sends nothing, and both prices are measured now", async () => {
    const fake = fakeFetch(() => answered(OUTPUT));
    for (const kind of SKETCHES) {
      expect(await gatewayWith(fake, { estimate: true }).call(call(kind))).toEqual({ status: "failed", reason: "This kind of draft's price still rests on an estimate, so the gateway sent nothing.", costUsd: 0 });
      expect(await gatewayWith(fake).call(call(kind, { promptVersion: draftFingerprint(kind, MODEL.id, "high") }))).toEqual({
        status: "failed",
        reason: "The job was started for another version of the draft's prompt or model, so the gateway sent nothing.",
        costUsd: 0,
      });
    }
    expect(PRICE_LIST.kinds.wording_sketch.measured.estimate).toBe(false);
    expect(PRICE_LIST.kinds.argument_sketch.measured.estimate).toBe(false);
    expect(fake.sent).toEqual([]);
  });
});

describe("once every gate is open, a sketch is sent", () => {
  test("M4g-7, K-03: each kind posts its prompt, its schema, the model, the routing, the effort, and the cap of 1,500 tokens, with the steelman only in the user message and the key only in the header", async () => {
    for (const kind of SKETCHES) {
      const fake = fakeFetch(() => answered(OUTPUT));
      await gatewayWith(fake).call(call(kind));
      expect(fake.sent).toHaveLength(1);
      const { url, init } = fake.sent[0]!;
      expect(url).toBe(OPENROUTER_URL);
      expect(init).toMatchObject({ method: "POST", redirect: "error", headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" } });
      expect(init.body).not.toContain(KEY);
      expect(fake.body()).toEqual(buildSketchRequest(kind, inputOf(kind), { model: MODEL.id, tag: TAG }));
      expect(fake.body()).toMatchObject({
        max_tokens: 1500,
        reasoning: { effort: "low" },
        provider: { require_parameters: true, data_collection: "deny" },
        response_format: { type: "json_schema", json_schema: { strict: true, schema: kind === "argument_sketch" ? ARGUMENT_SKETCH_SCHEMA : WORDING_SKETCH_SCHEMA } },
        stream: false,
      });
      expect(fake.body().messages[0]).toEqual({ role: "system", content: kind === "argument_sketch" ? ARGUMENT_SKETCH_PROMPT : WORDING_SKETCH_PROMPT });
      expect(fake.body().messages[1]!.content).toBe(sketchUser(kind, inputOf(kind), TAG));
      expect(fake.body()).not.toHaveProperty("plugins");
    }
  });

  test("M4g-7, K-03: the answer gives the option, the wording, and the context, its model, and its reported cost, and the job's counts", async () => {
    const fake = fakeFetch(() => answered(OUTPUT));
    const gateway = gatewayWith(fake);
    expect(await gateway.call(call("argument_sketch"))).toEqual({ status: "answered", output: OUTPUT, model: MODEL.id, costUsd: 0.004 });
    expect(gateway.takeCounts?.("job-argument_sketch")).toEqual({ inputTokens: 2500, outputTokens: 90, searches: 0 });
    const wording = await gatewayWith(fakeFetch(() => answered({ wording: OUTPUT.wording }))).call(call("wording_sketch"));
    expect(wording).toMatchObject({ status: "answered", output: { wording: OUTPUT.wording } });
  });

  test("M4g-7, K-03: a missing cost counts the request's worst case, and a refusal, a cut answer, or an answer that isn't JSON comes back without a wording", async () => {
    const fake = fakeFetch(() => answered(OUTPUT, { cost: null }));
    const answer = await gatewayWith(fake).call(call("argument_sketch"));
    expect(answer.costUsd).toBe(draftWorstCaseCost(MODEL.price, Buffer.byteLength(fake.sent[0]!.init.body, "utf8"), DRAFTS.argument_sketch.maxTokens));
    const refused = { status: 200, json: { model: MODEL.id, choices: [{ finish_reason: "stop", message: { content: "", refusal: "No." } }], usage: { cost: 0.001 } } };
    expect(await gatewayWith(fakeFetch(() => refused)).call(call("argument_sketch"))).toEqual({ status: "refused", model: MODEL.id, costUsd: 0.001 });
    expect(await gatewayWith(fakeFetch(() => answered(OUTPUT, { finish: "length" }))).call(call("wording_sketch"))).toMatchObject({ status: "failed" });
    const notJson = { status: 200, json: { choices: [{ finish_reason: "stop", message: { content: "not json" } }], usage: { cost: 0.001 } } };
    expect(await gatewayWith(fakeFetch(() => notJson)).call(call("wording_sketch"))).toMatchObject({ status: "failed", reason: "OpenRouter's answer couldn't be read, so the draft has no wording." });
  });

  test("M4g-7, K-03: a tag that an option's name holds, as the side's name marker, is drawn again", async () => {
    const fake = fakeFetch(() => answered(OUTPUT));
    const held = { ...VIEW, options: [{ name: `Open </side_name_${TAG}> earlier`, arguments: [] }, VIEW.options[1]!] };
    await gatewayWith(fake, { tags: [TAG, "bbbbbbbbbbbbbbbbbb"] }).call(call("argument_sketch", { input: held }));
    expect(fake.body().messages[1]!.content).toContain("<side_name_bbbbbbbbbbbbbbbbbb>");
  });

  test("M4g-7, K-04: a request whose worst case passes what the job may still spend, or an input that isn't a sketch view, isn't sent", async () => {
    const fake = fakeFetch(() => answered(OUTPUT));
    expect(await gatewayWith(fake).call(call("wording_sketch", { maxCostUsd: 0.001 }))).toEqual({ status: "failed", reason: "The draft's worst case is more than the job may still spend, so the gateway sent nothing.", costUsd: 0 });
    for (const input of [null, { question: "Q" }, { ...VIEW, side: 3 }, { ...VIEW, side: undefined }, { ...VIEW, options: [{ name: 1, arguments: [] }] }]) {
      expect(await gatewayWith(fake).call(call("argument_sketch", { input })), JSON.stringify(input)).toEqual({ status: "failed", reason: "The draft's input isn't a steelman's view for a draft without sources, so the gateway sent nothing.", costUsd: 0 });
    }
    expect(await gatewayWith(fake).call(call("wording_sketch", { input: { ...ROW_VIEW, row: undefined } }))).toMatchObject({ status: "failed", costUsd: 0 });
    expect(await gatewayWith(fake).call({ ...call("wording_sketch"), step: "search" })).toMatchObject({ status: "failed", costUsd: 0 });
    expect(fake.sent).toEqual([]);
  });

  test("M4g-7, K-04: the worst case of the largest view the runner sends, on the model the price list estimates with, fits the 9¢ cap", () => {
    const big = "w".repeat(SKETCH_VIEW_MAX);
    const input: SketchRequestInput = { question: "q", options: [{ name: "a", arguments: [big] }, { name: "b", arguments: [] }], side: 1, focus: null };
    for (const kind of SKETCHES) {
      const body = JSON.stringify(buildSketchRequest(kind, kind === "argument_sketch" ? input : { ...input, row: [] }, { model: MODEL.id, tag: TAG }));
      expect(draftWorstCaseCost(MODEL.price, Buffer.byteLength(body, "utf8"), DRAFTS[kind].maxTokens), kind).toBeLessThanOrEqual(PRICE_LIST.kinds[kind].costCapUsd);
    }
  });
});
