// On a phone, the side tabs show each side's whole name (M-03, B-10; the
// class simulation of December 17): "Ban cars downtown on weekends" was cut
// to "Ban cars dow…". A long name now wraps onto up to three lines at the
// same size, as Material Design's tabs let a label wrap rather than cut it
// short (from memory), and the page's scroll padding grows with the tabs, so
// a focused control still stops below them. The thumbs-up and the hexagon in
// a side's header keep their names and hints on a phone.

import type { Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";

const NAMES = ["Ban cars downtown on weekends", "Keep downtown open to cars", "Pilot it on a few streets first"];

async function longNames(board: TestBoard): Promise<void> {
  await board.api("maya.chen").put(`options/${board.demo.options.yes}`, { name: NAMES[0] });
  await board.api("maya.chen").put(`options/${board.demo.options.no}`, { name: NAMES[1] });
  await board.api("maya.chen").post("options", { id: board.ids.itemId(), name: NAMES[2] });
}

const tabs = (page: Page) => page.getByRole("tablist", { name: "Sides" }).getByRole("tab");

test("M-03: at 375 px, each side tab shows its whole name, and the scroll padding keeps the taller tabs clear", async ({ board }) => {
  await longNames(board);
  const page = await board.open("tess.b", { width: 375 });
  await expect(tabs(page)).toHaveCount(3);

  for (const [index, name] of NAMES.entries()) {
    const tab = tabs(page).nth(index);
    await expect(tab).toContainText(name);
    const cut = await tab.locator("span").evaluate((span) => span.scrollWidth > span.clientWidth + 1 || span.scrollHeight > span.clientHeight + 1);
    expect(cut, name).toBe(false);
  }

  const bar = page.locator(".sm-board > .sm-sides");
  await expect
    .poll(() => bar.evaluate((element) => `${(element as HTMLElement).offsetHeight + 8}px` === getComputedStyle(document.documentElement).scrollPaddingTop))
    .toBe(true);
});

test("B-10: at 375 px, the thumbs-up and the hexagon in a side's header have names and hints", async ({ board }) => {
  await longNames(board);
  const page = await board.open("tess.b", { width: 375 });
  const head = page.locator(".sm-column-head:visible").first();
  const agree = head.getByRole("button", { name: /^I agree with the case for / });
  const hexagon = head.getByRole("button", { name: /strongest arguments/ });
  await expect(agree).toBeVisible();
  await expect(agree).toHaveAttribute("data-tooltip", /.+/);
  await expect(hexagon).toBeVisible();
  await expect(hexagon).toHaveAttribute("data-tooltip", /.+/);
});
