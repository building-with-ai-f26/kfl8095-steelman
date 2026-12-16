import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { DRAFTS, draftEvalResultProblems, draftFingerprint, draftResultFileName, type DraftKind } from "../server/src/runner/draft-model.ts";

// The guard on each AI draft's prompt and model (M4f-3, K-03; plans/
// ai-buildout.md §9, "In CI"), as M4e-4's guard is for the check. Once record
// 007 names a draft kind's model, a result file named for the fingerprint of
// its prompt, schema, model, effort, token cap, and routing must be committed
// in evals/results/, and it may hold only counts, costs, and fingerprints. The
// first test runs the guard on the files as they are committed; the rest show
// that it bites.

const APP = join(import.meta.dirname, "..");
const MODEL = "anthropic/claude-haiku-5.5";
const KINDS = Object.keys(DRAFTS) as DraftKind[];

/** A result file as the drafts' harness writes it for one model. */
function resultFile(kind: DraftKind, model = MODEL) {
  return {
    kind,
    fingerprints: { [model]: draftFingerprint(kind, model) },
    models: [{ model, cases: 12, keptIdea: { share: 0.9, n: 10 }, clearer: { share: 0.7, n: 10 }, meanCostUsd: 0.004, p95CostUsd: 0.008 }],
  };
}

describe("the guard on the drafts' prompts and models", () => {
  test("M4f-3, K-03: every draft as committed passes: no model is named yet, or its result file is in evals/results", () => {
    for (const kind of KINDS) {
      const path = join(APP, "evals", "results", draftResultFileName(kind));
      expect(draftEvalResultProblems(kind, DRAFTS[kind].model, existsSync(path) ? readFileSync(path, "utf8") : undefined), kind).toEqual([]);
    }
  });

  test("M4f-3, K-03: with no model named, the guard passes", () => {
    for (const kind of KINDS) expect(draftEvalResultProblems(kind, "", undefined), kind).toEqual([]);
  });

  test("M4f-3, K-03: a named model with no result file fails, and the sentence names the file to commit", () => {
    for (const kind of KINDS) {
      expect(draftEvalResultProblems(kind, MODEL, undefined), kind).toEqual([
        `The ${kind} names ${MODEL}, but evals/results/${draftResultFileName(kind, MODEL)} isn't there. Run the drafts' evaluation with this prompt and model, and commit its summary.json under that name.`,
      ]);
    }
  });

  test("M4f-3, K-03: a result file with the model's fingerprint and only counts passes", () => {
    for (const kind of KINDS) expect(draftEvalResultProblems(kind, MODEL, JSON.stringify(resultFile(kind))), kind).toEqual([]);
  });

  test("M4f-3, K-03: a result file that holds a wording fails", () => {
    const withWording = { ...resultFile("wording_draft"), sample: "Many people can only visit the library on Sunday." };
    expect(draftEvalResultProblems("wording_draft", MODEL, JSON.stringify(withWording))).toEqual([
      `evals/results/${draftResultFileName("wording_draft", MODEL)} holds text at sample, and a result file may hold only counts, costs, and fingerprints.`,
    ]);
  });

  test("M4f-3, K-03: a result file for another fingerprint fails, so a renamed old summary can't pass", () => {
    const stale = { ...resultFile("wording_draft"), fingerprints: { [MODEL]: draftFingerprint("wording_draft", MODEL, "high") } };
    expect(draftEvalResultProblems("wording_draft", MODEL, JSON.stringify(stale))).toEqual([
      `evals/results/${draftResultFileName("wording_draft", MODEL)} doesn't list the fingerprint ${draftFingerprint("wording_draft", MODEL)} for ${MODEL}, so it comes from another prompt or model.`,
    ]);
  });

  test("M4f-3, K-03: a named model with no price, or a file that isn't JSON, fails", () => {
    expect(draftEvalResultProblems("wording_draft", "example/unpriced", JSON.stringify(resultFile("wording_draft", "example/unpriced")))).toContain(
      "The wording_draft names example/unpriced, which has no price in server/src/ai/model.ts, so the gateway can't work out a draft's worst case.",
    );
    expect(draftEvalResultProblems("wording_draft", MODEL, "not json")).toEqual([`evals/results/${draftResultFileName("wording_draft", MODEL)} isn't JSON.`]);
  });
});
