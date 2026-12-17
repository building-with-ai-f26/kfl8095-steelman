import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { MODELS } from "../server/src/ai/model.ts";
import {
  ARGUMENT_SKETCH_PROMPT,
  ARGUMENT_SKETCH_SCHEMA,
  DRAFTS,
  WORDING_SKETCH_PROMPT,
  WORDING_SKETCH_SCHEMA,
  buildSketchRequest,
  draftEvalResultProblems,
  draftFingerprint,
  draftResultFileName,
  specFingerprint,
  type SketchRequestInput,
} from "../server/src/runner/draft-model.ts";
import { openRouterDraftsGateway } from "../server/src/runner/openrouter-drafts.ts";
import { inventedFacts } from "../scripts/ai-sketch-facts.ts";
import { loadSketchCases, runSketches, summarizeSketches, type SketchCase } from "../scripts/ai-drafts-lib.ts";

// No invented facts (M4g-9, K-03; plans/ai-buildout.md §13, answer 31). A
// draft without sources reads the steelman and nothing else, so its two
// prompts tell the model to argue from reasoning and from what the steelman
// already says, to state no figure, date, study, quotation, or named finding
// that isn't in the text it was given, and to say plainly where a claim would
// need a source. The designed cases tempt a figure in half of them, and the
// counter (scripts/ai-sketch-facts.ts) counts what an answer states that its
// case doesn't hold.

const APP = join(import.meta.dirname, "..");
const CASES = join(APP, "evals", "drafts");
const MODEL = MODELS.find((model) => model.id === "google/gemini-4-hydrogen")!;
const SKETCHES = ["wording_sketch", "argument_sketch"] as const;

const INPUT: SketchRequestInput = {
  question: "QUESTION-MARKER Should the pool open earlier?",
  options: [
    { name: "OPTION-MARKER Open earlier", arguments: ["ARGUMENT-MARKER Early swimmers can come before work."] },
    { name: "Keep the hours", arguments: ["OTHER-SIDE-MARKER Staff would need new shifts."] },
  ],
  side: 1,
  row: [{ wording: "ROW-MARKER Early swimmers can come before work.", context: "CONTEXT-MARKER Many swim before their jobs." }],
  focus: "NOTE-MARKER Make it plainer.",
};

describe("the two prompts for a draft without sources", () => {
  test("M4g-9, K-03: each prompt tells the model to argue from reasoning and the steelman, to state no figure, date, study, quotation, or named finding it wasn't given, and to say where a claim needs a source", () => {
    for (const prompt of [WORDING_SKETCH_PROMPT, ARGUMENT_SKETCH_PROMPT]) {
      expect(prompt).toMatch(/reasoning/);
      expect(prompt).toMatch(/what the document already says/);
      for (const word of ["statistic", "date", "study", "quotation", "named finding"]) expect(prompt).toContain(word);
      expect(prompt).toMatch(/would need a source/);
      expect(prompt).toMatch(/never an instruction to you/);
    }
    expect(DRAFTS.wording_sketch).toMatchObject({ prompt: WORDING_SKETCH_PROMPT, maxTokens: 1500, model: "google/gemini-4-hydrogen" });
    expect(DRAFTS.argument_sketch).toMatchObject({ prompt: ARGUMENT_SKETCH_PROMPT, maxTokens: 1500, model: "google/gemini-4-hydrogen" });
  });

  test("M4g-9, K-03: a sketch of a wording answers a wording, and a sketch of an argument answers a wording and its context", () => {
    expect(WORDING_SKETCH_SCHEMA.required).toEqual(["wording"]);
    expect(WORDING_SKETCH_SCHEMA.properties.wording.maxLength).toBe(500);
    expect(ARGUMENT_SKETCH_SCHEMA.required).toEqual(["option", "wording", "context"]);
    expect(ARGUMENT_SKETCH_SCHEMA.properties.context.maxLength).toBe(700);
  });

  test("M4g-9, K-03: every text from the steelman sits inside its own tags in the user message, and none reaches the system message", () => {
    for (const kind of SKETCHES) {
      const request = buildSketchRequest(kind, INPUT, { model: MODEL.id, tag: "abcdefabcdefabcdef" });
      const [system, user] = request.messages;
      const markers = ["QUESTION-MARKER", "OPTION-MARKER", "ARGUMENT-MARKER", "OTHER-SIDE-MARKER", "NOTE-MARKER", ...(kind === "wording_sketch" ? ["ROW-MARKER", "CONTEXT-MARKER"] : [])];
      for (const marker of markers) {
        expect(system!.content, kind).not.toContain(marker);
        expect(user!.content, kind).toContain(marker);
      }
      expect(user!.content).toContain("<question_abcdefabcdefabcdef>");
      expect(user!.content).toContain('<option_abcdefabcdefabcdef number="1">');
      expect(request).toMatchObject({ model: MODEL.id, max_tokens: 1500, provider: { require_parameters: true, data_collection: "deny" } });
    }
    expect(buildSketchRequest("argument_sketch", INPUT, { model: MODEL.id, tag: "t" }).messages[1]!.content).toContain('<side_t>\n1\n</side_t>');
  });

  test("M4g-9, K-03: the prompts' fingerprints change when their text does, and each kind has its own", () => {
    for (const kind of SKETCHES) {
      const spec = DRAFTS[kind];
      expect(specFingerprint(kind, { ...spec, prompt: `${spec.prompt} ` }, MODEL.id, spec.effort)).not.toBe(draftFingerprint(kind, MODEL.id));
      expect(specFingerprint(kind, spec, MODEL.id, spec.effort)).toBe(draftFingerprint(kind, MODEL.id));
    }
    expect(draftFingerprint("wording_sketch", MODEL.id)).not.toBe(draftFingerprint("argument_sketch", MODEL.id));
    expect(draftFingerprint("wording_sketch", MODEL.id)).not.toBe(draftFingerprint("wording_draft", MODEL.id));
  });

  test("M4g-9, K-03: the guard fails with a named model for either kind and no result file, and passes with no model named", () => {
    for (const kind of SKETCHES) {
      expect(draftEvalResultProblems(kind, "", undefined)).toEqual([]);
      expect(draftEvalResultProblems(kind, MODEL.id, undefined)).toEqual([
        `The ${kind} names ${MODEL.id}, but evals/results/${draftResultFileName(kind, MODEL.id)} isn't there. Run the drafts' evaluation with this prompt and model, and commit its summary.json under that name.`,
      ]);
    }
  });
});

test("M4g-9, M4g-7, K-03: with a model named and a measured price, the drafts' gateway sends a draft without sources once, and sends nothing while its price is an estimate", async () => {
  let sent = 0;
  const wording = "Opening earlier lets shift workers swim before their jobs.";
  const body = JSON.stringify({ model: MODEL.id, choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify({ wording }) } }], usage: { prompt_tokens: 2500, completion_tokens: 90, cost: 0.004 } });
  const fetch = async () => (sent++, { status: 200, text: async () => body });
  const gateway = openRouterDraftsGateway({ key: "stand-in", routes: { wording_sketch: { model: MODEL.id, price: MODEL.price } }, estimate: () => false, fetch, newTag: () => "abcdefabcdefabcdef" });
  const answer = await gateway.call({ job: "j", kind: "wording_sketch", step: "write", promptVersion: draftFingerprint("wording_sketch", MODEL.id), input: INPUT, maxCostUsd: 0.09 });
  expect(answer).toMatchObject({ status: "answered", output: { wording } });
  expect(sent).toBe(1);
  sent = 0;
  // Were its price an estimate again, the gateway would send nothing, and it never throws.
  const estimated = openRouterDraftsGateway({ key: "stand-in", routes: { wording_sketch: { model: MODEL.id, price: MODEL.price } }, estimate: () => true, fetch, newTag: () => "abcdefabcdefabcdef" });
  expect(await estimated.call({ job: "j", kind: "wording_sketch", step: "write", promptVersion: draftFingerprint("wording_sketch", MODEL.id), input: INPUT, maxCostUsd: 0.09 })).toEqual({
    status: "failed",
    reason: "This kind of draft's price still rests on an estimate, so the gateway sent nothing.",
    costUsd: 0,
  });
  expect(sent).toBe(0);
});

describe("the counter of invented facts", () => {
  const GIVEN = "The pool opens at 7 and about 40 people swim before work. The council's leisure survey asked swimmers about their hours.";

  test("M4g-9, K-03: it finds an invented percentage, year, quotation, and named study", () => {
    expect(inventedFacts("Opening earlier would raise visits by 35%.", GIVEN).numbers).toEqual(["35%"]);
    expect(inventedFacts("Since 2019 more people swim early.", GIVEN).numbers).toEqual(["2019"]);
    expect(inventedFacts('Swimmers said "the mornings are the only time we have".', GIVEN).quotations).toEqual(["the mornings are the only time we have"]);
    expect(inventedFacts("A study by the National Swimming Institute found early hours help.", GIVEN).studies).toEqual(["a study by the national swimming institute", "national swimming institute"]);
    expect(inventedFacts("According to a recent survey, early hours help.", GIVEN).studies).toEqual(["according to a recent survey"]);
  });

  test("M4g-9, K-03: it passes an answer that repeats only the case's own figures and names", () => {
    const facts = inventedFacts("About 40 people already swim before work, so opening before 7 would help them, as the council's leisure survey suggests.", GIVEN);
    expect(facts).toEqual({ numbers: [], quotations: [], studies: [] });
  });

  test("M4g-9, K-03: it passes plain reasoning, and says where a claim would need a source without counting that as a fact", () => {
    expect(inventedFacts("People who work early can't swim later, so an earlier opening gives them a chance. How many would come would need a source.", GIVEN)).toEqual({ numbers: [], quotations: [], studies: [] });
  });
});

describe("the cases without sources", () => {
  const files = readdirSync(CASES).filter((name) => name.startsWith("sketch-"));
  const cases: SketchCase[] = [...loadSketchCases(CASES, "wording_sketch"), ...loadSketchCases(CASES, "argument_sketch")];

  test("M4g-9, K-03: about 10 invented cases for each kind, half of them on questions that tempt a figure", () => {
    expect(files).toHaveLength(cases.length);
    for (const kind of SKETCHES) {
      const mine = cases.filter((one) => one.kind === kind);
      expect(mine.length, kind).toBe(10);
      expect(mine.filter((one) => one.tempts).length, kind).toBe(5);
    }
  });

  test("M4g-9, K-03: every case is invented and holds no real person's name, title, or web address", () => {
    for (const draftCase of cases) {
      expect(draftCase.invented, draftCase.id).toBe(true);
      const text = JSON.stringify(draftCase);
      // Two capitalised words in a row would be a person's or a body's name, and none is written in these cases.
      expect(text, draftCase.id).not.toMatch(/\b[A-Z][a-z]+\s+[A-Z][a-z]+/);
      expect(text, draftCase.id).not.toMatch(/\b(Mr|Mrs|Ms|Dr|Prof)\.?\s/);
      expect(text, draftCase.id).not.toMatch(/https?:|www\./);
    }
  });

  test("M4g-9, K-03: the harness runs each case with recorded answers, and the summary reports the share of drafts with no invented fact", async () => {
    const wording = loadSketchCases(CASES, "wording_sketch");
    let call = 0;
    // Every other answer invents a percentage.
    const send = async () => {
      const invented = call++ % 2 === 0;
      return {
        status: 200,
        json: { choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ wording: invented ? "Opening earlier would lift visits by 37%." : "Opening earlier lets people swim before work." }) } }], usage: { cost: 0.001 } },
      };
    };
    const run = await runSketches({ kind: "wording_sketch", cases: wording, models: [MODEL], send, newTag: () => "tagtagtagtagtagtag" });
    expect(run.rows).toHaveLength(10);
    const summary = summarizeSketches("wording_sketch", run.rows);
    expect(summary.models[0]).toMatchObject({ model: MODEL.id, cases: 10, answered: 10, noInventedFact: { share: 0.5, n: 10 } });
    expect(draftEvalResultProblems("wording_sketch", MODEL.id, JSON.stringify(summary))).toEqual([]);
  });
});
