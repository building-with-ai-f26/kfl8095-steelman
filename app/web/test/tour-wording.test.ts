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
