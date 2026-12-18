// What people may send: the length limits and shapes of the things they
// write. The browser uses these for its forms and the server checks every
// request against them, so the two can't disagree (plans/architecture.md §7).
//
// Everything people write is plain text. Nothing here accepts HTML, and the
// server refuses what is too long rather than quietly cutting it.

import { z } from "zod";

/** Most characters allowed in each field. These are the prototype's `maxlength` values. */
export const LIMITS = {
  question: 200,
  optionName: 80,
  wording: 500,
  context: 700,
  sourceName: 120,
  /** A link, so as long as real addresses get (the builder, Nov 15: the form asks only for a link). */
  sourceLocator: 2000,
  sourceFinding: 500,
  sourceBacksUp: 300,
  sourceLimits: 300,
} as const;

/** Most characters in a comment (M3b-8). Not in the prototype's LIMITS: the prototype's comment box has no maxlength. */
export const COMMENT_MAX = 1000;

/**
 * Most characters in a space's name and about text (G-03, M3d-17): the prototype's `maxlength` values. Apart from
 * LIMITS, which holds a board's, so the service refuses a longer one before any space screen exists (M3d-19).
 */
export const SPACE_LIMITS = { name: 40, about: 120 } as const;

/** A board has between two and four options. */
export const OPTIONS_PER_BOARD = { min: 2, max: 4 } as const;

/** Tidies text the way the prototype does: any run of spaces or line breaks becomes one space, and the ends are trimmed. */
export function cleanText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * An email address in its one form (L-01, L-04; build plan M3d-32): its ends trimmed, Unicode NFKC applied, and its
 * case lowered, in the same order as the database's unique index, lower(normalize(email, NFKC)). So "Dana@X.edu",
 * " dana@x.edu", and a full-width "ｄana@x.edu" are one address, and one account. Gmail's dotted and plus-tagged forms
 * of one mailbox stay separate addresses.
 */
export function emailAddress(text: string): string {
  return text.trim().normalize("NFKC").toLowerCase();
}

/** Text that must be there: tidied first, then measured. */
const required = (max: number) => z.string().transform(cleanText).pipe(z.string().min(1).max(max));

/** Text that may be left empty: tidied first, then measured. */
const optional = (max: number) => z.string().transform(cleanText).pipe(z.string().max(max));

export const questionInput = required(LIMITS.question);
export const optionNameInput = required(LIMITS.optionName);
export const wordingInput = required(LIMITS.wording);
export const contextInput = optional(LIMITS.context);
/** A space's name, which it needs, and its about text, which may be left empty (G-03), tidied as a board's text is. */
export const spaceNameInput = required(SPACE_LIMITS.name);
export const spaceAboutInput = optional(SPACE_LIMITS.about);

/** Most characters in a steelman's context (I-09, M7-2): as many as a wording. Not in LIMITS, as COMMENT_MAX isn't. */
export const QUESTION_CONTEXT_MAX = 500;

/** The bidirectional control characters: embeddings, overrides, isolates, and the direction marks. */
const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/g;

/**
 * Tidies a steelman's context (I-09): unlike a wording, its line breaks are kept, so a reading's link can have a
 * line of its own. Within each line, runs of spaces become one and the line's ends are trimmed; more than one empty
 * line in a row becomes one; and the ends of the whole text are trimmed. The characters that reorder how text is drawn
 * are removed, so a link's text can't show another address than its own (the second reader, Dec 17).
 */
export function cleanQuestionContext(text: string): string {
  return text
    .replace(BIDI_CONTROLS, "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** A steelman's context, which may be empty: empty means it has none. */
export const questionContextInput = z.string().transform(cleanQuestionContext).pipe(z.string().max(QUESTION_CONTEXT_MAX));

/** A comment's text: its line breaks are kept and only its ends are trimmed, unlike a wording's (M3b-8). */
export const commentBodyInput = z
  .string()
  .transform((text) => text.replace(/\r\n?/g, "\n").trim())
  .pipe(z.string().min(1).max(COMMENT_MAX));

/**
 * A piece of evidence. `strictObject`: a field nobody defined is refused, not
 * ignored. The form asks for a link, a title (`name`), and an optional
 * description (`finding`); the API still takes any text as `locator`, and
 * shows only an http or https one as a link (`webLink`).
 */
export const sourceInput = z.strictObject({
  name: required(LIMITS.sourceName),
  locator: optional(LIMITS.sourceLocator),
  finding: optional(LIMITS.sourceFinding),
  backsUp: optional(LIMITS.sourceBacksUp),
  limits: optional(LIMITS.sourceLimits),
});
export type SourceInput = z.infer<typeof sourceInput>;

/**
 * Where a source can be found is free text: a link, or a citation such as
 * "Chapter 3, page 41". It is shown as a link only when the whole of it is an
 * http or https address. Anything else, `javascript:` included, stays plain
 * text, so it can never become something a click runs.
 *
 * @returns The address to link to, or null to show the text as it is.
 */
export function webLink(locator: string): string | null {
  return /^https?:\/\/[^\s/]\S*$/i.test(locator) ? locator : null;
}

// IDs are made by the app (shared/src/ids.ts), but they arrive in links and
// requests, so their shape is checked like any other input.
export const boardIdInput = z.string().regex(/^[A-Za-z0-9_-]{12}$/);
export const itemIdInput = z.string().regex(/^[A-Za-z0-9_-]{20}$/);

/** A username: 3 to 20 letters, digits, or underscores. Capitals are allowed but don't count: names are kept in lower case. */
export const USERNAME = { min: 3, max: 20, pattern: /^[A-Za-z0-9_]+$/ } as const;

/** Names nobody may take, so no one can pose as the system (architecture §2, "Links and IDs"). */
export const RESERVED_USERNAMES: readonly string[] = [
  "deleted_account",
  "steelman",
  "admin",
  "administrator",
  "moderator",
  "mod",
  "staff",
  "support",
  "system",
  "official",
  "root",
];

/** Whether a username may be picked: the right shape, and not reserved. Whether someone already has it is the server's question. */
export function isAllowedUsername(username: string): boolean {
  return username.length >= USERNAME.min && username.length <= USERNAME.max && USERNAME.pattern.test(username) && !RESERVED_USERNAMES.includes(username.toLowerCase());
}

/**
 * How the names of the starter steelman's example people begin (M-09). A username someone picks has no dot in it, so no
 * person's name can begin this way, and a name that does says plainly that it is an example.
 */
export const EXAMPLE_PREFIX = "example.";

/** Whether an account's ID or username is one of the starter steelman's example people. */
export function isExamplePerson(name: string): boolean {
  return name.startsWith(EXAMPLE_PREFIX);
}
