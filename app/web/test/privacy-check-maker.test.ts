// The privacy page names the companies that make AI's models (K-02, K-03, M-07;
// plans/ai-buildout.md §8). The builder decided on December 16, 2026: "Use Haiku
// for checks." and, for the drafts, "Stick with Gemini for now." The evaluation's
// rows show that OpenRouter sent Claude Haiku 5.5's requests to Anthropic, to
// Microsoft's cloud, and to Google's, so the page says that too. The Product
// Page's privacy page says the same.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { Privacy } from "../src/Privacy.tsx";

const SENTENCES = [
  "For the evidence check, that company is Anthropic, which makes Claude Haiku 5.5.",
  "OpenRouter may send the text to Microsoft or Google instead, because their clouds also run that model.",
  "AI drafts check each source they cite in the same way, so one of these companies also receives each draft, its steelman's question and side, and the text of the sources it cites.",
  "Gemini 4 Hydrogen, which Google makes, writes every AI draft, with Search on or off, so OpenRouter passes what it receives for a draft to Google.",
  "None of these requests holds your email or your account details.",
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

test("K-02, K-03, M-07: the app's privacy page names the companies that receive AI's requests", () => {
  const text = plain(renderToString(createElement(Privacy)));
  for (const sentence of SENTENCES) expect(text).toContain(sentence);
});

test("K-02, K-03, M-07: the Product Page's privacy page names them in the same words", async () => {
  const text = plain(await readFile(join(import.meta.dirname, "..", "..", "..", "docs", "privacy.html"), "utf8"));
  for (const sentence of SENTENCES) expect(text).toContain(sentence);
});
