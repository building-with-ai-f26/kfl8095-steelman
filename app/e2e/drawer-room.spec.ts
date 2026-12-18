// A drawer beside a board with three sides at 1280 px (M-03; the class
// simulation of December 17): opening Settings or Comments moved the board
// left to make room, and three columns shared what was left, about one word
// to a line. Now the board makes room only when each side keeps a readable
// width; otherwise the drawer lies over the board's right edge, as it does
// below 1200 px and as Google Docs' comment panel does on a narrow window
// (from memory). At 1920 px the board still makes room.

import type { Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";

const LEAD = "Sunday is the only free day for many people who work weekdays.";

async function threeSides(board: TestBoard): Promise<void> {
  await board.api("maya.chen").post("options", { id: board.ids.itemId(), name: "Pilot it on a few Sundays first" });
}

/** The narrowest wording's text box on the board, in pixels. With three sides at 1280 px and no drawer it is about 170. */
const narrowestClaim = (page: Page) => page.locator(".sm-board .sm-claim").evaluateAll((claims) => Math.min(...claims.map((claim) => claim.getBoundingClientRect().width)));

for (const drawer of ["Settings", "Comments"] as const) {
  test(`M-03: at 1280 px with three sides, opening ${drawer} keeps each wording at a readable width`, async ({ board }) => {
    await threeSides(board);
    const page = await board.open("maya.chen", { width: 1280 });
    await expect(page.getByText(LEAD)).toBeVisible();

    await page.getByRole("button", { name: drawer === "Settings" ? "Settings" : "Comment on this question", exact: true }).click();
    await expect(page.getByRole("dialog", { name: drawer })).toBeVisible();

    expect(await narrowestClaim(page)).toBeGreaterThanOrEqual(160);
  });
}

test("M-03: at 1920 px with three sides, Settings still moves the board aside, so the drawer covers no wording", async ({ board }) => {
  await threeSides(board);
  const page = await board.open("maya.chen", { width: 1920 });
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "Settings" });
  await expect(drawer).toBeVisible();
  const left = (await drawer.boundingBox())!.x;
  const rightmost = await page.locator(".sm-board .sm-card").evaluateAll((cards) => Math.max(...cards.map((card) => card.getBoundingClientRect().right)));
  expect(rightmost).toBeLessThanOrEqual(left);
});

test("M-03: at 1280 px with two sides, Settings moves the board aside, as before, since each side keeps its width", async ({ board }) => {
  const page = await board.open("maya.chen", { width: 1280 });
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "Settings" });
  await expect(drawer).toBeVisible();
  const left = (await drawer.boundingBox())!.x;
  const rightmost = await page.locator(".sm-board .sm-card").evaluateAll((cards) => Math.max(...cards.map((card) => card.getBoundingClientRect().right)));
  expect(rightmost).toBeLessThanOrEqual(left);
  expect(await narrowestClaim(page)).toBeGreaterThanOrEqual(160);
});
