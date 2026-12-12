// A side's AI draft (K-03, M4g; plans/ai-buildout.md §6, and the M4g
// backlog's "One line for each argument"). M4g-1 builds only what the search
// step may see; the job itself, its four steps, and its save come with M4g-3.
//
// What the search may see. The search step's request leaves our hands for
// OpenRouter, the model's maker, and the search provider, so it carries as
// little of the steelman as can steer a search: the question, the side's
// name, one line for each argument on the side, and the asker's note.
// searchView builds exactly that from the steelman as the job reads it, and
// every step that searches is given its answer and nothing else. It never
// passes on a context, a second wording, a hidden or deleted wording, a
// comment, a source, a vote, a name, or another side's argument.
//
// One line for each argument: for each argument on the side that isn't
// deleted or combined away, in the side's shared order, its first wording
// that isn't hidden or deleted (the one the row shows first), with its runs
// of spaces made one and cut to 150 characters at a word. An argument whose
// every wording is hidden or deleted gives no line.

import { DRAFT_FOCUS_MAX } from "@steelman/shared";
import type { BoardSnapshot } from "@steelman/shared";

/** The most characters in one argument's line. */
export const SEARCH_LINE_MAX = 150;

/** Everything the search step may be given about the steelman. */
export interface SearchView {
  question: string;
  /** The option's name. */
  side: string;
  /** One line for each argument on the side, in the side's order. */
  lines: string[];
  /** The asker's note, trimmed and cut to 200 characters, or null when they gave none. */
  note: string | null;
}

/**
 * What the search step may see of the steelman for a draft at the bottom of this option's side. A pure function: it
 * reads only what it is handed. Throws for an option that isn't on the steelman or is deleted, which the job checks
 * before it searches.
 */
export function searchView(steelman: BoardSnapshot, option: string, note: string | null): SearchView {
  const side = steelman.options.find((row) => row.id === option && !row.deleted);
  if (!side) throw new Error("A draft's search needs an option that is on the steelman and not deleted");

  const standing = steelman.arguments.filter((row) => row.optionId === option && !row.deleted && row.mergedInto === null);
  const lines: string[] = [];
  for (const argument of inSharedOrder(standing, steelman.order.arguments[option] ?? [])) {
    const readable = steelman.versions.filter((row) => row.argumentId === argument.id && !row.deleted && !row.hidden && row.wording !== null);
    const first = inSharedOrder(readable, steelman.order.versions[argument.id] ?? [])[0];
    if (first) lines.push(cutAtWord(first.wording!, SEARCH_LINE_MAX));
  }

  // Trimmed, and cut to the route's 200 characters, so no later caller can pass on a longer note.
  const trimmed = (note?.trim() ?? "").slice(0, DRAFT_FOCUS_MAX).trim();
  return { question: steelman.board.question, side: side.name, lines, note: trimmed === "" ? null : trimmed };
}

/** Items in the shared order, with any the order doesn't name yet after them in the order they were added. */
function inSharedOrder<T extends { id: string; createdSeq: number }>(items: T[], order: readonly string[]): T[] {
  const place = new Map(order.map((id, index) => [id, index]));
  const placeOf = (item: T) => place.get(item.id) ?? Number.POSITIVE_INFINITY;
  return [...items].sort((a, b) => placeOf(a) - placeOf(b) || a.createdSeq - b.createdSeq);
}

/** The text with its runs of spaces made one, cut to at most `max` characters at the last space, or at `max` when one word is longer. */
function cutAtWord(text: string, max: number): string {
  const plain = text.replace(/\s+/g, " ").trim();
  if (plain.length <= max) return plain;
  const space = plain.lastIndexOf(" ", max);
  return (space > 0 ? plain.slice(0, space) : plain.slice(0, max)).trimEnd();
}
