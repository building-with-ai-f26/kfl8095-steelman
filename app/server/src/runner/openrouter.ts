// The OpenRouter gateway (M4e-4, K-02): the gateway's second version, beside
// the fake one in gateway.ts (plans/ai-buildout.md §4, "The model provider";
// record 007). It runs only the evidence check, with M4a's request and answer
// reading from server/src/ai/model.ts: the fixed prompt, the strict answer
// schema, routing with `require_parameters` and `data_collection: "deny"`,
// the effort, the token cap, and the wording, its context (the board's
// question and the wording's side), and the source between tags that carry a
// random value none of them contains.
//
// It sends one plain HTTPS POST through an injected `fetch`, so tests hand in
// a fake one and nothing else here touches the network. As the fake does, it
// answers and never throws: a refusal and a moderation block come back
// refused, and an error inside a 200, a key at its cap (402), no route, a
// timeout, and an answer it can't read come back failed.
//
// Cost. A request whose worst case (model.ts's worstCaseCost, at the table's
// price) is more than the job may still spend is never sent. OpenRouter's
// request has no field for a total in dollars, so this is where the most the
// job may still cost is enforced. An answer's cost is its usage.cost, and when
// that is missing, as on a timeout or a 5xx, the request's worst case is
// counted, because not knowing isn't the same as free. A call that OpenRouter
// turned away before any work, or that never reached it, counts as nothing
// (openrouter-failures.ts, which also prints the line when the key fails).
//
// Reasons are fixed sentences. They never hold the key, the model's words,
// OpenRouter's message, or any of the source, so a reason is safe to log.

import { randomBytes } from "node:crypto";
import { OPENROUTER_URL, buildCheckRequest, readCheckAnswer, tagCollides, worstCaseCost, type Effort, type FailureKind, type Price, type Verdict } from "../ai/model.ts";
import { CHECK, checkFingerprint } from "./check-model.ts";
import { callCounts, readCallCounts } from "./counts.ts";
import { CHECK_DOES_NOT_FIT } from "./gateway.ts";
import type { Gateway, GatewayAnswer } from "./gateway.ts";
import { billedNothing, keyTrouble, neverConnected, printKeyAlert, type KeyAlertLog } from "./openrouter-failures.ts";

/** The part of fetch the gateway uses. The real one is the global fetch; tests hand in a fake. */
export type OpenRouterFetch = (
  url: string,
  init: { method: "POST"; redirect: "error"; signal: AbortSignal; headers: Record<string, string>; body: string },
) => Promise<{ status: number; text(): Promise<string> }>;

/** What a check job hands the gateway for one source. */
export interface CheckInput {
  /** The wording being checked. */
  wording: string;
  /** The board's question, which people wrote. */
  question: string;
  /** The name of the side (option) the wording argues for, which people wrote. */
  side: string;
  /** The source's saved text. */
  sourceText: string;
  /** The address the text was read from, after redirects. */
  address: string;
}

/** What an answered check gives back as its output. */
export interface CheckOutput {
  verdict: Verdict;
  quote: string;
  basis: string;
  limits: string;
  /** True when the quote, the basis, or the limits was longer than its cap and was cut. */
  answerCut: boolean;
}

/** How long one request may take. The check starts a call only when this limit still ends before its own deadline (check.ts). */
export const MODEL_TIME_LIMIT_MS = 90_000;

/** A tag is drawn again this many times at most when the text holds it. */
const TAG_DRAWS = 5;

const FAILURES: Record<FailureKind | "stop" | "aborted_or_thrown" | "unreadable_body", string> = {
  stop: "OpenRouter refused the request because the key reached its spending limit.",
  refused: "The model refused the check.",
  length: "The answer reached the token cap before it finished, so the check has no verdict.",
  error: "OpenRouter answered with an error, so the check has no verdict.",
  unreadable: "OpenRouter's answer couldn't be read, so the check has no verdict.",
  unreadable_body: "OpenRouter's answer couldn't be read, so the check has no verdict.",
  no_route: "No provider met the routing rules, so the check has no verdict.",
  aborted: "OpenRouter didn't answer within the time limit, so the check has no verdict.",
  aborted_or_thrown: "The request to OpenRouter failed before it was answered, so the check has no verdict.",
};

function nothingSent(reason: string): GatewayAnswer {
  return { status: "failed", reason, costUsd: 0 };
}

function isCheckInput(input: unknown): input is CheckInput {
  if (input === null || typeof input !== "object") return false;
  const { wording, question, side, sourceText, address } = input as Record<string, unknown>;
  return [wording, question, side, sourceText, address].every((text) => typeof text === "string");
}

/**
 * The OpenRouter gateway for one model at one price. `key` is OPENROUTER_API_KEY, which the runner's settings have
 * checked. `model` and `effort` are the check's (check-model.ts), and `price` is the model's row in model.ts's table.
 */
export function openRouterGateway({
  key,
  model,
  price,
  effort = CHECK.effort,
  fetch = globalThis.fetch as unknown as OpenRouterFetch,
  newTag = () => randomBytes(9).toString("hex"),
  timeLimitMs = MODEL_TIME_LIMIT_MS,
  log = printKeyAlert,
}: {
  key: string;
  model: string;
  price: Price;
  effort?: Effort;
  fetch?: OpenRouterFetch;
  newTag?: () => string;
  timeLimitMs?: number;
  /** Hears when the key is refused or out of money. */
  log?: KeyAlertLog;
}): Gateway {
  const promptVersion = checkFingerprint(model, effort);
  // Each job's token counts from OpenRouter's usage, which the runner takes when the job's run ends (M4j-4).
  const counts = callCounts();
  return {
    takeCounts: (job) => counts.take(job),
    async call(request) {
      if (request.kind !== "check") return nothingSent("The OpenRouter gateway runs only the evidence check, so it sent nothing.");
      if (request.promptVersion !== promptVersion) return nothingSent("The job was started for another version of the check's prompt or model, so the gateway sent nothing.");
      if (!isCheckInput(request.input)) return nothingSent("The check's input needs a wording, a question, a side, a source text, and an address, so the gateway sent nothing.");
      const { wording, question, side, sourceText, address } = request.input;
      const texts = [wording, question, side, sourceText, address];

      let tag = newTag();
      for (let draw = 1; draw < TAG_DRAWS && tagCollides(tag, ...texts); draw += 1) tag = newTag();
      if (tagCollides(tag, ...texts)) return nothingSent("The wording, its context, or the source held each random tag drawn, so the gateway sent nothing.");

      const body = JSON.stringify(buildCheckRequest({ model, wording, sourceText, finalUrl: address, effort, tag, context: { question, side } }));
      const worstUsd = worstCaseCost(price, Buffer.byteLength(body, "utf8"));
      if (worstUsd > request.maxCostUsd) return nothingSent(CHECK_DOES_NOT_FIT);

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
        return { status: "failed", reason: timedOut ? FAILURES.aborted : FAILURES.aborted_or_thrown, costUsd: neverConnected(error) ? 0 : unreported() };
      }

      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        noteKey();
        return { status: "failed", reason: FAILURES.unreadable_body, costUsd: unreported() };
      }
      noteKey(json);
      counts.add(request.job, readCallCounts(json, { search: false }));

      const outcome = readCheckAnswer(status, json);
      if (outcome.kind === "stop") return { status: "failed", reason: FAILURES.stop, costUsd: unreported() };
      const costUsd = outcome.usage.reportedUsd ?? unreported();
      const answeredBy = outcome.endpoint.responseModel === "" ? model : outcome.endpoint.responseModel;
      if (outcome.kind === "failed") {
        if (outcome.failureKind === "refused") return { status: "refused", model: answeredBy, costUsd };
        return { status: "failed", reason: FAILURES[outcome.failureKind], costUsd };
      }
      const output: CheckOutput = { verdict: outcome.verdict, quote: outcome.quote, basis: outcome.basis, limits: outcome.limits, answerCut: outcome.answerCut };
      return { status: "answered", output, model: answeredBy, costUsd };
    },
  };
}
