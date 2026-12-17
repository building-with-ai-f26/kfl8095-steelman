// Strongest case without its explanations (M7-9; E-01): the builder, Dec 16, "we don't need all the explanatory text …
// It's intuitive." No caption under a side's header, no note about one argument or none, and no count of the rest. The
// rank, the meter, and the facts on each card stay. A side with no arguments shows the outline of an empty card.

import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";
import { find } from "./support/screen.ts";

/** The No side's wordings in the demo, most important argument first, each with who wrote it. */
const NO = [
  { argument: 1, author: "omar_h", wording: "Staff need a guaranteed day off." },
  { argument: 1, author: "jordan_w", wording: "Library staff already work Saturdays, so Sunday would leave them no weekend." },
  { argument: 2, author: "jordan_w", wording: "Opening a seventh day costs more than the budget allows." },
  { argument: 3, author: "tess.b", wording: "Few people would come, judging by Saturday afternoons." },
] as const;

const side = (page: Page, option: string) => page.getByRole("region", { name: `The case for ${option}`, exact: true });

async function strongest(board: TestBoard, width: number): Promise<Page> {
  const page = await board.open("lin.zhao", { width });
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Strongest case", exact: true }).click();
  await expect(page.locator(".sm-case-column").first()).toBeVisible();
  return page;
}

/** Leaves the No side with its first `keep` arguments: whoever wrote each other wording deletes it. */
async function keepNo(board: TestBoard, keep: number): Promise<void> {
  for (const { argument, author, wording } of NO) if (argument > keep) await board.api(author).delete(`versions/${(await find(board, wording)).version}`);
}

for (const width of [1280, 375]) {
  test(`M7-9, E-01: at ${width} px, a side with four arguments and a side with one say nothing but their cards`, async ({ board }) => {
    await board.api("omar_h").post("arguments", { id: board.ids.itemId(), optionId: board.demo.options.yes, versionId: board.ids.itemId(), wording: "Other libraries nearby already open on Sundays.", context: "" });
    await keepNo(board, 1);
    const page = await strongest(board, width);

    await expect(side(page, "Yes").locator(".sm-case-item")).toHaveCount(3);
    await expect(side(page, "No").locator(".sm-case-item")).toHaveCount(1);
    for (const option of ["Yes", "No"]) {
      await expect(side(page, option).locator("p")).toHaveCount(0);
      expect(await side(page, option).evaluate((element) => [...element.children].map((child) => child.className.toString().split(" ")[0]))).toEqual(["sm-texture", "sm-column-head", ...Array(option === "Yes" ? 3 : 1).fill("sm-idea")]);
    }
    await expect(page.getByText(/in the best wording|more argument|Only one argument|stronger case\.|has no case/)).toHaveCount(0);

    const first = side(page, "Yes").locator(".sm-case-item").first();
    await expect(first.locator(".sm-case-rank")).toHaveText("1");
    await expect(first.locator(".sm-cred")).toBeVisible();
    await expect(first.getByTitle("The best-articulated of 2 wordings")).toBeVisible();
  });

  test(`M7-9, E-01: at ${width} px, a side with no arguments shows an empty card with no words, which a screen reader hears about`, async ({ board }) => {
    await keepNo(board, 0);
    const page = await strongest(board, width);
    const empty = side(page, "No").getByRole("img", { name: "There are no arguments yet.", exact: true });
    await expect(empty).toBeVisible();
    await expect(empty).toHaveText("");
    await expect(side(page, "No").locator("p")).toHaveCount(0);
    await expect(side(page, "Yes").locator(".sm-case-empty")).toHaveCount(0);
    // Where a card would be, under the header.
    const [head, card] = await side(page, "No").evaluate((element) => [".sm-column-head", ".sm-case-empty"].map((each) => element.querySelector(each)!.getBoundingClientRect().toJSON() as { x: number; y: number; width: number; height: number }));
    expect(card!.y).toBeGreaterThan(head!.y + head!.height);
    expect(card!.x + card!.width).toBeLessThanOrEqual(head!.x + head!.width + 1);
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  });
}
