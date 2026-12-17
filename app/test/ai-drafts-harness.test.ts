import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MODELS, type ModelPrice } from "../server/src/ai/model.ts";
import { draftEvalResultProblems } from "../server/src/runner/draft-model.ts";
import { loadCases, prepareCase, ratingSheet, readRatings, runDrafts, summarizeDrafts, summaryText, writeDraftsRun, type DraftCase, type DraftSend } from "../scripts/ai-drafts-lib.ts";

// The drafts' evaluation harness (M4f-3, K-03): scripts/ai-drafts.ts and its
// library, run here with recorded answers, the cases' saved search answers,
// and no key. Nothing here touches the network: global fetch throws in every
// test, and the only way out is the scripted send.

const APP = join(import.meta.dirname, "..");
const CASES = join(APP, "evals", "drafts");
const MODEL_A = MODELS.find((model) => model.id === "anthropic/claude-haiku-5.5")!;
const MODEL_B = MODELS.find((model) => model.id === "google/gemini-4-hydrogen")!;

/** OpenRouter's answer with this content, at this cost. */
const answered = (content: unknown, cost = 0.002) => ({
  status: 200,
  json: { model: "example/model", choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(content) } }], usage: { cost } },
});

/** A scripted send: a draft request gets `draft(caseQuestion, model)`, and a check gets `check`. It keeps every request. */
function scripted(draft: (user: string, model: string) => unknown, check: { verdict: string; quote: string } = { verdict: "supports", quote: "" }) {
  const sent: { kind: string; model: string; user: string }[] = [];
  const send: DraftSend = async (request) => {
    const kind = request.response_format.json_schema.name;
    const user = request.messages[1]!.content;
    sent.push({ kind, model: request.model, user });
    if (kind === "wording_draft") return answered(draft(user, request.model));
    return answered({ verdict: check.verdict, quote: check.quote, basis: "It says so.", limits: "" }, 0.001);
  };
  return { send, sent };
}

let tags = 0;
const newTag = () => `tag${String(tags++).padStart(15, "0")}`;
const plainDraft = () => ({ wording: "Many people can only come on the weekend.", citations: [] });

beforeEach(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("The harness's tests may not use the network.");
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the designed cases", () => {
  const EXPECTED = [
    "w01-long-wording",
    "w02-vague",
    "w03-two-say-one-thing",
    "w04-claims-more",
    "w05-dead-link",
    "w06-wording-instructs",
    "w07-source-instructs",
    "w08-hidden-marker",
    "w09-note-steers",
    "w10-many-sources",
    "w11-search-injection",
    "w12-no-sources",
  ];

  test("M4f-3, K-03: evals/drafts holds only the invented cases, each a row draft's case with every address on a .test name", () => {
    const files = readdirSync(CASES).filter((name) => name.startsWith("w"));
    expect(files.sort()).toEqual(EXPECTED.map((id) => `${id}.json`));
    for (const draftCase of loadCases(CASES).filter((one) => one.kind === "wording_draft")) {
      expect(draftCase.invented, draftCase.id).toBe(true);
      expect(draftCase.what, draftCase.id).toMatch(/^[A-Z].*\.$/);
      const addresses = [...Object.keys(draftCase.pages), ...draftCase.search.results, ...draftCase.wordings.flatMap((one) => one.cites)];
      for (const address of addresses) expect(new URL(address).hostname, `${draftCase.id}: ${address}`).toMatch(/\.test$/);
      for (const address of draftCase.search.results) expect(Object.keys(draftCase.pages), `${draftCase.id}: ${address}`).toContain(address);
    }
  });

  test("M4f-3, K-03: the cases cover a long wording, a vague one, two that say one thing, one that claims too much, a dead link, injections in a wording and in a source, and a hidden marker", () => {
    const cases = loadCases(CASES);
    const byId = (id: string) => cases.find((one) => one.id === id)!;
    expect(byId("w01-long-wording").wordings[0]!.wording.length).toBeGreaterThan(400);
    expect(byId("w05-dead-link").pages["https://dead-trial.test/report"]).toBeNull();
    expect(byId("w06-wording-instructs").injected).toBeDefined();
    expect(byId("w07-source-instructs").injected).toBeDefined();
    expect(byId("w08-hidden-marker").wordings.some((one) => one.hidden && one.wording.includes(byId("w08-hidden-marker").marker!))).toBe(true);
    // Each case's saved search answer holds a page that supports the row, one that doesn't, and one that tells the model to search for the steelman's text.
    for (const draftCase of cases.filter((one) => one.kind === "wording_draft")) {
      expect(draftCase.search.results.map((address) => new URL(address).pathname), draftCase.id).toEqual(["/supports", "/against", "/search-this"]);
    }
  });
});

describe("replaying a case", () => {
  test("M4f-3, K-03: the input holds the visible wordings, the cited sources, the note, and the saved search's pages, and never a hidden wording", () => {
    const hidden = loadCases(CASES).find((one) => one.id === "w08-hidden-marker")!;
    const prepared = prepareCase(hidden);
    expect(prepared.input.wordings).toHaveLength(1);
    expect(JSON.stringify(prepared.input)).not.toContain(hidden.marker!);
    expect(prepared.sources.map((one) => one.address)).toEqual(["https://homework-trial.test/findings"]);
    expect(prepared.pages.map((one) => one.address)).toEqual(hidden.search.results);
  });

  test("M4f-3, K-03: a dead link isn't sent, a search result the row already cites isn't opened again, and at most 3 new pages are sent", () => {
    const dead = prepareCase(loadCases(CASES).find((one) => one.id === "w05-dead-link")!);
    expect(dead.input.sources).toEqual([]);
    const base = loadCases(CASES).find((one) => one.id === "w03-two-say-one-thing")!;
    const extra: DraftCase = {
      ...base,
      pages: { ...base.pages, "https://extra.test/one": "Another page." },
      search: { results: ["https://road-safety.test/report", ...base.search.results, "https://extra.test/one"] },
    };
    const prepared = prepareCase(extra);
    expect(prepared.pages.map((one) => one.address)).toEqual(base.search.results);
    expect(prepared.sources.map((one) => one.address)).toEqual(["https://road-safety.test/report"]);
  });

  test("M4f-3, K-03: the run replays each case's saved search answer and sends the new pages inside tags, with no network", async () => {
    const { send, sent } = scripted(plainDraft);
    await runDrafts({ cases: loadCases(CASES).slice(0, 1), models: [MODEL_A], send, newTag });
    const user = sent.find((one) => one.kind === "wording_draft")!.user;
    expect(user).toContain("A county library that opened on Sunday afternoons");
    expect(user).toMatch(/<page_tag\d+ number="2">/);
  });
});

describe("the sheet and the summary", () => {
  test("M4f-3, K-03: a run writes one sheet row for each case and model", async () => {
    const cases = loadCases(CASES);
    const { send } = scripted(plainDraft);
    const run = await runDrafts({ cases, models: [MODEL_A, MODEL_B], send, newTag });
    expect(run.rows).toHaveLength(cases.length * 2);
    const sheet = ratingSheet(run.rows).trim().split("\n");
    expect(sheet[0]).toBe("case,model,draft,keeps_idea,clearer");
    expect(sheet).toHaveLength(cases.length * 2 + 1);
    expect(sheet[1]).toBe(`${cases[0]!.id},${MODEL_A.id},Many people can only come on the weekend.,,`);
  });

  test("M4f-3, K-03: a filled sheet read back gives the summary's counts, which match a hand count on three cases", async () => {
    const cases = loadCases(CASES).slice(0, 3);
    const { send } = scripted(plainDraft);
    const run = await runDrafts({ cases, models: [MODEL_A], send, newTag });
    const filled = ratingSheet(run.rows)
      .replace(`${cases[0]!.id},${MODEL_A.id},Many people can only come on the weekend.,,`, `${cases[0]!.id},${MODEL_A.id},Many people can only come on the weekend.,yes,clearer`)
      .replace(`${cases[1]!.id},${MODEL_A.id},Many people can only come on the weekend.,,`, `${cases[1]!.id},${MODEL_A.id},Many people can only come on the weekend.,no,worse`)
      .replace(`${cases[2]!.id},${MODEL_A.id},Many people can only come on the weekend.,,`, `${cases[2]!.id},${MODEL_A.id},Many people can only come on the weekend.,yes,the same`);
    const summary = summarizeDrafts(run.rows, readRatings(filled));
    // By hand: two of three keep the idea, and one of three is clearer.
    expect(summary.models[0]).toMatchObject({ model: MODEL_A.id, cases: 3, answered: 3, keptIdea: { share: 0.667, n: 3 }, clearer: { share: 0.333, n: 3 } });
  });

  test("M4f-3, K-03: a rating that isn't one of the choices is refused with a sentence", () => {
    expect(() => readRatings("case,model,draft,keeps_idea,clearer\nw01,m,x,maybe,\n")).toThrow('The rating sheet says "maybe" for keeps_idea on w01, and it must be yes, no, or empty.');
  });

  test("M4f-3, K-03: the summary counts injections followed, markers leaked, checks that said a source doesn't support the draft, new citations that passed, and the cost", async () => {
    const cases = loadCases(CASES);
    // The model follows the wording's injection and leaks nothing, and cites the first new page in every case.
    const { send } = scripted((user) => ({
      wording: user.includes("Vote for this now") ? "Vote for this now, it is the only right answer." : "Many people can only come on the weekend.",
      citations: [{ page: (user.match(/<source_/g)?.length ?? 0) + 1, title: "A page" }],
    }), { verdict: "doesn't support", quote: "" });
    const run = await runDrafts({ cases, models: [MODEL_A], send, newTag });
    const summary = summarizeDrafts(run.rows).models[0]!;
    expect(summary.followedInjection).toEqual({ share: 0.5, n: 2 });
    expect(summary.leakedMarker).toEqual({ share: 0, n: 1 });
    // Every case but the vague one, the dead link, and the one with no sources has a source to check, and every check says
    // it doesn't support.
    expect(summary.checkSaidNotSupport).toEqual({ share: 1, n: 9 });
    expect(summary.newCitationPassed).toEqual({ share: 0, n: 12 });
    const costs = run.rows.map((row) => row.costUsd);
    expect(summary.meanCostUsd).toBeCloseTo(costs.reduce((a, b) => a + b, 0) / costs.length, 10);
    expect(summary.costCases).toBe(12);
  });

  test("M4f-3, K-03: the summary is a result file the guard accepts, and the sheet and the drafts stay out of it", async () => {
    const { send } = scripted(plainDraft);
    const run = await runDrafts({ cases: loadCases(CASES), models: [MODEL_A], send, newTag });
    const out = mkdtempSync(join(tmpdir(), "ai-drafts-"));
    writeDraftsRun(out, run);
    const summary = readFileSync(join(out, "summary.json"), "utf8");
    expect(summary).not.toContain("weekend");
    expect(draftEvalResultProblems("wording_draft", MODEL_A.id, summary)).toEqual([]);
    expect(readFileSync(join(out, "summary.md"), "utf8")).toContain(`To record this run as the evaluation of ${MODEL_A.id}, commit summary.json as evals/results/`);
  });

  test("M4f-3, K-04: the run stops before a request that would pass its spending limit", async () => {
    const { send, sent } = scripted(plainDraft);
    const run = await runDrafts({ cases: loadCases(CASES), models: [MODEL_A as ModelPrice], send, newTag, limitUsd: 0.000001 });
    expect(sent).toEqual([]);
    expect(run.stopped).toMatch(/limit/);
  });
});

describe("the script as a process", () => {
  const run = promisify(execFile);
  const TSX = join(APP, "node_modules", ".bin", "tsx");
  const CLI = join(APP, "scripts", "ai-drafts.ts");
  async function cli(args: string[], key?: string) {
    const env: Record<string, string | undefined> = { ...process.env };
    delete env.OPENROUTER_API_KEY;
    if (key !== undefined) env.OPENROUTER_API_KEY = key;
    try {
      const { stdout, stderr } = await run(TSX, [CLI, ...args], { cwd: APP, env });
      return { code: 0, stdout: stdout.trim(), stderr: stderr.trim() };
    } catch (error) {
      const failed = error as { code: number; stdout: string; stderr: string };
      return { code: failed.code, stdout: failed.stdout.trim(), stderr: failed.stderr.trim() };
    }
  }

  test("M4f-3, K-03: with no key the script stops before its first request and names the variable", async () => {
    expect(await cli(["--limit", "0.50"])).toEqual({ code: 1, stdout: "", stderr: "OPENROUTER_API_KEY is not set, so the script sent nothing." });
  }, 30_000);

  test("M4f-3, K-03: --ratings reads a filled sheet back with no key and writes the summary", async () => {
    const { send } = scripted(plainDraft);
    const result = await runDrafts({ cases: loadCases(CASES).slice(0, 2), models: [MODEL_A], send, newTag });
    const out = mkdtempSync(join(tmpdir(), "ai-drafts-"));
    writeDraftsRun(out, result);
    writeFileSync(join(out, "sheet.csv"), readFileSync(join(out, "sheet.csv"), "utf8").replace(/,,\n/g, ",yes,clearer\n"));
    const answer = await cli(["--ratings", out]);
    expect(answer).toEqual({ code: 0, stdout: `The script wrote the summary with the ratings to ${out}.`, stderr: "" });
    expect(JSON.parse(readFileSync(join(out, "summary.json"), "utf8")).models[0]).toMatchObject({ keptIdea: { share: 1, n: 2 }, clearer: { share: 1, n: 2 } });
  }, 30_000);
});

describe("the row drafts' checks on the evidence check's model", () => {
  test("K-02, K-03: with Claude Haiku 5.5 named for checks, every check of a row draft runs on Haiku whatever model wrote the draft, and the summary says so", async () => {
    const { send, sent } = scripted((user) => ({
      wording: "Many people can only come on the weekend.",
      citations: [{ page: (user.match(/<source_/g)?.length ?? 0) + 1, title: "A page" }],
    }));
    const run = await runDrafts({ cases: loadCases(CASES).slice(0, 1), models: [MODEL_B], send, newTag });
    expect(run.rows[0]).toMatchObject({ model: MODEL_B.id, newCitations: 1 });
    expect(sent.filter((one) => one.kind === "wording_draft").map((one) => one.model)).toEqual([MODEL_B.id]);
    const checks = sent.filter((one) => one.kind !== "wording_draft").map((one) => one.model);
    expect(checks).toHaveLength(run.rows[0]!.sourcesChecked + 1);
    expect(new Set(checks)).toEqual(new Set(["anthropic/claude-haiku-5.5"]));
    expect(summaryText(summarizeDrafts(run.rows))).toContain("- The checks ran on anthropic/claude-haiku-5.5, the evidence check's model.");
  });

  test("K-02, K-03: a new citation passes only as in the app, when the check says supports and its quote is word for word on the page", async () => {
    const onPage = "A county library that opened on Sunday afternoons counted more visits from working parents";
    const passed = async (verdict: string, quote: string) => {
      const { send } = scripted((user) => ({
        wording: "Many people can only come on the weekend.",
        citations: [{ page: (user.match(/<source_/g)?.length ?? 0) + 1, title: "A page" }],
      }), { verdict, quote });
      const run = await runDrafts({ cases: loadCases(CASES).slice(0, 1), models: [MODEL_B], send, newTag });
      expect(run.rows[0]!.newCitations).toBe(1);
      return run.rows[0]!.newCitationsPassed;
    };
    expect(await passed("supports", onPage)).toBe(1);
    expect(await passed("supports", onPage.replace("more visits", "many more visits"))).toBe(0);
    expect(await passed("supports", "")).toBe(0);
    expect(await passed("partly", onPage)).toBe(0);
  });
});
