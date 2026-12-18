// The Share panel holds everything inside its own edges (H-02; the class
// simulation of December 17): on a steelman in a space with a long name, its
// Remove buttons and the link and QR code footer stuck out past the panel's
// right edge at 1280 px.

import type { Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";

const panel = (page: Page) => page.getByRole("dialog", { name: "Share" });

/** Everything drawn in the panel that reaches past its right edge, by class and how far. */
async function overflowing(page: Page): Promise<string[]> {
  return panel(page).evaluate((root) => {
    const edge = root.getBoundingClientRect().right;
    return [...root.querySelectorAll<HTMLElement>("*")]
      .filter((element) => element.getClientRects().length > 0 && element.getBoundingClientRect().right > edge + 0.5)
      .map((element) => `${element.tagName.toLowerCase()}.${element.className} by ${Math.round(element.getBoundingClientRect().right - edge)} px`);
  });
}

for (const width of [1280, 375]) {
  test(`H-02: at ${width} px, the Share panel's people, Remove buttons, link, and QR code all stay inside it`, async ({ board }) => {
    const space = board.ids.itemId();
    await board.api("maya.chen").post("../../spaces", { id: space, name: "URBS 210 Seminar (Rivera)" });
    await board.api("maya.chen").put("space", { space });
    await board.api("maya.chen").post("invites", { email: "student01@example.edu", role: "contributor" });
    const owner = await board.open("maya.chen", { width });
    await owner.getByRole("button", { name: "Anyone with the link" }).click();
    await expect(panel(owner)).toBeVisible();
    await expect(panel(owner).getByRole("button", { name: "Copy link" })).toBeVisible();
    await owner.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))));

    expect(await overflowing(owner)).toEqual([]);
  });
}
