import { expect, test } from "vitest";
import { REPORT_REASONS } from "@steelman/shared";
import type { VersionAi, VersionRow } from "@steelman/shared";
import { AI_DRAFT_REASON, STARTED_FROM_AI, aiByline, aiHint, hideReasonsFor } from "../src/board/ai-words.ts";

// What a person reads about the AI mark (K-01, K-03, J-02, M4f-5). The
// robot's hint is written by code from the job's counts, its model, and its
// date, never by the model, and each of its lines is a whole plain sentence
// (AGENTS.md rule 13): who asked and when, what the model read, and a
// caution. "AI draft" is a hide reason only on a wording with the mark.

const AT = "2026-12-12T15:00:00.000Z";
const mark = (counts: VersionAi["counts"], model = "Claude Haiku 5.5"): VersionAi => ({ kind: "wording_draft", model, at: AT, counts });
/** The hint cut into its sentences. */
const sentences = (text: string) => text.split(/(?<=\.) /);

test("M4f-5, K-01: the byline names the person who asked, as the prototype's does", () => {
  expect(aiByline("lin.zhao")).toBe("lin.zhao’s AI");
});

test("M4f-5, K-01, K-03: the hint says who asked and when, what the model read, and to read the sources", () => {
  expect(aiHint("lin.zhao", mark({ wordings: 3, sources: 3, sourcesRead: 2 }))).toBe(
    "lin.zhao asked AI for a clearer wording of this argument on Dec 12, 2026. Claude Haiku 5.5 read the 3 wordings in this row and 2 of the 3 sources the first one cites. AI can be wrong, so read the sources before you vote.",
  );
});

test("M4f-5, K-01: the hint's counts read right for one and many wordings and sources, and for none read", () => {
  const read = (counts: VersionAi["counts"]) => sentences(aiHint("lin.zhao", mark(counts)))[1];
  expect(read({ wordings: 1, sources: 1, sourcesRead: 1 })).toBe("Claude Haiku 5.5 read the one wording in this row and the source it cites.");
  expect(read({ wordings: 2, sources: 2, sourcesRead: 2 })).toBe("Claude Haiku 5.5 read the 2 wordings in this row and the 2 sources the first one cites.");
  expect(read({ wordings: 2, sources: 1, sourcesRead: 0 })).toBe("Claude Haiku 5.5 read the 2 wordings in this row but couldn’t read the source the first one cites.");
  expect(read({ wordings: 1, sources: 4, sourcesRead: 0 })).toBe("Claude Haiku 5.5 read the one wording in this row but couldn’t read the 4 sources it cites.");
  expect(read({ wordings: 4, sources: 0, sourcesRead: 0 })).toBe("Claude Haiku 5.5 read the 4 wordings in this row.");
  // With no sources, there are none to read, so the caution says to read the wording closely.
  expect(sentences(aiHint("lin.zhao", mark({ wordings: 4, sources: 0, sourcesRead: 0 })))[2]).toBe("AI can be wrong, so read it closely before you vote.");
});

test("M4f-5, K-01, M-07: a deleted asker is a deleted account, and the fake model names itself", () => {
  const hint = aiHint("deleted_account", mark({ wordings: 2, sources: 1, sourcesRead: 1 }, "Steelman’s test model"));
  expect(sentences(hint)[0]).toBe("A deleted account asked AI for a clearer wording of this argument on Dec 12, 2026.");
  expect(sentences(hint)[1]).toBe("Steelman’s test model read the 2 wordings in this row and the source the first one cites.");
});

test("M4f-5, K-01: every line of the hint is a whole sentence, for any counts", () => {
  for (const wordings of [1, 2, 5])
    for (const sources of [0, 1, 3])
      for (const sourcesRead of [0, 1, sources])
        for (const line of sentences(aiHint("lin.zhao", mark({ wordings, sources, sourcesRead: Math.min(sourcesRead, sources) })))) {
          expect(line).toMatch(/^[A-Za-z][^]*[a-z0-9]\.$/);
          expect(line).not.toMatch(/undefined|NaN|\s{2}|_draft/);
        }
});

test("M4f-5, K-01: a kind of draft the words don't know still gets a whole sentence", () => {
  expect(sentences(aiHint("lin.zhao", { ...mark({ wordings: 1, sources: 0, sourcesRead: 0 }), kind: "argument_draft" }))[0]).toBe("lin.zhao asked AI to write this on Dec 12, 2026.");
});

test("M4f-5, J-02: the hide reason AI draft has its label and the robot, and is offered only on a marked wording", () => {
  expect(AI_DRAFT_REASON).toEqual({ icon: "bot", label: "AI draft" });
  const plain = { ai: undefined } as unknown as VersionRow;
  expect(hideReasonsFor(plain)).toEqual([...REPORT_REASONS]);
  expect(hideReasonsFor({ ai: mark({ wordings: 1, sources: 0, sourcesRead: 0 }) } as VersionRow)).toEqual([...REPORT_REASONS, "ai_draft"]);
});

test("M4f-5, K-01: History's note is a whole sentence", () => {
  expect(STARTED_FROM_AI).toBe("Started from an AI draft.");
});
