// The reading rule (M4a-1, K-02): whether what was fetched is enough to judge.
// A paywall or a sign-in wall usually answers with a normal page, so "it
// opened" isn't enough. A sign-in page, a page that holds only a preview, and
// a page with almost no text each count as not read, with their own reason,
// so a model is never asked to judge an article nobody could read
// (ai-buildout.md §4, "When something goes wrong").
//
// A page's metadata may say that it isn't free to read and describe only the
// subscription, while the page holds the whole article. Such a page is read
// when its own data states the article's length and its text is that long. When
// that is unclear it stays turned away, because a preview judged as the article
// is worse than an article turned away.

import { createHash } from "node:crypto";
import type { Fetched } from "./fetch-source.ts";
import { htmlToText, tidy, type PageText } from "./html-text.ts";
import { MAX_TEXT_BYTES, MIN_PROSE_LINE_WORDS, MIN_STATED_WORDS, MIN_TEXT_CHARS, WHOLE_ARTICLE_SHARES, type NotReadReason } from "./limits.ts";

/** Hosts that only ever serve a sign-in page. */
export const SIGN_IN_HOSTS: readonly string[] = ["accounts.google.com", "login.microsoftonline.com", "login.live.com", "appleid.apple.com", "login.yahoo.com"];

const SIGN_IN_PATH = /(^|\/)(login|log-in|log_in|signin|sign-in|sign_in|sso|auth|authorize|authenticate)(\/|\.|$)/i;
const SIGN_IN_TITLE = /\b(sign|log)[\s-]?in\b|\blogin\b/i;

/** A line that asks the reader to pay or sign up, so it isn't part of the article. */
const OFFER_LINE = /\bsubscri(be|ber|bers|bing|ption|ptions)\b|\bnewsletters?\b|\bsign up\b/i;

/** Words that say the rest of the article is behind a wall. */
const WALL = /\bsubscribers[ -]only\b|\bfor subscribers\b|\b(continue|keep|finish) reading\b|\balready (a|an) (subscriber|member)\b|\b(unlock|read|get|view) the (full|rest of the|whole|entire) (article|story)\b|\bunlock this (article|story)\b/i;

/** Text this short beside a password field means the form is the page. */
const SHORT_FORM_PAGE_CHARS = 1500;

export type ReadOptions = {
  /** Turns a PDF into text. Without it, a PDF is a kind this reader can't open. */
  pdfToText?: (body: Uint8Array) => Promise<string>;
};

type Saved = { text: string; sha256: string; textBytes: number; cut: boolean };

/** textChars is the length of the body the reading rule judged, before the cut and without the title, and 0 when nothing was fetched or converted. */
export type ReadResult =
  | ({ read: true; textChars: number; htmlCut: boolean; finalUrl: string; contentType: string } & Saved)
  | ({ read: false; reason: NotReadReason; detail: string; textChars: number; finalUrl: string; contentType: string } & (Saved | { text: ""; sha256: null; textBytes: 0; cut: false }));

/** Decodes a page with the character set its header names, else its own meta tag, else UTF-8. */
export function decodeBody(bytes: Uint8Array, contentType: string): string {
  const labels: string[] = [];
  const fromHeader = /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType)?.[1];
  if (fromHeader) labels.push(fromHeader);
  const head = Buffer.from(bytes.subarray(0, 1024)).toString("latin1");
  const fromMeta = /<meta[^>]{0,200}?charset\s*=\s*["']?([\w.:-]+)/i.exec(head)?.[1];
  if (fromMeta) labels.push(fromMeta);
  for (const label of [...labels, "utf-8"]) {
    try {
      return new TextDecoder(label).decode(bytes);
    } catch {
      // An unknown label: try the next one.
    }
  }
  return new TextDecoder().decode(bytes);
}

/** Whether a page that says it isn't free to read holds the whole article anyway, going by the length its own data states. */
function holdsWholeArticle(page: PageText): boolean {
  if (page.htmlCut || page.statedWords < MIN_STATED_WORDS || WALL.test(page.text)) return false;
  const countWords = (line: string) => line.split(/\s+/).filter((word) => word !== "").length;
  const words = page.text
    .split("\n")
    .filter((line) => !OFFER_LINE.test(line))
    .map(countWords)
    .filter((count) => count >= MIN_PROSE_LINE_WORDS)
    .reduce((sum, count) => sum + count, 0);
  return words >= page.statedWords * WHOLE_ARTICLE_SHARES.least && words <= page.statedWords * WHOLE_ARTICLE_SHARES.most;
}

/** Why a page that opened still isn't enough to judge, or null when it is. */
export function judgePage(page: PageText, finalUrl: string): { reason: NotReadReason; detail: string } | null {
  const url = new URL(finalUrl);
  const signIn = { reason: "sign_in" as const, detail: "The page is a sign-in page, so the source itself wasn't read." };
  if (SIGN_IN_HOSTS.includes(url.hostname) || SIGN_IN_PATH.test(url.pathname)) return signIn;
  const titleSaysSignIn = SIGN_IN_TITLE.test(page.title);
  if (page.signals.passwordField && (titleSaysSignIn || page.text.length < SHORT_FORM_PAGE_CHARS)) return signIn;
  if (page.signals.emailOnlyForm && titleSaysSignIn) return signIn;
  if (page.signals.notFree && !holdsWholeArticle(page)) return { reason: "preview", detail: "The page says it isn't free to read, so it likely holds only a preview." };
  if (page.text.length < MIN_TEXT_CHARS) {
    return { reason: "too_little_text", detail: `The page has ${page.text.length} characters of text, which is under the minimum of ${MIN_TEXT_CHARS}.` };
  }
  return null;
}

/** Cuts text to a number of UTF-8 bytes without splitting a character. */
export function cutToBytes(text: string, maxBytes: number): { text: string; bytes: number; cut: boolean } {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= maxBytes) return { text, bytes: bytes.length, cut: false };
  let end = maxBytes;
  // Step back over continuation bytes to the start of the character that would be split.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return { text: new TextDecoder().decode(bytes.subarray(0, end)), bytes: end, cut: true };
}

/** The saved text is exactly what is hashed, shown to a model, and searched for quotes. */
function save(title: string, body: string): Saved {
  const whole = title === "" ? body : `${title}\n${body}`;
  const { text, bytes, cut } = cutToBytes(whole, MAX_TEXT_BYTES);
  return { text, sha256: createHash("sha256").update(text, "utf8").digest("hex"), textBytes: bytes, cut };
}

function isPdf(fetched: { contentType: string; body: Uint8Array }): boolean {
  return /^application\/pdf\b/i.test(fetched.contentType.trim()) || Buffer.from(fetched.body.subarray(0, 5)).toString("latin1") === "%PDF-";
}

export async function readSource(fetched: Fetched, options: ReadOptions = {}): Promise<ReadResult> {
  const where = { finalUrl: fetched.finalUrl, contentType: fetched.contentType };
  const nothing = { text: "", sha256: null, textBytes: 0, cut: false } as const;
  if (!fetched.ok) return { read: false, reason: fetched.reason, detail: fetched.detail, textChars: 0, ...where, ...nothing };


  if (isPdf(fetched)) {
    if (!options.pdfToText) return { read: false, reason: "unsupported_kind", detail: "The source is a PDF, and no PDF converter was given.", textChars: 0, ...where, ...nothing };
    const text = tidy(await options.pdfToText(fetched.body));
    const saved = save("", text);
    if (text.length < MIN_TEXT_CHARS) {
      return { read: false, reason: "no_text_layer", detail: `The PDF has ${text.length} characters of text, so it is likely a scan with no text layer.`, textChars: text.length, ...where, ...saved };
    }
    return { read: true, textChars: text.length, htmlCut: false, ...where, ...saved };
  }

  const decoded = decodeBody(fetched.body, fetched.contentType);
  const plain = /^text\/plain\b/i.test(fetched.contentType.trim());
  const page: PageText = plain
    ? { title: "", text: tidy(decoded), htmlCut: false, statedWords: 0, signals: { passwordField: false, emailOnlyForm: false, notFree: false } }
    : htmlToText(decoded);
  const saved = page.title === "" && page.text === "" ? nothing : save(page.title, page.text);
  const verdict = judgePage(page, fetched.finalUrl);
  if (verdict) return { read: false, ...verdict, textChars: page.text.length, ...where, ...saved };
  return { read: true, textChars: page.text.length, htmlCut: page.htmlCut, ...where, ...(saved as Saved) };
}
