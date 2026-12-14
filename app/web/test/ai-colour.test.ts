/// <reference types="node" />
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, expect, test } from "vitest";

// The AI's ochre (K-01, M-04, M4f-5; the builder's decision of Dec 12). --sm-ai draws every robot, the dotted edge of
// Check and Start, and the left rule of a quoted passage, so it needs 3:1 against each background it is drawn on (WCAG
// 2.2, 1.4.11 non-text contrast). The darkest of them is the AI card's tint, and the hover fill of the add form's
// toggle (--sm-soft) is darker still, so both are pinned with a little margin. Text beside the ochre is set in
// --sm-ai-ink, which needs 4.5:1 on the tint (1.4.3). The ratios are worked out here from tokens.css itself, so the
// token can't drift back to a lighter shade.

const tokensFile = join(import.meta.dirname, "../../../docs/design/tokens.css");
let tokens = "";
beforeAll(async () => {
  tokens = await readFile(tokensFile, "utf8");
});

/** A colour token's hex value from tokens.css. */
function token(name: string): string {
  const value = tokens.match(new RegExp(`${name}:\\s*(#[0-9a-f]{3,6})\\s*;`, "i"))?.[1];
  if (!value) throw new Error(`tokens.css has no hex value for ${name}`);
  return value;
}

/** WCAG 2.2's relative luminance of a #rgb or #rrggbb colour. */
function luminance(hex: string): number {
  const digits = hex.slice(1);
  const full = digits.length === 3 ? [...digits].map((d) => d + d).join("") : digits;
  const [r, g, b] = [0, 2, 4].map((i) => {
    const channel = parseInt(full.slice(i, i + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** WCAG 2.2's contrast ratio between two colours. */
function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

test("M4f-5, K-01, M-04: the contrast sums match WCAG's own examples", () => {
  expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
  expect(contrast("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
});

test("M4f-5, K-01, M-04: the AI's ochre has at least 3.2:1 on white, the AI tint, the AI hover fill, and a card", () => {
  const ai = token("--sm-ai");
  for (const background of ["#ffffff", token("--sm-card"), token("--sm-ai-tint"), token("--sm-ai-hover"), token("--sm-panel")]) {
    expect(contrast(ai, background), `--sm-ai ${ai} on ${background}`).toBeGreaterThanOrEqual(3.2);
  }
});

test("M4f-5, K-01, M-04: the AI's ochre keeps 3:1 on the gray hover fill behind the add form's AI toggle", () => {
  expect(contrast(token("--sm-ai"), token("--sm-soft"))).toBeGreaterThanOrEqual(3);
});

test("M4f-5, K-01, M-04: the AI's text colour keeps 4.5:1 on the AI tint and stays apart from the ochre", () => {
  const ink = token("--sm-ai-ink");
  expect(contrast(ink, token("--sm-ai-tint"))).toBeGreaterThanOrEqual(4.5);
  expect(contrast(ink, token("--sm-ai-hover"))).toBeGreaterThanOrEqual(4.5);
  // The ink is the darker of the two, by enough that text and its icon read as two colours.
  expect(luminance(ink)).toBeLessThan(luminance(token("--sm-ai")));
  expect(contrast(ink, token("--sm-ai"))).toBeGreaterThanOrEqual(1.8);
});
