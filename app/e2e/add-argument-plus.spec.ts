// The plus alone (the builder's note of Dec 16, M7-1; A-03): "Remove the text
// 'Add an argument' in the dotted rectangle for arguments. The Plus is
// enough." The dashed box at the foot of each side shows only the plus, as a
// row's plus for a better version does, and keeps "Add an argument for Yes" as
// its name and "Add an argument" as its hover.
//
// Compared with credible products (AGENTS.md rule 12, from memory): Google
// Docs' and Figma's empty "new" tiles show a plus alone, named for a screen
// reader and with a tooltip on hover.

import { expect, test } from "./support/board.ts";

for (const width of [1280, 375]) {
  test(`M7-1, A-03: at ${width} px, the dashed box for a new argument shows only the plus, with its name and hover`, async ({ board }) => {
    const page = await board.open("maya.chen", { width });
    if (width < 860) await page.getByRole("tab", { name: /^Yes/ }).click();
    const plus = page.getByRole("button", { name: "Add an argument for Yes" });
    await expect(plus).toBeVisible();
    await expect(plus).toHaveText("");
    await expect(plus.locator("svg.lucide-plus")).toHaveCount(1);
    await expect(plus).toHaveAttribute("data-tooltip", "Add an argument");
    // The app's hint (Hints.tsx) shows it after the hover's wait.
    await plus.hover();
    await page.clock.runFor(700);
    await expect(page.locator(".sm-hint")).toHaveText("Add an argument");
    await plus.click();
    await expect(page.getByRole("form", { name: "New argument for Yes" })).toBeVisible();
  });
}
