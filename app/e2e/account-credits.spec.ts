// Credits on the account page, with the usage list (K-04, M4b-4;
// plans/ai-buildout.md §5, "Afterwards"): the account page's AI group gains a
// "Credits" row with the balance and, under it, the person's ledger rows,
// newest first: the date, a sentence, and the signed amount. No screen gives
// credits yet, so the test gives them straight in its database, as the
// builder's grant command would.

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { grantCredits } from "../server/src/credits.ts";
import { expect, test } from "./support/board.ts";

const aiGroup = (page: Page): Locator => page.getByRole("region", { name: "Your account" }).getByRole("region", { name: "AI", exact: true });
const creditsRow = (page: Page): Locator => aiGroup(page).locator(".sm-rrow", { has: page.locator(".sm-rrow-label", { hasText: /^Credits$/ }) });
const usage = (page: Page): Locator => aiGroup(page).getByRole("list", { name: "Credit usage" });
/** Since M4d-10 the usage list is in the AI card's History, which since Dec 16 shows 5 lines and expands only with more. */
async function openHistory(page: Page): Promise<void> {
  await expect(aiGroup(page).getByText("History", { exact: true })).toBeVisible();
  const button = aiGroup(page).getByRole("button", { name: "History" });
  if ((await button.count()) > 0) await button.click();
}

async function expectCleanScan(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);
}

for (const width of [1280, 375]) {
  test(`M4b-4, K-04: at ${width} px, after a grant the Credits row shows the balance and the usage list shows the grant`, async ({ board }) => {
    await board.inDatabase((db) => db.transaction().execute((trx) => grantCredits(trx, { account: board.demo.people.omar_h, amount: 50, causedBy: null, at: board.clock.now() })));

    const page = await board.open("omar_h", { width, at: "/account" });
    await expect(creditsRow(page).locator(".sm-rrow-value")).toHaveText("50");
    await openHistory(page);
    const items = usage(page).getByRole("listitem");
    await expect(items).toHaveCount(1);
    await expect(items.first()).toContainText("The builder gave you 50 credits.");
    await expect(items.first()).toContainText("+50");
    // Since M4d-13 a date in the current year has no year, and the full date is its title.
    await expect(items.first().locator("time")).toHaveText("Nov 16");
    await expect(items.first().locator("time")).toHaveAttribute("title", /November 16, 2026/);
    await expect(items.first()).toContainText("Your balance went up by 50 credits.");
    await expect(aiGroup(page).getByRole("button", { name: "Show more" })).toHaveCount(0);
    // In the AI group, whose heading is its only "AI" since M4d-10 (the switch sits on the heading's line).
    const labels = await aiGroup(page).locator(".sm-rrow-label").evaluateAll((all) => all.map((label) => label.firstChild?.textContent?.trim()));
    expect(labels).toEqual(["Credits"]);
    await expectCleanScan(page);
  });

  test(`M4b-4, K-04: at ${width} px, with no rows the Credits row shows 0 and the list says you haven’t used any credits yet`, async ({ board }) => {
    const page = await board.open("tess.b", { width, at: "/account" });
    await expect(creditsRow(page).locator(".sm-rrow-value")).toHaveText("0");
    await expect(aiGroup(page)).toContainText("You haven’t used any credits yet.");
    await expect(usage(page)).toHaveCount(0);
    await expectCleanScan(page);
  });
}

test("M4b-4, K-04: more than 50 rows show 50, and Show more adds the rest", async ({ board }) => {
  await board.inDatabase((db) =>
    db.transaction().execute(async (trx) => {
      for (let n = 1; n <= 52; n++) await grantCredits(trx, { account: board.demo.people.omar_h, amount: n, causedBy: null, at: board.clock.now() });
    }),
  );

  const page = await board.open("omar_h", { at: "/account" });
  await expect(creditsRow(page).locator(".sm-rrow-value")).toHaveText(String((52 * 53) / 2));
  await openHistory(page);
  await expect(usage(page).getByRole("listitem")).toHaveCount(50);
  await expect(usage(page).getByRole("listitem").first()).toContainText("The builder gave you 52 credits.");
  await aiGroup(page).getByRole("button", { name: "Show more" }).click();
  await expect(usage(page).getByRole("listitem")).toHaveCount(52);
  await expect(usage(page).getByRole("listitem").last()).toContainText("The builder gave you 1 credit.");
  await expect(aiGroup(page).getByRole("button", { name: "Show more" })).toHaveCount(0);
  await expect(usage(page).getByRole("listitem").nth(50)).toBeFocused();
});
