// The importance key's two-hexagon minimum (B-06, asked for on Nov 29). A
// first column with a single row used to show one hexagon on its key, which
// didn't read as an axis. The key now always shows at least two: the row's
// own hexagon, and the end of the scale the row isn't at, joined by the
// hairline. A row below the middle of the scale gets a full hexagon above it,
// and any other row gets a pinpoint below it.

import type { Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";

/** The least important end's hexagon keeps this share of a full cell (KEY_PIN in board/texture.ts). */
const KEY_PIN = 0.12;

/** The importance key on screen: each hexagon's centre and radius, each line's ends, each row's vote, and the key's box. */
function importanceKeyOnScreen(page: Page) {
  return page.evaluate(() => {
    const key = document.querySelector<HTMLElement>(".sm-hex-vkey");
    if (!key || key.offsetParent === null) return null;
    const box = key.getBoundingClientRect();
    const hexes = [...key.querySelectorAll("polygon")].map((polygon) => {
      const b = polygon.getBoundingClientRect();
      return { y: (b.top + b.bottom) / 2, r: b.height / 2 };
    });
    const lines = [...key.querySelectorAll("line")].map((line) => {
      const b = line.getBoundingClientRect();
      return { y1: b.top, y2: b.bottom };
    });
    const rows = [...key.closest(".sm-column")!.querySelectorAll<HTMLElement>("[data-node]")].map((node) => {
      const b = node.querySelector('.sm-vote[data-axis="v"]')!.getBoundingClientRect();
      return (b.top + b.bottom) / 2;
    });
    return { hexes, lines, rows, top: box.top, bottom: box.bottom, hidden: key.getAttribute("aria-hidden"), pointer: getComputedStyle(key).pointerEvents };
  });
}

/** The full cell's radius, from the design tokens. */
function full(page: Page): Promise<number> {
  return page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    return parseFloat(style.getPropertyValue("--sm-hex-cell")) * parseFloat(style.getPropertyValue("--sm-hex-size"));
  });
}

/** A new board of Maya's with the given arguments for Yes and No, opened in her browser. */
async function openBoardWith(board: TestBoard, page: Page, yes: number, no: number, important: "none" | "No" = "none"): Promise<void> {
  const maya = board.api("maya.chen");
  const { board: id } = (await maya.post("/api/boards", { question: "Should the pod meet on Fridays?", options: ["Yes", "No"] })) as { board: string };
  const snapshot = (await maya.get(`/api/boards/${id}`)) as { options: { id: string; position: number }[] };
  const [yesOption, noOption] = [...snapshot.options].sort((a, b) => a.position - b.position);
  for (const [option, count] of [[yesOption!, yes], [noOption!, no]] as const) {
    for (let n = 0; n < count; n++) {
      const argument = board.ids.itemId();
      await maya.post(`/api/boards/${id}/arguments`, { id: argument, optionId: option.id, versionId: board.ids.itemId(), wording: `Argument ${n + 1} for this side.`, context: "" });
      // Maya marks the No column's argument important, so the Yes column's lone row is the board's least important.
      if (important === "No" && option === noOption) await maya.put(`/api/boards/${id}/arguments/${argument}/importance`, { value: 1 });
    }
  }
  await page.goto(`/b/${id}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Should the pod meet on Fridays?");
}

for (const [label, no] of [["alone on the board", 0], ["beside another column's", 1]] as const) {
  test(`B-06: a first column with one card ${label} shows two hexagons on its importance key, the row's own and a pinpoint below it at the line's end`, async ({ board }) => {
    const page = await board.open("maya.chen");
    const cell = await full(page);
    await openBoardWith(board, page, 1, no);

    await expect.poll(async () => (await importanceKeyOnScreen(page))?.hexes.length).toBe(2);
    const key = (await importanceKeyOnScreen(page))!;
    const [own, end] = key.hexes;
    // The row's own hexagon stays level with its vote, at full size, since it's the board's most important row.
    expect(key.rows).toHaveLength(1);
    expect(Math.abs(own!.y - key.rows[0]!)).toBeLessThanOrEqual(2);
    expect(own!.r).toBeCloseTo(cell, 0);
    // The second marks the least important end: a pinpoint below the row, inside the key.
    expect(end!.r).toBeCloseTo(cell * KEY_PIN, 0);
    expect(end!.y).toBeGreaterThan(own!.y + own!.r + end!.r);
    expect(end!.y + end!.r).toBeLessThanOrEqual(key.bottom);
    // One hairline joins them, so the two read as an axis.
    expect(key.lines).toHaveLength(1);
    expect(key.lines[0]!.y1).toBeGreaterThan(own!.y + own!.r);
    expect(key.lines[0]!.y2).toBeLessThan(end!.y - end!.r);
    // The key is still decoration.
    expect(key.hidden).toBe("true");
    expect(key.pointer).toBe("none");
  });
}

test("B-06: a first column whose one card is the board's least important shows a full hexagon above its row's pinpoint, never two pinpoints", async ({ board }) => {
  const page = await board.open("maya.chen");
  const cell = await full(page);
  await openBoardWith(board, page, 1, 1, "No");

  await expect.poll(async () => (await importanceKeyOnScreen(page))?.hexes.map((hex) => Math.round(hex.r))).toEqual([Math.round(cell), Math.round(cell * KEY_PIN)]);
  const key = (await importanceKeyOnScreen(page))!;
  const [end, own] = key.hexes;
  // The row's own hexagon is the pinpoint, level with its vote, and the full hexagon marks the most important end above it, inside the key.
  expect(Math.abs(own!.y - key.rows[0]!)).toBeLessThanOrEqual(2);
  expect(end!.y).toBeLessThan(own!.y - own!.r - end!.r);
  expect(end!.y - end!.r).toBeGreaterThanOrEqual(key.top);
  // One hairline joins them.
  expect(key.lines).toHaveLength(1);
  expect(key.lines[0]!.y1).toBeGreaterThan(end!.y + end!.r);
  expect(key.lines[0]!.y2).toBeLessThan(own!.y - own!.r);
});
