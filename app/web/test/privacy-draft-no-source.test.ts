// The privacy page's sentence on a draft with Search on that finds no source
// (M-07, K-03; the builder's decision of December 21): the same job then asks
// for a draft without sources, so OpenRouter also gets what a draft with
// Search off sends. It follows the sentences on drafts with Search on, and the
// sentence on a draft with Search off comes right after it. The Product Page's
// privacy page says the same, and both carry the day it was added.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { Privacy } from "../src/Privacy.tsx";

const SENTENCE = "When a draft with Search on finds no source to use, Steelman also sends what it sends for a draft with Search off.";
const BEFORE = "the first line of each argument on that side, and your note, so the search provider receives those queries. ";
const AFTER = " When you ask AI for a draft with Search off, Steelman sends OpenRouter ";

const plain = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;|’/g, "'").replace(/\s+/g, " ");

test("M-07, K-03: both privacy pages say what a draft that finds no source sends, between the drafts with Search on and off, and carry the same date", async () => {
  for (const html of [renderToString(createElement(Privacy)), await readFile(join(import.meta.dirname, "..", "..", "..", "docs", "privacy.html"), "utf8")]) {
    const text = plain(html);
    expect(text).toContain(`${BEFORE}${SENTENCE}${AFTER}`);
    expect(text).toContain("Updated December 21, 2026");
  }
});
