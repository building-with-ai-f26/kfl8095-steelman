// Space canvases, tidied (G-01, G-02, G-05, A-01; the builder, Dec 3).
// - A long space name in Your spaces ends in an ellipsis inside its row, as Slack's and GitHub's sidebars cut a long
//   channel or repository name, and the link still says the whole name.
// - A space's card on its own page has no strip of canvas, because the canvas is already all around it. Find spaces
//   keeps the strip, since there each card is a different space on the page's plain canvas.
// - Space settings draws the whole page on the canvas being picked, the moment it's picked, as Slack's and GitHub's
//   theme pickers repaint the whole app, so the hero needs no strip either.
// - Every gradient is lighter at its top than at its bottom.
// - A gradient's swatch shows a close-up of its canvas (the builder, Dec 5): the texture at the size the page draws it,
//   over the middle third of the gradient, with no rim along its top or bottom edge.
// - New space's Cancel is a real button beside Create space, as GitHub's dialogs put a bordered Cancel before the
//   primary button (the builder, Dec 5).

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

/** The mean luminance of each pixel row of an element, from a screenshot of it, top to bottom. */
const rows = async (page: Page, element: Locator): Promise<number[]> => {
  const png = (await element.screenshot({ animations: "disabled" })).toString("base64");
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const { data: pixels } = context.getImageData(0, 0, image.width, image.height);
    const linear = (value: number) => {
      const s = value / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    const out: number[] = [];
    // The middle half of each row, away from the rounded corners.
    const from = Math.floor(image.width / 4);
    const to = Math.ceil((image.width * 3) / 4);
    for (let y = 0; y < image.height; y++) {
      let sum = 0;
      for (let x = from; x < to; x++) {
        const i = (y * image.width + x) * 4;
        sum += 0.2126 * linear(pixels[i]!) + 0.7152 * linear(pixels[i + 1]!) + 0.0722 * linear(pixels[i + 2]!);
      }
      out.push(sum / (to - from));
    }
    return out;
  }, png);
};

test("G-02: a gradient's swatch is a close-up of its canvas, with the texture at its page size, the middle of the gradient, and no band at its edges", async ({ board }) => {
  const maya = await board.open("maya.chen", { width: 1280, at: "/spaces/new" });
  const radios = maya.getByRole("radiogroup", { name: "Canvas" }).getByRole("radio");
  await expect(radios).toHaveCount(26);
  const gradients = await radios.evaluateAll((each) =>
    each
      .map((radio) => {
        const style = getComputedStyle(radio);
        return {
          name: radio.getAttribute("aria-label")!,
          stops: style.getPropertyValue("--sm-canvas-stops").trim(),
          drawn: style.backgroundSize.split(/,\s*/),
          at: style.backgroundPosition.split(/,\s*/),
          page: style.getPropertyValue("--sm-canvas-size").trim().split(/,\s*/),
        };
      })
      .filter((each) => each.stops),
  );
  expect(gradients).toHaveLength(20);
  for (const { name, stops, drawn, page, at } of gradients) {
    // Between the light and the gradient, every texture layer is drawn as large as the page draws it.
    expect(drawn.slice(1, -1), `${name}'s texture`).toEqual(page.slice(1, -1));
    // The gradient is taller than the swatch, so the swatch shows its middle.
    const [, height] = drawn.at(-1)!.split(" ");
    expect(parseFloat(height!), `${name}'s gradient height`).toBeGreaterThanOrEqual(300);
    // It is centred, so the swatch shows the gradient's middle third, not its top.
    expect(at.at(-1), `${name}'s gradient is centred`).toBe("50% 50%");

    const radio = radios.and(maya.getByRole("radio", { name, exact: true }));
    // No rim: the swatch's border is clear, and the gradient is drawn from its outer edge, so neither the border nor the
    // gradient's far end draws a band along its top or bottom.
    const edge = await radio.evaluate((element) => ({ colour: getComputedStyle(element).borderTopColor, origin: getComputedStyle(element).backgroundOrigin }));
    expect(edge.colour, `${name}'s border`).toBe("rgba(0, 0, 0, 0)");
    expect(edge.origin.split(/,\s*/).at(-1), `${name}'s gradient starts at the outer edge`).toBe("border-box");
    const luminances = await rows(maya, radio);
    const inset = Math.round(4 * (luminances.length / (await radio.boundingBox())!.height));
    // The swatch spans well under the whole gradient's range of light.
    const colours = stops.split(",").map((each) => luminance(each.trim()));
    const whole = colours[0]! - colours.at(-1)!;
    const shown = Math.abs(luminances[inset]! - luminances[luminances.length - 1 - inset]!);
    expect(shown, `${name} shows the middle of its gradient`).toBeLessThan(whole * 0.7);
  }
});

test("G-03: New space's Cancel is a real button beside Create space, the same height, and it goes back home", async ({ board }) => {
  const maya = await board.open("maya.chen", { width: 1280, at: "/spaces/new" });
  await expect(maya.getByRole("main", { name: "New space" })).toBeVisible();
  const cancel = maya.getByRole("link", { name: "Cancel" });
  const create = maya.getByRole("button", { name: "Create space" });
  const look = await cancel.evaluate((element) => {
    const style = getComputedStyle(element);
    return { border: parseFloat(style.borderTopWidth), borderColor: style.borderTopColor, background: style.backgroundColor, decoration: style.textDecorationLine, radius: parseFloat(style.borderTopLeftRadius) };
  });
  expect(look.border, "Cancel has a border").toBeGreaterThanOrEqual(1);
  expect(look.borderColor).not.toBe("rgba(0, 0, 0, 0)");
  expect(look.background, "Cancel has a fill").not.toBe("rgba(0, 0, 0, 0)");
  expect(look.decoration).toBe("none");
  expect(look.radius).toBeGreaterThan(0);
  const [a, b] = [(await cancel.boundingBox())!, (await create.boundingBox())!];
  expect(a.height).toBeCloseTo(b.height, 0);
  expect(a.y).toBeCloseTo(b.y, 0);
  expect(a.x + a.width, "Cancel comes first").toBeLessThan(b.x);
  await cancel.click();
  await expect(maya).toHaveURL(/\/$/);
});
