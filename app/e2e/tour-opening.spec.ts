// The tour's opening (L-02), from the builder's feedback on Nov 29: "instead
// of jumping right in to the three axes, there should be a concise clear
// sentence". The first step's note opens with one plain sentence that says
// what the board is for, above the Importance heading, and the steps after
// it don't repeat it.

import type { Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";

test.use({ tour: true });

const INTRO = "Work with others to find the strongest version of each argument.";

const note = (page: Page) => page.getByRole("dialog");

for (const width of [1280, 375]) {
  test(`L-02: at ${width} px the tour opens with one sentence about what the board is for, before the first vote`, async ({ board }) => {
    const page = await board.open("tess.b", width === 375 ? { width, touch: true } : { width });
    await expect(note(page)).toHaveAccessibleName("Importance");

    const intro = note(page).locator(".sm-tour-intro");
    await expect(intro).toHaveText(INTRO);
    await expect(intro).toBeVisible();
    // It comes first: above the heading that names the first vote.
    const introBox = (await intro.boundingBox())!;
    const headingBox = (await note(page).getByRole("heading", { name: "Importance" }).boundingBox())!;
    expect(introBox.y + introBox.height).toBeLessThanOrEqual(headingBox.y);
    // A screen reader hears it with the note's description.
    await expect(note(page)).toHaveAccessibleDescription(new RegExp(`^${INTRO.replace(/\./g, "\\.")} Vote on how much`));
    const box = (await note(page).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);

    await note(page).getByRole("button", { name: "Next" }).click();
    await expect(note(page)).toHaveAccessibleName("Articulation");
    await expect(note(page).locator(".sm-tour-intro")).toHaveCount(0);
    await expect(note(page)).not.toContainText(INTRO);
  });
}
