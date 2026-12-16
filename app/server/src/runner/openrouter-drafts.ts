// The OpenRouter gateway for AI drafts (M4f-3, K-03; plans/ai-buildout.md
// §4, "The model provider", and record 007), beside M4e-4's gateway for the
// check (openrouter.ts), which doesn't change. A small router hands a check to
// that one and a draft to this one.
//
// It sends one plain HTTPS POST through an injected `fetch` with the draft's
// request from draft-model.ts: the prompt, the fixed schema, routing with
// `require_parameters` and `data_collection: "deny"`, the effort, and the
// token cap. As the check's gateway does, it answers and never throws: a
// refusal comes back refused, and an error inside a 200, a key at its cap
// (402), no route, a timeout, and an answer it can't read come back failed.
//
// It sends nothing for a kind whose model is empty (record 007 names none
// yet) or whose price on the list is still an estimate, for a job started for
// another prompt version, and for a request whose worst case is more than the
// job may still spend. An answer's cost is its usage.cost, or the request's
// worst case when that is missing.
//
// Reasons are fixed sentences. They never hold the key, the model's words,
// OpenRouter's message, or any text from the steelman, so a reason is safe to log.

import { randomBytes } from "node:crypto";
import { OPENROUTER_URL, type Price } from "../ai/model.ts";
import {
  DRAFTS,
  buildWordingDraftRequest,
  citablePages,
  draftFingerprint,
  draftWorstCaseCost,
  isDraftKind,
  readDraftAnswer,
  tagCollides,
  wordingDraftTexts,
  type Citation,
  type DraftKind,
  type DraftOutcome,
  type WordingDraftRequestInput,
} from "./draft-model.ts";
import type { Gateway, GatewayAnswer } from "./gateway.ts";
import { MODEL_TIME_LIMIT_MS, type OpenRouterFetch } from "./openrouter.ts";
import { PRICE_LIST, isJobKind } from "./prices.ts";

/** A draft kind's model as OpenRouter names it, and its price in model.ts's table. */
export interface DraftRoute {
  model: string;
  price: Price;
}

/** What an answered draft gives back as its output. The runner reads the wording, and from M4f-8 the citations. */
export interface DraftOutput {
  wording: string;
  citations: Citation[];
}

/** A tag is drawn again this many times at most when a text holds it. */
const TAG_DRAWS = 5;

const FAILURES: Record<Exclude<DraftOutcome, { kind: "answer" }>["kind"] | "refused" | "length" | "error" | "unreadable" | "no_route" | "aborted" | "thrown", string> = {
  stop: "OpenRouter refused the request because the key reached its spending limit.",
  failed: "OpenRouter answered with an error, so the draft has no wording.",
  refused: "The model refused the draft.",
  length: "The answer reached the token cap before it finished, so the draft has no wording.",
  error: "OpenRouter answered with an error, so the draft has no wording.",
  unreadable: "OpenRouter's answer couldn't be read, so the draft has no wording.",
  no_route: "No provider met the routing rules, so the draft has no wording.",
  aborted: "OpenRouter didn't answer within the time limit, so the draft has no wording.",
  thrown: "The request to OpenRouter failed before it was answered, so the draft has no wording.",
};

function nothingSent(reason: string): GatewayAnswer {
  return { status: "failed", reason, costUsd: 0 };
}

function isWordingDraftInput(input: unknown): input is WordingDraftRequestInput {
  if (input === null || typeof input !== "object") return false;
  const { question, option, wordings, sources, pages, focus } = input as Record<string, unknown>;
  const texts = (list: unknown) => Array.isArray(list) && list.every((item) => item !== null && typeof item === "object" && typeof (item as { text?: unknown }).text === "string");
  return (
    typeof question === "string" &&
    typeof option === "string" &&
    Array.isArray(wordings) &&
    wordings.every((item) => item !== null && typeof item === "object" && typeof item.wording === "string" && typeof item.context === "string") &&
    texts(sources) &&
    (pages === undefined || texts(pages)) &&
    (focus === null || typeof focus === "string")
  );
}

/** Whether the kind's measured cost on the price list is still an estimate. A kind not on the list has no price, which counts as one. */
const estimateOnList = (kind: DraftKind): boolean => !isJobKind(kind) || PRICE_LIST.kinds[kind].measured.estimate === true;

/**
 * The OpenRouter gateway for drafts. `key` is OPENROUTER_API_KEY, which the runner's settings have checked. `routes`
 * holds each draft kind's model and price, and a kind with no route, or one whose model is empty, gets nothing sent.
 */
export function openRouterDraftsGateway({
  key,
  routes,
  estimate = estimateOnList,
  fetch = globalThis.fetch as unknown as OpenRouterFetch,
  newTag = () => randomBytes(9).toString("hex"),
  timeLimitMs = MODEL_TIME_LIMIT_MS,
}: {
  key: string;
  routes: Partial<Record<DraftKind, DraftRoute>>;
  estimate?: (kind: DraftKind) => boolean;
  fetch?: OpenRouterFetch;
  newTag?: () => string;
  timeLimitMs?: number;
}): Gateway {
  return {
    async call(request) {
      if (!isDraftKind(request.kind)) return nothingSent("The drafts' OpenRouter gateway runs only AI drafts, so it sent nothing.");
      const kind = request.kind;
      const route = routes[kind];
      if (route === undefined || route.model === "") return nothingSent("This kind of draft has no model yet, so the gateway sent nothing.");
      if (estimate(kind)) return nothingSent("This kind of draft's price still rests on an estimate, so the gateway sent nothing.");
      // A draft without sources (M4g-9) has its prompt, and M4g-7 sends it.
      if (kind !== "wording_draft") return nothingSent("This kind of draft isn't sent through OpenRouter yet, so the gateway sent nothing.");
      const spec = DRAFTS[kind];
      if (request.promptVersion !== draftFingerprint(kind, route.model, spec.effort)) return nothingSent("The job was started for another version of the draft's prompt or model, so the gateway sent nothing.");
      if (!isWordingDraftInput(request.input)) return nothingSent("The draft's input isn't a row's wordings, sources, and note, so the gateway sent nothing.");
      const input = request.input;
      const texts = wordingDraftTexts(input);

      let tag = newTag();
      for (let draw = 1; draw < TAG_DRAWS && tagCollides(tag, texts); draw += 1) tag = newTag();
      if (tagCollides(tag, texts)) return nothingSent("A text from the steelman held each random tag drawn, so the gateway sent nothing.");

      const body = JSON.stringify(buildWordingDraftRequest(input, { model: route.model, effort: spec.effort, tag }));
      const worstUsd = draftWorstCaseCost(route.price, Buffer.byteLength(body, "utf8"), spec.maxTokens);
      if (worstUsd > request.maxCostUsd) return nothingSent("The draft's worst case is more than the job may still spend, so the gateway sent nothing.");

      let status: number;
      let text: string;
      try {
        const response = await fetch(OPENROUTER_URL, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(timeLimitMs),
          headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
          body,
        });
        status = response.status;
        text = await response.text();
      } catch (error) {
        // An error's message can hold the key (fetch puts a header it refuses in it), so only its name is read.
        const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
        return { status: "failed", reason: timedOut ? FAILURES.aborted : FAILURES.thrown, costUsd: worstUsd };
      }

      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        return { status: "failed", reason: FAILURES.unreadable, costUsd: worstUsd };
      }

      const outcome = readDraftAnswer(status, json, citablePages(input));
      if (outcome.kind === "stop") return { status: "failed", reason: FAILURES.stop, costUsd: worstUsd };
      const costUsd = outcome.reportedUsd ?? worstUsd;
      const answeredBy = outcome.responseModel === "" ? route.model : outcome.responseModel;
      if (outcome.kind === "failed") {
        if (outcome.failure === "refused") return { status: "refused", model: answeredBy, costUsd };
        return { status: "failed", reason: FAILURES[outcome.failure], costUsd };
      }
      const output: DraftOutput = { wording: outcome.wording, citations: outcome.citations };
      return { status: "answered", output, model: answeredBy, costUsd };
    },
  };
}

/** Hands each draft to `drafts` and every other kind, the check among them, to `check`, where it went before. */
export function routedGateway({ check, drafts }: { check: Gateway; drafts: Gateway }): Gateway {
  return { call: (request) => (isDraftKind(request.kind) ? drafts : check).call(request) };
}

/** Each draft kind's route, for the kinds whose model is named and priced in model.ts's table. */
export function draftRoutes(models: readonly { id: string; price: Price }[]): Partial<Record<DraftKind, DraftRoute>> {
  const routes: Partial<Record<DraftKind, DraftRoute>> = {};
  for (const kind of Object.keys(DRAFTS) as DraftKind[]) {
    const priced = models.find((model) => model.id === DRAFTS[kind].model);
    if (priced) routes[kind] = { model: priced.id, price: priced.price };
  }
  return routes;
}
