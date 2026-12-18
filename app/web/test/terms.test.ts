// The terms page (M-11): its address, and its words. Every paragraph and list
// item a person reads is one or more whole sentences (AGENTS.md rule 13), and
// the age it states is the privacy page's. The numbers it states about credits
// are checked against the code that sets them in test/terms-numbers.test.ts,
// because the web app may not import the server.

import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { readLink } from "../src/links.ts";
import { changesWithTransition } from "../src/paging.ts";
import { Privacy } from "../src/Privacy.tsx";
import { Terms } from "../src/Terms.tsx";

/** Markup as a reader sees it: no tags, React's markers removed, and entities read back. */
function plain(html: string): string {
  return html
    .replace(/<!-- -->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .replace(/ ([.,])/g, "$1")
    .trim();
}

/** Each paragraph and list item of the page, as a reader sees it, apart from the date at the top. */
function blocks(): string[] {
  const html = renderToString(createElement(Terms));
  const found = [...html.matchAll(/<(p|li)(?: [^>]*)?>([\s\S]*?)<\/\1>/g)].filter((match) => !match[0].includes("sm-legal-date"));
  return found.map((match) => plain(match[2]!));
}

test("M-11: /terms is the terms page, and it changes with the page transition as the privacy page does", () => {
  expect(readLink("/terms")).toEqual({ kind: "terms" });
  expect(readLink("/terms/")).toEqual({ kind: "terms" });
  expect(changesWithTransition("/terms")).toBe(true);
});

test("M-11: every paragraph and list item of the terms is whole sentences, with no fragments strung together", () => {
  const all = blocks();
  expect(all.length).toBeGreaterThan(40);
  for (const block of all) {
    // Starts with a capital (or a quotation mark before one) and ends with a full stop.
    expect(block, block).toMatch(/^[“"]?[A-Z]/);
    expect(block, block).toMatch(/\.$/);
    // No clauses strung together with semicolons or middle dots.
    expect(block, block).not.toMatch(/[;·]/);
  }
});

test("M-11: the terms date themselves, as the privacy page does", () => {
  expect(renderToString(createElement(Terms))).toMatch(/Updated \w+ \d{1,2}, \d{4}/);
});

test("M-11, M-07: the terms' minimum age is the age the privacy page gives", () => {
  const privacy = plain(renderToString(createElement(Privacy))).match(/Steelman isn’t for children under (\d+)\./);
  const terms = plain(renderToString(createElement(Terms))).match(/You must be at least (\d+) years old to use Steelman\./);
  expect(privacy?.[1]).toBeDefined();
  expect(terms?.[1]).toBe(privacy?.[1]);
});

test("M-11: the terms say AI can be wrong, that it is labelled, and that a draft is the asker's to answer for", () => {
  const page = plain(renderToString(createElement(Terms)));
  expect(page).toContain("AI can be wrong.");
  expect(page).toContain("An AI draft posts at once under your name, so you answer for it as you do for what you write yourself.");
  expect(page).toContain("Credits have no cash value.");
});
