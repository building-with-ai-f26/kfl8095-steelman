import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { buildCheckRequest, sha256 } from "../server/src/ai/model.ts";
import { contextCounts, type Pair } from "../server/src/ai/slice.ts";
import { summarize, summaryMarkdown, type Summary } from "../server/src/ai/summary.ts";
import { CHECK, capProblems, checkFingerprint, evalResultProblems, resultFileName } from "../server/src/runner/check-model.ts";
import { PRICE_LIST } from "../server/src/runner/prices.ts";
import { MODEL_A, MODEL_B, pair, scriptedSend, slice, answer, ARTICLE_QUOTE } from "../server/test/ai/slice-support.ts";

// The guard on the check's prompt and model (M4e-4, K-02; plans/ai-buildout.md
// §9, "In CI"). Once record 007 names the check's model, a result file named
// for the fingerprint of the prompt, the schema, the model, the effort, and
// the token cap must be committed in evals/results/, and it may hold only
// counts, costs, and fingerprints. A change to any of those five makes a new
// fingerprint, so it needs a new evaluation. The first test runs the guard on
// the files as they are committed; the rest show that it bites.

const APP = join(import.meta.dirname, "..");
const MODEL = "anthropic/claude-haiku-5.5";

const CONTEXT = { question: "Should the town lower its speed limit?", side: "Lower it" };
/** Two pairs that carry the wording's context, as the runner's checks always do. */
const WITH_CONTEXT: Pair[] = [
  { ...pair("p1", "https://ledger.test/article.html"), context: CONTEXT },
  { ...pair("p2", "https://ledger.test/missing.html", "doesn't support"), context: CONTEXT },
];

/** A result file as the slice writes it: its summary, how many checks carried a context, and the fingerprint of each model it ran. */
async function sliceSummary(models = [MODEL_A, MODEL_B], pairs: Pair[] = WITH_CONTEXT) {
  const send = scriptedSend(() => answer({ verdict: "supports", quote: ARTICLE_QUOTE }));
  const result = await slice({ pairs, models, send });
  return { ...summarize(result.rows), context: contextCounts(pairs, result.rows), fingerprints: Object.fromEntries(models.map((model) => [model.id, checkFingerprint(model.id)])) };
}

describe("the guard on the check's prompt and model", () => {
  test("M4e-4, K-02: the check as committed passes: no model is named yet, or its result file is in evals/results", () => {
    const path = join(APP, "evals", "results", resultFileName(CHECK.model));
    expect(evalResultProblems(CHECK.model, existsSync(path) ? readFileSync(path, "utf8") : undefined)).toEqual([]);
  });

  test("M4e-4, K-02: with no model named, the guard passes whatever the folder holds", () => {
    expect(CHECK.model === "" || CHECK.model.includes("/")).toBe(true);
    expect(evalResultProblems("", undefined)).toEqual([]);
  });

  test("K-02, K-04: the model as committed can judge a 30 KB page inside the check's cost cap, and a model too dear for that fails, naming both numbers", () => {
    const cap = PRICE_LIST.kinds.check.costCapUsd;
    expect(capProblems(CHECK.model, cap)).toEqual([]);
    expect(capProblems("", cap)).toEqual([]);
    expect(capProblems("google/gemini-4-hydrogen", cap)).toEqual([]);
    expect(capProblems("anthropic/claude-opus-5.5", cap)).toEqual([expect.stringMatching(/^The evidence check names anthropic\/claude-opus-5\.5, whose worst case for one 30 KB page is \$0\.\d+, over the check's cost cap of \$0\.095\./)]);
  });

  test("M4e-4, K-02: a named model with no result file fails, and the sentence names the file to commit", () => {
    expect(evalResultProblems(MODEL, undefined)).toEqual([
      `The evidence check names ${MODEL}, but evals/results/${resultFileName(MODEL)} isn't there. Run the evaluation with this prompt and model, and commit its summary.json under that name.`,
    ]);
  });

  test("M4e-4, K-02: a named model with no price in model.ts fails, because the gateway couldn't bound its cost", async () => {
    const file = JSON.stringify(await sliceSummary([{ ...MODEL_A, id: "example/unpriced" }]));
    expect(evalResultProblems("example/unpriced", file)).toContainEqual("The evidence check names example/unpriced, which has no price in server/src/ai/model.ts, so the gateway can't work out a check's worst case.");
  });

  test("M4e-4, K-02: the slice's summary, with its fingerprints, is a result file the guard accepts", async () => {
    const summary = await sliceSummary([{ ...MODEL_A, id: MODEL }]);
    expect(evalResultProblems(MODEL, JSON.stringify(summary))).toEqual([]);
  });

  test("M4e-4, K-02: summary.md tells the builder which file to commit for each model", async () => {
    const summary = await sliceSummary([{ ...MODEL_A, id: MODEL }]);
    expect(summaryMarkdown(summary)).toContain(`To record this run as the evaluation of ${MODEL}, commit summary.json as evals/results/${resultFileName(MODEL)}.`);
  });

  test("M4e-4, K-02: a result file for another fingerprint fails, so a renamed old summary can't pass", async () => {
    const summary = await sliceSummary([{ ...MODEL_A, id: MODEL }]);
    const stale = { ...summary, fingerprints: { [MODEL]: checkFingerprint(MODEL, "high") } };
    expect(evalResultProblems(MODEL, JSON.stringify(stale))).toEqual([
      `evals/results/${resultFileName(MODEL)} doesn't list the fingerprint ${checkFingerprint(MODEL)} for ${MODEL}, so it comes from another prompt or model.`,
    ]);
  });

  test("M4e-4, K-02: a result file that holds a wording fails", async () => {
    const summary = await sliceSummary([{ ...MODEL_A, id: MODEL }]);
    const withWording = { ...summary, note: "Lowering the speed limit cut road injuries by a third in one district." };
    expect(evalResultProblems(MODEL, JSON.stringify(withWording))).toEqual([
      `evals/results/${resultFileName(MODEL)} holds text at note, and a result file may hold only counts, costs, and fingerprints.`,
    ]);
  });

  test("M4e-4, K-02: a result file that holds an address fails, even where a kind's name goes", async () => {
    const summary = await sliceSummary([{ ...MODEL_A, id: MODEL }]);
    const set = summary.sets[0]!;
    const withAddress = { ...summary, sets: [{ ...set, read: { ...set.read, byKind: [{ ...set.read.byKind[0]!, kind: "https://ledger.test/article.html" }] } }] };
    expect(evalResultProblems(MODEL, JSON.stringify(withAddress))).toEqual([
      `evals/results/${resultFileName(MODEL)} holds text at sets.0.read.byKind.0.kind, and a result file may hold only counts, costs, and fingerprints.`,
    ]);
    const asModel = { ...summary, models: ["ledger.test/article.html"] };
    expect(evalResultProblems(MODEL, JSON.stringify(asModel))).toEqual([`evals/results/${resultFileName(MODEL)} holds text at models.0, and a result file may hold only counts, costs, and fingerprints.`]);
  });

  test("M4e-4, K-02: a result file that isn't JSON fails", () => {
    expect(evalResultProblems(MODEL, "not json")).toEqual([`evals/results/${resultFileName(MODEL)} isn't JSON.`]);
  });
});

describe("a run whose checks lacked the wording's context", () => {
  const NOT_RECORDABLE = (sent: number, without: number) =>
    `This run sent ${without} of its ${sent} checks without a question and a side, so it can't be recorded as the evaluation of the check's prompt.`;

  test("M4e-4, K-02: the slice counts the checks that reached a model and those that carried both a question and a side", async () => {
    const pairs: Pair[] = [WITH_CONTEXT[0]!, { ...pair("p3", "https://ledger.test/article.html"), context: { question: "Should the town lower it?", side: "" } }, pair("p4", "https://ledger.test/missing.html")];
    const send = scriptedSend(() => answer({ verdict: "supports", quote: ARTICLE_QUOTE }));
    const result = await slice({ pairs, models: [MODEL_A], send });
    // p4's page is missing, so it never reaches a model; p3 has a question but no side.
    expect(contextCounts(pairs, result.rows)).toEqual({ sentToModel: 2, withContext: 1 });
  });

  test("M4e-4, K-02: a run with no context offers no result file, and the guard refuses its summary", async () => {
    const summary = await sliceSummary([{ ...MODEL_A, id: MODEL }], [pair("p1", "https://ledger.test/article.html"), pair("p2", "https://ledger.test/missing.html", "doesn't support")]);
    expect(summary.context).toEqual({ sentToModel: 1, withContext: 0 });
    const text = summaryMarkdown(summary);
    expect(text).toContain(NOT_RECORDABLE(1, 1));
    expect(text).not.toContain("To record this run");
    expect(text).not.toContain("evals/results/");
    expect(evalResultProblems(MODEL, JSON.stringify(summary))).toEqual([`evals/results/${resultFileName(MODEL)} comes from a run that sent 1 of its 1 checks without a question and a side, so it isn't an evaluation of the check's prompt.`]);
  });

  test("M4e-4, K-02: a run where only some checks had context offers no result file either, and the guard refuses it", async () => {
    const summary = await sliceSummary([{ ...MODEL_A, id: MODEL }], [WITH_CONTEXT[0]!, pair("p5", "https://ledger.test/article.html")]);
    expect(summary.context).toEqual({ sentToModel: 2, withContext: 1 });
    expect(summaryMarkdown(summary)).toContain(NOT_RECORDABLE(2, 1));
    expect(summaryMarkdown(summary)).not.toContain("To record this run");
    expect(evalResultProblems(MODEL, JSON.stringify(summary))).toEqual([`evals/results/${resultFileName(MODEL)} comes from a run that sent 1 of its 2 checks without a question and a side, so it isn't an evaluation of the check's prompt.`]);
  });

  test("M4e-4, K-02: a summary that doesn't say how many checks had context is refused", async () => {
    const summary: Summary = await sliceSummary([{ ...MODEL_A, id: MODEL }]);
    delete summary.context;
    expect(evalResultProblems(MODEL, JSON.stringify(summary))).toEqual([`evals/results/${resultFileName(MODEL)} comes from a run that doesn't say how many of its checks carried a question and a side, so it isn't an evaluation of the check's prompt.`]);
    expect(summaryMarkdown(summary)).not.toContain("To record this run");
  });
});

describe("the check's fingerprint", () => {
  test("M4e-4, K-02: it is the hash of the whole request with no wording, context, or source, so it covers the prompt, the context's frame, the schema, the model, the effort, the token cap, and the routing", () => {
    const template = buildCheckRequest({ model: MODEL, wording: "", sourceText: "", finalUrl: "", effort: "low", tag: "", context: { question: "", side: "" } });
    expect(checkFingerprint(MODEL, "low")).toBe(`check-${sha256(JSON.stringify(template)).slice(0, 16)}`);
    expect(resultFileName(MODEL)).toBe(`${checkFingerprint(MODEL)}.json`);
  });

  test("M4e-4, K-02: a different model or effort gives a different fingerprint, and the same ones give the same", () => {
    expect(checkFingerprint(MODEL)).toBe(checkFingerprint(MODEL));
    expect(checkFingerprint(MODEL)).not.toBe(checkFingerprint("anthropic/claude-sonnet-5.5"));
    expect(checkFingerprint(MODEL, "low")).not.toBe(checkFingerprint(MODEL, "medium"));
    expect(checkFingerprint(CHECK.model, CHECK.effort)).toBe(CHECK.promptVersion);
  });

  test("M4e-5, K-02: the prompt with the wording's context has a new fingerprint, so a result file from the prompt before it fails the guard", async () => {
    // The fingerprints of the committed check and of MODEL before the question and the side joined the prompt (Dec 12).
    const BEFORE_CONTEXT = { committed: "check-bfebd777441932b9", [MODEL]: "check-69c030dcadc9592e" };
    expect(CHECK.promptVersion).not.toBe(BEFORE_CONTEXT.committed);
    expect(checkFingerprint(MODEL)).not.toBe(BEFORE_CONTEXT[MODEL]);
    const withoutContext = buildCheckRequest({ model: MODEL, wording: "", sourceText: "", finalUrl: "", effort: "low", tag: "" });
    expect(checkFingerprint(MODEL, "low")).not.toBe(`check-${sha256(JSON.stringify(withoutContext)).slice(0, 16)}`);

    const summary = await sliceSummary([{ ...MODEL_A, id: MODEL }]);
    const old = { ...summary, fingerprints: { [MODEL]: BEFORE_CONTEXT[MODEL] } };
    expect(evalResultProblems(MODEL, JSON.stringify(old))).toEqual([
      `evals/results/${resultFileName(MODEL)} doesn't list the fingerprint ${checkFingerprint(MODEL)} for ${MODEL}, so it comes from another prompt or model.`,
    ]);
  });
});
