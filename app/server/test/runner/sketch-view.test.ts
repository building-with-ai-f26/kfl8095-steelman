import { describe, expect, test } from "vitest";
import type { BoardSnapshot, CommentRow, SourceRow, VersionRow } from "@steelman/shared";
import { SKETCH_VIEW_MAX, sketchView } from "../../src/runner/sketch.ts";

// What a draft without sources may see (M4g-7, K-03; the M4g backlog's M4g-7
// row). sketchView takes the steelman as the job reads it and returns the
// question, each option's name, the first wording of every argument on every
// side that is neither hidden nor deleted, the row's wordings for a wording,
// and the note, cut to about 30,000 characters from the far side first. It
// returns no source text, link, or description, no context, no comment, and
// no username. Every other part of the steelman holds its own marker here.

const MARKERS = {
  context: "MARKER-CONTEXT-8d1",
  hiddenWording: "MARKER-HIDDEN-WORDING-8d2",
  deletedWording: "MARKER-DELETED-WORDING-8d3",
  comment: "MARKER-COMMENT-8d4",
  sourceLink: "https://marker-link-8d5.test/page",
  sourceDescription: "MARKER-SOURCE-DESCRIPTION-8d6",
  sourceText: "MARKER-SOURCE-TEXT-8d7",
  username: "marker_user_8d8",
  deletedArgument: "MARKER-DELETED-ARGUMENT-8d9",
} as const;

const QUESTION = "Should our library open on Sundays?";

function version(id: string, argumentId: string, wording: string | null, more: Partial<VersionRow> = {}): VersionRow {
  return {
    id,
    argumentId,
    authorId: "acct-marker",
    authorName: MARKERS.username,
    createdSeq: 1,
    rev: 1,
    wording,
    context: MARKERS.context,
    previousWording: null,
    votesBefore: null,
    sourceIds: ["s1"],
    articulation: 3,
    articulationVoters: 3,
    yes: 1,
    no: 0,
    deleted: false,
    hidden: false,
    hiddenReason: null,
    changedSeq: 1,
    myVote: null,
    myAssessment: null,
    myReport: null,
    reports: null,
    ...more,
  } as VersionRow;
}

const argument = (id: string, optionId: string, more: Partial<BoardSnapshot["arguments"][number]> = {}): BoardSnapshot["arguments"][number] => ({
  id,
  optionId,
  createdSeq: 1,
  importance: 4,
  importanceVoters: 4,
  deleted: false,
  mergedInto: null,
  changedSeq: 1,
  myVote: null,
  ...more,
});

const source: SourceRow = {
  id: "s1",
  name: MARKERS.sourceText,
  locator: MARKERS.sourceLink,
  link: MARKERS.sourceLink,
  finding: MARKERS.sourceDescription,
  backsUp: "",
  limits: "",
  addedBy: "acct-marker",
  addedByName: MARKERS.username,
  unavailable: false,
  changedSeq: 1,
};

const comment: CommentRow = {
  id: "c1",
  optionId: "yes",
  versionId: null,
  parentId: null,
  authorId: "acct-commenter",
  authorName: MARKERS.username,
  body: MARKERS.comment,
  createdAt: "2026-12-11T12:00:00.000Z",
  resolved: false,
  deleted: false,
  hidden: false,
  changedSeq: 1,
};

/** Yes has a1 (a hidden wording first, then two readable ones) and a deleted a3; No has n1 (whose only wording is deleted) and n2. */
function steelman(): BoardSnapshot {
  return {
    board: { id: "b1", question: QUESTION, closed: false, seq: 9 },
    options: [
      { id: "yes", name: "Yes, open on Sundays", position: 1, deleted: false, changedSeq: 1 },
      { id: "no", name: "No, keep the hours", position: 2, deleted: false, changedSeq: 1 },
    ],
    arguments: [argument("a1", "yes"), argument("a3", "yes", { deleted: true }), argument("n1", "no"), argument("n2", "no")],
    versions: [
      version("v1h", "a1", MARKERS.hiddenWording, { hidden: true, hiddenReason: "spam" }),
      version("v1", "a1", "Families are free on Sundays."),
      version("v1b", "a1", "Sunday is the one free day for many families."),
      version("v3", "a3", MARKERS.deletedArgument),
      version("vn1", "n1", MARKERS.deletedWording, { deleted: true }),
      version("vn2", "n2", "Staff need a day off."),
    ],
    sources: [source],
    order: { arguments: { yes: ["a1", "a3"], no: ["n1", "n2"] }, versions: { a1: ["v1h", "v1", "v1b"] } },
    comments: [comment],
  };
}

describe("what a draft without sources may see", () => {
  test("M4g-7, K-03: for a side, sketchView holds the question, both sides' first wordings, the side's place, and the note, and none of the markers", () => {
    const view = sketchView(steelman(), { option: "no" }, "Think about the staff.");
    expect(view).toEqual({
      question: QUESTION,
      options: [
        { name: "Yes, open on Sundays", arguments: ["Families are free on Sundays."] },
        { name: "No, keep the hours", arguments: ["Staff need a day off."] },
      ],
      side: 2,
      focus: "Think about the staff.",
    });
    const seen = JSON.stringify(view);
    for (const [part, marker] of Object.entries(MARKERS)) expect(seen, part).not.toContain(marker);
    expect(seen).not.toContain("marker");
  });

  test("M4g-7, K-03: for a row, it holds the row's readable wordings with no context, and none of the markers", () => {
    const view = sketchView(steelman(), { argument: "a1" }, null);
    expect(view.row).toEqual([
      { wording: "Families are free on Sundays.", context: "" },
      { wording: "Sunday is the one free day for many families.", context: "" },
    ]);
    expect(view.side).toBeUndefined();
    expect(view.focus).toBeNull();
    const seen = JSON.stringify(view);
    for (const [part, marker] of Object.entries(MARKERS)) expect(seen, part).not.toContain(marker);
  });

  test("M4g-7, K-03: a long steelman is cut to about 30,000 characters from the far side first, and the asker's side stays whole", () => {
    expect(SKETCH_VIEW_MAX).toBe(30_000);
    const board = steelman();
    const long = (n: number) => `Argument ${n} ${"is long ".repeat(60)}`.trim();
    for (let n = 0; n < 60; n++) {
      board.arguments.push(argument(`y${n}`, "yes"), argument(`x${n}`, "no"));
      board.versions.push(version(`vy${n}`, `y${n}`, long(n)), version(`vx${n}`, `x${n}`, long(100 + n)));
    }
    const view = sketchView(board, { option: "yes" }, null);
    const size = JSON.stringify(view).length;
    expect(size).toBeLessThanOrEqual(SKETCH_VIEW_MAX + 2_000);
    expect(view.options[0]!.arguments).toHaveLength(61);
    expect(view.options[1]!.arguments.length).toBeLessThan(61);
    // The far side loses its last arguments first.
    expect(view.options[1]!.arguments[0]).toBe("Staff need a day off.");
    // Asked for the other side, the Yes side is the one cut.
    const other = sketchView(board, { option: "no" }, null);
    expect(other.options[1]!.arguments).toHaveLength(61);
    expect(other.options[0]!.arguments.length).toBeLessThan(61);
  });
});
