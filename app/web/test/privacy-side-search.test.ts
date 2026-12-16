// The privacy page's sentence on a new argument (M-07, K-03, M4g-6), drafted
// for the builder: a side's AI draft sends OpenRouter the question, the
// option's name, and the first line of each of the option's arguments, and
// its search provider receives the queries the model writes from them. The
// Product Page's privacy page says the same.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { Privacy } from "../src/Privacy.tsx";

const SENTENCES = [
  "When you ask AI for a new argument, Steelman sends the steelman's question, the option's name, and the first line of each argument for that option to OpenRouter and the model's maker.",
  "The model searches the web with queries it writes from them, so the search provider receives those queries.",
];

const plain = (html: string) =>
  html
    .replace(/<!-- -->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;|’/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

test("M4g-6, M-07, K-03: each is one whole sentence", () => {
  for (const sentence of SENTENCES) expect(sentence).toMatch(/^[A-Z][^.?!]*[a-z]\.$/);
});

test("M4g-6, M-07, K-03: the app's privacy page holds the sentences, one after the other", () => {
  expect(plain(renderToString(createElement(Privacy)))).toContain(SENTENCES.join(" "));
});

test("M4g-6, M-07, K-03: the Product Page's privacy page holds the same sentences", async () => {
  expect(plain(await readFile(join(import.meta.dirname, "..", "..", "..", "docs", "privacy.html"), "utf8"))).toContain(SENTENCES.join(" "));
});
