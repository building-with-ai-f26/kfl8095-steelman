// The words for each way a source can end with no verdict (K-02; the
// builder's decision of December 21), in one place: what the check's panel
// says under the source's name, and what the progress card (jobs/words.ts) and
// the robot (board/check-words.ts) say when every source of a check ended that
// way. The keys are CHECK_ENDINGS's (shared/src/check.ts), where the service
// sorts the same words.

import type { SharedEnding } from "@steelman/shared";

interface Words {
  /** In the panel, under the source's name: one or more whole sentences. */
  inPanel: string;
  /** The opening of a sentence about a check's only source, and about every source of a check with several. */
  one: string;
  every: string;
}

export const ENDING_WORDS: Readonly<Record<string, Words>> = {
  no_link: { inPanel: "It has no link, so AI couldn’t read it.", one: "The source has no link", every: "No source has a link" },
  not_a_web_address: { inPanel: "It has no web link, so AI couldn’t read it.", one: "The source has no web link", every: "No source has a web link" },
  address_refused: { inPanel: "Steelman doesn’t open this kind of address, so AI couldn’t read it.", one: "Steelman doesn’t open the source’s kind of address", every: "Steelman doesn’t open any source’s kind of address" },
  too_many_redirects: { inPanel: "The link redirects too many times, so AI couldn’t read it.", one: "The link redirects too many times", every: "Every source’s link redirects too many times" },
  dead_link: { inPanel: "The link is dead.", one: "The link is dead", every: "Every source’s link is dead" },
  blocked: { inPanel: "The site turned AI’s reader away.", one: "The site turned AI’s reader away", every: "Every source’s site turned AI’s reader away" },
  // A slow page, or a check that ran out of time before it could read or judge this source (server/src/runner/check.ts).
  timeout: {
    inPanel: "The site took too long to answer, or the check ran out of time, so AI couldn’t judge it.",
    one: "The site took too long to answer, or the check ran out of time",
    every: "Every source’s site took too long to answer, or the check ran out of time",
  },
  server_error: { inPanel: "The site had an error, so AI couldn’t read it.", one: "The site had an error", every: "Every source’s site had an error" },
  http_error: { inPanel: "The site refused the request, so AI couldn’t read it.", one: "The site refused the request", every: "Every source’s site refused the request" },
  too_big: { inPanel: "The file is too big for AI to read.", one: "The file is too big for AI to read", every: "Every source’s file is too big for AI to read" },
  unsupported_kind: { inPanel: "AI can’t read this kind of file.", one: "AI can’t read the source’s kind of file", every: "AI can’t read any source’s kind of file" },
  no_text_layer: { inPanel: "The file holds no text AI can read. It may be a scanned page.", one: "The file holds no text AI can read", every: "No source’s file holds text AI can read" },
  sign_in: { inPanel: "The page asks readers to sign in or pay, so AI couldn’t read it.", one: "The page asks readers to sign in or pay", every: "Every source’s page asks readers to sign in or pay" },
  preview: { inPanel: "AI could read only a preview, which isn’t enough to judge.", one: "AI could read only a preview", every: "AI could read only a preview of each source" },
  too_little_text: { inPanel: "The page holds too little text for AI to judge.", one: "The page holds too little text for AI to judge", every: "Every source’s page holds too little text for AI to judge" },
  // The check's cost cap left no room to judge this page (server/src/runner/check.ts). When that is every source's
  // ending, nothing was spent, so each page alone is too long for the cap.
  cost: { inPanel: "The check reached its cost limit, so AI couldn’t judge it.", one: "The page is too long for AI to check", every: "Every source’s page is too long for AI to check" },
  fetcher_failed: { inPanel: "Steelman’s reader didn’t answer, so AI couldn’t read it.", one: "Steelman’s reader didn’t answer", every: "Steelman’s reader didn’t answer" },
  unavailable: { inPanel: "It’s marked unavailable, so AI didn’t read it.", one: "The source is marked unavailable", every: "Every source is marked unavailable" },
  not_enough: { inPanel: "AI found too little in this source to judge it.", one: "AI found too little in the source to judge it", every: "AI found too little in each source to judge it" },
  quote_dropped: { inPanel: "AI’s quote isn’t in this source’s text, so its verdict was dropped.", one: "AI’s quote isn’t in the source’s text", every: "AI’s quotes aren’t in the sources’ text" },
};

/** The words for an ending, or null for one this page doesn't know. */
export const endingWords = (ending: string | null | undefined): Words | null => (typeof ending === "string" && Object.hasOwn(ENDING_WORDS, ending) ? ENDING_WORDS[ending]! : null);

/**
 * Why a check gave no verdict, with what it cost, said once: the cause every source shares, or that AI couldn't judge any.
 * "Judge", not "read": AI may have read every source and found each not enough to judge, or had each quote dropped.
 */
export function noVerdictSentence(why: SharedEnding | undefined, cost: "your credit came back" | "the check cost nothing"): string {
  const words = endingWords(why?.ending);
  return `${!words || !why ? "AI couldn’t judge any source" : why.sources === 1 ? words.one : words.every}, so ${cost}.`;
}
