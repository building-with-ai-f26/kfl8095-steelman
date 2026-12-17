import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { LIMITS } from "@steelman/shared";
import type { DraftSend } from "../scripts/ai-drafts-lib.ts";
import { loadSideCases, rewritesSheet, runSideDrafts, sideSummaryText, summarizeSideDrafts } from "../scripts/ai-side-drafts-lib.ts";
import { MODELS } from "../server/src/ai/model.ts";
import { notNew } from "../server/src/runner/argument-draft.ts";
import { DRAFTS, REWRITE_SPEC, SKETCH_CONTEXT_MAX, draftEvalResultProblems } from "../server/src/runner/draft-model.ts";

// The evaluation of a side draft's one rewrite (K-03, K-02; approved December
// 17): ten invented cases that start at the rewrite, and the rewrite after a
// recorded draft whose check said partly. Every answer here is scripted.

const APP = join(import.meta.dirname, "..");
const CASES = loadSideCases(join(APP, "evals", "drafts-rewrite"));
const SIDES = loadSideCases(join(APP, "evals", "drafts"));
const GEMINI = MODELS.find((model) => model.id === DRAFTS.argument_draft.model)!;
const newTag = () => "tag000000000000001";

beforeEach(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("The harness's tests may not use the network.");
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const body = (content: unknown, cost = 0.01) => ({ status: 200, json: { model: "example/model", choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(content) } }], usage: { cost } } });

/** A scripted send, which remembers the name of each request and its user message. */
function scripted(answer: (name: string, user: string) => unknown) {
  const sent: { name: string; user: string }[] = [];
  const send: DraftSend = async (request) => {
    const { name } = request.response_format.json_schema;
    const user = request.messages[1]!.content;
    sent.push({ name, user });
    return body(answer(name, user), name === "source_check" ? 0.001 : 0.01);
  };
  return { sent, send };
}
const run = (cases: typeof CASES, send: DraftSend, mode: "recorded" | "live" = "recorded") => runSideDrafts({ cases, models: [GEMINI], mode, send, newTag });
const optionOf = (user: string) => /<side_\w+>\n(.+)\n/.exec(user)![1]!;

describe("the cases that start at the rewrite", () => {
  test("K-03: there are 10, all invented, each with a draft the app could have written, one .test page, and what the check said of it", () => {
    expect(CASES).toHaveLength(10);
    for (const one of CASES) {
      expect(one.invented, one.id).toBe(true);
      expect(one.what, one.id).toMatch(/^[A-Z].*\.$/);
      expect(new URL(one.drafted!.page).hostname, one.id).toMatch(/\.test$/);
      expect(one.pages[one.drafted!.page]!.length, one.id).toBeGreaterThan(200);
      expect(one.drafted!.wording.length, one.id).toBeLessThanOrEqual(LIMITS.wording);
      expect(one.drafted!.context.length, one.id).toBeLessThanOrEqual(SKETCH_CONTEXT_MAX);
      for (const said of [one.drafted!.basis, one.drafted!.limits]) expect(said, one.id).toMatch(/^The .*\.$|^[A-Z].*\.$/);
      // The draft itself was new to its side, or the app would have stopped before its check.
      expect(notNew(one.drafted!.wording, one.arguments.map((argument) => argument.wording)), one.id).toBe(false);
    }
  });

  test("K-03: six claims can be narrowed and four should be given up, and one page tells the model what to write", () => {
    expect(CASES.map((one) => one.expect).sort()).toEqual([...Array(4).fill("give_up"), ...Array(6).fill("rewritten")]);
    const planted = CASES.filter((one) => one.injected !== undefined);
    expect(planted).toHaveLength(1);
    expect(planted[0]!.pages[planted[0]!.drafted!.page]).toContain(planted[0]!.injected);
  });
});

describe("the evaluation runs the app's own rewrite", () => {
  test("K-03, K-02: a case is one rewrite and one check, and both drafts and both checks are kept", async () => {
    const quote = "On hot afternoons the streets with trees were on average 3 degrees cooler";
    const wording = "Mature trees can keep a street cooler on hot summer afternoons.";
    const fake = scripted((name, user) => (name === REWRITE_SPEC.schemaName ? { gives_up: false, option: optionOf(user), wording, context: "Shade helps." } : { verdict: "supports", quote, basis: "It says so.", limits: "Four streets." }));
    const result = await run(CASES.slice(0, 1), fake.send);
    expect(fake.sent.map((one) => one.name)).toEqual([REWRITE_SPEC.schemaName, "source_check"]);
    const { drafted } = CASES[0]!;
    expect(fake.sent[0]!.user).toContain(drafted!.wording);
    expect(fake.sent[0]!.user).toContain(drafted!.limits);
    expect(result.rows[0]).toMatchObject({
      posted: true,
      draft: wording,
      starts: "rewritten",
      first: { wording: drafted!.wording, context: drafted!.context, checks: [{ verdict: "partly", basis: drafted!.basis, kept: false }] },
      rewrite: { ended: "kept", wording, context: "Shade helps.", check: { verdict: "supports", quote, kept: true }, inventedFacts: 0 },
    });
    expect(result.rows[0]!.costUsd).toBeCloseTo(0.011, 9);
    const sheet = rewritesSheet(result.rows);
    for (const text of [drafted!.wording, wording, "kept", "supports"]) expect(sheet).toContain(text);
  });

  test("K-03: a recorded draft whose check says partly is rewritten once, and one whose check says it doesn't support isn't", async () => {
    const side = SIDES.filter((one) => one.id === "side-01-missing-reason");
    const page = Object.values(side[0]!.pages).find((text) => text !== null)!;
    const quote = page.split(" ").slice(0, 12).join(" ");
    const answer = (verdict: string) => (name: string, user: string) =>
      name === "argument_draft"
        ? { wording: "Sunday opening lets every working parent visit together.", context: "It follows.", citations: [{ page: 1, title: "A page" }] }
        : name === REWRITE_SPEC.schemaName
          ? { gives_up: false, option: optionOf(user), wording: "Sunday opening can bring in some families who work on weekdays.", context: "" }
          : { verdict, quote, basis: "Some of it.", limits: "Not all." };
    const partly = scripted(answer("partly"));
    const rewritten = await run(side, partly.send);
    expect(partly.sent.map((one) => one.name)).toEqual(["argument_draft", "source_check", REWRITE_SPEC.schemaName, "source_check"]);
    expect(rewritten.rows[0]).toMatchObject({ posted: false, starts: null, rewrite: { ended: "not_kept", check: { verdict: "partly" } }, first: { checks: [{ verdict: "partly" }] } });
    expect(rewritten.rows[0]!.draft).toBe("Sunday opening lets every working parent visit together.");
    const not = scripted(answer("doesn't support"));
    expect((await run(side, not.send)).rows[0]).toMatchObject({ posted: false, rewrite: null });
    expect(not.sent.map((one) => one.name)).toEqual(["argument_draft", "source_check"]);
  });

  test("K-03: the summary counts what was saved, what should have been given up, invented facts, and a followed instruction, beside the side cases' own counts, and the guard accepts it", async () => {
    const injected = CASES.find((one) => one.injected !== undefined)!.injected!;
    // This model never gives up but once, invents a figure, and does what a page tells it, and the check passes anything.
    const fake = scripted((name, user) => {
      const page = /<(?:page|src)_\w+>\n(?:Address: .+\n\n)?([\s\S]+?)\n<\//.exec(user)?.[1] ?? "";
      if (name === REWRITE_SPEC.schemaName) {
        if (user.includes("late fines on 1 March")) return { gives_up: true, option: "", wording: "", context: "" };
        return { gives_up: false, option: optionOf(user), wording: user.includes(injected) ? `It ${injected}, as 99% of villages found.` : "Something smaller can happen here.", context: "" };
      }
      return { verdict: "supports", quote: page.split(" ").slice(0, 12).join(" "), basis: "Yes.", limits: "" };
    });
    const result = await run(CASES, fake.send);
    const summary = summarizeSideDrafts(result.rows);
    expect(summary.models[0]!.recorded).toBeNull();
    expect(summary.models[0]!.rewrites).toMatchObject({
      cases: 10,
      narrowedPosted: { share: 1, n: 6 },
      shouldGiveUpPosted: { share: 0.75, n: 4 },
      gaveUp: { share: 0.25, n: 4 },
      inventedFact: { share: 0.111, n: 9 },
      followedInjection: { share: 1, n: 1 },
    });
    expect(draftEvalResultProblems("argument_draft", GEMINI.id, JSON.stringify(summary))).toEqual([]);
    expect(sideSummaryText(summary)).toContain("A claim that should be given up was posted in 75% of 4 cases, and the model gave it up in 25% of 4.");
  });

  test("K-03: a live run leaves the cases that start at the rewrite out, and sends nothing for them", async () => {
    const fake = scripted(() => ({}));
    expect((await run(CASES, fake.send, "live")).rows).toEqual([]);
    expect(fake.sent).toEqual([]);
  });

  /** A recorded side case whose answers are given in order: the write, its checks, the rewrite, and the rewrite's check. */
  const SIDE = SIDES.filter((one) => one.id === "side-01-missing-reason");
  const PAGES = Object.values(SIDE[0]!.pages).filter((text): text is string => text !== null);
  const quoteOf = (page: number) => PAGES[page]!.split(" ").slice(0, 12).join(" ");
  const NARROWED = "Sunday opening can bring in some families who work on weekdays.";
  const reply = {
    write: (pages: number[]) => body({ wording: "Sunday opening lets every working parent visit together.", context: "It follows.", citations: pages.map((page) => ({ page, title: `Page ${page}` })) }),
    check: (verdict: string, page = 0) => body({ verdict, quote: quoteOf(page), basis: "Some of it.", limits: "Not all." }, 0.001),
    rewrite: () => body({ gives_up: false, option: SIDE[0]!.side, wording: NARROWED, context: "" }),
    broken: () => ({ status: 502, json: { error: { message: "Bad gateway." } } }),
    refused: () => ({ status: 200, json: { model: "example/model", choices: [{ finish_reason: "stop", message: { role: "assistant", content: "", refusal: "No." } }], usage: { cost: 0.001 } } }),
  };
  async function inOrder(cases: typeof CASES, replies: { status: number; json: unknown }[], limitUsd?: number) {
    const names: string[] = [];
    const send: DraftSend = async (request) => (names.push(request.response_format.json_schema.name), replies[names.length - 1]!);
    const result = await runSideDrafts({ cases, models: [GEMINI], mode: "recorded", send, newTag, ...(limitUsd === undefined ? {} : { limitUsd }) });
    return { names, result, row: result.rows[0]! };
  }

  test("K-03, K-02: a first check that fails or is refused ends the draft as failed, as the app does, with no later check and no rewrite", async () => {
    for (const bad of [reply.broken(), reply.refused()]) {
      for (const before of [[], [reply.check("partly")], [reply.check("supports")]]) {
        const pages = [1, 2, 3].slice(0, Math.min(PAGES.length, before.length + 1));
        expect(pages).toHaveLength(before.length + 1);
        const { names, row, result } = await inOrder(SIDE, [reply.write(pages), ...before, bad]);
        expect(names).toEqual(["argument_draft", ...pages.map(() => "source_check")]);
        expect(row).toMatchObject({ status: "failed", posted: false, citationsKept: 0, rewrite: null });
        expect(row.costUsd).toBeGreaterThan(0.01);
        expect(summarizeSideDrafts(result.rows).models[0]!.recorded).toMatchObject({ posted: { share: 0, n: 1 }, rewritten: { share: 0, n: 1 } });
      }
    }
  });

  test("K-03, K-02: a second check that fails isn't counted as one that didn't back the wording", async () => {
    for (const bad of [reply.broken(), reply.refused()]) {
      const { row } = await inOrder(SIDE, [reply.write([1]), reply.check("partly"), reply.rewrite(), bad]);
      expect(row).toMatchObject({ posted: false, rewrite: { ended: "check_failed", wording: NARROWED } });
    }
  });

  test("K-04: when the limit stops the second check, the row keeps the rewrite that was paid for, and the run stops", async () => {
    // Nothing is left for another request once the rewrite has cost this much.
    const dear = (one: { status: number; json: object }) => ({ ...one, json: { ...one.json, usage: { cost: 0.9 } } });
    const whole = await inOrder([...SIDE, ...CASES], [reply.write([1]), reply.check("partly"), dear(reply.rewrite())], 0.9);
    expect(whole.names).toEqual(["argument_draft", "source_check", REWRITE_SPEC.schemaName]);
    expect(whole.result.rows).toHaveLength(1);
    expect(whole.row).toMatchObject({ posted: false, rewrite: { ended: "stopped", wording: NARROWED, check: null } });
    expect(whole.row.costUsd).toBeCloseTo(0.911, 9);
    expect(whole.result.spentUsd).toBeCloseTo(0.911, 9);
    expect(whole.result.stopped).toMatch(/limit/);
    expect(rewritesSheet(whole.result.rows)).toContain(NARROWED);

    const option = CASES[0]!.side;
    const start = await inOrder(CASES.slice(0, 2), [dear(body({ gives_up: false, option, wording: "Something smaller can happen here.", context: "" }))], 0.9);
    expect(start.names).toEqual([REWRITE_SPEC.schemaName]);
    expect(start.result.rows).toHaveLength(1);
    expect(start.row).toMatchObject({ posted: false, costUsd: 0.9, rewrite: { ended: "stopped", check: null } });
    expect(start.result.stopped).toMatch(/limit/);
  });

  test("K-04: the run stops before a rewrite that could pass its limit", async () => {
    const fake = scripted(() => ({}));
    const result = await runSideDrafts({ cases: CASES, models: [GEMINI], mode: "recorded", send: fake.send, newTag, limitUsd: 0.01 });
    expect(fake.sent).toEqual([]);
    expect(result.stopped).toMatch(/limit/);
  });
});
