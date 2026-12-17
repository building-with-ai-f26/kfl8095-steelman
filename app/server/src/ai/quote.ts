// The quote rule (M4a-1, K-02). A model's "supports" or "partly" stands only
// if its quote is in the saved text word for word, so code, not the model,
// confirms what the verdict rests on. Only spacing is ignored: a quote and the
// text are compared with every whitespace character removed, which also
// covers a space that one side has at a tag's edge and the other lacks.
//
// Marks that are only typed differently count as the same, one character for
// one character, on both sides (December 17): a curly or a straight quotation
// mark or apostrophe, and any kind of hyphen, dash, or minus sign. A mark that
// one side has and the other lacks still fails, so no word, digit, or negation
// can change. Case and other Unicode forms are compared as they are.
//
// One mark may be left out: a bullet right after a colon, where a list's first
// item finishes the line that introduces it. A bullet anywhere else must
// match, so two items of a list are never read as one sentence.
//
// A quote must also start and end on a whole word of the saved text. Without
// that, "safe for children" would be found inside "unsafe for children", and
// dropping a prefix can turn the meaning around. The word floor counts the
// words of the saved text the quote covers, so a word spread out as single
// letters doesn't count as many words.

import { MAX_QUOTE_WORDS, MIN_QUOTE_WORDS } from "./limits.ts";

export type QuoteCheck = "found" | "quote_not_found" | "quote_too_short" | "quote_too_long";

const WORD_CHAR = /^[\p{L}\p{N}\p{M}]$/u;
const SPACE = /\s/u;

export function stripSpace(text: string): string {
  return text.replace(/\s+/gu, "");
}

/** Marks that are typed in more than one way, each put as its plain form. Every one is a single character, so no position moves. */
const SAME_MARK: Readonly<Record<string, string>> = {
  "\u2018": "'", // left single quotation mark
  "\u2019": "'", // right single quotation mark, and the curly apostrophe
  "\u201c": '"', // left double quotation mark
  "\u201d": '"', // right double quotation mark
  "\u2010": "-", // hyphen
  "\u2011": "-", // non-breaking hyphen
  "\u2012": "-", // figure dash
  "\u2013": "-", // en dash
  "\u2014": "-", // em dash
  "\u2015": "-", // horizontal bar
  "\u2212": "-", // minus sign
};

/** The bullets that may be left out after a colon. A hyphen isn't one, because it can be a minus sign. */
const BULLET = /[\u2022\u2023\u25aa\u25cf\u25e6]/u;

/** A text as the rule compares it, with the place in the text of each character kept. */
function flatten(text: string, { skipBullets }: { skipBullets: boolean }): { flat: string; at: number[] } {
  const kept: string[] = [];
  const at: number[] = [];
  for (let k = 0; k < text.length; k += 1) {
    const char = text[k]!;
    if (SPACE.test(char)) continue;
    if (skipBullets && BULLET.test(char) && kept.at(-1) === ":") continue;
    kept.push(SAME_MARK[char] ?? char);
    at.push(k);
  }
  return { flat: kept.join(""), at };
}

function countWords(text: string): number {
  return text.match(/\S+/gu)?.length ?? 0;
}

/** True when the whole character that ends just before `index` is a letter, a digit, or a mark. */
function wordCharBefore(text: string, index: number): boolean {
  if (index <= 0) return false;
  const low = text.charCodeAt(index - 1);
  const from = low >= 0xdc00 && low <= 0xdfff && index >= 2 ? index - 2 : index - 1;
  return WORD_CHAR.test(String.fromCodePoint(text.codePointAt(from)!));
}

/** True when the whole character that starts at `index` is a letter, a digit, or a mark. */
function wordCharAt(text: string, index: number): boolean {
  if (index >= text.length) return false;
  return WORD_CHAR.test(String.fromCodePoint(text.codePointAt(index)!));
}

/**
 * Every place the quote stands in the saved text as whole words, as [start, end) positions in the saved text. Bullets
 * are compared first, and only a quote that isn't found so is looked for with the bullets after colons left out.
 */
export function quoteSpans(quote: string, saved: string): [number, number][] {
  const asWritten = spansOf(quote, saved, { skipBullets: false });
  return asWritten.length > 0 ? asWritten : spansOf(quote, saved, { skipBullets: true });
}

function spansOf(quote: string, saved: string, rule: { skipBullets: boolean }): [number, number][] {
  const needle = flatten(quote, rule).flat;
  if (needle === "") return [];
  const { flat, at } = flatten(saved, rule);
  const startsWithWord = wordCharAt(needle, 0);
  const endsWithWord = wordCharBefore(needle, needle.length);
  const spans: [number, number][] = [];
  for (let k = flat.indexOf(needle); k !== -1; k = flat.indexOf(needle, k + 1)) {
    const start = at[k]!;
    const end = at[k + needle.length - 1]! + 1;
    if (startsWithWord && wordCharBefore(saved, start)) continue;
    if (endsWithWord && wordCharAt(saved, end)) continue;
    spans.push([start, end]);
  }
  return spans;
}

export function findQuote(quote: string, saved: string): boolean {
  return quoteSpans(quote, saved).length > 0;
}

/** The length is checked first: a quote too short to carry a claim, or as long as the page, is dropped even if it is there. */
export function checkQuote(quote: string, saved: string): QuoteCheck {
  const words = countWords(quote);
  if (words < MIN_QUOTE_WORDS) return "quote_too_short";
  if (words > MAX_QUOTE_WORDS) return "quote_too_long";
  const spans = quoteSpans(quote, saved);
  if (spans.length === 0) return "quote_not_found";
  return spans.some(([start, end]) => countWords(saved.slice(start, end)) >= MIN_QUOTE_WORDS) ? "found" : "quote_too_short";
}
