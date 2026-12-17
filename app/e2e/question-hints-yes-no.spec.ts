// The builder's note 3 of December 16 (M7-3, F-02): New steelman no longer warns about options named Yes or No.

import { expect, test } from "./support/board.ts";

test("M7-3, F-02: options named Yes and No show no hint, and a Why question still shows its own", async ({ board }) => {
  const page = await board.open("lin.zhao");
  await page.goto("/new");
  const hints = page.locator("ul.sm-create-hints");
  await page.getByRole("textbox", { name: "Question" }).fill("Should our school start later?");
  await page.getByRole("textbox", { name: "Option 1" }).fill("Yes");
  await page.getByRole("textbox", { name: "Option 2" }).fill("No");
  await expect(hints.getByRole("listitem")).toHaveCount(0);
  await expect(page.getByText(/Yes or No/)).toHaveCount(0);

  await page.getByRole("textbox", { name: "Question" }).fill("Why should our school start later?");
  await expect(hints.getByRole("listitem")).toHaveText(["A question that starts with “Why” assumes an answer. Try starting it with “Should”."]);
});
