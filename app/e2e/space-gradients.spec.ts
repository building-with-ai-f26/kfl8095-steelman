// Twenty gradient canvases (G-02, A-01, E-06, M-04; the builder, Dec 3). A space can take one of twenty gradients as
// its canvas, besides the six pale tints. Each runs through five colours from the top of the board to its bottom,
// under a small texture of its own. On a board, what's drawn straight on the canvas, the importance key and its
// caption and the wires, turns black where the canvas is light and white where it's dark, so it never disappears into
// the canvas. The canvas drifts as the page scrolls (M3d-22), so the ink is chosen again as it moves.
//
// axe-core can't judge contrast over a background image, so the tests read the canvas's own pixels under the caption
// and beside the wires, with the board's decoration hidden, and work out the contrast themselves.

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";

const PALE = ["Warm stone", "Cool gray", "Sand", "Slate", "Sage", "Lilac"];
const GRADIENTS = [
  "Indigo hour", "Cedar smoke", "Moon haze", "Kyoto dusk", "Harbor dawn", "Moss light", "Yuzu grove", "Aurora field", "Sage horizon", "Kelp forest",
  "Low tide", "Fuji morning", "Snow country", "Lantern dusk", "Tottori dunes", "Autumn ridge", "Persimmon haze", "Plum ember", "Shrine gate", "Red horizon",
];
const NAME = "Gradient pod";
const ABOUT = "Pod 6 tries the gradients here.";

const surface = (page: Page): Locator => page.locator(".sm-surface");
const caption = (page: Page): Locator => page.locator(".sm-hex-vkey .sm-hex-caption");

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => document.getAnimations().length === 0);
  await page.clock.runFor(40);
}

/** Maya puts the demo board in a new space with the given canvas, and returns a way to change it. */
async function spaceForBoard(board: TestBoard, canvas: string): Promise<{ space: string; canvasTo: (canvas: string) => Promise<unknown> }> {
  const space = board.ids.itemId();
  await board.api("maya.chen").post("../../spaces", { id: space, name: NAME, about: ABOUT, canvas });
  await board.api("maya.chen").put("space", { space });
  return { space, canvasTo: (next) => board.api("maya.chen").put(`../../spaces/${space}`, { name: NAME, about: ABOUT, canvas: next }) };
}

async function reopen(page: Page, canvas: string): Promise<void> {
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Should our library open on Sundays?");
  await expect(surface(page)).toHaveAttribute("data-canvas", canvas);
  await settled(page);
}

/** Jordan adds twelve arguments to Yes, so the board scrolls well past its top. */
async function lengthen(board: TestBoard): Promise<void> {
  for (let n = 1; n <= 12; n++) {
    await board.api("jordan_w").post("arguments", { id: board.ids.itemId(), optionId: board.demo.options.yes, versionId: board.ids.itemId(), wording: `Extra reason number ${n} for opening.`, context: "" });
  }
}

const luminance = ([r, g, b]: readonly number[]) => {
  const [lr, lg, lb] = [r!, g!, b!].map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lr! + 0.7152 * lg! + 0.0722 * lb!;
};
const contrast = (a: readonly number[], b: readonly number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
const rgb = (css: string): number[] => (css.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);

/** The average colour of the canvas in a box on screen, with everything on the board hidden but the canvas. */
async function canvasIn(page: Page, box: { x: number; y: number; width: number; height: number }): Promise<number[]> {
  const hide = await page.addStyleTag({ content: "#steelman-study .sm-surface > :not(.sm-canvas-frame) { visibility:hidden !important; }" });
  const clip = { x: Math.round(box.x), y: Math.round(box.y), width: Math.max(2, Math.round(box.width)), height: Math.max(2, Math.round(box.height)) };
  const png = await page.screenshot({ clip, animations: "disabled" });
  await hide.evaluate((style) => (style as Element).remove());
  return page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d")!;
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    const sum = [0, 0, 0];
    for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) sum[c]! += data[i + c]!;
    return sum.map((total) => total / (data.length / 4));
  }, png.toString("base64"));
}

/**
 * The caption's lowest contrast with the canvas behind it, slice by slice down the screen. Its letters are painted with
 * hard bands of black and white (--sm-ink-text, "to top" in its half-turned frame, so from its top on screen), and each
 * slice is measured with the ink its band gives it, against the canvas's own pixels behind that slice.
 */
async function captionContrast(page: Page): Promise<{ ratio: number; colour: number[]; behind: number[] }> {
  const box = (await caption(page).boundingBox())!;
  const paint = await caption(page).evaluate((element) => (element as HTMLElement).style.getPropertyValue("--sm-ink-text"));
  const bands = [...paint.matchAll(/(#[0-9a-f]{6}) ([\d.]+)% ([\d.]+)%/g)].map((m) => ({ colour: [1, 3, 5].map((i) => parseInt(m[1]!.slice(i, i + 2), 16)), from: Number(m[2]) / 100, to: Number(m[3]) / 100 }));
  expect(bands.length, `the caption's ink bands, ${paint}`).toBeGreaterThan(0);
  // The letters are painted with those bands: the caption's own background is the banded gradient, clipped to its text.
  const painted = await caption(page).evaluate((element) => {
    const style = getComputedStyle(element);
    return { image: style.backgroundImage, clip: style.getPropertyValue("-webkit-background-clip") || style.backgroundClip };
  });
  expect(painted.image, "the caption's letters are painted with its ink bands").toMatch(/^linear-gradient\(/);
  expect(painted.clip).toBe("text");
  const SLICES = 6;
  let worst = { ratio: Infinity, colour: [0, 0, 0], behind: [0, 0, 0] };
  for (let k = 0; k < SLICES; k++) {
    const middle = (k + 0.5) / SLICES;
    const colour = (bands.find((band) => middle <= band.to) ?? bands.at(-1)!).colour;
    const behind = await canvasIn(page, { x: box.x, y: box.y + (box.height * k) / SLICES, width: box.width, height: box.height / SLICES });
    const ratio = contrast(colour, behind);
    if (ratio < worst.ratio) worst = { ratio, colour, behind };
  }
  return worst;
}

/**
 * The wire's colour where it leaves the question, as its ink gradient paints it there, and the canvas just beside it.
 * The wires take their ink from a gradient in their own SVG, from the top of the canvas to its bottom.
 */
async function wireContrast(page: Page): Promise<{ ratio: number; colour: number[]; behind: number[] }> {
  const at = await page.evaluate(() => {
    const links = document.querySelector<SVGSVGElement>(".sm-links")!;
    const path = links.querySelector("path")!;
    const stroke = getComputedStyle(path).stroke;
    const id = stroke.match(/#([^")]+)/)?.[1];
    const gradient = id ? links.querySelector<SVGLinearGradientElement>(`#${CSS.escape(id)}`) : null;
    const box = path.getBoundingClientRect();
    const top = links.getBoundingClientRect().top;
    // The wire's first point, in the SVG's own units, which are the board's pixels.
    const y = box.top + 2 - top;
    let colour = stroke;
    if (gradient) {
      const y1 = Number(gradient.getAttribute("y1"));
      const y2 = Number(gradient.getAttribute("y2"));
      const offset = (y - y1) / (y2 - y1);
      const stops = [...gradient.querySelectorAll("stop")];
      const stop = stops.find((each, k) => Number(each.getAttribute("offset")) <= offset && Number(stops[k + 1]?.getAttribute("offset") ?? 2) >= offset) ?? stops[0]!;
      colour = stop.getAttribute("stop-color")!;
    }
    return { colour, x: box.left + 6, y: box.top + 2 };
  });
  const colour = at.colour.startsWith("#") ? [1, 3, 5].map((i) => parseInt(at.colour.slice(i, i + 2), 16)) : rgb(at.colour);
  const behind = await canvasIn(page, { x: at.x, y: at.y, width: 8, height: 4 });
  return { ratio: contrast(colour, behind), colour, behind };
}

test("G-02, M-04: Space settings offers the six pale canvases and the twenty gradients by name, and the hero shows the one picked", async ({ board }) => {
  const maya = await board.open("maya.chen", { width: 1280, at: "/spaces/new" });
  const canvases = maya.getByRole("radiogroup", { name: "Canvas" });
  await expect(canvases.getByRole("radio")).toHaveCount(26);
  const names = await canvases.getByRole("radio").evaluateAll((radios) => radios.map((radio) => radio.getAttribute("aria-label")));
  expect(names).toEqual([...PALE, ...GRADIENTS]);
  await canvases.getByRole("radio", { name: "Kyoto dusk" }).click();
  await expect(canvases.getByRole("radio", { name: "Kyoto dusk" })).toHaveAttribute("aria-checked", "true");
  // The whole page is drawn on the canvas picked, so the hero needs no strip of it (the builder, Dec 3).
  const page = maya.locator("#steelman-study .sm-home");
  await expect(page).toHaveAttribute("data-canvas", "kyoto-dusk");
  expect(await page.evaluate((element) => getComputedStyle(element).backgroundImage)).toContain("linear-gradient(");
  await settled(maya);
  const results = await new AxeBuilder({ page: maya }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
});

test("G-02, A-01, E-06: a board in a gradient space runs from the gradient's top colour to its bottom one, and its miniature and the sidebar's swatch show it too", async ({ board }) => {
  const { space } = await spaceForBoard(board, "kyoto-dusk");
  const maya = await board.open("maya.chen", { width: 1280 });
  await expect(surface(maya)).toHaveAttribute("data-canvas", "kyoto-dusk");
  await settled(maya);
  const box = (await surface(maya).boundingBox())!;
  // Kyoto dusk runs from a soft orange at the top to a slate blue at the bottom, light first (the builder, Dec 3).
  const top = await canvasIn(maya, { x: box.x + 4, y: box.y + 4, width: 24, height: 12 });
  await maya.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await settled(maya);
  const end = (await surface(maya).boundingBox())!;
  const bottom = await canvasIn(maya, { x: end.x + 4, y: end.y + end.height - 16, width: 24, height: 12 });
  expect(top[0]! - top[2]!, `the top is orange, rgb(${top.map(Math.round).join(", ")})`).toBeGreaterThan(80);
  expect(bottom[2]! - bottom[0]!, `the bottom is slate blue, rgb(${bottom.map(Math.round).join(", ")})`).toBeGreaterThan(20);
  expect(luminance(top), "the top is lighter than the bottom").toBeGreaterThan(luminance(bottom));

  await maya.goto(`/s/${space}`);
  const thumb = maya.locator(".sm-thumb").first();
  await expect(thumb).toHaveAttribute("data-canvas", "kyoto-dusk");
  expect(await thumb.evaluate((element) => getComputedStyle(element).backgroundImage)).toContain("linear-gradient(");
  const swatch = maya.locator(".sm-side .sm-swatch[data-canvas='kyoto-dusk']");
  expect(await swatch.evaluate((element) => getComputedStyle(element).backgroundImage)).toContain("linear-gradient(");

  // The list's "no match" box sits on the space's canvas, so it's filled nearly white, and its sentence stays readable.
  await maya.getByRole("searchbox").fill("zzzz");
  const none = maya.locator(".sm-feed-nomatch");
  await expect(none).toContainText("No steelmen match that search.");
  const { fill, text } = await none.evaluate((element) => ({ fill: getComputedStyle(element).backgroundColor, text: getComputedStyle(element.querySelector("p")!).color }));
  const [r, g, b, alpha = 1] = (fill.match(/[\d.]+/g) ?? []).map(Number);
  expect(alpha, "the box's fill is nearly opaque").toBeGreaterThanOrEqual(0.85);
  const shown = [r!, g!, b!].map((c) => c * alpha + 10 * (1 - alpha));
  expect(contrast(rgb(text), shown), "the sentence over the darkest canvas behind it").toBeGreaterThanOrEqual(4.5);
});

test("A-01, M-04: on dark and light gradients, the importance caption turns white or black and the wires follow, so both stand out from the canvas", async ({ board }) => {
  const { canvasTo } = await spaceForBoard(board, "stone");
  const maya = await board.open("maya.chen", { width: 1280 });
  const inks: Record<string, number[]> = {};
  for (const canvas of ["indigo-hour", "fuji-morning", "moss-light", "moon-haze", "kyoto-dusk", "red-horizon"]) {
    await canvasTo(canvas);
    await reopen(maya, canvas);
    const text = await captionContrast(maya);
    test.info().annotations.push({ type: "caption", description: `${canvas}: ${text.ratio.toFixed(2)}:1, rgb(${text.colour.join(", ")}) on rgb(${text.behind.map(Math.round).join(", ")})` });
    expect(text.ratio, `the caption on ${canvas}, rgb(${text.colour.join(", ")}) on rgb(${text.behind.map(Math.round).join(", ")})`).toBeGreaterThanOrEqual(4.5);
    const wire = await wireContrast(maya);
    test.info().annotations.push({ type: "wire", description: `${canvas}: ${wire.ratio.toFixed(2)}:1` });
    expect(wire.ratio, `the wire on ${canvas}, rgb(${wire.colour.join(", ")}) beside rgb(${wire.behind.map(Math.round).join(", ")})`).toBeGreaterThanOrEqual(3);
    inks[canvas] = text.colour;
    // + Option sits on the canvas too, with a fill of its own.
    const add = maya.locator(".sm-add-option");
    const { fill, label } = await add.evaluate((element) => ({ fill: getComputedStyle(element).backgroundColor, label: getComputedStyle(element).color }));
    const [r, g, b, alpha = 1] = (fill.match(/[\d.]+/g) ?? []).map(Number);
    const under = await canvasIn(maya, (await add.boundingBox())!);
    const shown = [r!, g!, b!].map((c, k) => c * alpha + under[k]! * (1 - alpha));
    expect(contrast(rgb(label), shown), `+ Option's label on ${canvas}`).toBeGreaterThanOrEqual(4.5);
  }
  // Every gradient is light at the top, where the caption is (the builder, Dec 3), so the caption is black on both.
  expect(inks["indigo-hour"]).toEqual([0, 0, 0]);
  expect(inks["fuji-morning"]).toEqual([0, 0, 0]);
});

test("A-01, M-15: as the canvas drifts with the scroll, the caption's ink is chosen again, and the pale canvases keep their own ink", async ({ board }) => {
  await lengthen(board);
  const { canvasTo } = await spaceForBoard(board, "kyoto-dusk");
  const maya = await board.open("maya.chen", { width: 1280 });
  await settled(maya);
  // The wires' ink gradient follows the canvas: as the canvas drifts down under the board, the gradient's top moves
  // down in the wires' own units by the same amount.
  const followed = async () =>
    maya.evaluate(() => {
      const layer = document.querySelector<HTMLElement>(".sm-canvas-layer")!;
      const drift = new DOMMatrix(getComputedStyle(layer).transform === "none" ? undefined : getComputedStyle(layer).transform).m42;
      return { drift, y1: Number(document.querySelector(".sm-links linearGradient")!.getAttribute("y1")) };
    });
  const still = await followed();
  await maya.evaluate(() => window.scrollTo(0, 900));
  await maya.waitForFunction(() => window.scrollY > 0);
  await maya.clock.runFor(40);
  await settled(maya);
  const drifted = await followed();
  expect(drifted.drift, "the canvas has drifted").toBeGreaterThan(20);
  expect(drifted.y1 - still.y1, "the wires' ink moves with the canvas").toBeCloseTo(drifted.drift - still.drift, 0);
  await maya.evaluate(() => window.scrollTo(0, 0));
  await maya.clock.runFor(40);
  await settled(maya);

  // The caption stays near the top of the first column, so it's measured while it's on screen, before and after the
  // canvas starts to drift under it.
  let measured = 0;
  for (const y of [0, 60, 120, 180, 240, 300]) {
    await maya.evaluate((to) => window.scrollTo(0, to), y);
    await maya.clock.runFor(40);
    await settled(maya);
    const box = await caption(maya).boundingBox();
    if (!box || box.y < 60 || box.y + box.height > maya.viewportSize()!.height) continue;
    const text = await captionContrast(maya);
    expect(text.ratio, `the caption at scroll ${y}, rgb(${text.colour.join(", ")}) on rgb(${text.behind.map(Math.round).join(", ")})`).toBeGreaterThanOrEqual(4.5);
    measured++;
  }
  expect(measured, "the caption is measured at three scrolls or more").toBeGreaterThanOrEqual(3);
  // On a pale canvas there's no ink to choose: the caption keeps its usual dark gray, and the wires their gray.
  await canvasTo("stone");
  await reopen(maya, "stone");
  await expect(caption(maya)).not.toHaveAttribute("data-ink");
  expect(rgb(await caption(maya).evaluate((element) => getComputedStyle(element).color))).not.toEqual([0, 0, 0]);
  expect(await maya.locator(".sm-links path").first().evaluate((path) => getComputedStyle(path).stroke)).not.toContain("url(");
});

test("G-02, G-05, M-04: a new space on a dark gradient fills its empty list's box nearly white, so its sentence stays readable", async ({ board }) => {
  const space = board.ids.itemId();
  await board.api("maya.chen").post("../../spaces", { id: space, name: NAME, about: ABOUT, canvas: "indigo-hour" });
  const maya = await board.open("maya.chen", { width: 1280, at: `/s/${space}` });
  const empty = maya.locator(".sm-feed-empty");
  await expect(empty).toContainText("No steelmen are in this space yet.");
  const { fill, text } = await empty.evaluate((element) => ({ fill: getComputedStyle(element).backgroundColor, text: getComputedStyle(element.querySelector("p")!).color }));
  const [r, g, b, alpha = 1] = (fill.match(/[\d.]+/g) ?? []).map(Number);
  expect(alpha, "the box's fill is nearly opaque").toBeGreaterThanOrEqual(0.85);
  // Over Indigo hour's darkest colour, #23284F, the sentence still reaches 4.5:1.
  const shown = [r!, g!, b!].map((c, k) => c * alpha + [0x23, 0x28, 0x4f][k]! * (1 - alpha));
  expect(contrast(rgb(text), shown)).toBeGreaterThanOrEqual(4.5);
});

test("G-02: arrowing through the canvases saves only the one the keys rest on, not each one passed", async ({ board }) => {
  const space = board.ids.itemId();
  await board.api("maya.chen").post("../../spaces", { id: space, name: NAME, about: ABOUT, canvas: "lilac" });
  const maya = await board.open("maya.chen", { width: 1280, at: `/s/${space}/settings` });
  const puts: string[] = [];
  maya.on("request", (request) => {
    if (request.method() === "PUT" && new URL(request.url()).pathname === `/api/spaces/${space}`) puts.push(request.postData() ?? "");
  });
  const canvases = maya.getByRole("radiogroup", { name: "Canvas" });
  await canvases.getByRole("radio", { name: "Lilac" }).focus();
  for (let n = 0; n < 5; n++) await maya.keyboard.press("ArrowRight");
  // Five steps from Lilac is Harbor dawn; the page shows it at once, and it's saved once the keys rest.
  await expect(canvases.getByRole("radio", { name: "Harbor dawn" })).toHaveAttribute("aria-checked", "true");
  await expect(maya.locator("#steelman-study .sm-home")).toHaveAttribute("data-canvas", "harbor-dawn");
  await maya.clock.runFor(1000);
  await expect(maya.locator(".sm-space-edit .sm-live")).toHaveText("The canvas is now Harbor dawn.");
  expect(puts.map((body) => (JSON.parse(body) as { canvas: string }).canvas)).toEqual(["harbor-dawn"]);
  const saved = (await board.api("maya.chen").get(`../../spaces/${space}`)) as { canvas: string };
  expect(saved.canvas).toBe("harbor-dawn");

  // A canvas the keys leave waiting is still saved when the page goes before the keys rest.
  await canvases.getByRole("radio", { name: "Harbor dawn" }).focus();
  await maya.keyboard.press("ArrowRight");
  await expect(canvases.getByRole("radio", { name: "Moss light" })).toHaveAttribute("aria-checked", "true");
  await maya.reload();
  await expect.poll(async () => ((await board.api("maya.chen").get(`../../spaces/${space}`)) as { canvas: string }).canvas).toBe("moss-light");

  // A click while a canvas the keys reached is waiting cancels it, and the canvas clicked is the one kept.
  await expect(canvases.getByRole("radio", { name: "Moss light" })).toHaveAttribute("aria-checked", "true");
  await canvases.getByRole("radio", { name: "Moss light" }).focus();
  await maya.keyboard.press("ArrowRight");
  await canvases.getByRole("radio", { name: "Moss light" }).click();
  await maya.clock.runFor(1000);
  await expect(canvases.getByRole("radio", { name: "Moss light" })).toHaveAttribute("aria-checked", "true");
  await expect.poll(async () => ((await board.api("maya.chen").get(`../../spaces/${space}`)) as { canvas: string }).canvas).toBe("moss-light");
});
