// The third reader's findings on the drafts' words (M4f-9, M4g-5, M4g-8;
// K-01, K-03): the side's globe says only what a side's draft does, since it
// reads no sources the side already cites; the hover on a draft whose model
// cited no new page doesn't speak of a check that never ran; and the side's
// note is named by the words it shows, its placeholder (WCAG 2.5.3).

import { renderToString } from "react-dom/server";
import { createElement } from "react";
import { expect, test } from "vitest";
import type { VersionAi } from "@steelman/shared";
import { aiHint } from "../src/board/ai-words.ts";
import { ROW_DRAFT_WORDS, SIDE_DRAFT_WORDS } from "../src/board/draft-words.ts";
import { DraftAiForm } from "../src/board/WordingDraft.tsx";

const WHOLE = /^[A-Z][^]*[a-z]\.$/;
const form = (words: typeof ROW_DRAFT_WORDS) => renderToString(createElement(DraftAiForm, { words, price: 1, searchPrice: 10, note: "", onNote: () => {}, onMode: () => {}, onClose: () => {}, onStart: async () => null }));

test("M4g-8, K-03: the row's globe keeps its hover, and the side's globe says only what a side's draft does", () => {
  expect(ROW_DRAFT_WORDS.searchAbout).toBe("AI also reads the sources, searches the web for more, and checks each one it cites.");
  expect(SIDE_DRAFT_WORDS.searchAbout).toBe("AI also searches the web and checks each source it cites.");
  for (const words of [ROW_DRAFT_WORDS, SIDE_DRAFT_WORDS]) {
    expect(words.searchAbout).toMatch(WHOLE);
    expect(form(words)).toContain(`data-tooltip="${words.searchAbout}"`);
  }
  expect(form(SIDE_DRAFT_WORDS)).not.toContain(ROW_DRAFT_WORDS.searchAbout);
});

test("M4g-5, K-03: each form's note is named by the words it shows as its placeholder", () => {
  for (const words of [ROW_DRAFT_WORDS, SIDE_DRAFT_WORDS]) {
    const html = form(words);
    const field = /<textarea[^>]*>/.exec(html)![0];
    expect(field).toContain(`placeholder="${words.fieldLabel}"`);
    expect(field).toContain(`aria-label="${words.fieldLabel}"`);
  }
  expect(SIDE_DRAFT_WORDS.fieldLabel).toBe("What should it look into? (optional)");
});

const ai = (counts: VersionAi["counts"]): VersionAi => ({ kind: "wording_draft", model: "Gemini 4 Hydrogen", at: "2026-12-15T12:00:00.000Z", counts });
const searchSentence = (counts: VersionAi["counts"]) => aiHint("lin_zhao", ai(counts)).split(/(?<=\.) /).find((one) => one.startsWith("It searched"));

test("M4f-9, K-01: a draft whose model cited none of the pages it read says so, and one whose check found none keeps its sentence", () => {
  const base = { wordings: 1, sources: 1, sourcesRead: 1, searches: 1 };
  expect(searchSentence({ ...base, newPagesRead: 3, citations: 0, citationsKept: 0 })).toBe("It searched the web and read 3 pages, but cited none of them.");
  expect(searchSentence({ ...base, newPagesRead: 1, citations: 0, citationsKept: 0 })).toBe("It searched the web and read 1 page, but cited none of them.");
  expect(searchSentence({ ...base, newPagesRead: 3, citations: 2, citationsKept: 0 })).toBe("It searched the web and read 3 pages, but its evidence check found none that supports this wording.");
  // A mark from before this count keeps the sentence it had.
  expect(searchSentence({ ...base, newPagesRead: 3, citationsKept: 0 })).toBe("It searched the web and read 3 pages, but its evidence check found none that supports this wording.");
  expect("It searched the web and read 3 pages, but cited none of them.").toMatch(WHOLE);
});
