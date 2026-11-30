// A plainer Sort menu on Home's list (E-04), as the builder asked on Nov 29:
// the button draws only its arrows icon, the chosen order, and the chevron,
// without the word Sort, and the menu's choices are their names alone, without
// a description under each. A screen reader still hears the button named for
// sorting, as GitHub's and Gmail's icon-led sort menus are named (from memory).

import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";

const WIDTHS = [1280, 375] as const;

const sortButton = (page: Page): Locator => page.getByRole("button", { name: /^Sort\b/ });
const sortMenu = (page: Page): Locator => page.getByRole("menu", { name: "Sort steelmen" });

async function home(board: TestBoard, width: number): Promise<Page> {
  await board.api("maya.chen").post("../../boards", { question: "Should the café stay open late?", options: ["Stay open", "Close at nine"], access: { general: "link", linkRole: "contributor" } });
  const page = await board.open("maya.chen", { width, at: "/" });
  await expect(page.getByRole("list", { name: "Your steelmen" })).toBeVisible();
  return page;
}

for (const width of WIDTHS) {
  test(`E-04: at ${width} px, the Sort button draws its icon, the chosen order, and the chevron without the word Sort, and is still named for sorting`, async ({ board }) => {
    const page = await home(board, width);
    const button = sortButton(page);
    await expect(button).toHaveAccessibleName("Sort Recently updated");
    // What the button draws is the chosen order alone, between the arrows and the chevron.
    expect(await button.evaluate((element) => (element as HTMLElement).innerText.trim())).toBe("Recently updated");
    await expect(button.locator("svg.lucide-arrow-up-down")).toBeVisible();
    await expect(button.locator("svg.lucide-chevron-down")).toBeVisible();
    expect(board.errors).toEqual([]);
  });

  test(`E-04: at ${width} px, the Sort menu's choices show their names alone, with no description under them, and the chosen one is checked`, async ({ board }) => {
    const page = await home(board, width);
    await sortButton(page).click();
    const items = sortMenu(page).getByRole("menuitemradio");
    await expect(items).toHaveCount(3);
    for (const [index, name] of ["Recently updated", "Newest", "Needs help"].entries()) {
      await expect(items.nth(index)).toHaveAccessibleName(name);
      expect(await items.nth(index).evaluate((element) => (element as HTMLElement).innerText.trim())).toBe(name);
    }
    await expect(sortMenu(page).locator("small")).toHaveCount(0);
    await expect(items.nth(0)).toHaveAttribute("aria-checked", "true");
    await expect(items.nth(0).locator("svg.lucide-check")).toHaveCount(1);
    await expect(items.nth(1)).toHaveAttribute("aria-checked", "false");
    await expect(items.nth(1).locator("svg.lucide-check")).toHaveCount(0);

    // Choosing one still checks it and closes the menu.
    await items.nth(1).click();
    await expect(sortMenu(page)).toHaveCount(0);
    await expect(sortButton(page)).toHaveAccessibleName("Sort Newest");
    expect(await sortButton(page).evaluate((element) => (element as HTMLElement).innerText.trim())).toBe("Newest");
    expect(board.errors).toEqual([]);
  });
}
