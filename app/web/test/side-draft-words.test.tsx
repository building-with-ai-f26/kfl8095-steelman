// The side's AI draft on the board (M4g-5, K-03, K-04, A-03): the robot's hint
// on the side's form, the AI form's field and Start, the running card's name,
// the landing's announcement, a refused start, each way an argument draft
// ends on the progress card, and the byline's hover on an argument AI wrote.
// Every line a person reads is one whole plain sentence (AGENTS.md rule 13),
// for one and many pages and citations, and Start's face carries the price.

import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import type { JobView, VersionAi } from "@steelman/shared";
import { aiHint } from "../src/board/ai-words.ts";
import { SIDE_DRAFT_WORDS, SIDE_LANDED, sideDraftRefusal } from "../src/board/draft-words.ts";
import { DraftAiForm, DraftRunningCard, DraftStart } from "../src/board/WordingDraft.tsx";
import { outcomeSentence } from "../src/jobs/words.ts";

const WHOLE = /^[A-Z“][^]*[a-z”)]\.$/;

const job = (state: JobView["state"], endedReason: string | null = null, price = 10): JobView => ({
  job: "j1",
  kind: "argument_draft",
  board: "b1",
  option: "o1",
  revision: state === "done" ? { version: "v9", rev: 1 } : null,
  state,
  step: state === "running" ? "search" : null,
  endedReason,
  price,
  createdAt: "2026-12-12T12:00:00.000Z",
  endedAt: state === "running" ? null : "2026-12-12T12:01:00.000Z",
});

test("M4g-5, K-03: the robot's hint on the side's form is one whole sentence that says what AI does", () => {
  expect(SIDE_DRAFT_WORDS.about).toBe("AI reads the arguments on this side, looks for a reason none of them makes, and writes it with sources it could open and check.");
  expect(SIDE_DRAFT_WORDS.about).toMatch(WHOLE);
});

test("M4g-5, K-03: the side's AI form has its one field, named as the row says, and Start's face is right for 10 credits", () => {
  expect(SIDE_DRAFT_WORDS.fieldLabel).toBe("What should it look into? (optional)");
  expect(SIDE_DRAFT_WORDS.fieldName).toBe("What AI should look into (optional)");
  const form = renderToString(<DraftAiForm words={SIDE_DRAFT_WORDS} price={10} note="" onNote={() => {}} onMode={() => {}} onClose={() => {}} onStart={async () => null} />);
  expect(form).toContain('aria-label="AI draft of a new argument"');
  expect(form).toContain("What should it look into? (optional)");
  expect(form).toContain('aria-label="What AI should look into (optional)"');
  expect(form).toContain('maxLength="200"');
  expect(form).toContain('aria-label="How to add the argument"');
  expect(form).toContain(SIDE_DRAFT_WORDS.about);
  const start = renderToString(<DraftStart price={10} balance={12} canBuy={false} sending={false} noteId="n" onStart={() => {}} />);
  expect(start.replace(/<[^>]+>/g, "").replace(/\s+/g, " ")).toContain("Start · 10 credits");
});

test("M4g-5, K-03: the running card is named for the argument it drafts, with the byline as its title", () => {
  const card = renderToString(<DraftRunningCard words={SIDE_DRAFT_WORDS} job={job("running")} name="lin_zhao" focus="the costs" stopping={false} onStop={() => {}} />);
  expect(card).toContain('aria-label="lin_zhao’s AI is drafting a new argument."');
  expect(card).toContain("lin_zhao’s AI");
  expect(card).toContain("“the costs”");
  expect(SIDE_DRAFT_WORDS.runningLabel(null)).toBe("Your AI is drafting a new argument.");
});

test("M4g-5, A-03: the landing's announcement adds what the progress card doesn't say, in one sentence", () => {
  expect(SIDE_LANDED).toBe("The new argument starts with no votes.");
  expect(SIDE_LANDED).toMatch(WHOLE);
});

test("M4g-5, K-03: a refused start is said in one sentence for the side", () => {
  expect(sideDraftRefusal({ status: "refused", reason: "already_drafting" }, 10)).toBe("Your AI is already drafting an argument for this side.");
  expect(sideDraftRefusal({ status: "refused", reason: "option_deleted" }, 10)).toBe("This option was deleted, so AI can’t draft an argument for it.");
  expect(sideDraftRefusal("not_found", 10)).toBe("Steelman can’t draft an argument for this side.");
  expect(sideDraftRefusal({ status: "refused", reason: "short", price: 10, balance: 4 }, 10)).toBe("This costs 10 credits, and you have 4.");
  expect(sideDraftRefusal({ status: "queue_refused", job: "j1" }, 10)).toBe("Steelman couldn’t start the AI draft, and your 10 credits came back.");
  for (const said of [sideDraftRefusal("invalid", 10), sideDraftRefusal({ status: "refused", reason: "draft_hourly_limit", limit: 5 }, 10)]) expect(said).toMatch(WHOLE);
});

test("M4g-5, K-03, K-04: each way an argument draft ends is said in one sentence that says the credits came back once", () => {
  const cases: [JobView, string][] = [
    [job("done"), "AI added an argument at the bottom of the side."],
    [job("stopped", "stopped_by_person"), "You stopped the AI draft, and your 10 credits came back."],
    [job("failed", "nothing_found"), "AI’s search found no page it could read, so it wrote no argument, and your 10 credits came back."],
    [job("failed", "no_citation"), "AI found no source that supports a new argument, so it wrote none, and your 10 credits came back."],
    [job("failed", "not_new"), "AI’s argument repeats one already on this side, so it wasn’t posted, and your 10 credits came back."],
    [job("failed", "option_gone"), "The option was deleted, so AI’s argument wasn’t posted, and your 10 credits came back."],
    [job("failed", "no_longer_allowed"), "You can no longer add to this steelman, so AI’s argument wasn’t posted, and your 10 credits came back."],
    [job("failed", "ai_turned_off"), "AI was turned off here, so AI’s argument wasn’t posted, and your 10 credits came back."],
    [job("failed", "ran_too_long"), "AI took too long to write an argument, and your 10 credits came back."],
    [job("cancelled", "ai_off_reader"), "You turned your AI off before the draft started, and your 10 credits came back."],
  ];
  for (const reason of ["draft_unusable", "refused", "failed", "over_cap", "error"]) cases.push([job("failed", reason), "AI couldn’t write an argument, and your 10 credits came back."]);
  for (const [ended, sentence] of cases) {
    expect(outcomeSentence(ended)).toBe(sentence);
    expect(sentence).toMatch(WHOLE);
    expect(sentence.split("came back").length).toBeLessThanOrEqual(2);
  }
});

const argumentAi = (counts: VersionAi["counts"]): VersionAi => ({ kind: "argument_draft", model: "Claude Haiku 5.5", at: "2026-12-12T12:00:00.000Z", counts });

test("M4g-5, K-01: the byline's hover on an argument AI wrote says what it searched and cites, for one and many pages and citations", () => {
  const base = { wordings: 0, sources: 0, sourcesRead: 0, searches: 1 };
  const cases: [number, number, string][] = [
    [5, 2, "Claude Haiku 5.5 searched the web, read 5 pages, and cites the 2 that its evidence check found to support this wording."],
    [5, 1, "Claude Haiku 5.5 searched the web, read 5 pages, and cites the 1 that its evidence check found to support this wording."],
    [1, 1, "Claude Haiku 5.5 searched the web, read 1 page, and cites the 1 that its evidence check found to support this wording."],
  ];
  for (const [read, kept, sentence] of cases) {
    const hint = aiHint("lin_zhao", argumentAi({ ...base, newPagesRead: read, citationsKept: kept }));
    expect(hint).toBe(`On Dec 12, 2026, lin_zhao asked AI to write this. ${sentence} AI can be wrong, so read the sources before you vote.`);
    for (const one of hint.split(/(?<=\.) (?=[A-Z])/)) expect(one).toMatch(WHOLE);
  }
});
