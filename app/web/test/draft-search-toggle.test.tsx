// The two drafts in the form, with one button for web search (M4g-8, K-03,
// K-01, K-04): a globe named "Search", not pressed at first, so the cheaper
// draft without sources is the default; Start's face and name follow it; the
// globe's hover is one whole sentence; the running card of a draft without sources shows one step,
// "Writing"; its endings give back its own price; and the byline's hover on
// what it wrote says it read no sources.

import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { JOB_STEPS } from "@steelman/shared";
import type { JobView, VersionAi } from "@steelman/shared";
import { aiHint } from "../src/board/ai-words.ts";
import { ROW_DRAFT_WORDS, SEARCH_ABOUT, SIDE_DRAFT_WORDS, draftChoice } from "../src/board/draft-words.ts";
import { DraftAiForm, DraftStart, SearchToggle } from "../src/board/WordingDraft.tsx";
import { cardLabel, outcomeSentence, stepWords } from "../src/jobs/words.ts";

const WHOLE = /^[A-Z][^]*[a-z]\.$/;
const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();

test("M4g-8, K-03, K-04: Start's face and the kind it starts follow the globe", () => {
  expect(draftChoice({ search: false, price: 1, searchPrice: 10 })).toEqual({ price: 1, research: false });
  expect(draftChoice({ search: true, price: 1, searchPrice: 10 })).toEqual({ price: 10, research: true });
  // Where the service's prices leave the researched kind out, there's no globe, and the form starts the 1-credit draft.
  expect(draftChoice({ search: false, price: 1, searchPrice: undefined, sources: false })).toEqual({ price: 1, research: false });
  // Where they leave the draft without sources out, as before M4g-8, the form starts the researched draft.
  expect(draftChoice({ search: false, price: 10, searchPrice: undefined })).toEqual({ price: 10, research: true });
  const one = renderToString(<DraftStart price={1} balance={12} canBuy={false} sending={false} noteId="n" onStart={() => {}} />);
  expect(one).toContain('aria-label="Start the AI draft for 1 credit."');
  const ten = renderToString(<DraftStart price={10} balance={12} canBuy={false} sending={false} noteId="n" onStart={() => {}} />);
  expect(ten).toContain('aria-label="Start the AI draft for 10 credits."');
});

test("M4g-8, K-03: the form draws the globe, named Search, not pressed, with Start at the cheaper price", () => {
  for (const words of [ROW_DRAFT_WORDS, SIDE_DRAFT_WORDS]) {
    const form = renderToString(<DraftAiForm words={words} price={1} searchPrice={10} note="" onNote={() => {}} onMode={() => {}} onClose={() => {}} onStart={async () => null} />);
    expect(form).toMatch(/<button[^>]*role="switch"[^>]*aria-checked="false"[^>]*aria-label="Search"/);
    expect(form).toContain(`data-tooltip="${words.searchAbout}"`);
    expect(text(form)).toContain("Search");
    expect(form).toMatch(/class="sm-ai-price"[^>]*>1 credit</);
    expect(form).toContain('aria-label="Start the AI draft for 1 credit."');
  }
  // Without the researched kind's price, no globe.
  const none = renderToString(<DraftAiForm price={1} sources={false} note="" onNote={() => {}} onMode={() => {}} onClose={() => {}} onStart={async () => null} />);
  expect(none).not.toContain('role="switch"');
});

test("M4g-8, K-03: the globe pressed says so", () => {
  const pressed = renderToString(<SearchToggle pressed onToggle={() => {}} />);
  expect(pressed).toContain('aria-checked="true"');
  expect(pressed).toContain("Search</span></label>");
});

test("M4g-8, K-03: the globe's hover is one whole sentence", () => {
  expect(SEARCH_ABOUT).toBe("AI also reads the sources, searches the web for more, and checks each one it cites.");
  expect(SEARCH_ABOUT).toMatch(WHOLE);
});

test("M4g-8, K-03: the robots' hints leave sources and search to the globe", () => {
  for (const about of [ROW_DRAFT_WORDS.about, SIDE_DRAFT_WORDS.about]) {
    expect(about).toMatch(WHOLE);
    expect(about).not.toMatch(/source|search/);
  }
});

const sketch = (kind: "wording_sketch" | "argument_sketch", state: JobView["state"], endedReason: string | null = null): JobView => ({
  job: "j1",
  kind,
  board: "b1",
  ...(kind === "wording_sketch" ? { argument: "a1" } : { option: "o1" }),
  revision: state === "done" ? { version: "v9", rev: 1 } : null,
  state,
  step: state === "running" ? "write" : null,
  endedReason,
  price: 1,
  createdAt: "2026-12-15T12:00:00.000Z",
  endedAt: state === "running" ? null : "2026-12-15T12:01:00.000Z",
});

test("M4g-8, K-03: a draft without sources runs one step, Writing", () => {
  for (const kind of ["wording_sketch", "argument_sketch"] as const) {
    expect(JOB_STEPS[kind].map((step) => stepWords(kind, step))).toEqual(["Writing"]);
    expect(cardLabel(sketch(kind, "running"))).toMatch(WHOLE);
  }
  expect(cardLabel(sketch("argument_sketch", "running"))).toBe("The AI argument is being written.");
});

test("M4g-8, K-04: the endings of a draft without sources use M4f-4's and M4g-5's sentences with its own price", () => {
  expect(outcomeSentence(sketch("wording_sketch", "done"))).toBe("AI added a wording at the end of the row.");
  expect(outcomeSentence(sketch("wording_sketch", "failed", "draft_same"))).toBe("AI’s wording matched one already in the row, so it wasn’t posted, and your 1 credit came back.");
  expect(outcomeSentence(sketch("argument_sketch", "done"))).toBe("AI added an argument at the bottom of the side.");
  expect(outcomeSentence(sketch("argument_sketch", "failed", "not_new"))).toBe("AI’s argument repeats one already on this side, so it wasn’t posted, and your 1 credit came back.");
  expect(outcomeSentence(sketch("argument_sketch", "stopped", "stopped_by_person"))).toBe("You stopped the AI draft, and your 1 credit came back.");
});

test("M4g-8, K-01: the byline's hover on a draft without sources says it read this steelman and no sources", () => {
  for (const kind of ["wording_sketch", "argument_sketch"]) {
    const ai: VersionAi = { kind, model: "Gemini 4 Hydrogen", at: "2026-12-15T12:00:00.000Z", counts: { wordings: 7, sources: 0, sourcesRead: 0 } };
    const hint = aiHint("lin_zhao", ai);
    expect(hint).toBe("On Dec 15, 2026, lin_zhao asked AI to write this. It read this steelman and no sources. AI can be wrong, so check it before you vote.");
    for (const one of hint.split(/(?<=\.) (?=[A-Z])/)) expect(one).toMatch(WHOLE);
  }
});
