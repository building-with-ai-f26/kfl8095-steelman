// The privacy page's sentence on a row draft's search queries (M-07, K-03,
// M4f-10), drafted for the builder: since December 15 a wording draft
// searches the web, so the page says what its queries are written from and
// that the search provider receives them. The Product Page's privacy page
// says the same.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { Privacy } from "../src/Privacy.tsx";

const SENTENCE =
  "When you ask AI for a clearer wording, the model also searches the web with queries made from the steelman's question, the option's name, the first line of the row's first wording, and your note, so the search provider receives those queries.";
/** The sentence it follows, M4f-5's on what a clearer wording sends. */
const BEFORE = "the text of up to 10 sources that the top three wordings cite, and the text of up to 3 web pages the search finds. OpenRouter passes them to the company that makes the AI model. Neither receives your email or your account details.";

/** The page's text, as a reader sees it, with curly apostrophes made straight. */
const plain = (html: string) =>
  html
    .replace(/<!-- -->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;|’/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

test("M4f-10, M-07, K-03: the sentence is one whole sentence", () => {
  expect(SENTENCE).toMatch(/^[A-Z][^.?!]*[a-z]\.$/);
});

test("M4f-10, M-07, K-03: the app's privacy page holds the sentence, after the sentence on what a clearer wording sends", () => {
  const text = plain(renderToString(createElement(Privacy)));
  expect(text).toContain(SENTENCE);
  expect(text.indexOf(SENTENCE)).toBeGreaterThan(text.indexOf(BEFORE));
});

test("M4f-10, M-07, K-03: the Product Page's privacy page holds the same sentence", async () => {
  const text = plain(await readFile(join(import.meta.dirname, "..", "..", "..", "docs", "privacy.html"), "utf8"));
  expect(text).toContain(SENTENCE);
  expect(text.indexOf(SENTENCE)).toBeGreaterThan(text.indexOf(BEFORE));
});
