// The evidence check's model, and the fingerprint that ties it to an
// evaluation (M4e-4, K-02; plans/ai-buildout.md §9, "In CI", and record 007).
//
// The model is Claude Haiku 5.5, as the builder decided on December 16, 2026:
// "Use Haiku for checks." (record 007). It runs the evidence check and the
// check that AI drafts run on the sources they cite. No default model is
// written anywhere else. Its result file is evals/results/<fingerprint>.json,
// from the evaluation of that day, and the guard
// (app/test/eval-fingerprint.test.ts) checks that it is there. Naming the model
// sends nothing by itself: the runner uses OpenRouter only when AI_GATEWAY is
// openrouter, which Terraform sets only once the builder turns ai_model_on on.
//
// The fingerprint is the hash of the check's whole request with no wording, no
// context, and no source in it: the prompt, the context's frame, the answer's
// schema, the model, the effort, the token cap (model.ts's MAX_OUTPUT_TOKENS),
// and the routing. The runner always sends a context, so the frame is part of
// it. A job records it
// as its prompt version. The slice (scripts/ai-slice.ts) works it out the same
// way for each model it runs and writes it into summary.json, so that summary,
// committed as evals/results/<fingerprint>.json, is the check's result file.

import { LIMITS } from "@steelman/shared";
import { EFFORT, MODELS, buildCheckRequest, contextGap, sha256, worstCaseCost, type ContextCount, type Effort } from "../ai/model.ts";

/** The check's model as OpenRouter names it (record 007, the builder's decision of December 16, 2026). */
const MODEL: string = "anthropic/claude-haiku-5.5";

/** Works out the fingerprint of the check's request for a model and an effort. */
export function checkFingerprint(model: string, effort: Effort = EFFORT): string {
  const template = buildCheckRequest({ model, wording: "", sourceText: "", finalUrl: "", effort, tag: "", context: { question: "", side: "" } });
  return `check-${sha256(JSON.stringify(template)).slice(0, 16)}`;
}

/** The evidence check as committed: its model, its effort, and the prompt version a check job records. */
export const CHECK = { model: MODEL, effort: EFFORT, promptVersion: checkFingerprint(MODEL, EFFORT) } as const satisfies { model: string; effort: Effort; promptVersion: string };

/** The name of a model's result file in evals/results/. */
export function resultFileName(model: string, effort: Effort = EFFORT): string {
  return `${checkFingerprint(model, effort)}.json`;
}

const FINGERPRINT = /^check-[0-9a-f]{16}$/;
/** A model as OpenRouter names it: its maker, a slash, and its name. The maker has no dot, so an address doesn't pass. */
const MODEL_ID = /^[a-z0-9-]+\/[a-z0-9._:-]+$/;
/** A kind of source, as the summary or the builder's kind column names it. It has no dot, slash, or colon. */
const KIND = /^[A-Za-z][A-Za-z_ -]{0,29}$/;
/** A key in one of the summary's counts, such as a reason or a verdict. */
const KEY = /^[A-Za-z0-9_'() -]{1,40}$/;

/** Whether a string at this place in a summary is one a result file may hold. Every other string is refused. */
function allowedText(path: string[], text: string): boolean {
  const at = path.map((part) => (/^\d+$/.test(part) ? "#" : part)).join(".");
  if (at === "models.#" || at === "sets.#.models.#.model") return MODEL_ID.test(text);
  if (at === "sets.#.set") return text === "real" || text === "hard";
  if (at === "sets.#.read.byKind.#.kind") return KIND.test(text);
  if (path.length === 2 && path[0] === "fingerprints") return FINGERPRINT.test(text);
  return false;
}

/** Collects the places in a result file that hold text it may not hold. */
function textPlaces(value: unknown, path: string[], found: string[]): void {
  if (typeof value === "string") {
    if (!allowedText(path, value)) found.push(path.join("."));
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => textPlaces(item, [...path, String(index)], found));
  } else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      const keyAllowed = path.length === 1 && path[0] === "fingerprints" ? MODEL_ID.test(key) : KEY.test(key);
      if (!keyAllowed) found.push([...path, key].join("."));
      else textPlaces(item, [...path, key], found);
    }
  }
}

/**
 * The guard's rule. With no model named there is nothing to check. Once one is named, it must have a price in model.ts,
 * and its result file must exist, list its fingerprint, and hold only counts, costs, and fingerprints. `file` is the
 * result file's text, or undefined when it isn't there.
 */
export function evalResultProblems(model: string, file: string | undefined, effort: Effort = EFFORT): string[] {
  if (model === "") return [];
  const problems: string[] = [];
  if (!MODELS.some((priced) => priced.id === model)) {
    problems.push(`The evidence check names ${model}, which has no price in server/src/ai/model.ts, so the gateway can't work out a check's worst case.`);
  }
  const name = `evals/results/${resultFileName(model, effort)}`;
  if (file === undefined) {
    problems.push(`The evidence check names ${model}, but ${name} isn't there. Run the evaluation with this prompt and model, and commit its summary.json under that name.`);
    return problems;
  }
  let json: unknown;
  try {
    json = JSON.parse(file);
  } catch {
    return [...problems, `${name} isn't JSON.`];
  }
  const fingerprint = checkFingerprint(model, effort);
  const listed = (json as { fingerprints?: Record<string, unknown> } | null)?.fingerprints;
  if (listed === null || typeof listed !== "object" || listed[model] !== fingerprint) {
    problems.push(`${name} doesn't list the fingerprint ${fingerprint} for ${model}, so it comes from another prompt or model.`);
  }
  // The runner sends every check with a question and a side, so a run that sent some without them measured another request.
  const gap = contextGap((json as { context?: ContextCount } | null)?.context);
  if (gap !== null) problems.push(`${name} comes from a run that ${gap}, so it isn't an evaluation of the check's prompt.`);
  const places: string[] = [];
  textPlaces(json, [], places);
  for (const place of places) problems.push(`${name} holds text at ${place}, and a result file may hold only counts, costs, and fingerprints.`);
  return problems;
}

/** A page this long, in bytes, must fit the check's cost cap on its own, whatever model the check names. */
const PAGE_THAT_FITS = 30_000;

/**
 * The guard that the check's model fits the check's cost cap. The gateway sends nothing whose worst case passes the
 * cap, so a dear model would leave most pages unread. With no model named, or one with no price (evalResultProblems
 * says so), there is nothing to check.
 */
export function capProblems(model: string, capUsd: number, effort: Effort = EFFORT): string[] {
  const priced = MODELS.find((one) => one.id === model);
  if (!priced) return [];
  const request = buildCheckRequest({
    model,
    wording: "w".repeat(LIMITS.wording),
    sourceText: "t".repeat(PAGE_THAT_FITS),
    finalUrl: `https://a.test/${"p".repeat(185)}`,
    effort,
    tag: "a".repeat(18),
    context: { question: "q".repeat(LIMITS.question), side: "s".repeat(LIMITS.optionName) },
  });
  const worstUsd = worstCaseCost(priced.price, Buffer.byteLength(JSON.stringify(request), "utf8"));
  if (worstUsd <= capUsd) return [];
  return [`The evidence check names ${model}, whose worst case for one 30 KB page is $${worstUsd.toFixed(3)}, over the check's cost cap of $${capUsd}. Name a cheaper model, or raise the cap in server/src/runner/prices.ts.`];
}

/**
 * The most one check of this page could cost, whatever wording it is given: a JSON string spends at most 6 bytes on a
 * character. A side's draft keeps this much free before it asks for its one rewrite, so the rewrite can be checked
 * (argument-draft.ts). With no price for the model it is 0, and the gateway then sends no check anyway.
 */
export function checkRoomUsd({ question, side, sourceText, address }: { question: string; side: string; sourceText: string; address: string }): number {
  const priced = MODELS.find((one) => one.id === CHECK.model);
  if (!priced) return 0;
  const request = buildCheckRequest({ model: CHECK.model, wording: "", sourceText, finalUrl: address, effort: CHECK.effort, tag: "a".repeat(18), context: { question, side } });
  return worstCaseCost(priced.price, Buffer.byteLength(JSON.stringify(request), "utf8") + 6 * LIMITS.wording);
}
