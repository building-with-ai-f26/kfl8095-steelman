import { describe, expect, test } from "vitest";
import type { BoardSnapshot, CommentRow, SourceRow, VersionRow } from "@steelman/shared";
import { SEARCH_LINE_MAX, searchView } from "../../src/runner/argument-draft.ts";

// What the search step of a side's AI draft may see (K-03, M4g-1;
// plans/ai-buildout.md §6, and the M4g backlog's "One line for each
// argument"). searchView takes the steelman as the job reads it and returns
// only the question, the side's name, one line for each argument on the side
// that isn't deleted and has a wording that isn't hidden or deleted (its
// first wording, cut to 150 characters at a word), and the asker's note.
// Every other part of the steelman holds its own marker string here, and
// none of them may come back.

const MARKERS = {
  context: "MARKER-CONTEXT-7c1",
  secondWording: "MARKER-SECOND-WORDING-7c2",
  hiddenWording: "MARKER-HIDDEN-WORDING-7c3",
  deletedWording: "MARKER-DELETED-WORDING-7c4",
  comment: "MARKER-COMMENT-7c5",
  sourceLink: "https://marker-link-7c6.test/page",
  sourceDescription: "MARKER-SOURCE-DESCRIPTION-7c7",
  username: "marker_user_7c8",
  otherSide: "MARKER-OTHER-SIDE-7c9",
  deletedArgument: "MARKER-DELETED-ARGUMENT-7ca",
  combinedArgument: "MARKER-COMBINED-ARGUMENT-7cb",
  sourceName: "MARKER-SOURCE-NAME-7cc",
  sourceLimits: "MARKER-SOURCE-LIMITS-7cd",
  commentAuthor: "marker_commenter_7ce",
  report: "MARKER-REPORT-NOTE-7cf",
} as const;

const QUESTION = "Should our library open on Sundays?";
const LONG =
  "Sunday is the only day many working parents can bring their children to the library, because weekday opening hours overlap with school runs and late shifts, and Saturday is taken by sports.";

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
    reports: { count: 1, reasons: { spam: 1 }, notes: [MARKERS.report] },
    ...more,
  };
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
  name: MARKERS.sourceName,
  locator: MARKERS.sourceLink,
  link: MARKERS.sourceLink,
  finding: MARKERS.sourceDescription,
  backsUp: "",
  limits: MARKERS.sourceLimits,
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
  authorName: MARKERS.commentAuthor,
  body: MARKERS.comment,
  createdAt: "2026-12-11T12:00:00.000Z",
  resolved: false,
  deleted: false,
  hidden: false,
  changedSeq: 1,
};

/**
 * The Yes side has four arguments: a1 with a hidden wording ranked first, its first readable wording, and a second
 * wording; a2 with one long wording; a3 deleted; a4 combined into a1; and a5, whose only wording is deleted. The No side
 * has one argument. The shared order puts a2 before a1, and a6 (new since the order was published) after them.
 */
function steelman(): BoardSnapshot {
  return {
    board: { id: "b1", question: QUESTION, closed: false, seq: 9 },
    options: [
      { id: "yes", name: "Yes, open on Sundays", position: 1, deleted: false, changedSeq: 1 },
      { id: "no", name: "No", position: 2, deleted: false, changedSeq: 1 },
    ],
    arguments: [
      argument("a1", "yes"),
      argument("a2", "yes"),
      argument("a3", "yes", { deleted: true }),
      argument("a4", "yes", { mergedInto: "a1" }),
      argument("a5", "yes"),
      argument("a6", "yes", { createdSeq: 5 }),
      argument("n1", "no"),
    ],
    versions: [
      version("v1h", "a1", MARKERS.hiddenWording, { hidden: true, hiddenReason: "spam" }),
      version("v1", "a1", "Families are free on Sundays."),
      version("v1b", "a1", MARKERS.secondWording),
      version("v2", "a2", LONG),
      version("v3", "a3", MARKERS.deletedArgument),
      version("v4", "a4", MARKERS.combinedArgument),
      version("v5", "a5", null, { deleted: true }),
      version("v5b", "a5", MARKERS.deletedWording, { deleted: true }),
      version("v6", "a6", "  A   new\nargument  with spaces.  "),
      version("vn", "n1", MARKERS.otherSide),
    ],
    sources: [source],
    order: { arguments: { yes: ["a2", "a1", "a3", "a5"], no: ["n1"] }, versions: { a1: ["v1h", "v1", "v1b"], a2: ["v2"], a5: ["v5", "v5b"], n1: ["vn"] } },
    comments: [comment, { ...comment, id: "c2", optionId: null, versionId: "v1", body: `${MARKERS.comment}-on-wording` }],
  };
}

describe("what the search step may see", () => {
  test("M4g-1, K-03: searchView returns the question, the side's name, one line for each argument in the side's order, and the note, and nothing else", () => {
    const view = searchView(steelman(), "yes", "Look into what families say.");
    expect(Object.keys(view).sort()).toEqual(["lines", "note", "question", "side"]);
    expect(view.question).toBe(QUESTION);
    expect(view.side).toBe("Yes, open on Sundays");
    expect(view.note).toBe("Look into what families say.");
    expect(view.lines).toEqual([
      "Sunday is the only day many working parents can bring their children to the library, because weekday opening hours overlap with school runs and late",
      "Families are free on Sundays.",
      "A new argument with spaces.",
    ]);
  });

  test("M4g-1, K-03: no marker from a context, a second wording, a hidden or deleted wording, a comment, a source, a username, or another side comes back", () => {
    const view = searchView(steelman(), "yes", "Look into what families say.");
    const seen = JSON.stringify(view);
    for (const [part, marker] of Object.entries(MARKERS)) expect(seen, part).not.toContain(marker);
    expect(seen).not.toContain("marker");
  });

  test("M4g-1, K-03: each line is at most 150 characters and cut at a word", () => {
    expect(SEARCH_LINE_MAX).toBe(150);
    const view = searchView(steelman(), "yes", null);
    for (const line of view.lines) expect(line.length).toBeLessThanOrEqual(SEARCH_LINE_MAX);
    const cut = view.lines[0]!;
    expect(LONG.startsWith(cut)).toBe(true);
    expect(LONG[cut.length]).toBe(" ");
    expect(cut).not.toMatch(/\s$/);
  });

  test("M4g-1, K-03: a single word over 150 characters is cut at 150", () => {
    const board = steelman();
    board.versions.find((row) => row.id === "v1")!.wording = "x".repeat(400);
    expect(searchView(board, "yes", null).lines).toContain("x".repeat(SEARCH_LINE_MAX));
  });

  test("M4g-1, K-03: with no note the note is null, and an empty or blank note counts as none", () => {
    expect(searchView(steelman(), "yes", null).note).toBeNull();
    expect(searchView(steelman(), "yes", "   ").note).toBeNull();
  });

  test("M4g-1, K-03: the other side's view holds its own argument and none of the first side's", () => {
    const view = searchView(steelman(), "no", null);
    expect(view).toEqual({ question: QUESTION, side: "No", lines: [MARKERS.otherSide], note: null });
  });

  test("M4g-1, K-03: a side with no argument has no lines", () => {
    const board = steelman();
    board.arguments = board.arguments.filter((row) => row.optionId !== "no");
    expect(searchView(board, "no", null).lines).toEqual([]);
  });

  test("M4g-1, K-03: an option that isn't on the steelman, or is deleted, has no view", () => {
    const board = steelman();
    expect(() => searchView(board, "elsewhere", null)).toThrow();
    board.options[1]!.deleted = true;
    expect(() => searchView(board, "no", null)).toThrow();
  });
});
