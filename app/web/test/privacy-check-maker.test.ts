// The privacy page names the evidence check's maker (K-02, M-07; plans/ai-buildout.md
// §8). The builder decided on December 16, 2026: "Use Haiku for checks." So the
// check's text goes to Anthropic through OpenRouter, and so do the drafts' checks
// of the sources they cite. The drafts' own models aren't decided, so their
// sentences still say "the company that makes the AI model". The Product Page's
// privacy page says the same.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { Privacy } from "../src/Privacy.tsx";

const SENTENCES = [
  "For the evidence check, that company is Anthropic, which makes Claude Haiku 5.5.",
  "AI drafts check each source they cite in the same way, so Anthropic also receives each draft, its steelman's question and side, and the text of the sources it cites.",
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

test("K-02, M-07: the app's privacy page names Anthropic as the maker of the evidence check's model", () => {
  const text = plain(renderToString(createElement(Privacy)));
  for (const sentence of SENTENCES) expect(text).toContain(sentence);
});

test("K-02, M-07: the Product Page's privacy page names Anthropic in the same words", async () => {
  const text = plain(await readFile(join(import.meta.dirname, "..", "..", "..", "docs", "privacy.html"), "utf8"));
  for (const sentence of SENTENCES) expect(text).toContain(sentence);
});
