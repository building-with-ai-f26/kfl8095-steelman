/// <reference types="node" />
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, expect, test } from "vitest";

// The AI tint a little whiter (the builder's note of Dec 16, M7-1; K-01, M-05): the request card and every card AI wrote
// share --sm-ai-tint, which moves from #f3efe7 toward white and still reads apart from a person's white card. The
// ochre's ratio on the tint that tokens.css states in its comment is the one worked out from the colours themselves.

const tokensFile = join(import.meta.dirname, "../../../docs/design/tokens.css");
let tokens = "";
beforeAll(async () => {
  tokens = await readFile(tokensFile, "utf8");
});

function token(name: string): string {
  const value = tokens.match(new RegExp(`${name}:\\s*(#[0-9a-f]{3,6})\\s*;`, "i"))?.[1];
  if (!value) throw new Error(`tokens.css has no hex value for ${name}`);
  return value;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const channel = parseInt(hex.slice(i, i + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

test("M7-1, K-01, M-05: the AI tint is whiter than before and still apart from a person's white card", () => {
  const tint = token("--sm-ai-tint");
  expect(luminance(tint)).toBeGreaterThan(luminance("#f3efe7"));
  expect(contrast(tint, token("--sm-card"))).toBeGreaterThanOrEqual(1.04);
  // Still warm: red above blue, so it reads as the AI's paper and not as a grey.
  expect(parseInt(tint.slice(1, 3), 16) - parseInt(tint.slice(5, 7), 16)).toBeGreaterThanOrEqual(5);
});

test("M7-1, K-01, M-04: the ratios tokens.css states for the ochre and the switch's track on the tint are the true ones", () => {
  const tint = token("--sm-ai-tint");
  const stated = tokens.match(/--sm-ai:[^;]+;\s*\/\*[^*]*?([0-9.]+):1 on --sm-ai-tint/)?.[1];
  expect(Number(stated)).toBeCloseTo(contrast(token("--sm-ai"), tint), 2);
  expect(contrast(token("--sm-ai"), tint)).toBeGreaterThanOrEqual(3.2);
  // The Search switch's off track (--sm-wire) on the AI form needs 3:1 (WCAG 1.4.11).
  expect(contrast(token("--sm-wire"), tint)).toBeGreaterThanOrEqual(3);
});
