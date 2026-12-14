// The privacy page's sentence about the two votes on a side's whole case
// (B-10, M-07, M5-4): Steelman keeps the side a person agrees with on each
// steelman and their answer about its case. Both copies of the page say it in
// the same words, and both keep the sentence that says no one is shown which
// votes are yours.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { Privacy } from "../src/Privacy.tsx";

// The app's page lists it as "We keep …" and the Product Page's paragraph, which speaks of Steelman as "It", as "It also
// keeps …": both say the rest in the same words.
const KEPT = "the side you agree with on each steelman and your answer to whether the strongest arguments for its case are represented.";
const NOT_SHOWN = "Your votes and assessments count toward the totals everyone sees, but no one is shown which ones are yours.";

/** The page's text, as a reader sees it, with curly apostrophes made straight. */
const plain = (html: string) =>
  html
    .replace(/<!-- -->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;|’/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

const app = () => plain(renderToString(createElement(Privacy)));
const productPage = async () => plain(await readFile(join(import.meta.dirname, "..", "..", "..", "docs", "privacy.html"), "utf8"));

test("M5-4, B-10, M-07: the app's privacy page says it keeps the side you agree with and your answer, and still says no one sees which votes are yours", () => {
  const text = app();
  expect(text).toContain(`We keep ${KEPT}`);
  expect(text).toContain(NOT_SHOWN);
});

test("M5-4, B-10, M-07: the Product Page's privacy page says the same", async () => {
  expect(await productPage()).toContain(`It also keeps ${KEPT}`);
});

test("M5-4, B-10, M-07: both copies carry the same date", async () => {
  const date = (text: string) => /Updated (\w+ \d{1,2}, \d{4})/.exec(text)?.[1];
  expect(date(app())).toBe("December 13, 2026");
  expect(date(await productPage())).toBe("December 13, 2026");
});
