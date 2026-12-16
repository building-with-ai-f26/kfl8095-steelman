// History on the account page's AI card (K-04, the builder's decisions of
// December 16): it lists purchases, refunds, and gifts, and no AI use, and it
// shows its five newest lines first. The "History" heading's chevron expands
// the list to every loaded line, with Show more for the next page, and
// collapses it back to five. With five lines or fewer there is nothing to
// expand, so the heading is no button. GitHub's lists and Google's account
// pages show a few items and an expand control (compared from memory).

import type { Locator, Page } from "@playwright/test";
import { grantCredits, spendCredits } from "../server/src/credits.ts";
import { expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";

const aiGroup = (page: Page): Locator => page.getByRole("region", { name: "Your account" }).getByRole("region", { name: "AI", exact: true });
const historyButton = (page: Page): Locator => aiGroup(page).getByRole("button", { name: "History" });
const lines = (page: Page): Locator => aiGroup(page).getByRole("list", { name: "Credit history" }).getByRole("listitem");
const showMore = (page: Page): Locator => aiGroup(page).getByRole("button", { name: "Show more" });

/** `gifts` grants of 1 to 50 credits, a minute apart, then `spends` AI spends of 1 credit. */
async function seed(board: TestBoard, gifts: number, spends = 0): Promise<void> {
  const omar = board.demo.people.omar_h;
  const start = board.clock.now().getTime() - 24 * 60 * 60_000;
  await board.inDatabase((db) =>
    db.transaction().execute(async (trx) => {
      for (let n = 0; n < gifts; n++) await grantCredits(trx, { account: omar, amount: 50, causedBy: null, at: new Date(start + n * 60_000) });
      for (let n = 0; n < spends; n++) await spendCredits(trx, { account: omar, price: 1, at: new Date(start + (gifts + n) * 60_000) });
    }),
  );
}

for (const width of [1280, 375]) {
  test(`K-04: at ${width} px, History shows its 5 newest lines and no AI use, expands to every line, and collapses back to 5`, async ({ board }) => {
    await seed(board, 8, 3);
    const page = await board.open("omar_h", { width, at: "/account" });
    await expect(historyButton(page)).toHaveAttribute("aria-expanded", "false");
    await expect(lines(page)).toHaveCount(5);
    await expect(aiGroup(page).getByText("You spent", { exact: false })).toHaveCount(0);
    await expect(aiGroup(page).locator(".sm-credit-label", { hasText: /^(Spent|Test|Check|Returned)/ })).toHaveCount(0);

    await historyButton(page).click();
    await expect(historyButton(page)).toHaveAttribute("aria-expanded", "true");
    await expect(lines(page)).toHaveCount(8);
    await expect(showMore(page)).toHaveCount(0);

    await historyButton(page).click();
    await expect(historyButton(page)).toHaveAttribute("aria-expanded", "false");
    await expect(lines(page)).toHaveCount(5);
  });
}

test("K-04: Show more appears only while History is expanded, and adds the next page", async ({ board }) => {
  await seed(board, 53, 10);
  const page = await board.open("omar_h", { at: "/account" });
  await expect(lines(page)).toHaveCount(5);
  await expect(showMore(page)).toHaveCount(0);
  await historyButton(page).click();
  await expect(lines(page)).toHaveCount(50);
  await showMore(page).click();
  await expect(lines(page)).toHaveCount(53);
  await expect(showMore(page)).toHaveCount(0);
  await historyButton(page).click();
  await expect(lines(page)).toHaveCount(5);
});

test("K-04: with 5 lines or fewer, History's heading is no button and has no chevron", async ({ board }) => {
  await seed(board, 5, 4);
  const page = await board.open("omar_h", { at: "/account" });
  await expect(lines(page)).toHaveCount(5);
  await expect(historyButton(page)).toHaveCount(0);
  await expect(aiGroup(page).getByText("History", { exact: true })).toBeVisible();
  await expect(aiGroup(page).locator(".sm-history-chevron")).toHaveCount(0);
});

test("K-04: with no lines, History says you haven't used any credits yet", async ({ board }) => {
  const page = await board.open("omar_h", { at: "/account" });
  await expect(aiGroup(page).getByText("You haven’t used any credits yet.")).toBeVisible();
  await expect(historyButton(page)).toHaveCount(0);
});

test("K-04: with the keyboard alone, History's chevron expands and collapses the list and keeps the focus", async ({ board }) => {
  await seed(board, 7);
  const page = await board.open("omar_h", { at: "/account" });
  await expect(lines(page)).toHaveCount(5);
  const toggle = historyButton(page);
  for (let presses = 0; presses < 200 && !(await toggle.evaluate((element) => element === document.activeElement)); presses++) await page.keyboard.press("Tab");
  await expect(toggle).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(lines(page)).toHaveCount(7);
  await page.keyboard.press("Space");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(lines(page)).toHaveCount(5);
  await expect(toggle).toBeFocused();
});
