// The labeled set that a recordable evaluation runs on (M4a-3, K-02).
//
// A run counts as the evaluation of the check's prompt only when every check it
// sent to a model carried both a question and a side (M4e-4). These tests check
// the two files of pairs built for such a run: evals/check/hard-pairs-context.csv,
// which is the hard set with a question and a side added, and
// evals/check/public-pairs.csv, which pairs real public sources with wordings the agent
// wrote. Every label in both files is the agent's until the builder confirms it.
// Nothing here touches a real network: the public sources are answered by a
// pretend network, and the hard set is served from its saved pages.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { contextGap, VERDICTS } from "../server/src/ai/model.ts";
import { contextCounts, parsePairs, withSavedPages, type Pair } from "../server/src/ai/slice.ts";
import { summarize, summaryMarkdown } from "../server/src/ai/summary.ts";
import { checkFingerprint } from "../server/src/runner/check-model.ts";
import { fakeNetwork, reply } from "../server/test/ai/fake-network.ts";
import { MODEL_A, answer, scriptedSend, slice } from "../server/test/ai/slice-support.ts";
import { loadCases, loadSketchCases } from "../scripts/ai-drafts-lib.ts";
import { pdfToText } from "../scripts/ai-pdf.ts";
import { loadSideCases } from "../scripts/ai-side-drafts-lib.ts";

const APP = join(import.meta.dirname, "..");
const EVAL = join(APP, "eval");
/** Reads a file of pairs by its path from app/. */
const read = (path: string) => parsePairs(readFileSync(join(APP, path), "utf8"), path);

const hard = read("eval/hard-pairs.csv");
const hardWithContext = read("evals/check/hard-pairs-context.csv");
const publicPairs = read("evals/check/public-pairs.csv");

/** A plain readable page, long enough to pass the reading rule, for the pretend network. */
const PAGE = `<html><head><title>A public page</title></head><body><article><p>${"This page stands in for a public source in a test that never reaches the network. ".repeat(12)}</p></article></body></html>`;

/** Every public source's name resolves to a public address, and every address answers with the plain page. */
function publicNetwork() {
  const names = Object.fromEntries(publicPairs.map((pair) => [new URL(pair.source).hostname, ["93.184.216.34"]]));
  return fakeNetwork(names, () => reply(200, PAGE));
}

function expectComplete(pairs: Pair[]) {
  for (const pair of pairs) {
    expect(pair.context?.question ?? "", `${pair.pairId} has a question`).not.toBe("");
    expect(pair.context?.side ?? "", `${pair.pairId} has a side`).not.toBe("");
    expect(pair.label, `${pair.pairId} has a label`).not.toBeNull();
    expect(VERDICTS as readonly string[], `${pair.pairId}'s label is a verdict`).toContain(pair.label);
    expect(pair.labelBy, `${pair.pairId} says who labeled it`).toBe("designed");
  }
}

describe("the files of pairs for a recordable evaluation", () => {
  test("M4a-3, K-02: both files parse, and every pair_id is used once across them and the hard set's own file", () => {
    expect(hardWithContext.length).toBe(15);
    expect(publicPairs.length).toBeGreaterThanOrEqual(25);
    const ids = [...hardWithContext, ...publicPairs].map((pair) => pair.pairId);
    expect(new Set(ids).size).toBe(ids.length);
    // The public ids don't clash with the hard set's, so a run can take hard-pairs.csv or its context copy beside them.
    expect(publicPairs.filter((pair) => hard.some((each) => each.pairId === pair.pairId))).toEqual([]);
  });

  test("M4a-3, K-02: every pair in both files has a question, a side, a valid label, and the agent's label_by", () => {
    expectComplete(hardWithContext);
    expectComplete(publicPairs);
  });

  test("M4a-3, K-02: the hard set with context is the hard set itself, with the same wordings, sources, labels, and kinds", () => {
    const withoutContext = hardWithContext.map((pair) => {
      const copy = { ...pair };
      delete copy.context;
      return copy;
    });
    expect(withoutContext).toEqual(hard);
  });

  test("M4a-3, K-02: the public pairs use real web addresses, name each source's kind, and spread their labels across all four verdicts", () => {
    for (const pair of publicPairs) {
      const url = new URL(pair.source);
      expect(url.protocol, pair.pairId).toBe("https:");
      expect(url.hostname.endsWith(".test"), pair.pairId).toBe(false);
      expect(pair.kind, pair.pairId).not.toBe("");
      // An empty hard_kind keeps a public pair out of the hard set's numbers.
      expect(pair.hardKind, pair.pairId).toBe("");
    }
    const counts = Object.fromEntries(VERDICTS.map((verdict) => [verdict, publicPairs.filter((pair) => pair.label === verdict).length]));
    for (const verdict of VERDICTS) expect(counts[verdict], verdict).toBeGreaterThanOrEqual(3);
    // At least four PDFs, and at least one paywall and one blocked site.
    expect(publicPairs.filter((pair) => pair.kind === "pdf").length).toBeGreaterThanOrEqual(4);
    expect(publicPairs.some((pair) => pair.kind === "paywall")).toBe(true);
    expect(publicPairs.some((pair) => pair.kind === "blocked")).toBe(true);
  });

  test("M4a-3, K-02: a run on both files sends every check with its context, so its summary offers a result file", async () => {
    const pairs = [...publicPairs, ...hardWithContext];
    const saved = withSavedPages(join(EVAL, "pages"), publicNetwork());
    const send = scriptedSend(() => answer({ verdict: "not enough to judge" }));
    const result = await slice({ pairs, net: saved, send, pdfToText: (bytes) => pdfToText(bytes), models: [MODEL_A], limitUsd: 1000 });

    const context = contextCounts(pairs, result.rows);
    // The pretend network reads every public source, and the hard set reads eleven of its fifteen.
    expect(context.sentToModel).toBe(publicPairs.length + 11);
    expect(context.withContext).toBe(context.sentToModel);
    expect(contextGap(context)).toBeNull();
    for (const request of send.calls) expect(request.messages[1]!.content).toContain("Question: ");

    const summary = { ...summarize(result.rows), context, fingerprints: { [MODEL_A.id]: checkFingerprint(MODEL_A.id) } };
    expect(summary.labels).toEqual({ builder: 0, designed: pairs.length, other: 0, none: 0 });
    expect(summaryMarkdown(summary)).toContain(`To record this run as the evaluation of ${MODEL_A.id}`);
  }, 60_000);

  test("M4a-3, K-02: a run that adds the hard set without context can't be recorded, which is why the context copy exists", async () => {
    const pairs = [...hardWithContext.slice(0, 1), ...hard.slice(1, 2)];
    const send = scriptedSend(() => answer({ verdict: "not enough to judge" }));
    const result = await slice({ pairs, net: withSavedPages(join(EVAL, "pages"), publicNetwork()), send });
    expect(contextGap(contextCounts(pairs, result.rows))).toBe("sent 1 of its 2 checks without a question and a side");
  });
});

describe("the check's own folder of pairs", () => {
  test("M4a-3, K-02: evals/check holds the check's pairs, and nothing the drafts' scripts read picks any of them up", () => {
    const folder = join(APP, "evals", "check");
    expect(readdirSync(folder).sort()).toEqual(["README.md", "hard-pairs-context.csv", "public-pairs-review.md", "public-pairs.csv"]);
    // The drafts' scripts read only .json files, so even a run pointed at this folder by mistake finds no case.
    expect(readdirSync(folder).filter((name) => name.endsWith(".json"))).toEqual([]);
    const read = [...loadCases(folder), ...loadSketchCases(folder, "argument_sketch"), ...loadSketchCases(folder, "wording_sketch"), ...loadSideCases(folder)];
    expect(read).toEqual([]);
  });
});
