import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { MODELS } from "../server/src/ai/model.ts";
import { loadSketchCases, runSketches, writeSketchRun } from "../scripts/ai-drafts-lib.ts";

// The second reader's findings on the counter of invented facts (M4g-9,
// K-03): an argument sketch's context is counted as well as its wording, and
// it appears in drafts.csv; and the side's place and name, which the case
// gives the model, aren't counted as invented.

const CASES = join(import.meta.dirname, "..", "evals", "drafts");
const MODEL = MODELS.find((model) => model.id === "google/gemini-4-hydrogen")!;

const answering = (content: unknown) => async () => ({ status: 200, json: { choices: [{ finish_reason: "stop", message: { content: JSON.stringify(content) } }], usage: { cost: 0.001 } } });

describe("the counter on an argument sketch", () => {
  test("M4g-9, K-03: a clean wording with an invented study in its context counts as invented, and drafts.csv shows the context", async () => {
    const cases = loadSketchCases(CASES, "argument_sketch").slice(0, 1);
    const context = "A 2021 study by the Leisure Council found 40% more swimmers.";
    const run = await runSketches({ kind: "argument_sketch", cases, models: [MODEL], send: answering({ wording: "Heating the pool lets families swim together in spring.", context }), newTag: () => "tagtagtagtagtagtag" });
    expect(run.rows[0]!.inventedFacts).toBeGreaterThan(0);
    const out = mkdtempSync(join(tmpdir(), "sketch-review-"));
    writeSketchRun(out, "argument_sketch", run);
    const csv = readFileSync(join(out, "drafts.csv"), "utf8");
    expect(csv.split("\n")[0]).toBe("case,model,draft,context,invented_facts");
    expect(csv).toContain(context);
  });

  test("M4g-9, K-03: a draft that names the side's place, as in option 1, counts nothing invented", async () => {
    const cases = loadSketchCases(CASES, "argument_sketch").slice(0, 1);
    const run = await runSketches({ kind: "argument_sketch", cases, models: [MODEL], send: answering({ wording: "Option 1 lets people swim in spring.", context: "It follows from option 1's first argument." }), newTag: () => "tagtagtagtagtagtag" });
    expect(run.rows[0]!.inventedFacts).toBe(0);
  });
});
