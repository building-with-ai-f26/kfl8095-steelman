// The privacy page's sentence on a draft with Search off (M4g-8, M-07, K-03),
// drafted for the builder: it sends OpenRouter the question, each option's
// name, the first wording of every visible argument, the row's visible
// wordings for a row's draft, and the note (server/src/runner/sketch.ts
// sketchView), and no source text and no search query. The Product Page's
// privacy page says the same, after the sentences on drafts.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { Privacy } from "../src/Privacy.tsx";

const SENTENCE =
  "When you ask AI for a draft with Search off, Steelman sends OpenRouter the steelman's question, each option's name, the first wording of every visible argument, the row's visible wordings when the draft is for a row, and your note if you wrote one, and it sends no source text and no search queries.";
/** The sentence it follows, the last on a new argument's search (M4g-6). */
const BEFORE = "the first line of each argument on that side, and your note, so the search provider receives those queries.";

const plain = (html: string) =>
  html
    .replace(/<!-- -->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;|’/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

test("M4g-8, M-07, K-03: it is one whole sentence", () => {
  expect(SENTENCE).toMatch(/^[A-Z][^.?!]*[a-z]\.$/);
});

test("M4g-8, M-07, K-03: the app's privacy page holds it after the sentences on drafts", () => {
  const text = plain(renderToString(createElement(Privacy)));
  expect(text).toContain(SENTENCE);
  expect(text.indexOf(SENTENCE)).toBeGreaterThan(text.indexOf(BEFORE));
});

test("M4g-8, M-07, K-03: the Product Page's privacy page holds it after the sentences on drafts", async () => {
  const text = plain(await readFile(join(import.meta.dirname, "..", "..", "..", "docs", "privacy.html"), "utf8"));
  expect(text).toContain(SENTENCE);
  expect(text.indexOf(SENTENCE)).toBeGreaterThan(text.indexOf(BEFORE));
});
