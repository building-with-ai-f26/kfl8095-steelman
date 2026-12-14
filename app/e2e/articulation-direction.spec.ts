// Which way articulation runs, on a phone (B-06, M-03, L-02), from the
// builder's feedback on Nov 29: "On the articulation, on the phone it isn't
// clear enough that it's left to right." At 860 px and below each column
// shows two axis pills under its header (M3d-48), and the second has a left
// arrow and "Best articulated", pointing toward the better wording. Wider
// screens keep the hex key (M3d-27) and show no pills. The tour's
// articulation step says the best wording sits on the left, and asks people
// to press a wording's left arrow if they think it's better.

import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import { row } from "./support/screen.ts";

const SUNDAY = "Sunday is the only free day for many people who work weekdays.";
const SECOND = "Shift workers can only come on Sundays.";
const LEFT = "The best wording sits on the left, so press a wording's left arrow if you think it's better.";

const direction = (page: Page) => page.locator("section.sm-column").first().locator('.sm-axis-chip[data-axis="h"]');

async function unfold(page: Page): Promise<void> {
  await row(page, SUNDAY).getByRole("button", { name: "Compare 2 wordings of this argument" }).click();
  await expect(row(page, SUNDAY).locator(".sm-track")).toBeVisible();
}

test.describe("without the tour", () => {
  test("B-06, M-03: at 375 px the column's articulation pill says the best wording comes first, on the left, with a left arrow", async ({ board }) => {
    const page = await board.open("jordan_w", { width: 375, touch: true });
    await unfold(page);

    await expect(direction(page)).toBeVisible();
    await expect(direction(page)).toHaveText("Best articulated");
    await expect(direction(page).locator("svg.lucide-arrow-left")).toBeVisible();
    // It stays within the screen.
    const line = (await direction(page).boundingBox())!;
    expect(line.x + line.width).toBeLessThanOrEqual(375);
    await expect(row(page, SUNDAY).locator(".sm-pager")).toBeVisible();
    await expect(row(page, SUNDAY).getByRole("button", { name: "Fold versions back into the stack" })).toBeVisible();
    // The arrow points where the best wording is: the first card starts at the left, and its left arrow says "Better articulated".
    const first = (await row(page, SUNDAY).locator(".sm-track .sm-card").first().boundingBox())!;
    const second = (await row(page, SUNDAY).locator(".sm-track .sm-card").nth(1).boundingBox())!;
    expect(first.x).toBeLessThan(second.x);
    const better = (await row(page, SUNDAY).getByRole("button", { name: "Better articulated" }).first().boundingBox())!;
    const worse = (await row(page, SUNDAY).getByRole("button", { name: "Less well articulated" }).first().boundingBox())!;
    expect(better.x).toBeLessThan(worse.x);
    const widths = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, window: window.innerWidth }));
    expect(widths.page).toBeLessThanOrEqual(widths.window);
  });

  test("B-06, M-03: the pill is decoration, so a screen reader doesn't hear it, and the accessibility scan passes at 375 px", async ({ board }) => {
    const page = await board.open("jordan_w", { width: 375, touch: true });
    await unfold(page);
    await expect(direction(page)).toBeVisible();

    await expect(page.locator("section.sm-column").first().locator(".sm-col-axis")).toHaveAttribute("aria-hidden", "true");
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  });

  test("B-06: at 1280 px the hex key shows and the phone's pill doesn't", async ({ board }) => {
    const page = await board.open("jordan_w");
    await unfold(page);

    await expect(row(page, SUNDAY).locator(".sm-hex-hkey")).toBeVisible();
    await expect(direction(page)).toBeHidden();
  });
});

test.describe("with the tour", () => {
  test.use({ tour: true });

  for (const width of [375, 1280]) {
    test(`L-02: at ${width} px the tour's articulation step says the best wording sits on the left`, async ({ board }) => {
      const page = await board.open("tess.b", width === 375 ? { width, touch: true } : { width });
      const note = page.getByRole("dialog");
      await expect(note).toHaveAccessibleName("Importance");

      await page.keyboard.press("ArrowRight");

      await expect(note).toHaveAccessibleName("Articulation");
      await expect(note).toContainText(`Vote on which wording states this argument best. ${LEFT}`);
      await expect(page.locator(".sm-idea.sm-open .sm-claim").first()).toHaveText(SUNDAY);
      await expect(page.locator(".sm-idea.sm-open .sm-claim").nth(1)).toHaveText(SECOND);
      const box = (await note.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    });
  }
});
