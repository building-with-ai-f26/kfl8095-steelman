// The privacy page's sentences about the free credits going to each email
// address once (K-04, M-07; the builder's decision of December 18): after an
// account is deleted, Steelman keeps a scrambled form of its address that
// can't be turned back into the address, only so the free credits aren't given
// twice (migration 0041). Both copies of the page say it in the same words.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { Privacy } from "../src/Privacy.tsx";

const SENTENCES = [
  "When your account gets its free credits, Steelman keeps a scrambled form of your email address that can't be turned back into the address.",
  "Steelman keeps it after you delete your account too, only so that the same address doesn't get the free credits twice.",
];

/** The page's text, as a reader sees it, with curly apostrophes made straight. */
const plain = (html: string) =>
  html
    .replace(/<!-- -->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;|’/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

test("K-04, M-07: the app's privacy page says how long it keeps the scrambled address, and why", () => {
  expect(plain(renderToString(createElement(Privacy)))).toContain(SENTENCES.join(" "));
});

test("K-04, M-07: the Product Page's privacy page says the same", async () => {
  expect(plain(await readFile(join(import.meta.dirname, "..", "..", "..", "docs", "privacy.html"), "utf8"))).toContain(SENTENCES.join(" "));
});
