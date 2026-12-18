// A space's About text says how many characters are left near its limit
// (G-03; the class simulation of December 17): it stopped at 120 characters
// with no sign. As GOV.UK's character count does (design-system.service.gov.uk
// components/character-count, read live Dec 17), the count appears only once
// the text nears the limit, under the field, and the field names it as its
// description, so a screen reader hears it there.

import type { Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";

const about = (page: Page) => page.getByRole("textbox", { name: "About", exact: true });
const counter = (page: Page) => page.locator("#sm-space-about-count");

for (const width of [1280, 375]) {
  test(`G-03: at ${width} px, About shows how many characters are left from 96 of its 120 on, and none before`, async ({ board }) => {
    const maya = await board.open("maya.chen", { width, at: "/spaces/new" });
    await expect(about(maya)).toBeVisible();

    await about(maya).fill("a".repeat(95));
    await expect(counter(maya)).toHaveCount(0);

    await about(maya).fill("a".repeat(100));
    await expect(counter(maya)).toHaveText("You have 20 characters remaining.");
    await expect(about(maya)).toHaveAttribute("aria-describedby", "sm-space-about-count");

    await about(maya).fill("a".repeat(119));
    await expect(counter(maya)).toHaveText("You have 1 character remaining.");
    await about(maya).fill("a".repeat(120));
    await expect(counter(maya)).toHaveText("You have 0 characters remaining.");
    await about(maya).press("b");
    await expect(about(maya)).toHaveValue("a".repeat(120));
  });
}
