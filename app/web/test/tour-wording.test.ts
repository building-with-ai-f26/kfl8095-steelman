import { expect, test } from "vitest";
import { tourNote } from "../src/board/tour-steps.ts";
import type { TourStep } from "../src/board/tour-steps.ts";

// What the tour's notes say (L-02), from the builder's feedback on Nov 29.

const step = (kind: TourStep["kind"]): TourStep =>
  kind === "articulation" ? { kind, argumentId: "a", optionId: "o", versionId: "v1", nextId: "v2" } : { kind, argumentId: "a", optionId: "o", versionId: "v1" };

test("L-02, B-03: the evidence step asks whether the linked sources are credible and support this wording, and assumes nothing is true", () => {
  const { title, line } = tourNote(step("evidence"));

  expect(title).toBe("Evidence");
  expect(line).toBe("Vote on whether the linked sources are credible and support this wording.");
  expect(line).not.toMatch(/\btrue\b|assum/i);
});

test("L-02: the importance step asks how much this argument matters to the decision, and assumes nothing is true", () => {
  const { title, line } = tourNote(step("importance"));

  expect(title).toBe("Importance");
  expect(line).toBe("Vote on how much this argument matters to the decision.");
  expect(line).not.toMatch(/\btrue\b|assum/i);
});

test("L-02, B-06: the articulation step says the best wording sits on the left, and to press a wording's left arrow if it is better", () => {
  const { title, line } = tourNote(step("articulation"));

  expect(title).toBe("Articulation");
  expect(line).toBe("Vote on which wording states this argument best. The best wording sits on the left, so press a wording's left arrow if you think it's better.");
});
