// The first page moves down by itself when nobody does anything for 5 seconds (M6-6, L-10; the builder, December 17).
// The page itself scrolls, so the story plays as it does for a reader. Anything the reader does takes it over.

import type { Page } from "@playwright/test";
import { expect, test } from "./support/sign-in.ts";

/** Lets time pass without drawing every frame of it, then draws half a second, so a page that had started would show it. */
async function nothingFor(page: Page, ms: number): Promise<void> {
  await page.clock.fastForward(ms);
  await page.clock.runFor(500);
}

const at = (page: Page) => page.evaluate(() => window.scrollY);

/** Opens the page, then stops its clock, which only the test moves from there. A move of the mouse starts the 5 seconds again. */
async function opened(page: Page, address = "/"): Promise<void> {
  await page.clock.install();
  await page.goto(address);
  await expect(page.locator(".fp-track")).toHaveAttribute("data-shown", /\d/, { timeout: 15_000 });
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 2000);
  await page.mouse.move(640, 450);
}

test("M6-6, L-10: after 5 seconds with nothing done, the page moves down by itself, evenly and without a jump", async ({ site }) => {
  const page = await site.browse();
  await opened(page);
  await nothingFor(page, 4000);
  expect(await at(page)).toBe(0);
  await page.clock.runFor(1500);
  const seen: number[] = [];
  for (let i = 0; i < 40; i++) {
    await page.clock.runFor(50);
    seen.push(await at(page));
  }
  const steps = seen.slice(1).map((y, i) => y - seen[i]!);
  expect(seen.at(-1)).toBeGreaterThan(150);
  // It never goes back, and 50 ms never moves it more than 3 hundredths of a screen.
  expect(Math.min(...steps)).toBeGreaterThanOrEqual(0);
  expect(Math.max(...steps)).toBeLessThan(0.03 * 900);
});

test("M6-6, L-10: it plays the whole story, and stops at the example questions", async ({ site }) => {
  test.slow();
  const page = await site.browse();
  await opened(page);
  await page.clock.runFor(35_000);
  expect(await at(page)).toBeGreaterThan(4 * 900);
  await page.clock.runFor(40_000);
  await expect(page.getByRole("region", { name: "What would you steelman?" }).locator(".wheel")).toBeInViewport({ ratio: 0.9 });
  const end = await at(page);
  await nothingFor(page, 10_000);
  expect(await at(page)).toBe(end);
});

for (const [what, act] of [
  ["a key", (page: Page) => page.keyboard.press("Shift")],
  ["a press", (page: Page) => page.mouse.click(300, 300)],
  ["a scroll", (page: Page) => page.mouse.wheel(0, 40)],
] as const) {
  test(`M6-6, L-10: ${what} stops it, and it doesn't start again`, async ({ site }) => {
    const page = await site.browse();
    await opened(page);
    await page.clock.fastForward(5000);
    await page.clock.runFor(1500);
    expect(await at(page)).toBeGreaterThan(50);
    await act(page);
    await page.waitForTimeout(400);
    const stopped = await at(page);
    await nothingFor(page, 9000);
    expect(await at(page)).toBe(stopped);
  });
}

test("M6-6, L-10: moving the mouse or pressing something before it starts makes it wait another 5 seconds", async ({ site }) => {
  const page = await site.browse();
  await opened(page);
  await nothingFor(page, 3500);
  await page.mouse.move(400, 300);
  await nothingFor(page, 3500);
  await page.mouse.click(500, 320);
  await nothingFor(page, 4000);
  expect(await at(page)).toBe(0);
  await page.clock.runFor(2000);
  expect(await at(page)).toBeGreaterThan(0);
});

test("M6-6, L-10: it leaves alone someone using the keyboard, someone who has scrolled, and a link to a place on the page", async ({ site }) => {
  const page = await site.browse();
  await opened(page);
  await page.keyboard.press("Tab");
  await nothingFor(page, 9000);
  expect(await at(page)).toBe(0);

  const scrolled = await site.browse();
  await opened(scrolled);
  await scrolled.evaluate(() => window.scrollTo(0, 200));
  await nothingFor(scrolled, 9000);
  expect(await at(scrolled)).toBe(200);

  const linked = await site.browse();
  await opened(linked, "/#about");
  const there = await at(linked);
  expect(there).toBeGreaterThan(900);
  await nothingFor(linked, 9000);
  expect(await at(linked)).toBe(there);
});

test("M6-6, L-10, M-04: with reduced motion, the page never moves by itself", async ({ site }) => {
  const page = await site.browse();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install();
  await page.goto("/");
  await expect(page.locator(".fp-still").first()).toBeVisible();
  await nothingFor(page, 12_000);
  expect(await at(page)).toBe(0);
});
