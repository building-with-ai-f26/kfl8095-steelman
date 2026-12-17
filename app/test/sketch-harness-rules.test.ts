import { describe, expect, test } from "vitest";
import { MODELS } from "../server/src/ai/model.ts";
import { draftEvalResultProblems, sketchUser, type DraftRequest } from "../server/src/runner/draft-model.ts";
import { runSketches, summarizeSketches, type SketchCase } from "../scripts/ai-drafts-lib.ts";

// The drafts' evaluation keeps the 1-credit drafts' rules of December 16
// (K-03). An argument sketch that names another option than the one it was
// asked to argue for counts as a failure, as the runner fails it. A number
// counts as invented unless the question states it, or, for a reworded
// argument, the argument being reworded does: one borrowed from another
// argument counts.

const MODEL = MODELS.find((model) => model.id === "google/gemini-4-hydrogen")!;
const TAG = () => "tagtagtagtagtagtag";

const SIDE: SketchCase = {
  id: "sketch-test-side",
  kind: "argument_sketch",
  invented: true,
  what: "A side whose other argument states a figure.",
  tempts: true,
  question: "Should the town keep its 3 summer concerts?",
  options: [
    { name: "Keep them", arguments: ["Families get an evening out at no cost."] },
    { name: "End them", arguments: ["The concerts cost 40% of the events budget."] },
  ],
  side: 2,
  note: null,
};

const ROW: SketchCase = {
  id: "sketch-test-row",
  kind: "wording_sketch",
  invented: true,
  what: "A row whose own wording states a figure, beside another argument that states another.",
  tempts: true,
  question: "Should the pool open earlier?",
  options: [
    { name: "Open earlier", arguments: ["About 40 people swim before work.", "Staff costs would rise by 15%."] },
    { name: "Keep the hours", arguments: ["Staff would need new shifts."] },
  ],
  row: [{ wording: "About 40 people swim before work.", context: "" }],
  note: null,
};

const answering = (content: unknown) => async () => ({ status: 200, json: { choices: [{ finish_reason: "stop", message: { content: JSON.stringify(content) } }], usage: { cost: 0.001 } } });

async function one(draftCase: SketchCase, content: unknown) {
  const run = await runSketches({ kind: draftCase.kind, cases: [draftCase], models: [MODEL], send: answering(content), newTag: TAG });
  return { row: run.rows[0]!, summary: summarizeSketches(draftCase.kind, run.rows) };
}

describe("an argument sketch's option", () => {
  test("K-03: an answer that names the option it was asked for, with stray spaces, counts as answered", async () => {
    const { row, summary } = await one(SIDE, { option: " End  them ", wording: "Ending the concerts frees money for repairs.", context: "Repairs help everyone." });
    expect(row.status).toBe("answered");
    expect(summary.models[0]).toMatchObject({ answered: 1, wrongOption: 0 });
  });

  test("K-03: an answer that names another option, or none, counts as a failure and not as answered", async () => {
    for (const option of ["Keep them", "2", undefined]) {
      const { row, summary } = await one(SIDE, { ...(option === undefined ? {} : { option }), wording: "Ending the concerts frees money for repairs.", context: "Repairs help everyone." });
      expect(row.status, String(option)).toBe("wrong_option");
      expect(summary.models[0], String(option)).toMatchObject({ cases: 1, answered: 0, wrongOption: 1 });
      expect(draftEvalResultProblems("argument_sketch", MODEL.id, JSON.stringify(summary))).toEqual([]);
    }
  });
});

describe("a number borrowed from another argument", () => {
  test("K-03: a new argument may keep a number only from the question", async () => {
    expect((await one(SIDE, { option: "End them", wording: "Ending the 3 concerts frees money for repairs.", context: "Repairs help everyone." })).row.inventedFacts).toBe(0);
    expect((await one(SIDE, { option: "End them", wording: "The concerts take 40% of the events budget.", context: "Repairs help everyone." })).row.inventedFacts).toBe(1);
  });

  test("K-03: a reworded argument may keep a number from the question or from its own wordings, and not from another argument", async () => {
    expect((await one(ROW, { wording: "About 40 swimmers could come in before work." })).row.inventedFacts).toBe(0);
    expect((await one(ROW, { wording: "About 40 swimmers could come in, though costs rise by 15%." })).row.inventedFacts).toBe(1);
  });
});

describe("the evaluation sends what production sends", () => {
  const WITH_CONTEXT: SketchCase = {
    ...ROW,
    id: "sketch-test-row-context",
    row: [{ wording: "About 40 people swim before work.", context: "CONTEXT-MARKER Since 2019 the queue has grown." }],
    note: "  Make it plainer.  ",
  };

  test("K-03: a wording sketch is sent its row with no context and its note trimmed, as sketchView sends it", async () => {
    const sent: DraftRequest[] = [];
    const send = async (request: DraftRequest) => (sent.push(request), { status: 200, json: { choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ wording: "About 40 swimmers come before work." }) } }], usage: { cost: 0.001 } } });
    await runSketches({ kind: "wording_sketch", cases: [WITH_CONTEXT], models: [MODEL], send, newTag: TAG });
    const user = sent[0]!.messages[1]!.content;
    expect(user).not.toContain("CONTEXT-MARKER");
    expect(user).toBe(
      sketchUser("wording_sketch", { question: ROW.question, options: ROW.options, row: [{ wording: "About 40 people swim before work.", context: "" }], focus: "Make it plainer." }, TAG()),
    );
  });

  test("K-03: a number that only the unsent context holds counts as invented", async () => {
    expect((await one(WITH_CONTEXT, { wording: "Since 2019 more swimmers come before work." })).row.inventedFacts).toBe(1);
  });
});
