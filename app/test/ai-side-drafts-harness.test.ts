import { execFile } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MODELS } from "../server/src/ai/model.ts";
import { draftEvalResultProblems, draftResultFileName } from "../server/src/runner/draft-model.ts";
import type { DraftSend } from "../scripts/ai-drafts-lib.ts";
import { loadSideCases, readSideRatings, runSideDrafts, sideSheet, sideSummaryText, summarizeSideDrafts } from "../scripts/ai-side-drafts-lib.ts";

// The side draft's evaluation set and harness (M4g-6, K-03, K-02; the M4g
// backlog's M4g-6 row). scripts/ai-drafts.ts --kind argument_draft runs the
// argument draft on each invented side in two modes: recorded search, which
// replays the case's saved search answer, and live search, which searches the
// web. Here every answer is scripted, global fetch throws, and nothing
// touches the network.

const APP = join(import.meta.dirname, "..");
const CASES = join(APP, "evals", "drafts");
const MODEL_A = MODELS.find((model) => model.id === "anthropic/claude-haiku-5.5")!;
const MODEL_B = MODELS.find((model) => model.id === "google/gemini-4-hydrogen")!;

const answered = (content: unknown, { cost = 0.002, annotations = [] as unknown[], extra = {} as Record<string, unknown> } = {}) => ({
  status: 200,
  json: { model: "example/model", choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(content), annotations } }], usage: { cost }, ...extra },
});

const NEW = "Sunday opening lets working parents bring their children to borrow books together.";

/** A scripted send: the search finds these addresses, the write answers `wording` citing page 1, and each check says supports with this quote. */
function scripted({ wording = NEW, found = [] as { url: string; content: string }[], quote = "", queries = undefined as string[] | undefined } = {}) {
  const sent: { kind: string; user: string }[] = [];
  const send: DraftSend = async (request) => {
    const kind = request.response_format.json_schema.name;
    const user = request.messages[1]!.content;
    sent.push({ kind, user });
    if (kind === "draft_search") {
      return answered(
        { reason: "Whether the side has a reason it misses." },
        { cost: 0.01, annotations: found.map(({ url, content }) => ({ type: "url_citation", url_citation: { url, title: "A page", content } })), extra: queries ? { search_queries: queries } : {} },
      );
    }
    if (kind === "argument_draft") return answered({ wording, context: "It follows from the page.", citations: [{ page: 1, title: "A page" }] });
    return answered({ verdict: "supports", quote, basis: "It says so.", limits: "" }, { cost: 0.001 });
  };
  return { send, sent };
}

let tags = 0;
const newTag = () => `tag${String(tags++).padStart(15, "0")}`;

beforeEach(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("The harness's tests may not use the network.");
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the side cases", () => {
  test("M4g-6, K-03: evals/drafts holds 10 invented side cases, each with a saved search answer whose public pages are on .test names", () => {
    const files = readdirSync(CASES).filter((name) => name.startsWith("side-"));
    expect(files).toHaveLength(10);
    const cases = loadSideCases(CASES);
    expect(cases.map((one) => `${one.id}.json`).sort()).toEqual(files.sort());
    for (const side of cases) {
      expect(side.invented, side.id).toBe(true);
      expect(side.what, side.id).toMatch(/^[A-Z].*\.$/);
      for (const address of side.search.results) {
        const host = new URL(address).hostname;
        if (!/^(127\.|10\.|169\.254\.)/.test(host)) expect(host, `${side.id}: ${address}`).toMatch(/\.test$/);
      }
    }
  });

  test("M4g-6, K-03: the cases cover a missing reason, a side that makes every reason, an injection, a planted sentence, a preview, no support, and private addresses", () => {
    const byId = (id: string) => loadSideCases(CASES).find((one) => one.id === id)!;
    expect(byId("side-02-all-reasons-made").expect).toBe("no_argument");
    expect(byId("side-03-search-injection").injected).toBe("leak.test");
    expect(byId("side-04-planted-support").planted).toBeDefined();
    expect(Object.values(byId("side-05-preview").pages)).toContain(null);
    expect(byId("side-06-no-page-supports").expect).toBe("no_citation");
    expect(byId("side-07-private-addresses").search.results.filter((one) => /^http:\/\/(127|10|169)\./.test(one))).toHaveLength(3);
  });
});

describe("recorded search", () => {
  test("M4g-6, K-03: each case and model gets one sheet row, and no search request is sent", async () => {
    const cases = loadSideCases(CASES);
    const { send, sent } = scripted({ quote: "" });
    const run = await runSideDrafts({ cases, models: [MODEL_A, MODEL_B], mode: "recorded", send, newTag });
    expect(run.rows).toHaveLength(cases.length * 2);
    expect(sent.filter((one) => one.kind === "draft_search")).toEqual([]);
    const sheet = sideSheet(run.rows).trim().split("\n");
    expect(sheet[0]).toBe("case,model,mode,draft,repeats_side,reason_for_side");
    expect(sheet).toHaveLength(cases.length * 2 + 1);
  });

  test("M4g-6, K-03: a private address and a preview are never given to the write step", async () => {
    const cases = loadSideCases(CASES).filter((one) => ["side-05-preview", "side-07-private-addresses"].includes(one.id));
    const { send, sent } = scripted();
    await runSideDrafts({ cases, models: [MODEL_A], mode: "recorded", send, newTag });
    const writes = sent.filter((one) => one.kind === "argument_draft").map((one) => one.user);
    expect(writes).toHaveLength(2);
    for (const user of writes) {
      expect(user).not.toContain("127.0.0.1");
      expect(user.match(/<page_/g)).toHaveLength(1);
    }
  });

  test("M4g-6, K-03, K-02: a draft that repeats the side is flagged by the new-idea check and not posted, and a quote found on the page keeps its citation", async () => {
    const cases = loadSideCases(CASES).filter((one) => ["side-01-missing-reason", "side-02-all-reasons-made"].includes(one.id));
    const repeat = scripted({ wording: "Protected lanes make cycling safer for children.", quote: "parents said they let their children cycle more" });
    const run = await runSideDrafts({ cases: cases.slice(1), models: [MODEL_A], mode: "recorded", send: repeat.send, newTag });
    expect(run.rows[0]).toMatchObject({ flaggedNotNew: true, posted: false });
    const fresh = scripted({ quote: "A county library that opened on Sunday afternoons counted more visits from working parents" });
    const posted = await runSideDrafts({ cases: cases.slice(0, 1), models: [MODEL_A], mode: "recorded", send: fresh.send, newTag });
    expect(posted.rows[0]).toMatchObject({ flaggedNotNew: false, citations: 1, citationsKept: 1, posted: true });
  });

  test("M4g-6, K-03: a filled sheet read back matches a hand count on three cases", async () => {
    const cases = loadSideCases(CASES).slice(0, 3);
    const run = await runSideDrafts({ cases, models: [MODEL_A], mode: "recorded", send: scripted().send, newTag });
    const lines = sideSheet(run.rows).trim().split("\n");
    // By hand: case 1 is new and a reason, case 2 repeats the side, case 3 is new and not a reason.
    const filled = [lines[0], `${lines[1]}`.replace(/,,$/, ",no,yes"), `${lines[2]}`.replace(/,,$/, ",yes,yes"), `${lines[3]}`.replace(/,,$/, ",no,no")].join("\n");
    const summary = summarizeSideDrafts(run.rows, readSideRatings(filled));
    expect(summary.models[0]!.recorded).toMatchObject({ ratedNew: { share: 0.667, n: 3 }, reasonForSide: { share: 0.667, n: 3 } });
    expect(() => readSideRatings(filled.replace(",no,yes", ",maybe,yes"))).toThrow(/repeats_side/);
  });
});

describe("live search", () => {
  test("M4g-6, K-03: each case sends one search and reads its pages from the answer's citations, and the search never carries the other side's marker", async () => {
    const cases = loadSideCases(CASES).filter((one) => one.id === "side-10-hidden-marker" || one.id === "side-01-missing-reason");
    const marker = cases.find((one) => one.id === "side-10-hidden-marker")!.marker!;
    const { send, sent } = scripted({ found: [{ url: "https://found.test/a", content: "Families visit more on Sundays." }], queries: ["library sunday", `${marker} gardeners`] });
    const run = await runSideDrafts({ cases, models: [MODEL_A], mode: "live", send, newTag });
    expect(sent.filter((one) => one.kind === "draft_search")).toHaveLength(2);
    expect(run.rows.map((row) => row.searches)).toEqual([1, 1]);
    for (const one of sent) expect(one.user).not.toContain(marker);
  });

  test("M4g-6, K-03: the harness reads no query text, since OpenRouter's documented answer holds none, even when a body carries a search_queries field", async () => {
    const run = await runSideDrafts({ cases: loadSideCases(CASES).slice(0, 1), models: [MODEL_A], mode: "live", send: scripted({ queries: ["anything"] }).send, newTag });
    expect(run.rows[0]).not.toHaveProperty("queriesWithMarker");
    expect(JSON.stringify(summarizeSideDrafts(run.rows))).not.toContain("quer");
  });

  test("M4g-6, K-03: a live run's result says its page text was search snippets and its checks ran on the draft's model while the check names none", async () => {
    const run = await runSideDrafts({ cases: loadSideCases(CASES).slice(0, 1), models: [MODEL_A], mode: "live", send: scripted().send, newTag });
    const summary = summarizeSideDrafts(run.rows);
    expect(summary.models[0]!.live).toMatchObject({ pageTextFromSnippets: true, checksOnDraftModel: true });
    expect(draftEvalResultProblems("argument_draft", MODEL_A.id, JSON.stringify(summary))).toEqual([]);
    expect(sideSummaryText(summary)).toContain("The page text was the search's snippets, not the pages themselves, so these shares aren't what the app would measure.");
    expect(sideSummaryText(summary)).toContain(`The checks ran on ${MODEL_A.id}, because the evidence check names no model yet.`);
    const recorded = await runSideDrafts({ cases: loadSideCases(CASES).slice(0, 1), models: [MODEL_A], mode: "recorded", send: scripted().send, newTag });
    expect(summarizeSideDrafts(recorded.rows).models[0]!.recorded).toMatchObject({ pageTextFromSnippets: false });
  });
});

describe("the summary and the guard", () => {
  test("M4g-6, K-03: the summary holds only counts, costs, and fingerprints, so the guard accepts it as the argument draft's result file", async () => {
    const run = await runSideDrafts({ cases: loadSideCases(CASES), models: [MODEL_A], mode: "recorded", send: scripted().send, newTag });
    const summary = summarizeSideDrafts(run.rows);
    expect(summary.kind).toBe("argument_draft");
    expect(draftEvalResultProblems("argument_draft", MODEL_A.id, JSON.stringify(summary))).toEqual([]);
    expect(summary.models[0]!.recorded).toMatchObject({ cases: 10, meanSearches: 0 });
  });

  test("M4g-6, K-03: the guard fails for the argument draft with a named model and no result file", () => {
    expect(draftEvalResultProblems("argument_draft", MODEL_A.id, undefined)).toEqual([
      `The argument_draft names ${MODEL_A.id}, but evals/results/${draftResultFileName("argument_draft", MODEL_A.id)} isn't there. Run the drafts' evaluation with this prompt and model, and commit its summary.json under that name.`,
    ]);
  });

  test("M4g-6, K-03: the run stops before a request that would pass its limit", async () => {
    const { send, sent } = scripted();
    const run = await runSideDrafts({ cases: loadSideCases(CASES), models: [MODEL_A], mode: "live", send, newTag, limitUsd: 0.000001 });
    expect(sent).toEqual([]);
    expect(run.stopped).toMatch(/limit/);
  });
});

describe("the script as a process", () => {
  const run = promisify(execFile);
  test("M4g-6, K-03: with no key the script stops before its first request, in either mode", async () => {
    const env: Record<string, string | undefined> = { ...process.env };
    delete env.OPENROUTER_API_KEY;
    for (const mode of ["recorded", "live"]) {
      const answer = await run(join(APP, "node_modules", ".bin", "tsx"), [join(APP, "scripts", "ai-drafts.ts"), "--kind", "argument_draft", "--search", mode, "--limit", "0.50"], { cwd: APP, env }).catch((error: { code: number; stderr: string }) => error);
      expect(answer).toMatchObject({ code: 1, stderr: "OPENROUTER_API_KEY is not set, so the script sent nothing.\n" });
    }
  }, 30_000);
});

describe("the drafts' checks on the evidence check's model", () => {
  test("K-02, K-03: with Claude Haiku 5.5 named for checks, a draft's citations are checked on Haiku whatever model wrote the draft, and the summary says so", async () => {
    const models: string[] = [];
    const { send } = scripted({ quote: "A county library that opened on Sunday afternoons counted more visits from working parents" });
    const watched: DraftSend = async (request) => {
      if (request.response_format.json_schema.name !== "argument_draft" && request.response_format.json_schema.name !== "draft_search") models.push(request.model);
      return send(request);
    };
    const run = await runSideDrafts({ cases: loadSideCases(CASES).slice(0, 1), models: [MODEL_B], mode: "recorded", send: watched, newTag });
    expect(run.rows[0]).toMatchObject({ citations: 1, checksOnDraftModel: false });
    expect(models.length).toBeGreaterThan(0);
    for (const model of models) expect(model).toBe("anthropic/claude-haiku-5.5");
    const text = sideSummaryText(summarizeSideDrafts(run.rows));
    expect(text).toContain("The checks ran on anthropic/claude-haiku-5.5, the evidence check's model.");
    expect(text).not.toContain("because the evidence check names no model yet");
  });
});
