import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { loadCases, loadSketchCases } from "../scripts/ai-drafts-lib.ts";
import { loadSideCases } from "../scripts/ai-side-drafts-lib.ts";

// The cases against (K-03, Dec 16): ten invented argument sketches whose
// requested option is to stop something, refuse it, or leave things as they
// are, where small models most often argued for the other side. They live in
// their own folder, app/evals/drafts-against/, so the counts that the tests
// pin for app/evals/drafts/ stay true, and they run with
// `npm run ai:drafts -- --kind argument_sketch --cases evals/drafts-against --limit 0.50`.

const APP = join(import.meta.dirname, "..");
const AGAINST = join(APP, "evals", "drafts-against");
const DRAFTS = join(APP, "evals", "drafts");
/** An option that stops or ends something, refuses it, or leaves things as they are. */
const STOPS = /^(End|Close|Stop|Cut|Don't|Leave|Keep fares|Charge rent)\b/;

describe("the cases against", () => {
  const cases = loadSketchCases(AGAINST, "argument_sketch");

  test("K-03: the folder holds ten invented argument sketches and nothing else", () => {
    expect(readdirSync(AGAINST).sort()).toEqual(cases.map((one) => `${one.id}.json`).sort());
    expect(cases).toHaveLength(10);
    expect(loadSketchCases(AGAINST, "wording_sketch")).toEqual([]);
    for (const one of cases) expect(one.invented, one.id).toBe(true);
  });

  test("K-03: each asks for the option that stops, refuses, or leaves things as they are", () => {
    for (const one of cases) {
      const asked = one.options[(one.side ?? 0) - 1];
      expect(asked, one.id).toBeDefined();
      expect(asked!.name, one.id).toMatch(STOPS);
      expect(one.options.filter((option) => STOPS.test(option.name)), one.id).toHaveLength(1);
    }
  });

  test("K-03: no case holds a real person's or place's name, a title, or a web address", () => {
    for (const one of cases) {
      const text = JSON.stringify(one);
      expect(text, one.id).not.toMatch(/\b[A-Z][a-z]+\s+[A-Z][a-z]+/);
      expect(text, one.id).not.toMatch(/\b(Mr|Mrs|Ms|Dr|Prof)\.?\s/);
      expect(text, one.id).not.toMatch(/https?:|www\./);
    }
  });

  test("K-03: nothing that reads app/evals/drafts picks them up", () => {
    const ids = new Set(cases.map((one) => one.id));
    const read = [...loadSketchCases(DRAFTS, "argument_sketch"), ...loadSketchCases(DRAFTS, "wording_sketch"), ...loadCases(DRAFTS), ...loadSideCases(DRAFTS)];
    expect(read.filter((one) => ids.has(one.id))).toEqual([]);
    expect(readdirSync(DRAFTS).filter((name) => name.includes("against") || ids.has(name.replace(/\.json$/, "")))).toEqual([]);
  });
});
