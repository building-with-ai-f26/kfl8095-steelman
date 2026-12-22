// The first rules for reading a source (M4a-1, K-02), in one place. These are
// plans/ai-buildout.md §4's rules ("Who fetches what" and "When something goes
// wrong") in their first version. Phase 0 (M4a) measures them on real sources,
// and Phase 3's fetcher service is built from them.

/** Only web addresses are opened. */
export const ALLOWED_SCHEMES: readonly string[] = ["http:", "https:"];

/** Only the two web ports (ai-buildout.md §6). An empty port is the scheme's default. */
export const ALLOWED_PORTS: readonly string[] = ["", "80", "443"];

export type FetchLimits = {
  /** Bytes read from the wire, and again after a compressed body is unpacked. */
  maxBytes: number;
  /** One time limit per try, covering the name lookup, every hop, and the whole body. */
  timeLimitMs: number;
  /** Redirects followed before the source is given up (ai-buildout.md §6). */
  maxRedirects: number;
};

export const FETCH_LIMITS: FetchLimits = {
  maxBytes: 10 * 1024 * 1024,
  timeLimitMs: 20_000,
  maxRedirects: 3,
};

/** A source is tried at most this many times: once more after a timeout, a server error, or a name that didn't resolve. */
export const MAX_TRIES = 2;

/** The page text the scanner looks at. Past this the rest is cut and the result says so. */
export const MAX_HTML_CHARS = 2 * 1024 * 1024;

/** Below this many characters of body text, after spacing is collapsed, a page has too little text to judge. */
export const MIN_TEXT_CHARS = 600;

/**
 * A page that says it isn't free to read is read only when it also states how many words the article has, and holds
 * between these shares of them. Under the first, part of the article is missing. Over the second, so much else is on
 * the page that it may hide the gap.
 */
export const WHOLE_ARTICLE_SHARES = { least: 0.9, most: 1.2 } as const;

/** A stated length under this many words doesn't count: it may be the preview's own, or a preview and a few notes may reach it. */
export const MIN_STATED_WORDS = 800;

/** Below this many words a line is a heading, a link, or a caption, so it isn't counted as part of the article. */
export const MIN_PROSE_LINE_WORDS = 12;

/** The saved text is cut to this many UTF-8 bytes, which bounds what a model is sent. */
export const MAX_TEXT_BYTES = 60_000;

/** A quote shorter than this can't carry a claim. */
export const MIN_QUOTE_WORDS = 8;

/** A quote longer than this is most of the page, not a quote. */
export const MAX_QUOTE_WORDS = 80;

/** The reader's name in each request. It names no project and no person. */
export const USER_AGENT = "Mozilla/5.0 (compatible; source-reader/0.1)";

/** Why a source wasn't read. Each is shown to the builder with a sentence that says more, and is sorted in CHECK_ENDINGS (shared/src/check.ts). */
export const NOT_READ_REASONS = [
  // The address rule.
  "no_link",
  "not_a_web_address",
  "address_refused",
  // Opening the source.
  "too_many_redirects",
  "dead_link",
  "blocked",
  "timeout",
  "server_error",
  "http_error",
  "too_big",
  "unsupported_kind",
  // The reading rule.
  "no_text_layer",
  "sign_in",
  "preview",
  "too_little_text",
] as const;
export type NotReadReason = (typeof NOT_READ_REASONS)[number];
