// Your statistics, drawn (M7-6; L-09): the builder, Dec 16, "The statistics in your account is boring right now. Make
// them less of sentences and more graphical. Move it to the bottom of settings in order though." The last group on Your
// account is a grid of numbers with short labels, and a row of hexagons, or a bar once there are too many, for the share
// of arguments in their option's top three and of wordings that lead their row. Each tile's sentence is its hint and its
// name.

import AxeBuilder from "@axe-core/playwright";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import { signInByCode, test as signedIn } from "./support/sign-in.ts";

const PRIVATE = "Only you can see these numbers.";
const MANY = { arguments: 4, argumentsInTopThree: 3, wordings: 128, wordingsLeading: 32, sources: 1234, comments: 0, boards: 6 };

const group = (page: Page): Locator => page.locator("#statistics");
const tile = (page: Page, sentence: string): Locator => group(page).getByRole("listitem").getByRole("img", { name: sentence, exact: true });
const answering = (counts: object) => (context: BrowserContext) => context.route("**/api/account/statistics", (route) => route.fulfill({ json: counts })).then(() => undefined);

async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

for (const width of [1280, 375, 320]) {
  test(`M7-6, L-09: at ${width} px, the statistics are the last group, as numbers with short labels and no sentence on them`, async ({ board }) => {
    const page = await board.open("jordan_w", { width, at: "/account", prepare: answering(MANY) });
    await expect(group(page)).toHaveClass(/(^| )ph-no-capture( |$)/);
    expect(await page.locator(".sm-account > .sm-rgroup").evaluateAll((groups) => groups.at(-1)?.id)).toBe("statistics");
    expect(await group(page).getByRole("listitem").evaluateAll((items) => items.map((item) => (item as HTMLElement).innerText.split(/\s+/).filter(Boolean)))).toEqual([
      ["4", "Arguments"],
      ["128", "Wordings"],
      ["1,234", "Sources"],
      ["0", "Comments"],
      ["6", "Boards"],
    ]);
    expect(await group(page).evaluate((element) => (element as HTMLElement).innerText)).not.toContain(".");

    // Four hexagons, three of them filled; 128 wordings are a bar, a quarter of it filled.
    const argumentsTile = tile(page, "You wrote 4 arguments, and 3 of them are in their option’s top three.");
    await expect(argumentsTile.locator("polygon")).toHaveCount(4);
    await expect(argumentsTile.locator("polygon[data-on]")).toHaveCount(3);
    const wordings = tile(page, "You wrote 128 wordings, and 32 of them lead their row.");
    await expect(wordings.locator("polygon")).toHaveCount(0);
    const [bar, filled] = await wordings.locator(".sm-stat-bar").evaluate((element) => [element.getBoundingClientRect().width, element.firstElementChild!.getBoundingClientRect().width]);
    expect(filled! / bar!).toBeCloseTo(0.25, 1);

    // Every tile keeps what it draws inside it, and nothing scrolls sideways.
    expect(await group(page).locator(".sm-stat").evaluateAll((tiles) => tiles.filter((each) => each.scrollWidth > each.clientWidth).length)).toBe(0);
    expect(await group(page).evaluate((element) => element.getBoundingClientRect().right)).toBeLessThanOrEqual(width);
    await expectNoAxeViolations(page);
  });
}

test("M7-6, L-09: a tile's sentence shows on hover and on focus, and the lock says who can see the numbers", async ({ board }) => {
  const page = await board.open("jordan_w", { at: "/account" });
  const argumentsTile = tile(page, "You wrote 1 argument, and it is in its option’s top three.");
  await argumentsTile.hover();
  await expect(page.locator(".sm-hint")).toHaveText("You wrote 1 argument, and it is in its option’s top three.");
  await page.mouse.move(0, 0);

  const lock = group(page).getByRole("img", { name: PRIVATE, exact: true });
  await lock.focus();
  await expect(page.locator(".sm-hint")).toHaveText(PRIVATE);
  await page.keyboard.press("Tab");
  await expect(argumentsTile).toBeFocused();
  await expect(page.locator(".sm-hint")).toHaveText("You wrote 1 argument, and it is in its option’s top three.");
});

test("M7-6, L-09: fourteen hexagons fit on one line at 320 px, and a fifteenth turns the row into a bar", async ({ board }) => {
  const page = await board.open("jordan_w", { width: 320, at: "/account", prepare: answering({ ...MANY, arguments: 14, argumentsInTopThree: 5, wordings: 15, wordingsLeading: 5 }) });
  const row = group(page).locator(".sm-stat-hexes");
  await expect(row).toHaveCount(1);
  await expect(row.locator("polygon")).toHaveCount(14);
  // Drawn at its own size: not squeezed to fit.
  expect(await row.evaluate((svg) => Math.round(svg.getBoundingClientRect().width) === Number(svg.getAttribute("width")))).toBe(true);
  await expect(group(page).locator(".sm-stat-bar")).toHaveCount(1);
});

test("M7-6, L-09, L-03: the link from a profile still lands on the statistics once the groups above have loaded", async ({ board }) => {
  const page = await board.open("jordan_w", { width: 375, at: "/account#statistics" });
  await expect(page.getByRole("region", { name: "AI", exact: true })).toBeAttached();
  await expect(page.getByRole("heading", { name: "Your statistics", level: 2 })).toBeInViewport();
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("heading", { name: "Your statistics", level: 2 })).toBeInViewport();
});

test("M7-6, L-09, M-15: under reduced motion the tiles don't move", async ({ board }) => {
  const page = await board.open("jordan_w", { at: "/sign-in", prepare: (context) => context.addInitScript(() => {
    const animate = Element.prototype.animate;
    (window as unknown as { moved: number }).moved = 0;
    Element.prototype.animate = function (...args) {
      if (this.matches(".sm-stats-grid *")) (window as unknown as { moved: number }).moved += 1;
      return animate.apply(this, args);
    };
  }) });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/account");
  await expect(group(page).getByRole("listitem")).toHaveCount(5);
  expect(await page.evaluate(() => (window as unknown as { moved: number }).moved)).toBe(0);
});

for (const width of [1280, 375]) {
  signedIn(`M7-6, L-09: at ${width} px, a new account sees outlined hexagons and a short label instead of zeros`, async ({ site }) => {
    const page = await site.browse({ width });
    await signInByCode(site, page, "new.reader@school.example.edu", "new_reader");
    await page.goto("/account");
    const nothing = group(page).getByRole("img", { name: "You haven’t written anything yet.", exact: true });
    await expect(nothing).toBeVisible();
    await expect(nothing).toHaveText("Nothing yet");
    await expect(nothing.locator("polygon[data-on]")).toHaveCount(0);
    await expect(group(page).getByRole("listitem")).toHaveCount(0);
    await expectNoAxeViolations(page);
  });
}
