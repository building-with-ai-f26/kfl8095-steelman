// The builder's note 7 of December 16 (M7-7; A-07, A-08): an option's menu has no small text under Rename, Delete, Hide
// this column, or Show only this column. An item that can't be used says why in its hint and its description, as GitHub's
// and Google Docs' menus keep a disabled item to its name and explain it on hover (from memory).

import type { Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";

const viewMenu = (page: Page) => page.getByRole("menu", { name: "Column view" });
const settingsMenu = (page: Page) => page.getByRole("menu", { name: "Option settings" });

test("M7-7, A-07, A-08: the Owner's menu shows each item's name alone, and a blocked Delete says why in its hint", async ({ board }) => {
  const page = await board.open("maya.chen");
  await page.getByRole("button", { name: "Options for Yes", exact: true }).click();
  const items = settingsMenu(page).getByRole("menuitem");
  expect(await items.allTextContents()).toEqual(["Rename", "Delete", "Hide this column", "Show only this column"]);
  await expect(settingsMenu(page).locator("small")).toHaveCount(0);

  const remove = settingsMenu(page).getByRole("menuitem", { name: "Delete" });
  await expect(remove).toHaveAttribute("aria-disabled", "true");
  await expect(remove).toHaveAttribute("data-tooltip", "A question needs at least two options.");
  await expect(remove).toHaveAccessibleDescription("A question needs at least two options.");
  // The usable items have no hint to repeat their names.
  for (const name of ["Rename", "Hide this column", "Show only this column"]) {
    await expect(settingsMenu(page).getByRole("menuitem", { name })).not.toHaveAttribute("data-tooltip");
    await expect(settingsMenu(page).getByRole("menuitem", { name })).toHaveAccessibleDescription("");
  }
  // Reaching the blocked item by keyboard shows its hint.
  await page.keyboard.press("ArrowDown");
  await expect(remove).toBeFocused();
  await expect(page.locator(".sm-hint")).toHaveText("A question needs at least two options.");
});

test("M7-7, A-08: with one column left, Hide this column says why in its hint, with no text under it", async ({ board }) => {
  const page = await board.open("tess.b");
  await page.getByRole("button", { name: "Column view for Yes", exact: true }).click();
  expect(await viewMenu(page).getByRole("menuitem").allTextContents()).toEqual(["Hide this column", "Show only this column"]);
  await viewMenu(page).getByRole("menuitem", { name: "Hide this column" }).click();

  await page.getByRole("button", { name: "Column view for No", exact: true }).click();
  const hide = viewMenu(page).getByRole("menuitem", { name: "Hide this column" });
  expect(await viewMenu(page).getByRole("menuitem").allTextContents()).toEqual(["Hide this column"]);
  await expect(hide).toHaveAttribute("aria-disabled", "true");
  await expect(hide).toHaveAttribute("data-tooltip", "At least one column stays visible.");
  await expect(hide).toHaveAccessibleDescription("At least one column stays visible.");
});
