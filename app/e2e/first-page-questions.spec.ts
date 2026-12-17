// The questions that roll past on the first page (M6-5, L-10): what a group could take up, and who it might be.

import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { EXAMPLES } from "../web/src/firstPage/questions.ts";
import { expect, test } from "./support/sign-in.ts";

const wheel = (page: Page) => page.locator(".wheel");
/** The row in the black box now. */
const row = async (page: Page) => Number(await wheel(page).getAttribute("data-row"));
const section = (page: Page) => page.getByRole("region", { name: "What would you steelman?" });

async function opened(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.locator(".first-page")).toBeVisible();
}
/** Scrolls to the questions and waits until they've started. */
async function arrived(page: Page): Promise<void> {
  await opened(page);
  const before = await row(page);
  await section(page).evaluate((element) => element.scrollIntoView());
  await expect.poll(() => row(page)).not.toBe(before);
}

test("M6-5, L-10: the questions stand between the story and the definition, and roll on by themselves once they're in sight", async ({ site }) => {
  const page = await site.browse();
  await opened(page);
  const first = await row(page);
  // Nothing turns while nobody can see it.
  await page.waitForTimeout(2500);
  expect(await row(page)).toBe(first);

  const order = await page.evaluate(() => [...document.querySelectorAll("main > *")].map((each) => each.className.split(" ")[0]));
  expect(order.slice(-2)).toEqual(["asks", "about"]);

  await arrived(page);
  const seen = new Set<number>();
  await expect.poll(async () => seen.add(await row(page)).size, { intervals: [200], timeout: 15_000 }).toBeGreaterThan(3);
});

test("M6-5, L-10: one button pauses the questions and plays them again, by mouse and by keyboard", async ({ site }) => {
  const page = await site.browse();
  await arrived(page);
  await section(page).getByRole("button", { name: "Pause the questions" }).click();
  const play = section(page).getByRole("button", { name: "Play the questions" });
  await expect(play).toBeVisible();
  const held = await row(page);
  await page.waitForTimeout(4000);
  expect(await row(page)).toBe(held);

  // A pause holds when the reader scrolls away and comes back.
  await page.evaluate(() => window.scrollTo(0, 0));
  await section(page).evaluate((element) => element.scrollIntoView());
  await page.waitForTimeout(2500);
  expect(await row(page)).toBe(held);

  await play.focus();
  await page.keyboard.press("Enter");
  await expect(section(page).getByRole("button", { name: "Pause the questions" })).toBeFocused();
  await expect.poll(() => row(page)).not.toBe(held);
});

test("M6-5, L-10: a screen reader gets every question once, with who it's for, and is never interrupted", async ({ site }) => {
  const page = await site.browse();
  await arrived(page);
  await expect(section(page).getByRole("heading", { level: 2 })).toHaveText("What would you steelman?");
  await expect(section(page).getByRole("listitem")).toHaveText(EXAMPLES.map((each) => `${each.who}${each.question}`));
  await expect(wheel(page)).toHaveAttribute("aria-hidden", "true");
  await expect(page.locator(".asks [aria-live], .asks [role=status], .asks [role=alert]")).toHaveCount(0);
});

test("M6-5, L-10: with reduced motion, every question stands still on the page, and there is nothing to pause", async ({ site }) => {
  const page = await site.browse();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await opened(page);
  await expect(wheel(page)).toBeHidden();
  await expect(section(page).getByRole("button")).toHaveCount(0);
  for (const { question } of EXAMPLES) {
    const box = await section(page).getByRole("listitem").getByText(question, { exact: true }).boundingBox();
    expect(box!.height, question).toBeGreaterThan(15);
  }
  const results = await new AxeBuilder({ page }).include(".asks").analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
});

for (const width of [1280, 375, 320]) {
  test(`M6-5, L-10: at ${width} px each question fits inside its black box, nothing scrolls sideways, and the scan passes`, async ({ site }) => {
    const page = await site.browse({ width });
    await arrived(page);
    await section(page).getByRole("button", { name: "Pause the questions" }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    // The box in the middle, which is cut to the question that's in it.
    const fits = async () =>
      page.evaluate(() => {
        const lens = document.querySelector<HTMLElement>(".wheel .lens")!;
        const whole = lens.getBoundingClientRect();
        const [top, side] = getComputedStyle(lens).clipPath.match(/[\d.]+px/g)!.map(parseFloat);
        const now = lens.querySelectorAll("li")[Number(document.querySelector<HTMLElement>(".wheel")!.dataset.row)]!;
        const lines = [...now.children].flatMap((part) => {
          const range = document.createRange();
          range.selectNodeContents(part);
          return [...range.getClientRects()];
        });
        const above = Math.min(...lines.map((line) => line.top)) - (whole.top + top!);
        const below = whole.bottom - top! - Math.max(...lines.map((line) => line.bottom));
        const left = Math.min(...lines.map((line) => line.left)) - (whole.left + side!);
        const right = whole.right - side! - Math.max(...lines.map((line) => line.right));
        return [above, below].every((gap) => gap >= 16 && gap <= 32) && [left, right].every((gap) => gap >= 12 && gap <= 40) && side! >= 0;
      });
    await expect.poll(fits).toBe(true);
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  });
}
