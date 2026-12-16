// History on the account page's AI card (K-04, the second reader's findings
// of December 16): a refund made on a purchase near the fifth line keeps the
// purchase's line on screen and gives it the keyboard's place, Refund first
// in Delete account expands History to a purchase below the first five lines,
// and the card with no History lines passes an accessibility scan. The
// service's Stripe is the fake (server/src/payments/stripe.ts).

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page, Route } from "@playwright/test";
import { grantCredits } from "../server/src/credits.ts";
import { expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";

const CHECKOUT = "https://checkout.stripe.test/";
const aiGroup = (page: Page): Locator => page.getByRole("region", { name: "Your account" }).getByRole("region", { name: "AI", exact: true });
const historyButton = (page: Page): Locator => aiGroup(page).getByRole("button", { name: "History" });
const history = (page: Page): Locator => aiGroup(page).getByRole("list", { name: "Credit history" });
const purchaseLine = (page: Page): Locator => history(page).locator("li[data-purchase]");

/** omar_h buys the $10 pack through the dialog, and Stripe says it is paid. */
async function boughtTen(board: TestBoard, page: Page): Promise<void> {
  await page.context().route(`${CHECKOUT}**`, (route: Route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Stripe</title><h1>Fake checkout</h1>" }));
  await aiGroup(page).getByRole("button", { name: "Buy credits", exact: true }).click();
  await page.getByRole("dialog", { name: "Buy credits" }).getByRole("button", { name: "Buy 90 credits for $10.", exact: true }).click();
  await page.waitForURL(`${CHECKOUT}**`);
  const row = await board.inDatabase((db) => db.selectFrom("credit_purchase").select("id").where("buyer", "=", board.demo.people.omar_h).orderBy("created_at", "desc").executeTakeFirstOrThrow());
  await board.payPurchase(row.id);
  await page.goto(`/account?purchase=${row.id}`);
  await expect(aiGroup(page).getByRole("status").filter({ hasText: "Steelman added 90 credits." })).toBeVisible();
}

/** `n` gifts of 1 credit, each a second later than the last and after the purchase. */
async function gifts(board: TestBoard, n: number): Promise<void> {
  const start = board.clock.now().getTime();
  await board.inDatabase((db) =>
    db.transaction().execute(async (trx) => {
      for (let i = 1; i <= n; i++) await grantCredits(trx, { account: board.demo.people.omar_h, amount: 1, causedBy: null, at: new Date(start + i * 1000) });
    }),
  );
}

test.describe("with buying on", () => {
  test.use({ payments: true });

  for (const width of [1280, 375]) {
    test(`K-04: at ${width} px, a refund of the purchase on History's fifth line keeps its line on screen, with its tag, and gives it the focus`, async ({ board }) => {
      const page = await board.open("omar_h", { width, at: "/account" });
      await boughtTen(board, page);
      await gifts(board, 4);
      await page.reload();
      await expect(history(page).getByRole("listitem")).toHaveCount(5);
      await expect(historyButton(page)).toHaveCount(0);

      await purchaseLine(page).getByRole("button", { name: /^Refund/ }).click();
      await page.getByRole("dialog", { name: /^Refund/ }).getByRole("button", { name: "Refund $10" }).click();
      await expect(aiGroup(page).getByRole("status").filter({ hasText: "Steelman took back 90 credits" })).toBeVisible();

      // The reversal's line makes six, so the chevron appears, and History expands to keep the purchase's line.
      await expect(historyButton(page)).toHaveAttribute("aria-expanded", "true");
      await expect(purchaseLine(page)).toBeVisible();
      await expect(purchaseLine(page).locator(".sm-credit-tag")).toHaveText("Refunded · $10");
      await expect(purchaseLine(page)).toContainText("Stripe is returning $10 to your card for 90 credits.");
      await expect(purchaseLine(page)).toBeFocused();
    });
  }

  test("K-04: Refund first in Delete account expands History to a purchase below the first five lines and gives its Refund button the focus", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account" });
    await boughtTen(board, page);
    await gifts(board, 6);
    await page.reload();
    await expect(historyButton(page)).toHaveAttribute("aria-expanded", "false");
    await expect(purchaseLine(page)).toHaveCount(0);

    await page.getByRole("button", { name: "Delete account" }).click();
    await page.getByRole("button", { name: "Refund first" }).click();

    await expect(historyButton(page)).toHaveAttribute("aria-expanded", "true");
    await expect(purchaseLine(page).getByRole("button", { name: /^Refund/ })).toBeFocused();
  });
});

test("K-04: with no History lines, the card passes an accessibility scan at 375 px", async ({ board }) => {
  const page = await board.open("omar_h", { width: 375, at: "/account" });
  await expect(aiGroup(page).getByText("You haven’t used any credits yet.")).toBeVisible();
  await expect(historyButton(page)).toHaveCount(0);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);
});
