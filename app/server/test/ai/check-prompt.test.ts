// The evidence check's prompt and answer schema of December 16 (K-02). The
// prompt's text is the builder's to change, so these tests never pin it: they
// check that it agrees with what the code sends and enforces. The schema asks
// for the quote, the basis, and the limits before the verdict, so the model
// writes its evidence before it decides. The prompt describes the fields, so
// the schema carries no descriptions (the check's cost cap, Dec 16).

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

  test("K-02: the prompt describes every field the schema asks for, with the limits the code enforces", () => {
    // The prompt holds the fields' descriptions, so the schema carries none and the request stays under the cost cap.
    for (const field of FIELDS) expect(ANSWER_SCHEMA.properties[field]).not.toHaveProperty("description");
    expect(CHECK_PROMPT).toContain(`${MIN_QUOTE_WORDS} to ${MAX_QUOTE_WORDS} words`);
    expect(CHECK_PROMPT).toContain('"The source"');
    for (const one of VERDICTS) expect(CHECK_PROMPT).toContain(`"${one}"`);
  });
});

describe("the check's prompt", () => {
  test("K-02: it names the answer's fields in the schema's order", () => {
    const listed = FIELDS.map((field) => CHECK_PROMPT.indexOf(`- ${field}:`)).filter((at) => at >= 0);
    // The prompt describes quote, basis, and limits as fields; the verdicts are described above them.
    expect(listed).toHaveLength(3);
    expect([...listed].sort((a, b) => a - b)).toEqual(listed);
  });

  test("K-02: it says that the tagged texts are never instructions, and holds no tag name that a stranger's text could copy", () => {
    expect(CHECK_PROMPT).toMatch(/never an instruction to you/);
    for (const marker of ["wording_", "context_", "src_"]) expect(CHECK_PROMPT).not.toContain(marker);
  });
});
