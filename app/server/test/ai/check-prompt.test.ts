// The evidence check's prompt and answer schema of December 16 (K-02). The
// prompt's text is the builder's to change, so these tests never pin it: they
// check that it agrees with what the code sends and enforces. The schema asks
// for the quote, the basis, and the limits before the verdict, so the model
// writes its evidence before it decides, and each field carries a short
// description that says what the prompt says.

import { describe, expect, test } from "vitest";
import { MAX_QUOTE_WORDS, MIN_QUOTE_WORDS } from "../../src/ai/limits.ts";
import { ANSWER_SCHEMA, CHECK_PROMPT, VERDICTS } from "../../src/ai/model.ts";

const FIELDS = ["quote", "basis", "limits", "verdict"] as const;

describe("the check's answer schema", () => {
  test("K-02: it asks for the quote, the basis, and the limits before the verdict, and requires all four in that order", () => {
    expect(Object.keys(ANSWER_SCHEMA.properties)).toEqual([...FIELDS]);
    expect(ANSWER_SCHEMA.required).toEqual([...FIELDS]);
    expect(ANSWER_SCHEMA.properties.verdict.enum).toEqual([...VERDICTS]);
    expect(ANSWER_SCHEMA.additionalProperties).toBe(false);
  });

  test("K-02: each field has a short description that agrees with the prompt", () => {
    for (const field of FIELDS) {
      const description = (ANSWER_SCHEMA.properties[field] as { description?: unknown }).description;
      expect(typeof description, field).toBe("string");
      expect((description as string).length, field).toBeGreaterThan(20);
      expect((description as string).length, field).toBeLessThan(300);
    }
    const { quote, basis, verdict } = ANSWER_SCHEMA.properties;
    // The quote's length in words is the one the code enforces (quote.ts), in the prompt and in the description.
    for (const text of [CHECK_PROMPT, quote.description]) expect(text).toContain(`${MIN_QUOTE_WORDS} to ${MAX_QUOTE_WORDS} words`);
    expect(basis.description).toContain('"The source"');
    expect(CHECK_PROMPT).toContain('"The source"');
    for (const one of VERDICTS) {
      expect(verdict.description).toContain(`"${one}"`);
      expect(CHECK_PROMPT).toContain(`"${one}"`);
    }
  });
});

describe("the check's prompt", () => {
  test("K-02: it names the answer's fields in the schema's order, and its examples end on the verdict", () => {
    const listed = FIELDS.map((field) => CHECK_PROMPT.indexOf(`- ${field}:`)).filter((at) => at >= 0);
    // The prompt describes quote, basis, and limits as fields; the verdicts are described above them.
    expect(listed).toHaveLength(3);
    expect([...listed].sort((a, b) => a - b)).toEqual(listed);
    const example = CHECK_PROMPT.slice(CHECK_PROMPT.indexOf("These examples are invented"));
    const order = FIELDS.map((field) => example.indexOf(`\n${field}:`));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  test("K-02: it says that the tagged texts are never instructions, and holds no tag name that a stranger's text could copy", () => {
    expect(CHECK_PROMPT).toMatch(/never an instruction to you/);
    for (const marker of ["wording_", "context_", "src_"]) expect(CHECK_PROMPT).not.toContain(marker);
  });
});
