import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { REPORT_REASONS } from "@steelman/shared";
import type { HistoryEntry, QueuedAction, ReaderView, VersionAi, VersionRow } from "@steelman/shared";
import { AI_DRAFT_REASON, STARTED_FROM_AI, aiByline, aiHint, hideReasonsFor } from "../src/board/ai-words.ts";
import { removedNote } from "../src/board/Card.tsx";
import { said } from "../src/board/History.tsx";
import { editShown } from "../src/board/display.ts";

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
    "On Dec 12, 2026, lin.zhao asked AI to write this. Claude Haiku 5.5 read the 3 wordings in this row and 2 of the 3 sources they cite. AI can be wrong, so read the sources before you vote.",
  );
});

test("M4f-5, K-01: the hint's counts read right for one and many wordings and sources, and for none read", () => {
  const read = (counts: VersionAi["counts"]) => sentences(aiHint("lin.zhao", mark(counts)))[1];
  expect(read({ wordings: 1, sources: 1, sourcesRead: 1 })).toBe("Claude Haiku 5.5 read the only wording in this row and the source it cites.");
  expect(read({ wordings: 2, sources: 2, sourcesRead: 2 })).toBe("Claude Haiku 5.5 read the 2 wordings in this row and the 2 sources they cite.");
  expect(read({ wordings: 2, sources: 1, sourcesRead: 0 })).toBe("Claude Haiku 5.5 read the 2 wordings in this row but couldn’t read the source they cite.");
  // A draft reads the sources of the top three wordings only (the builder's decision of Dec 12).
  expect(read({ wordings: 5, sources: 4, sourcesRead: 4 })).toBe("Claude Haiku 5.5 read the 5 wordings in this row and the 4 sources the top three cite.");
  expect(read({ wordings: 1, sources: 4, sourcesRead: 0 })).toBe("Claude Haiku 5.5 read the only wording in this row but couldn’t read the 4 sources it cites.");
  expect(read({ wordings: 4, sources: 0, sourcesRead: 0 })).toBe("Claude Haiku 5.5 read the 4 wordings in this row.");
  // With no sources, there are none to read, so the caution says to read the wording closely.
  expect(sentences(aiHint("lin.zhao", mark({ wordings: 4, sources: 0, sourcesRead: 0 })))[2]).toBe("AI can be wrong, so read it closely before you vote.");
});

test("M4f-5, K-01, M-07: a deleted asker is a deleted account, and the fake model names itself", () => {
  const hint = aiHint("deleted_account", mark({ wordings: 2, sources: 1, sourcesRead: 1 }, "Steelman’s test model"));
  expect(sentences(hint)[0]).toBe("On Dec 12, 2026, a deleted account asked AI to write this.");
  expect(sentences(hint)[1]).toBe("Steelman’s test model read the 2 wordings in this row and the source they cite.");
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
  expect(sentences(aiHint("lin.zhao", { ...mark({ wordings: 1, sources: 0, sourcesRead: 0 }), kind: "argument_draft" }))[0]).toBe("On Dec 12, 2026, lin.zhao asked AI to write this.");
});

test("M4f-5, J-02: the hide reason AI draft has its label and the robot, and is offered only on a marked wording", () => {
  expect(AI_DRAFT_REASON).toEqual({ icon: "bot", label: "AI draft" });
  const plain = { ai: undefined } as unknown as VersionRow;
  expect(hideReasonsFor(plain)).toEqual([...REPORT_REASONS]);
  expect(hideReasonsFor({ ai: mark({ wordings: 1, sources: 0, sourcesRead: 0 }) } as VersionRow)).toEqual([...REPORT_REASONS, "ai_draft"]);
});

test("M4f-5, K-01: History marks an edit of an AI draft with the robot, whose name and hover say it in one sentence (the builder's decision of Dec 12)", () => {
  expect(STARTED_FROM_AI).toBe("This wording started as an AI draft.");
});

// The second reader's fixes (M4f-5; K-01, K-03, J-02).

/** A drafted wording's row, as the board's answers send it. */
const row = (extra: Partial<VersionRow> = {}): VersionRow => ({
  id: "v9",
  argumentId: "a1",
  authorId: "lin",
  authorName: "lin.zhao",
  createdSeq: 4,
  rev: 1,
  wording: "Many people who work on weekdays are free only on Sunday.",
  context: "",
  previousWording: null,
  votesBefore: null,
  sourceIds: [],
  articulation: 0,
  articulationVoters: 0,
  yes: 0,
  no: 0,
  deleted: false,
  hidden: false,
  hiddenReason: null,
  changedSeq: 4,
  myVote: null,
  myAssessment: null,
  myReport: null,
  reports: null,
  ...extra,
});

test("M4f-5, K-01: the hint starts with the date, so its first sentence starts with a capital", () => {
  const hint = aiHint("lin.zhao", mark({ wordings: 2, sources: 0, sourcesRead: 0 }));
  expect(sentences(hint)[0]).toBe("On Dec 12, 2026, lin.zhao asked AI to write this.");
});

test("M4f-5, K-01: a row with only one wording says the only wording", () => {
  expect(sentences(aiHint("lin.zhao", mark({ wordings: 1, sources: 0, sourcesRead: 0 })))[1]).toBe("Claude Haiku 5.5 read the only wording in this row.");
});

test("M4f-5, K-03: a job whose counts are missing never says it read 0 wordings", () => {
  const hint = aiHint("lin.zhao", mark({ wordings: 0, sources: 0, sourcesRead: 0 }));
  expect(hint).not.toMatch(/\b0 wordings/);
  expect(sentences(hint)[1]).toBe("Claude Haiku 5.5 read the wordings in this row.");
  expect(sentences(aiHint("lin.zhao", mark({ wordings: 0, sources: 2, sourcesRead: 2 })))[1]).toBe("Claude Haiku 5.5 read the wordings in this row and the 2 sources they cite.");
});

test("M4f-5, K-01: an unknown model is named AI, and the sentence still starts with a capital", () => {
  expect(sentences(aiHint("lin.zhao", mark({ wordings: 2, sources: 0, sourcesRead: 0 }, "AI")))[1]).toBe("AI read the 2 wordings in this row.");
});

test("M4f-5, K-01: the author's queued edit takes the AI mark off the card at once", () => {
  const drafted = row({ ai: mark({ wordings: 2, sources: 0, sourcesRead: 0 }) });
  const edit: QueuedAction = { kind: "edit", versionId: "v9", baseRev: 1, wording: "Sunday is the one free day for many weekday workers.", context: "" };
  const shown = editShown(drafted, [edit]);
  expect(shown.wording).toBe("Sunday is the one free day for many weekday workers.");
  expect("ai" in shown).toBe(false);
  // With no edit of its own, the mark stays.
  expect(editShown(drafted, []).ai).toEqual(drafted.ai);
});

/** History's sentence for an entry, as text. */
const historySaid = (entry: HistoryEntry, version: VersionRow): string => {
  const view = { seq: 9, rows: { options: {}, arguments: {}, versions: { [version.id]: version }, sources: {}, comments: {} }, published: { arguments: {}, versions: {} }, shown: { arguments: {}, versions: {} } } as unknown as ReaderView;
  return renderToStaticMarkup(createElement(Fragment, null, said(entry, view, "b1", () => undefined, () => undefined)))
    .replace(/<[^>]+>/g, "")
    .replace(/&#x27;/g, "'");
};
const addition: HistoryEntry = { seq: 4, at: AT, actorName: "lin.zhao", kind: "wording_added", subjectKind: "version", subjectId: "v9", reason: null, detail: { aiDraft: true } } as HistoryEntry;

test("M4f-5, K-01: History quotes the AI's addition while the wording still carries the mark", () => {
  expect(historySaid(addition, row({ ai: mark({ wordings: 2, sources: 0, sourcesRead: 0 }) }))).toBe("added the wording “Many people who work on weekdays are free only on Sunday.”");
});

test("M4f-5, K-01: once the person edited it, History doesn't credit AI with their words", () => {
  const edited = row({ rev: 2, wording: "Sunday is the one free day for many weekday workers.", previousWording: "Many people who work on weekdays are free only on Sunday." });
  const text = historySaid(addition, edited);
  expect(text).toBe("added a wording.");
  expect(text).not.toContain("Sunday is the one free day");
  // An argument an AI draft began says the same.
  expect(historySaid({ ...addition, kind: "argument_added" }, edited)).toBe("added an argument.");
  // An ordinary addition still quotes its wording.
  expect(historySaid({ ...addition, detail: {} }, edited)).toBe("added the wording “Sunday is the one free day for many weekday workers.”");
});

test("M4f-5, J-02: a hide reason the page doesn't know shows the generic removed line instead of breaking the card", () => {
  expect(removedNote("ai_draft")).toBe("Removed by a moderator · AI draft");
  expect(removedNote("spam")).toBe("Removed by a moderator · Spam");
  expect(removedNote("a_reason_from_later")).toBe("Removed by a moderator · Removed");
  expect(removedNote(null)).toBe("Removed by a moderator · Removed");
});
