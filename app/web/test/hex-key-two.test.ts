import { describe, expect, test } from "vitest";
import { KEY_PIN, KEY_TAIL, KEY_X, articulationKey, importanceKey } from "../src/board/texture.ts";
import type { HexTokens } from "../src/board/texture.ts";

// The importance key's two-hexagon minimum (B-06, asked for on Nov 29). A
// column with a single row keeps that row's hexagon and adds the end of the
// scale the row isn't at, at the hairline's end, so the key reads as an axis.
// A row below the middle of the scale gets a full hexagon above it, the most
// important end, and any other row gets a pinpoint below it, the least
// important end. Columns with two or more rows are unchanged.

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

  test("B-06: a key without a height places the pinpoint KEY_TAIL px below a row at the middle of the scale, and the row's own size is kept", () => {
    const key = importanceKey([{ y: 50, imp: 0.5 }], TOKENS, 90)!;
    expect(key.hexes.map((hex) => hex.r)).toEqual([FULL * (KEY_PIN + (1 - KEY_PIN) * 0.5), PIN]);
    expect(key.hexes[1]!.y).toBe(50 + KEY_TAIL);
  });

  test("B-06: a lone row at level 0 gets a full hexagon KEY_TAIL px above it, never two equal pinpoints, and the caption sits above the full one", () => {
    const key = importanceKey([{ y: 300, imp: 0 }], TOKENS, 90, 600)!;
    expect(key.hexes).toEqual([
      { x: KEY_X, y: 300 - KEY_TAIL, r: FULL },
      { x: KEY_X, y: 300, r: PIN },
    ]);
    expect(key.lines).toEqual([{ y1: 300 - KEY_TAIL + FULL + 3, y2: 300 - PIN - 3 }]);
    expect(key.caption).toBeCloseTo(300 - KEY_TAIL - FULL - 8 - 90);
  });

  test("B-06: a lone row below the middle of the scale gets the full hexagon above it, and a row at the middle gets the pinpoint below it", () => {
    const low = importanceKey([{ y: 300, imp: 0.49 }], TOKENS, 90, 600)!;
    expect(low.hexes.map((hex) => [hex.y, hex.r])).toEqual([[300 - KEY_TAIL, FULL], [300, FULL * (KEY_PIN + (1 - KEY_PIN) * 0.49)]]);
    const middle = importanceKey([{ y: 300, imp: 0.5 }], TOKENS, 90, 600)!;
    expect(middle.hexes.map((hex) => hex.y)).toEqual([300, 300 + KEY_TAIL]);
    expect(middle.hexes[1]!.r).toBe(PIN);
  });

  test("B-06: the full hexagon above a low row stays 2 px inside the key's top, and never closer to the row's hexagon than the hairline needs", () => {
    // The row sits 80 px down, so the full hexagon moves down to sit 2 px inside the key's top.
    expect(importanceKey([{ y: 80, imp: 0 }], TOKENS, 90, 600)!.hexes[0]).toEqual({ x: KEY_X, y: FULL + 2, r: FULL });
    // A row right under the key's top still gets its full hexagon, with room for a short hairline.
    const cramped = importanceKey([{ y: 40, imp: 0 }], TOKENS, 90, 600)!;
    expect(cramped.hexes[0]!.y).toBe(40 - PIN - 3 - 8 - 3 - FULL);
    expect(cramped.lines).toHaveLength(1);
    expect(cramped.caption).toBeNull();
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
