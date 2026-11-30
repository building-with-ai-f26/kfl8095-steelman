// The builder's tweak of Nov 29, "one opening motion" (M-15, E-07, E-03,
// G-05), at 1280 and 375 px. Opened from Home's list or from a space's list, a
// board plays one motion on the way in: it grows out of its post's miniature,
// drawn in full, and nothing starts after the growth ends. Before this tweak
// the board grew as an empty canvas, and once the growth ended it drew itself
// in (M3d-23), so two motions played one after the other. A link and a reload
// still draw the board in, as e2e/draw-in.spec.ts checks, and under reduced
// motion nothing plays.
//
// Web Animations run on the page's own timeline, which Playwright's clock
// doesn't move. The helpers here record each animate() call from the moment
// the page loads, with its ID, what it plays on, and when it starts, as
// draw-in.spec.ts's record() does. They are written here, not imported, so the
// other spec files stay as they are.

import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";

const WIDTHS = [1280, 375] as const;
const QUESTION = "Should our library open on Sundays?";
const linkTo = (id: string) => `.sm-post h2 a[href="/b/${id}"]`;

interface Started {
  /** The animation's ID: "sm-draw-in" for the board drawing itself (M3d-23), and "" for the others. */
  id: string;
  /** What it plays on: surface, question, card, or the element's class. */
  on: string;
  /** The page timeline's time when it was started, in ms. */
  at: number;
  delay: number;
  duration: number;
}

/** Records every Web Animation each page in this browser session starts, and holds each growth just after it starts. */
const record = (context: BrowserContext) =>
  context.addInitScript(() => {
    const animate = Element.prototype.animate;
    const seen = window as unknown as { started: unknown[]; grows: Animation[] };
    seen.started = [];
    seen.grows = [];
    const on = (element: Element): string => {
      if (element.matches(".sm-surface")) return "surface";
      if (element.matches(".sm-head")) return "question";
      if (element.matches(".sm-card[data-card]")) return "card";
      return String(element.getAttribute("class"));
    };
    Element.prototype.animate = function (this: Element, keyframes: Keyframe[] | PropertyIndexedKeyframes | null, options?: number | KeyframeAnimationOptions) {
      const animation = animate.call(this, keyframes, options);
      const timing = typeof options === "object" ? options : { duration: options };
      seen.started.push({ id: animation.id, on: on(this), at: Number(document.timeline.currentTime), delay: Number(timing.delay ?? 0), duration: Number(timing.duration ?? 0) });
      if (this.matches(".sm-surface")) seen.grows.push(animation);
      return animation;
    };
  });

/** Every animation the page has started since it loaded, or since forget(). */
const started = (page: Page): Promise<Started[]> => page.evaluate(() => (window as unknown as { started: Started[] }).started);
/** Forgets what the page has started so far. */
const forget = (page: Page) => page.evaluate(() => ((window as unknown as { started: unknown[] }).started = []));

/** Waits until nothing on the page is animating, CSS included, and then a little longer, so a motion that starts as another ends is caught. */
async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => document.getAnimations().length === 0);
  await page.waitForTimeout(150);
  await page.waitForFunction(() => document.getAnimations().length === 0);
}

/** --sm-slow, in ms, as the page reads it. */
function slow(page: Page): Promise<number> {
  return page.evaluate(() => {
    const value = getComputedStyle(document.documentElement).getPropertyValue("--sm-slow").trim();
    const number = parseFloat(value);
    return value.endsWith("ms") || !value.endsWith("s") ? number : number * 1000;
  });
}

/** Clicks the board's post in the list on screen, and answers what the page started on the way in and how the board looked as it began to grow. */
async function openFromList(page: Page, board: string): Promise<{ motion: Started[]; whileGrowing: { question: string; column: string; waiting: boolean } }> {
  await settled(page);
  await forget(page);
  await page.locator(linkTo(board)).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(QUESTION);
  // As the growth begins, the board's parts are already drawn in it.
  await page.waitForFunction(() => (window as unknown as { grows: Animation[] }).grows.length > 0);
  const whileGrowing = await page.evaluate(() => ({
    question: getComputedStyle(document.querySelector(".sm-head")!).opacity,
    column: getComputedStyle(document.querySelector(".sm-board > .sm-column")!).opacity,
    waiting: document.querySelector(".sm-surface")!.hasAttribute("data-drawing"),
  }));
  await settled(page);
  return { motion: await started(page), whileGrowing };
}

/** Checks that the way in was one motion: the surface's growth alone, on --sm-slow, with the board drawn in full in it. */
async function expectOneMotion(page: Page, opened: Awaited<ReturnType<typeof openFromList>>): Promise<void> {
  expect(opened.motion.map((animation) => animation.on), "only the board's surface moves on the way in").toEqual(["surface"]);
  expect(opened.motion.filter((animation) => animation.id === "sm-draw-in"), "the board doesn't draw itself in after the growth").toEqual([]);
  expect(opened.motion[0]!.duration).toBe(await slow(page));
  expect(opened.whileGrowing).toEqual({ question: "1", column: "1", waiting: false });
  // The board ends at its own layout, with nothing left on it.
  for (const selector of [".sm-surface", ".sm-head", "svg.sm-links"]) expect(await page.locator(selector).getAttribute("style")).toBeNull();
}

/** Maya puts the demo board in a space of hers, and answers the space's ID. */
async function inASpace(board: TestBoard): Promise<string> {
  const space = board.ids.itemId();
  const maya = board.api("maya.chen");
  await maya.post("../../spaces", { id: space, name: "Library friends", about: "We talk about the library.", canvas: "stone" });
  await maya.put("space", { space });
  return space;
}

for (const width of WIDTHS) {
  test(`M-15 E-07 E-03: at ${width} px, a board opened from Home's list plays one motion, growing out of its miniature drawn in full, and nothing starts after the growth`, async ({ board }) => {
    const page = await board.open("jordan_w", { width, prepare: record });
    await page.goto("/");
    await expect(page.getByRole("list", { name: "Your steelmen" })).toBeVisible();
    await expectOneMotion(page, await openFromList(page, board.demo.board));
  });

  test(`M-15 E-07 G-05: at ${width} px, a board opened from a space's list plays one motion, as from Home's list`, async ({ board }) => {
    const space = await inASpace(board);
    const page = await board.open("maya.chen", { width, prepare: record, at: `/s/${space}` });
    await expect(page.locator(".sm-feed-list")).toBeVisible();
    await expectOneMotion(page, await openFromList(page, board.demo.board));
  });

  test(`M-15 E-07: at ${width} px, opening the same board from the list a second time plays the same one motion`, async ({ board }) => {
    const page = await board.open("jordan_w", { width, prepare: record });
    await page.goto("/");
    await expect(page.getByRole("list", { name: "Your steelmen" })).toBeVisible();
    await openFromList(page, board.demo.board);
    await page.goBack();
    await expect(page.getByRole("list", { name: "Your steelmen" })).toBeVisible();
    await expectOneMotion(page, await openFromList(page, board.demo.board));
  });
}

test("M-15 E-07: under reduced motion, a board opened from the list starts no animation at all", async ({ board }) => {
  const page = await board.open("jordan_w", { prepare: record });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.getByRole("list", { name: "Your steelmen" })).toBeVisible();
  await settled(page);
  await forget(page);
  await page.locator(linkTo(board.demo.board)).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(QUESTION);
  await settled(page);
  expect(await started(page)).toEqual([]);
  expect(await page.locator(".sm-surface").getAttribute("data-drawing")).toBeNull();
});
