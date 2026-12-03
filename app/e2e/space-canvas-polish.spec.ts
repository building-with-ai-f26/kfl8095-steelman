// Space canvases, tidied (G-01, G-02, G-05, A-01; the builder, Dec 3).
// - A long space name in Your spaces ends in an ellipsis inside its row, as Slack's and GitHub's sidebars cut a long
//   channel or repository name, and the link still says the whole name.
// - A space's card on its own page has no strip of canvas, because the canvas is already all around it. Find spaces
//   keeps the strip, since there each card is a different space on the page's plain canvas.
// - Space settings draws the whole page on the canvas being picked, the moment it's picked, as Slack's and GitHub's
//   theme pickers repaint the whole app, so the hero needs no strip either.
// - Every gradient is lighter at its top than at its bottom.

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";

/** Forty characters, the most a name may have. */
const LONG = "Software engineering with AI - Stern '26";
const ABOUT = "Pod 6 tries long names here.";

const sidebar = (page: Page): Locator => page.getByRole("navigation", { name: "Spaces" });
const page_ = (page: Page): Locator => page.locator("#steelman-study .sm-home");

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const s = parseInt(hex.slice(i, i + 2), 16) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};

test("G-01: a long space name ends in an ellipsis inside its row in Your spaces, and its link still says the whole name", async ({ board }) => {
  const space = board.ids.itemId();
  await board.api("maya.chen").post("../../spaces", { id: space, name: LONG, about: ABOUT, canvas: "indigo-hour" });
  const maya = await board.open("maya.chen", { width: 1280, at: "/" });
  const link = sidebar(maya).getByRole("link", { name: `${LONG} 0 steelmen` });
  await expect(link).toBeVisible();

  const fits = async () => {
    const tag = link.locator(".sm-tag");
    await expect(tag).toHaveAttribute("title", LONG);
    const sizes = await tag.evaluate((element) => ({ scroll: element.scrollWidth, client: element.clientWidth, overflow: getComputedStyle(element).textOverflow }));
    expect(sizes.overflow).toBe("ellipsis");
    expect(sizes.scroll, "the name is cut").toBeGreaterThan(sizes.client);
    const row = (await link.boundingBox())!;
    const box = (await tag.boundingBox())!;
    const count = (await link.locator(".sm-side-count").boundingBox())!;
    expect(box.x + box.width, "the name ends before its count").toBeLessThanOrEqual(count.x);
    expect(count.x + count.width, "the count stays inside the row").toBeLessThanOrEqual(row.x + row.width);
  };
  await fits();
  // The open space's row is drawn white, and its name is cut the same way.
  await link.click();
  await expect(link).toHaveAttribute("aria-current", "page");
  await fits();
});

test("G-05: a space's card on its page has no strip of canvas, because the page is drawn on the canvas", async ({ board }) => {
  const space = board.ids.itemId();
  await board.api("maya.chen").post("../../spaces", { id: space, name: "Strip pod", about: ABOUT, canvas: "kyoto-dusk" });
  const maya = await board.open("maya.chen", { width: 1280, at: `/s/${space}` });
  const card = maya.getByRole("region", { name: "About Strip pod" }).filter({ visible: true });
  await expect(card.getByRole("heading", { name: "Strip pod" })).toBeVisible();
  await expect(card.locator(".sm-space-banner")).toHaveCount(0);
  await expect(page_(maya)).toHaveAttribute("data-canvas", "kyoto-dusk");
});

test("G-02, A-01: Space settings draws the page on the canvas being picked, before it's saved, and the hero has no strip", async ({ board }) => {
  const space = board.ids.itemId();
  await board.api("maya.chen").post("../../spaces", { id: space, name: "Picker pod", about: ABOUT, canvas: "lilac" });
  const maya = await board.open("maya.chen", { width: 1280, at: `/s/${space}/settings` });
  await expect(maya.getByRole("main", { name: "Settings for Picker pod" })).toBeVisible();
  await expect(page_(maya)).toHaveAttribute("data-canvas", "lilac");
  await expect(maya.locator(".sm-space-hero .sm-space-banner")).toHaveCount(0);

  const canvases = maya.getByRole("radiogroup", { name: "Canvas" });
  await canvases.getByRole("radio", { name: "Indigo hour" }).click();
  await expect(page_(maya)).toHaveAttribute("data-canvas", "indigo-hour");
  expect(await page_(maya).evaluate((element) => getComputedStyle(element).backgroundImage)).toContain("linear-gradient(");
  // The keys move the page's canvas at once, though the save waits for them to rest.
  await canvases.getByRole("radio", { name: "Indigo hour" }).focus();
  await maya.keyboard.press("ArrowRight");
  await expect(page_(maya)).toHaveAttribute("data-canvas", "cedar-smoke");

  // The way back sits straight on the canvas, so it takes a nearly white fill on a gradient.
  const back = maya.locator(".sm-profile-back");
  expect(await back.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe("rgba(255, 255, 255, 0.9)");
  const results = await new AxeBuilder({ page: maya }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);

  // New space shows its first canvas on the page too, and follows the pick.
  await maya.goto("/spaces/new");
  await expect(maya.getByRole("main", { name: "New space" })).toBeVisible();
  await expect(page_(maya)).toHaveAttribute("data-canvas", "stone");
  await maya.getByRole("radiogroup", { name: "Canvas" }).getByRole("radio", { name: "Moss light" }).click();
  await expect(page_(maya)).toHaveAttribute("data-canvas", "moss-light");
  // Making the space keeps the page on its canvas while the new space is read back, with no flash of plain gray.
  await maya.evaluate(() => {
    const home = document.querySelector("#steelman-study .sm-home")!;
    const seen: (string | null)[] = [];
    (window as unknown as { seen: (string | null)[] }).seen = seen;
    new MutationObserver(() => seen.push(home.getAttribute("data-canvas"))).observe(home, { attributes: true, attributeFilter: ["data-canvas"] });
  });
  await maya.getByRole("textbox", { name: "Name" }).fill("Moss pod");
  await maya.getByRole("button", { name: "Create space" }).click();
  await expect(maya.getByRole("main", { name: "Settings for Moss pod" })).toBeVisible();
  await expect(page_(maya)).toHaveAttribute("data-canvas", "moss-light");
  expect(await maya.evaluate(() => (window as unknown as { seen: (string | null)[] }).seen)).toEqual([]);
});

test("G-02: every gradient is lighter at its top than at its bottom", async ({ board }) => {
  const maya = await board.open("maya.chen", { width: 1280, at: "/spaces/new" });
  const radios = maya.getByRole("radiogroup", { name: "Canvas" }).getByRole("radio");
  await expect(radios).toHaveCount(26);
  const stops = await radios.evaluateAll((each) =>
    each.map((radio) => [radio.getAttribute("aria-label"), getComputedStyle(radio).getPropertyValue("--sm-canvas-stops").trim()] as const).filter(([, value]) => value),
  );
  expect(stops).toHaveLength(20);
  for (const [name, value] of stops) {
    const colours = value.split(",").map((each) => each.trim());
    expect(luminance(colours[0]!), `${name} runs ${value}`).toBeGreaterThan(luminance(colours.at(-1)!));
  }
});

/** A colour in OKLab: its lightness, and its chroma, how far it is from gray whatever its lightness. */
const oklab = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const s = parseInt(hex.slice(i, i + 2), 16) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  const [l, m, s] = [
    0.4122214708 * r! + 0.5363325363 * g! + 0.0514459929 * b!,
    0.2119034982 * r! + 0.6806995451 * g! + 0.1073969566 * b!,
    0.0883024619 * r! + 0.2817188376 * g! + 0.6299787005 * b!,
  ].map(Math.cbrt);
  return {
    lightness: 0.2104542553 * l! + 0.793617785 * m! - 0.0040720468 * s!,
    chroma: Math.hypot(1.9779984951 * l! - 2.428592205 * m! + 0.4505937099 * s!, 0.0259040371 * l! + 0.7827717662 * m! - 0.808675766 * s!),
  };
};

test("G-02: the gradients are muted and light, with no colour more saturated than 0.12 chroma or darker than 0.38 lightness in OKLab", async ({ board }) => {
  const maya = await board.open("maya.chen", { width: 1280, at: "/spaces/new" });
  const radios = maya.getByRole("radiogroup", { name: "Canvas" }).getByRole("radio");
  await expect(radios).toHaveCount(26);
  const stops = await radios.evaluateAll((each) => each.map((radio) => getComputedStyle(radio).getPropertyValue("--sm-canvas-stops").trim()).filter(Boolean));
  expect(stops).toHaveLength(20);
  // The pictures they came from reach 0.17 chroma (Kyoto dusk's orange) and fall to 0.15 lightness (near black). Every
  // colour keeps 70 percent of its chroma, and its lightness is lifted so the darkest end is a deep slate.
  for (const value of stops) {
    for (const colour of value.split(",")) {
      const { lightness, chroma } = oklab(colour.trim());
      expect(chroma, `${colour} in ${value}`).toBeLessThanOrEqual(0.12);
      expect(lightness, `${colour} in ${value}`).toBeGreaterThanOrEqual(0.38);
    }
  }
});
