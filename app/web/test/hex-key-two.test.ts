import { describe, expect, test } from "vitest";
import { KEY_PIN, KEY_TAIL, KEY_X, articulationKey, importanceKey } from "../src/board/texture.ts";
import type { HexTokens } from "../src/board/texture.ts";

// The importance key's two-hexagon minimum (B-06, asked for on Nov 29). A
// column with a single row keeps that row's hexagon and adds a pinpoint, the
// least important end of the scale, at the hairline's end, so the key reads
// as an axis. Columns with two or more rows are unchanged.

/** The tokens in docs/design/tokens.css. */
const TOKENS: HexTokens = { cell: 18, fill: 0.04, size: 0.92, sparse: 0.04, floor: 0.15, curve: 1.8, ink: "#242424" };
const FULL = TOKENS.cell * TOKENS.size;
const PIN = FULL * KEY_PIN;

describe("B-06: the importance key shows at least two hexagons", () => {
  test("B-06: one row gives its own hexagon and a pinpoint KEY_TAIL px below it, joined by the hairline 3 px clear of each", () => {
    const key = importanceKey([{ y: 120, imp: 1 }], TOKENS, 90, 600)!;
    expect(key.hexes).toEqual([
      { x: KEY_X, y: 120, r: FULL },
      { x: KEY_X, y: 120 + KEY_TAIL, r: PIN },
    ]);
    expect(key.lines).toEqual([{ y1: 120 + FULL + 3, y2: 120 + KEY_TAIL - PIN - 3 }]);
    expect(key.caption).toBeCloseTo(120 - FULL - 8 - 90);
  });

  test("B-06: the pinpoint stays inside a short key, and never closer to the row's hexagon than the hairline needs", () => {
    // The key ends 60 px below the row, so the pinpoint moves up to sit 2 px inside its end.
    expect(importanceKey([{ y: 120, imp: 1 }], TOKENS, 90, 180)!.hexes[1]).toEqual({ x: KEY_X, y: 180 - PIN - 2, r: PIN });
    // A key that ends right under the row still gets its pinpoint, with room for a short hairline.
    const cramped = importanceKey([{ y: 120, imp: 1 }], TOKENS, 90, 130)!;
    expect(cramped.hexes[1]!.y).toBe(120 + FULL + 3 + 8 + 3 + PIN);
    expect(cramped.lines).toHaveLength(1);
  });

  test("B-06: a key without a height places the pinpoint KEY_TAIL px below, and the least important row's own size is kept", () => {
    const key = importanceKey([{ y: 50, imp: 0 }], TOKENS, 90)!;
    expect(key.hexes.map((hex) => hex.r)).toEqual([PIN, PIN]);
    expect(key.hexes[1]!.y).toBe(50 + KEY_TAIL);
  });

  test("B-06: two or more rows add nothing, and no rows still give no key", () => {
    const key = importanceKey([{ y: 100, imp: 1 }, { y: 200, imp: 0.5 }], TOKENS, 90, 600)!;
    expect(key.hexes.map((hex) => hex.y)).toEqual([100, 200]);
    expect(importanceKey([], TOKENS, 90, 600)).toBeNull();
  });

  test("B-07: the articulation key never shows a single hexagon, since a row with one wording has no key", () => {
    expect(articulationKey([{ x: 6, art: 4 }], TOKENS, 600, 110)).toBeNull();
    expect(articulationKey([{ x: 6, art: 4 }, { x: 300, art: 1 }], TOKENS, 600, 110)!.hexes).toHaveLength(2);
  });
});
