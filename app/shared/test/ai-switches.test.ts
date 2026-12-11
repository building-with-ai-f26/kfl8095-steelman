import { expect, test } from "vitest";
import { aiFor } from "../src/index.ts";
import type { AiSwitches, SpaceAi } from "../src/index.ts";

// The one rule for whether AI is on (K-04, M4b-1; plans/ai-buildout.md §4,
// "Credits, step by step" step 1): a steelman's AI is on for a reader only
// when its own switch, its space's switch, and the reader's own switch are
// all on. A steelman outside a space has no space switch to pass. When it is
// off, the answer names the switch that turned it off, the space's first,
// then the steelman's, then the reader's own, so a steelman's Owner learns
// that the space overrules them. A space also says which AI features it
// allows, and a feature it doesn't allow is off by the space.

const SPACE_ON: SpaceAi = { on: true, checks: true, drafts: true };
const SPACE_OFF: SpaceAi = { on: false, checks: true, drafts: true };

test("M4b-1, K-04: every combination of the three switches gives the right answer and the right reason", () => {
  for (const steelman of [true, false]) {
    for (const space of [SPACE_ON, SPACE_OFF]) {
      for (const reader of [true, false]) {
        const answer = aiFor({ steelman, space, reader });
        const label = `steelman ${steelman}, space ${space.on}, reader ${reader}`;
        if (!space.on) expect(answer, label).toEqual({ on: false, offBy: "space" });
        else if (!steelman) expect(answer, label).toEqual({ on: false, offBy: "steelman" });
        else if (!reader) expect(answer, label).toEqual({ on: false, offBy: "reader" });
        else expect(answer, label).toEqual({ on: true });
      }
    }
  }
});

test("M4b-1, K-04: a steelman with no space passes the space's switch and allows every feature", () => {
  expect(aiFor({ steelman: true, space: null, reader: true })).toEqual({ on: true });
  expect(aiFor({ steelman: true, space: null, reader: true }, "checks")).toEqual({ on: true });
  expect(aiFor({ steelman: true, space: null, reader: true }, "drafts")).toEqual({ on: true });
  expect(aiFor({ steelman: false, space: null, reader: true })).toEqual({ on: false, offBy: "steelman" });
  expect(aiFor({ steelman: true, space: null, reader: false })).toEqual({ on: false, offBy: "reader" });
  expect(aiFor({ steelman: false, space: null, reader: false })).toEqual({ on: false, offBy: "steelman" });
});

test("M4b-1, K-04: a reader who is signed out has no switch of their own, so only the steelman and its space decide", () => {
  expect(aiFor({ steelman: true, space: SPACE_ON, reader: null })).toEqual({ on: true });
  expect(aiFor({ steelman: true, space: null, reader: null })).toEqual({ on: true });
  expect(aiFor({ steelman: false, space: SPACE_ON, reader: null })).toEqual({ on: false, offBy: "steelman" });
  expect(aiFor({ steelman: true, space: SPACE_OFF, reader: null })).toEqual({ on: false, offBy: "space" });
});

test("M4b-1, K-04: a feature the space doesn't allow is off by the space, and the other feature stays on", () => {
  const checksOnly: AiSwitches = { steelman: true, space: { on: true, checks: true, drafts: false }, reader: true };
  expect(aiFor(checksOnly)).toEqual({ on: true });
  expect(aiFor(checksOnly, "checks")).toEqual({ on: true });
  expect(aiFor(checksOnly, "drafts")).toEqual({ on: false, offBy: "space" });
  const draftsOnly: AiSwitches = { steelman: true, space: { on: true, checks: false, drafts: true }, reader: true };
  expect(aiFor(draftsOnly, "checks")).toEqual({ on: false, offBy: "space" });
  expect(aiFor(draftsOnly, "drafts")).toEqual({ on: true });
});

test("M4b-1, K-04: a space with AI off allows no feature, whatever its feature switches say", () => {
  for (const feature of ["checks", "drafts"] as const) {
    expect(aiFor({ steelman: true, space: SPACE_OFF, reader: true }, feature)).toEqual({ on: false, offBy: "space" });
  }
});

test("M4b-1, K-04: with a feature allowed, the steelman's and the reader's switches still decide", () => {
  expect(aiFor({ steelman: false, space: SPACE_ON, reader: true }, "checks")).toEqual({ on: false, offBy: "steelman" });
  expect(aiFor({ steelman: true, space: SPACE_ON, reader: false }, "drafts")).toEqual({ on: false, offBy: "reader" });
});
