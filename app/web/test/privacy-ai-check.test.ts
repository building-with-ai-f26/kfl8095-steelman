// The privacy page's three sentences about the AI evidence check (M-07, K-02,
// M4e-7), drafted for the builder to approve: what goes to OpenRouter and the
// model's maker, who sees a check and who asked for it, and how long a source's
// text is kept. The Product Page's privacy page says the same three.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { SOURCE_TEXT_KEPT_DAYS } from "@steelman/shared";
import { Privacy } from "../src/Privacy.tsx";

const SENTENCES = [
  "When you ask for an AI evidence check, Steelman sends the wording, its steelman's question and side, and the text of its sources to OpenRouter, which passes them to the company that makes the AI model. Neither receives your email or your account details.",
  "Everyone who can see a wording sees its AI check, including who asked for it.",
  `Steelman opens the links people cite from its own servers and keeps the text it read for ${SOURCE_TEXT_KEPT_DAYS} days. Then it deletes the text and keeps the page's address, status, type, and size, and a fingerprint of the text.`,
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

test("M4e-7, M-07, K-02: the app's privacy page holds the evidence check's three sentences", () => {
  const text = plain(renderToString(createElement(Privacy)));
  for (const sentence of SENTENCES) expect(text).toContain(sentence);
});

test("M4e-7, M-07, K-02: the Product Page's privacy page holds the same three sentences", async () => {
  const text = plain(await readFile(join(import.meta.dirname, "..", "..", "..", "docs", "privacy.html"), "utf8"));
  for (const sentence of SENTENCES) expect(text).toContain(sentence);
});
