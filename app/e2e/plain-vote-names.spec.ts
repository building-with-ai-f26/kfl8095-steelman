// Plainer vote names (the builder, Dec 1). The importance arrows are "More important" and "Less important", without
// "if true", because the tour now asks how much an argument matters to the decision, not whether it matters if true.
// A phone's pager shows "1 of 2" alone, and a screen reader hears "Wording 1 of 2 is showing.", because the row
// above it already says "Best wording first" (A-04, Nov 29).

import { expect, test } from "./support/board.ts";
import { row } from "./support/screen.ts";

const SUNDAY = "Sunday is the only free day for many people who work weekdays.";

test("B-01: the importance arrows are named More important and Less important, and nothing on the board says if true", async ({ board }) => {
  const page = await board.open("jordan_w");
  const vote = page.getByRole("group", { name: `Importance: ${SUNDAY.slice(0, 50)}` }).first();
  await expect(vote.getByRole("button", { name: "More important", exact: true })).toBeVisible();
  await expect(vote.getByRole("button", { name: "Less important", exact: true })).toBeVisible();
  const saying = await page.evaluate(() =>
    [...document.querySelectorAll("*")].flatMap((element) =>
      ["aria-label", "data-tooltip", "title"].map((name) => element.getAttribute(name) ?? "").filter((value) => /if true/i.test(value)),
    ),
  );
  expect(saying).toEqual([]);
});

test("A-04, B-06: on a phone, an unfolded row's pager says only which wording of how many", async ({ board }) => {
  const page = await board.open("jordan_w", { width: 375 });
  await row(page, SUNDAY).getByRole("button", { name: "Compare 2 wordings of this argument" }).click();
  await expect(row(page, SUNDAY).locator(".sm-pager-text")).toHaveText("1 of 2");
  // A screen reader hears it as a sentence (rule 13).
  await expect(row(page, SUNDAY).locator(".sm-pager .sm-sr")).toHaveText("Wording 1 of 2 is showing.");
});
