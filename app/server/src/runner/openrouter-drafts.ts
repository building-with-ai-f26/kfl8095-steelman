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
// It sends nothing for a kind whose model is empty or whose price on the list
// is still an estimate (none is since December 17; record 007), for a job started for another prompt version, and for a request whose worst case is more than the
// job may still spend. The drafts without sources (M4g-7) go through the same
// gates, with one write step each (Dec 16). An answer's cost is its usage.cost, or the request's
// worst case when that is missing, or nothing when OpenRouter turned the call
// away before any work (openrouter-failures.ts).
//
// Reasons are fixed sentences. They never hold the key, the model's words,
// OpenRouter's message, or any text from the steelman, so a reason is safe to log.

import { randomBytes } from "node:crypto";
import { OPENROUTER_URL, type Price } from "../ai/model.ts";
import {
  DRAFTS,
  REWRITE_SPEC,
  searchSpecFor,
  searchWorstCaseCost,
  argumentRewriteTexts,
  argumentWriteTexts,
  buildArgumentRewriteRequest,
  buildArgumentWriteRequest,
  buildSearchRequest,
  buildSketchRequest,
  buildWordingDraftRequest,
  citablePages,
  draftFingerprint,
  draftWorstCaseCost,
  isDraftKind,
  readDraftAnswer,
  readRewriteAnswer,
  readSearchAnswer,
  readSketchAnswer,
  searchTexts,
  sketchTexts,
  tagCollides,
  wordingDraftTexts,
  type ArgumentRewriteInput,
  type ArgumentWriteInput,
  type Citation,
  type DraftFailure,
  type DraftKind,
  type DraftOutcome,
  type DraftRequest,
  type SearchViewInput,
  type SketchRequestInput,
  type WordingDraftRequestInput,
} from "./draft-model.ts";
import { addCounts, callCounts, readCallCounts } from "./counts.ts";
import { REWRITE_STEP } from "./gateway.ts";
import type { Gateway, GatewayAnswer } from "./gateway.ts";
import { billedNothing, keyTrouble, neverConnected, printKeyAlert, type KeyAlertLog } from "./openrouter-failures.ts";
import { MODEL_TIME_LIMIT_MS, type OpenRouterFetch } from "./openrouter.ts";
import { isJobKind, priceOf } from "./prices.ts";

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

/** What a search step gives back: its sentence and the addresses of its citations, which candidates.ts turns into pages. */
export interface SearchOutput {
  reason: string;
  citations: string[];
}

/** What an argument draft's write step gives back. */
export interface ArgumentOutput {
  wording: string;
  context: string;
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
const estimateOnList = (kind: DraftKind): boolean => !isJobKind(kind) || priceOf(kind).measured?.estimate === true;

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
  log = printKeyAlert,
}: {
  key: string;
  routes: Partial<Record<DraftKind, DraftRoute>>;
  estimate?: (kind: DraftKind) => boolean;
  fetch?: OpenRouterFetch;
  newTag?: () => string;
  timeLimitMs?: number;
  /** Hears when the key is refused or out of money. */
  log?: KeyAlertLog;
}): Gateway {
  // Each job's token and search counts from OpenRouter's usage, which the runner takes when the job's run ends (M4j-4).
  const counts = callCounts();
  return {
    takeCounts: (job) => counts.take(job),
    async call(request) {
      // A rewrite's job has to know that no request went out (gateway.ts).
      const nothingSent = (reason: string): GatewayAnswer => ({ status: "failed", reason, costUsd: 0, ...(request.step === REWRITE_STEP ? { nothingSent: true } : {}) });
      if (!isDraftKind(request.kind)) return nothingSent("The drafts' OpenRouter gateway runs only AI drafts, so it sent nothing.");
      const kind = request.kind;
      const route = routes[kind];
      if (route === undefined || route.model === "") return nothingSent("This kind of draft has no model yet, so the gateway sent nothing.");
      if (estimate(kind)) return nothingSent("This kind of draft's price still rests on an estimate, so the gateway sent nothing.");
      const spec = DRAFTS[kind];
      if (request.promptVersion !== draftFingerprint(kind, route.model, spec.effort)) return nothingSent("The job was started for another version of the draft's prompt or model, so the gateway sent nothing.");
      const step = prepare(kind, request.step, request.input);
      if (typeof step === "string") return nothingSent(step);

      let tag = newTag();
      for (let draw = 1; draw < TAG_DRAWS && tagCollides(tag, step.texts); draw += 1) tag = newTag();
      if (tagCollides(tag, step.texts)) return nothingSent("A text from the steelman held each random tag drawn, so the gateway sent nothing.");

      const body = JSON.stringify(step.build(route.model, tag));
      const bytes = Buffer.byteLength(body, "utf8");
      const worstUsd = step.search ? searchWorstCaseCost(route.price, bytes) : draftWorstCaseCost(route.price, bytes, step.maxTokens);
      if (worstUsd > request.maxCostUsd) return nothingSent("The draft's worst case is more than the job may still spend, so the gateway sent nothing.");

      let status: number | undefined;
      let text: string;
      /** What the call cost when OpenRouter reported none: nothing when it turned the call away before any work. */
      const unreported = () => (status !== undefined && billedNothing(status) ? 0 : worstUsd);
      const noteKey = (json?: unknown) => {
        const event = status === undefined ? null : keyTrouble(status, json);
        if (status !== undefined && event) log({ event, job: request.job, status });
      };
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
        noteKey();
        const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
        return { status: "failed", reason: timedOut ? FAILURES.aborted : FAILURES.thrown, costUsd: neverConnected(error) ? 0 : unreported() };
      }

      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        noteKey();
        return { status: "failed", reason: FAILURES.unreadable, costUsd: unreported() };
      }
      noteKey(json);
      const used = readCallCounts(json, { search: step.search });
      counts.add(request.job, used);
      // The job records the rewrite's tokens apart, so its answer carries them.
      const own = request.step === REWRITE_STEP && used ? { counts: used } : {};

      const outcome = step.read(status, json);
      if (outcome.kind === "stop") return { status: "failed", reason: FAILURES.stop, costUsd: unreported(), ...own };
      const costUsd = outcome.reportedUsd ?? unreported();
      const answeredBy = outcome.responseModel === "" ? route.model : outcome.responseModel;
      if (outcome.kind === "failed") {
        if (outcome.failure === "refused") return { status: "refused", model: answeredBy, costUsd, ...own };
        return { status: "failed", reason: FAILURES[outcome.failure], costUsd, ...own };
      }
      return { status: "answered", output: outcome.output, model: answeredBy, costUsd, ...own };
    },
  };
}

type Read = { kind: "stop" } | { kind: "failed"; failure: DraftFailure; reportedUsd: number | null; responseModel: string } | { kind: "answer"; output: unknown; reportedUsd: number | null; responseModel: string };

/** One step's request, ready to send: its texts from the steelman, its builder, its caps, and how its answer is read. */
interface Prepared {
  texts: string[];
  build: (model: string, tag: string) => DraftRequest;
  maxTokens: number;
  /** Whether it searches, so its worst case adds the results' prompt tokens and the search fee (searchWorstCaseCost). */
  search: boolean;
  read: (status: number, json: unknown) => Read;
}

const answered = <T extends { kind: string; reportedUsd?: number | null; responseModel?: string }>(outcome: T, output: (answer: Extract<T, { kind: "answer" }>) => unknown): Read =>
  outcome.kind === "answer" ? { kind: "answer", output: output(outcome as Extract<T, { kind: "answer" }>), reportedUsd: outcome.reportedUsd ?? null, responseModel: outcome.responseModel ?? "" } : (outcome as unknown as Read);

/** The request for a kind's step, or the sentence why nothing is sent. */
function prepare(kind: DraftKind, step: string, input: unknown): Prepared | string {
  if (kind === "wording_draft" && step === "write") {
    if (!isWordingDraftInput(input)) return "The draft's input isn't a row's wordings, sources, and note, so the gateway sent nothing.";
    return {
      texts: wordingDraftTexts(input),
      build: (model, tag) => buildWordingDraftRequest(input, { model, effort: DRAFTS.wording_draft.effort, tag }),
      maxTokens: DRAFTS.wording_draft.maxTokens,
      search: false,
      read: (status, json) => answered(readDraftAnswer(status, json, citablePages(input)), (a): DraftOutput => ({ wording: a.wording, citations: a.citations })),
    };
  }
  if ((kind === "argument_draft" || kind === "wording_draft") && step === "search") {
    // Both researched drafts search the same way (M4g-2, M4f-8): a side's with searchView, a row's with rowSearchView,
    // each with its own kind's search prompt (searchSpecFor, Dec 16). Only the view is sent. The side's links, which the
    // runner hands over for the fake model, never leave.
    const view = (input as { view?: unknown } | null)?.view;
    if (!isSearchView(view)) return "The search's input isn't a search view, so the gateway sent nothing.";
    return {
      texts: searchTexts(view),
      build: (model, tag) => buildSearchRequest(view, { kind, model, tag }),
      maxTokens: searchSpecFor(kind).maxTokens,
      search: true,
      read: (status, json) => answered(readSearchAnswer(status, json), (a): SearchOutput => ({ reason: a.reason, citations: a.citations })),
    };
  }
  if (kind === "argument_draft" && step === "write") {
    if (!isArgumentWriteInput(input)) return "The draft's input isn't a side's arguments and pages, so the gateway sent nothing.";
    return {
      texts: argumentWriteTexts(input),
      build: (model, tag) => buildArgumentWriteRequest(input, { model, tag }),
      maxTokens: DRAFTS.argument_draft.maxTokens,
      search: false,
      read: (status, json) =>
        answered(readDraftAnswer(status, json, input.pages.map((_, index) => index + 1)), (a): ArgumentOutput => ({ wording: a.wording, context: a.context, citations: a.citations })),
    };
  }
  if (kind === "argument_draft" && step === REWRITE_STEP) {
    // The one rewrite of a side's draft (Dec 17), on the draft's model and with no search. Only these fields are sent.
    if (!isArgumentRewriteInput(input)) return "The rewrite's input isn't a draft, its page, and its check, so the gateway sent nothing.";
    return {
      texts: argumentRewriteTexts(input),
      build: (model, tag) => buildArgumentRewriteRequest(input, { model, tag }),
      maxTokens: REWRITE_SPEC.maxTokens,
      search: false,
      read: (status, json) => answered(readRewriteAnswer(status, json), (a) => a.output),
    };
  }
  if ((kind === "wording_sketch" || kind === "argument_sketch") && step === "write") {
    // A draft without sources (M4g-7, Dec 16): one call with the steelman's view and nothing else, behind the same gates
    // as the researched drafts (call() above): a model named, a price that isn't an estimate, the job's fingerprint, and
    // its worst case within what the job may still spend.
    if (!isSketchInput(kind, input)) return "The draft's input isn't a steelman's view for a draft without sources, so the gateway sent nothing.";
    return {
      texts: sketchTexts(input),
      build: (model, tag) => buildSketchRequest(kind, input, { model, effort: DRAFTS[kind].effort, tag }),
      maxTokens: DRAFTS[kind].maxTokens,
      search: false,
      read: (status, json) => answered(readSketchAnswer(kind, status, json), (a) => a.output),
    };
  }
  return "This kind of draft has no such step, so the gateway sent nothing.";
}

/** Whether a sketch's input is sketchView's shape: an argument's names a side among its options, and a wording's has its row. */
function isSketchInput(kind: "wording_sketch" | "argument_sketch", input: unknown): input is SketchRequestInput {
  if (input === null || typeof input !== "object") return false;
  const { question, options, side, row, focus } = input as Record<string, unknown>;
  const optionsOk = Array.isArray(options) && options.every((one) => one !== null && typeof one === "object" && isText(one.name) && isTextList(one.arguments));
  if (!isText(question) || !optionsOk || !(focus === null || isText(focus))) return false;
  if (kind === "argument_sketch") return typeof side === "number" && Number.isInteger(side) && side >= 1 && side <= (options as unknown[]).length;
  return Array.isArray(row) && row.every((one) => one !== null && typeof one === "object" && isText(one.wording) && isText(one.context));
}

const isText = (value: unknown): value is string => typeof value === "string";
const isTextList = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText);

function isSearchView(view: unknown): view is SearchViewInput {
  if (view === null || typeof view !== "object") return false;
  const { question, side, lines, note } = view as Record<string, unknown>;
  return isText(question) && isText(side) && isTextList(lines) && (note === null || isText(note));
}

function isArgumentWriteInput(input: unknown): input is ArgumentWriteInput {
  if (input === null || typeof input !== "object") return false;
  const { question, side, otherSides, arguments: args, reason, focus, pages } = input as Record<string, unknown>;
  return (
    isText(question) &&
    isText(side) &&
    isTextList(otherSides) &&
    Array.isArray(args) &&
    args.every((one) => one !== null && typeof one === "object" && isText(one.wording) && isText(one.context)) &&
    isText(reason) &&
    (focus === null || isText(focus)) &&
    Array.isArray(pages) &&
    pages.every((one) => one !== null && typeof one === "object" && isText(one.text))
  );
}

function isArgumentRewriteInput(input: unknown): input is ArgumentRewriteInput {
  if (input === null || typeof input !== "object") return false;
  const { question, side, arguments: args, draft, page, check } = input as Record<string, unknown>;
  const holds = (value: unknown, names: string[]) => value !== null && typeof value === "object" && names.every((name) => isText((value as Record<string, unknown>)[name]));
  return isText(question) && isText(side) && Array.isArray(args) && args.every((one) => holds(one, ["wording", "context"])) && holds(draft, ["wording", "context"]) && holds(page, ["text"]) && holds(check, ["basis", "limits"]);
}

/** Hands each draft to `drafts` and every other kind, the check among them, to `check`, where it went before. */
export function routedGateway({ check, drafts }: { check: Gateway; drafts: Gateway }): Gateway {
  return {
    call: (request) => (isDraftKind(request.kind) ? drafts : check).call(request),
    // An argument draft checks its citations through the check's gateway under its own job, so both are taken (M4j-4).
    takeCounts: (job) => addCounts(check.takeCounts?.(job) ?? null, drafts.takeCounts?.(job) ?? null),
  };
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
