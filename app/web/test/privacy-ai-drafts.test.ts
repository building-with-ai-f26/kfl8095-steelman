// The privacy page's two sentences about AI drafts (M-07, K-03, M4f-5),
// drafted for the builder to approve: what a draft sends to OpenRouter and
// the model's maker, and that a wording AI wrote shows who asked for it and
// keeps which job wrote it. The Product Page's privacy page says the same two.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { Privacy } from "../src/Privacy.tsx";

const SENTENCES = [
  "When you ask AI for a clearer wording, Steelman sends OpenRouter the steelman's question, the option's name, the row's visible wordings and their context, your note if you wrote one, the text of up to 10 sources that the top three wordings cite, and the text of up to 3 web pages the search finds. OpenRouter passes them to the company that makes the AI model. Neither receives your email or your account details.",
  "A wording AI wrote shows who asked for it. Steelman keeps a record of the AI job that wrote it, even after the wording is deleted. If the person who asked deletes their account, the wording shows deleted_account instead of their name, and the record of the job stays.",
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

test("M4f-5, M-07, K-03: the app's privacy page holds the AI draft's two sentences", () => {
  const text = plain(renderToString(createElement(Privacy)));
  for (const sentence of SENTENCES) expect(text).toContain(sentence);
});

test("M4f-5, M-07, K-03: the Product Page's privacy page holds the same two sentences", async () => {
  const text = plain(await readFile(join(import.meta.dirname, "..", "..", "..", "docs", "privacy.html"), "utf8"));
  for (const sentence of SENTENCES) expect(text).toContain(sentence);
});

test("M4f-5, M-07, K-03: the number of sources the sentence names is the runner's own limit", async () => {
  const runner = await readFile(join(import.meta.dirname, "..", "..", "server", "src", "runner", "wording-draft.ts"), "utf8");
  const most = /export const MAX_DRAFT_SOURCES = (\d+);/.exec(runner)?.[1];
  expect(most).toBeDefined();
  expect(SENTENCES[0]).toContain(`up to ${most} sources`);
});
