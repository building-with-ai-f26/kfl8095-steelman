// The builder's note 8 of December 16 (M7-8; J-03, I-01): in the question's header, History and Settings are icons
// alone, like the comment button beside them, with the same size and spacing, a name, and a hint. Google Docs' header
// shows version history as a clock icon with a tooltip, and Figma's toolbar keeps its icons unlabelled with tooltips
// (from memory).

import type { Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";

const tools = (page: Page) => page.locator(".sm-head .sm-head-tools");
const comment = (page: Page) => tools(page).getByRole("button", { name: /^Comment on this question$|comments? on this question$/ });
const history = (page: Page) => tools(page).getByRole("button", { name: "History", exact: true });
const settings = (page: Page) => tools(page).getByRole("button", { name: "Settings", exact: true });

/** The controls' boxes, read at one moment, since the header rises into place as the board opens. */
const boxes = (page: Page) =>
  tools(page)
    .locator("> button")
    .evaluateAll((buttons) =>
      buttons.map((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return { x, y, width, height };
      }),
    );

for (const width of [1280, 375]) {
  test(`M7-8, J-03, I-01: at ${width} px, History and Settings are icons with a name and a hint, the comment button's size, evenly spaced`, async ({ board }) => {
    const page = await board.open("maya.chen", { width });
    for (const [control, name] of [[history(page), "History"], [settings(page), "Settings"]] as const) {
      await expect(control).toBeVisible();
      await expect(control).toHaveAttribute("data-tooltip", name);
      await expect(control).toHaveAccessibleName(name);
      expect((await control.innerText()).trim(), name).toBe("");
      await expect(control.locator("svg")).toHaveCount(1);
    }
    await expect(comment(page)).toBeVisible();
    const drawn = await boxes(page);
    expect(drawn).toHaveLength(3);
    const [c, h, s] = [drawn[0]!, drawn[1]!, drawn[2]!];
    for (const each of [h, s]) {
      expect(Math.round(each.width)).toBe(Math.round(c.width));
      expect(Math.round(each.height)).toBe(Math.round(c.height));
      expect(Math.round(each.y)).toBe(Math.round(c.y));
    }
    expect(Math.round(h.x - (c.x + c.width))).toBe(Math.round(s.x - (h.x + h.width)));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

    await history(page).hover();
    await expect(page.locator(".sm-hint")).toHaveText("History");
    await history(page).click();
    await expect(page.getByRole("dialog", { name: "History" })).toBeVisible();
  });
}

test("M7-8, J-03: someone who isn't the Owner sees History as the same icon, with no Settings", async ({ board }) => {
  const page = await board.open("tess.b");
  await expect(history(page)).toHaveAttribute("data-tooltip", "History");
  expect((await history(page).innerText()).trim()).toBe("");
  await expect(settings(page)).toHaveCount(0);
});
