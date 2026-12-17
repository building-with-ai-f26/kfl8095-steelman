// Your statistics as tiles (M7-6, L-09): the builder, Dec 16, "Make them less of sentences and more graphical." Each
// tile has a number and a short label, and the full sentence statisticLines() says is its hint and its name.

import { expect, test } from "vitest";
import type { AccountStatistics } from "@steelman/shared";
import { MOST_HEXAGONS, barPercent, statisticLines, statisticTiles } from "../src/statistics.ts";

const ZERO: AccountStatistics = { arguments: 0, argumentsInTopThree: 0, wordings: 0, wordingsLeading: 0, sources: 0, comments: 0, boards: 0 };
const MANY: AccountStatistics = { arguments: 4, argumentsInTopThree: 3, wordings: 1200, wordingsLeading: 6, sources: 1, comments: 0, boards: 2 };

test("M7-6, L-09: each tile has its number, a one-word label, and its sentence", () => {
  const tiles = statisticTiles(MANY);
  expect(tiles.map((tile) => [tile.name, tile.value, tile.label, tile.zero])).toEqual([
    ["arguments", "4", "Arguments", false],
    ["wordings", "1,200", "Wordings", false],
    ["sources", "1", "Source", false],
    ["comments", "0", "Comments", true],
    ["boards", "2", "Boards", false],
  ]);
  expect(tiles.map((tile) => tile.text)).toEqual(statisticLines(MANY).map((line) => line.text));
});

test("M7-6, L-09: only arguments and wordings have a share, and a count of none has none to draw", () => {
  expect(statisticTiles(MANY).map((tile) => tile.share)).toEqual([{ some: 3, of: 4 }, { some: 6, of: 1200 }, null, null, null]);
  expect(statisticTiles({ ...ZERO, boards: 1 }).map((tile) => tile.share)).toEqual([null, null, null, null, null]);
});

test("M7-6, L-09: a new account has no tiles", () => {
  expect(statisticTiles(ZERO)).toEqual([]);
});

test("M7-6, L-09: the bar's share is never drawn empty when there is some, or full when it isn't", () => {
  expect(MOST_HEXAGONS).toBeGreaterThanOrEqual(10);
  expect(barPercent({ some: 0, of: 40 })).toBe(0);
  expect(barPercent({ some: 1, of: 1000 })).toBe(5);
  expect(barPercent({ some: 10, of: 40 })).toBe(25);
  expect(barPercent({ some: 999, of: 1000 })).toBe(95);
  expect(barPercent({ some: 40, of: 40 })).toBe(100);
});
