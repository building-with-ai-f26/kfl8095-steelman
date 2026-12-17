// Your statistics on Your account (L-09, M3d-14): the counts the service
// works out, said as plain sentences (rule 13). Wikipedia's
// Special:Contributions says it the same way, "A user with 15,156 edits."
// (checked Nov 25). Like GitHub's contribution count and Stack Overflow's
// profile stats (from memory), each figure is a number of things you did, and
// a zero is shown too, quieter, so the lines keep their places. A new account
// sees one sentence instead of a list of zeros.
//
// Since M7-6 the page draws them as tiles (the builder, Dec 16: "less of sentences and more graphical"), and each
// sentence is its tile's hint and what a screen reader hears.

import type { AccountStatistics } from "@steelman/shared";

export const NOTHING_YET = "You haven’t written anything yet.";

export interface StatisticLine {
  name: "arguments" | "wordings" | "sources" | "comments" | "boards" | "nothing";
  text: string;
  /** Nothing of this kind yet, so the line is drawn quieter. */
  zero: boolean;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "and 3 of them are in their option’s top three." for many, "and it is in its option’s top three." for one. */
function andOfThem(total: number, some: number, words: { it: string; itNot: string; one: string; many: string; none: string }): string {
  if (total === 1) return some === 1 ? words.it : words.itNot;
  if (some === 0) return words.none;
  return some === 1 ? `1 of them ${words.one}` : `${some} of them ${words.many}`;
}

export function statisticLines(s: AccountStatistics): StatisticLine[] {
  if (s.arguments + s.wordings + s.sources + s.comments + s.boards === 0) return [{ name: "nothing", text: NOTHING_YET, zero: true }];
  const top = { it: "it is in its option’s top three", itNot: "it isn’t in its option’s top three", one: "is in its option’s top three", many: "are in their option’s top three", none: "none of them are in their option’s top three" };
  const lead = { it: "it leads its row", itNot: "it doesn’t lead its row", one: "leads its row", many: "lead their row", none: "none of them lead their row" };
  return [
    {
      name: "arguments",
      text: s.arguments === 0 ? "You haven’t written an argument yet." : `You wrote ${plural(s.arguments, "argument", "arguments")}, and ${andOfThem(s.arguments, s.argumentsInTopThree, top)}.`,
      zero: s.arguments === 0,
    },
    {
      name: "wordings",
      text: s.wordings === 0 ? "You haven’t written a wording yet." : `You wrote ${plural(s.wordings, "wording", "wordings")}, and ${andOfThem(s.wordings, s.wordingsLeading, lead)}.`,
      zero: s.wordings === 0,
    },
    { name: "sources", text: s.sources === 0 ? "You haven’t added a source yet." : `You added ${plural(s.sources, "source", "sources")}.`, zero: s.sources === 0 },
    { name: "comments", text: s.comments === 0 ? "You haven’t written a comment yet." : `You wrote ${plural(s.comments, "comment", "comments")}.`, zero: s.comments === 0 },
    { name: "boards", text: s.boards === 0 ? "You haven’t taken part in a board yet." : `You took part in ${plural(s.boards, "board", "boards")}.`, zero: s.boards === 0 },
  ];
}

/** The most hexagons that fit on one line of a tile at 320 px; more are drawn as a bar. */
export const MOST_HEXAGONS = 14;

/** How many of a person's arguments are in their option's top three, or of their wordings lead their row. */
export interface Share {
  some: number;
  of: number;
}

export interface StatisticTile {
  name: Exclude<StatisticLine["name"], "nothing">;
  value: string;
  label: string;
  /** The same count as a full sentence, from statisticLines. */
  text: string;
  zero: boolean;
  share: Share | null;
}

const LABELS: Record<StatisticTile["name"], [one: string, many: string]> = {
  arguments: ["Argument", "Arguments"],
  wordings: ["Wording", "Wordings"],
  sources: ["Source", "Sources"],
  comments: ["Comment", "Comments"],
  boards: ["Board", "Boards"],
};

/** One tile for each of the five counts, or none for a new account. */
export function statisticTiles(s: AccountStatistics): StatisticTile[] {
  const some = { arguments: s.argumentsInTopThree, wordings: s.wordingsLeading };
  return statisticLines(s).flatMap(({ name, text, zero }) => {
    if (name === "nothing") return [];
    const count = s[name];
    const share = (name === "arguments" || name === "wordings") && !zero ? { some: some[name], of: count } : null;
    return [{ name, value: count.toLocaleString("en-US"), label: LABELS[name][count === 1 ? 0 : 1], text, zero, share }];
  });
}

/** How much of the bar is filled, in percent: never empty when there are some, and never full unless it's all of them. */
export function barPercent({ some, of }: Share): number {
  if (some === 0 || some === of) return some === 0 ? 0 : 100;
  return Math.min(95, Math.max(5, Math.round((some / of) * 100)));
}
