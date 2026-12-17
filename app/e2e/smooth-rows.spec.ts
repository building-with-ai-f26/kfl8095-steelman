// The builder's note of December 16: "The animation between expanding and
// collapsing a row needs to be smoother / higher frame rate or something. It
// feels choppy." (A-04, A-08, A-01, M-15). It was choppy because it eased
// widths, heights, and spaces, and each step of those lays the whole board out
// and wraps every wording anew. Now the new layout is drawn once, and the
// board moves there by transforms and clips alone (web/src/board/glide.ts).
// Frame rates depend on the machine, so these tests check what makes it
// smooth, and that the motion starts and ends in the right place.
//
// Web Animations run on the page's own timeline, so the tests catch each new
// animation as it starts, hold it paused, and set its time, as
// unfold-motion.spec.ts does. Its helpers are copied here, not imported, so
// that file stays as it is.

import type { Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";
import { find } from "./support/screen.ts";

const LEAD = "Sunday is the only free day for many people who work weekdays.";
const MORE = ["Many people who work all week are free only on Sundays.", "For weekday workers, Sunday is often the only day off."];
/** What an animation may change here: nothing that lays the page out. */
const SMOOTH = ["clipPath", "opacity", "transform", "zIndex"];

async function setUp(board: TestBoard, width: number, options: { reduced?: boolean; as?: "maya.chen" } = {}): Promise<{ page: Page; argument: string; lead: string }> {
  const { argument, version } = await find(board, LEAD);
  const snapshot = await board.api("maya.chen").snapshot();
  if (snapshot.versions.filter((v: { argumentId: string }) => v.argumentId === argument).length < 4) for (const wording of MORE) await board.api("omar_h").post(`arguments/${argument}/versions`, { id: board.ids.itemId(), wording, context: "" });
  const page = await board.open(options.as ?? "jordan_w", { width });
  if (options.reduced) await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Should our library open on Sundays?");
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
  return { page, argument, lead: version };
}

interface Caught {
  changes: string[];
  row: string | null;
  duration: number;
  delay: number;
}

/** Clicks in the page itself and holds the Web Animations that start, paused, before any has run more than a few ms. */
function clickAndCatch(page: Page, selector: string): Promise<Caught[]> {
  return page.evaluate(async (selector) => {
    const ours = () => document.getAnimations().filter((animation) => !(animation instanceof CSSAnimation) && !(animation instanceof CSSTransition));
    const earlier = new Set(ours());
    document.querySelector<HTMLElement>(selector)!.click();
    let held: Animation[] = [];
    for (let k = 0; k < 2_000 && !held.length; k++) {
      await new Promise((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = resolve;
        channel.port2.postMessage(null);
      });
      held = ours().filter((animation) => !earlier.has(animation));
    }
    for (const animation of held) animation.pause();
    (window as unknown as { held: Animation[] }).held = held;
    return held.map((animation) => {
      const effect = animation.effect as KeyframeEffect;
      const changes = effect.getKeyframes().flatMap((keyframe) => Object.keys(keyframe).filter((key) => !["offset", "computedOffset", "easing", "composite"].includes(key)));
      return { changes: [...new Set(changes)], row: effect.target!.closest<HTMLElement>("[data-node]")?.dataset.node ?? null, duration: Number(effect.getComputedTiming().duration), delay: Number(effect.getTiming().delay) };
    });
  }, selector);
}

async function frameAt(page: Page, ms: number): Promise<void> {
  await page.evaluate((ms) => {
    for (const animation of (window as unknown as { held: Animation[] }).held) animation.currentTime = Math.min(ms, Number(animation.effect!.getComputedTiming().endTime) - 0.01);
  }, ms);
  await page.clock.runFor(40);
}

async function finish(page: Page): Promise<void> {
  await page.evaluate(() => (window as unknown as { held: Animation[] }).held.forEach((animation) => animation.finish()));
  await settled(page);
}

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => document.getAnimations().length === 0);
  await page.clock.runFor(40);
}

type Places = Record<string, { left: number; top: number; width: number; height: number }>;

/** Where each lead card, header, importance vote, and wording is drawn, in the window. `wording` gives its own size too. */
function places(page: Page): Promise<Places> {
  return page.evaluate(() => {
    const out: Record<string, { left: number; top: number; width: number; height: number }> = {};
    const put = (key: string, element: Element | null) => {
      const box = element?.getBoundingClientRect();
      if (box?.width) out[key] = { left: box.left, top: box.top, width: box.width, height: box.height };
    };
    for (const column of document.querySelectorAll<HTMLElement>(".sm-board > [data-option]")) put(`head:${column.dataset.option}`, column.querySelector(".sm-column-head"));
    for (const node of document.querySelectorAll<HTMLElement>(".sm-board [data-node]")) {
      put(`card:${node.dataset.node}`, node.querySelector(".sm-card"));
      put(`vote:${node.dataset.node}`, node.querySelector(":scope > .sm-vote"));
      put(`badge:${node.dataset.node}`, node.querySelector(".sm-stack-count, .sm-fold-count"));
    }
    return out;
  });
}

function apart(a: Places, b: Places, within = 1): string[] {
  return Object.keys({ ...a, ...b }).flatMap((key) => {
    const [x, y] = [a[key], b[key]];
    if (!x || !y) return [`${key} is in only one of them`];
    return (["left", "top", "width", "height"] as const).filter((side) => Math.abs(x[side] - y[side]) > within).map((side) => `${key}: ${side} ${x[side]} and ${y[side]}`);
  });
}

/** Wordings and controls drawn at another size than their own, which would look stretched. */
function stretched(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".sm-board :is(.sm-claim, .sm-byline, .sm-column-head h2, .sm-head-button, .sm-vote, .sm-expand, .sm-stack-count, .sm-fold-count)")].flatMap((element) => {
      const box = element.getBoundingClientRect();
      const off = Math.max(Math.abs(box.width - element.offsetWidth), Math.abs(box.height - element.offsetHeight));
      return box.width && box.bottom > 0 && box.top < window.innerHeight && off > 1.5 ? [`${element.className || element.tagName} is ${box.width}×${box.height}, not ${element.offsetWidth}×${element.offsetHeight}`] : [];
    }),
  );
}

/** Rows on screen whose wire doesn't end on their lead card as it's drawn, level with its first line. */
function loose(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const scene = document.querySelector(".sm-scene")!.getBoundingClientRect();
    return [...document.querySelectorAll<HTMLElement>(".sm-board [data-node]")].flatMap((node) => {
      const card = node.querySelector(".sm-card")!.getBoundingClientRect();
      if (!card.width || card.bottom < 0 || card.top > window.innerHeight) return [];
      const wire = document.querySelector<SVGPathElement>(`.sm-links path[data-to="row:${node.dataset.node}"]`);
      const d = wire?.getAttribute("d") ?? "";
      const [endX = NaN, endY = NaN] = (/L(\S+) (\S+)$/.exec(d) ?? []).slice(1).map(Number);
      const { x, y } = new DOMMatrix(wire ? getComputedStyle(wire).transform : "none").transformPoint({ x: endX, y: endY });
      return Math.abs(x - (card.left - scene.left)) <= 1.5 && Math.abs(y - (card.top - scene.top + 16)) <= 1.5 ? [] : [`${node.dataset.node}: ends at ${x}, ${y}, and a card at ${card.left - scene.left}, ${card.top - scene.top}`];
    });
  });
}

/** The wires as they're written in the page, whatever transform they're played with. */
const written = (page: Page) => page.evaluate(() => [...document.querySelectorAll(".sm-links path")].map((path) => path.getAttribute("d")));

const expectSmooth = (caught: Caught[]) => expect(caught.flatMap((each) => each.changes).filter((change) => !SMOOTH.includes(change))).toEqual([]);

for (const width of [1280, 375]) {
  test(`A-04 A-01 M-15: at ${width} px, a row unfolds and folds by transforms alone, from the screen before to the layout drawn without motion`, async ({ board }) => {
    const { page, argument } = await setUp(board, width);
    const folded = await places(page);

    const unfold = await clickAndCatch(page, `[data-node="${argument}"] .sm-stack-button`);
    expect(unfold.length).toBeGreaterThan(0);
    expectSmooth(unfold);
    await frameAt(page, 0);
    expect(apart(await places(page), folded)).toEqual([]);
    for (const ms of [0, 60, 200]) {
      await frameAt(page, ms);
      expect(await stretched(page), `${ms} ms`).toEqual([]);
      expect(await loose(page), `${ms} ms`).toEqual([]);
    }
    // The wires are drawn once, where they end, and play there as the cards do. Redrawn on each frame, they'd trail the cards.
    const wires = await written(page);
    await finish(page);
    expect(await written(page)).toEqual(wires);
    const unfolded = await places(page);

    const fold = await clickAndCatch(page, `[data-node="${argument}"] .sm-fold`);
    expectSmooth(fold);
    // One motion: everything starts and ends together, a little quicker than it opened.
    expect(new Set(fold.map((each) => `${each.delay} ${each.duration}`))).toEqual(new Set(["0 300"]));
    await frameAt(page, 0);
    expect(apart(await places(page), unfolded)).toEqual([]);
    for (const ms of [0, 60, 150]) {
      await frameAt(page, ms);
      expect(await stretched(page), `${ms} ms`).toEqual([]);
      expect(await loose(page), `${ms} ms`).toEqual([]);
    }
    await finish(page);
    expect(apart(await places(page), folded)).toEqual([]);

    const still = await setUp(board, width, { reduced: true });
    await still.page.evaluate((argument) => document.querySelector<HTMLElement>(`[data-node="${argument}"] .sm-stack-button`)!.click(), argument);
    await expect(still.page.locator(`[data-node="${argument}"] .sm-track`)).toBeVisible();
    expect(apart(await places(still.page), unfolded)).toEqual([]);
  });
}

test("A-04 M-15: opening one row while another is open moves both by transforms alone, and the new row's parts don't lie over the row above", async ({ board }) => {
  const { page, argument } = await setUp(board, 1280);
  await page.evaluate((argument) => document.querySelector<HTMLElement>(`[data-node="${argument}"] .sm-stack-button`)!.click(), argument);
  await settled(page);
  const open = await places(page);
  const next = await page.evaluate((argument) => document.querySelector(`[data-node="${argument}"] ~ [data-node]`)!.getAttribute("data-node")!, argument);

  expectSmooth(await clickAndCatch(page, `[data-node="${next}"] .sm-stack-button`));
  await frameAt(page, 0);
  expect(apart(await places(page), open)).toEqual([]);
  // The new row's axis starts where the row was, so it's under its card and not over the row above.
  const axis = await page.evaluate((next) => document.querySelector(`[data-node="${next}"] > .sm-track-axis`)!.getBoundingClientRect().top, next);
  expect(axis).toBeGreaterThanOrEqual(open[`card:${next}`]!.top - 1);
  await finish(page);
});

test("A-04 M-15: a fold clicked during an unfold starts with every card, header, vote, and badge where it was drawn", async ({ board }) => {
  const { page, argument } = await setUp(board, 1280);
  await clickAndCatch(page, `[data-node="${argument}"] .sm-stack-button`);
  await frameAt(page, 120);
  const drawn = await places(page);
  await clickAndCatch(page, `[data-node="${argument}"] .sm-fold`);
  await frameAt(page, 0);
  expect(apart(await places(page), drawn)).toEqual([]);
  expect(await loose(page)).toEqual([]);
  await finish(page);
});

test("A-04 M-15: on a long board, rows far outside the window don't animate", async ({ board }) => {
  for (let k = 0; k < 18; k++) await board.api("jordan_w").post("arguments", { id: board.ids.itemId(), optionId: board.demo.options.yes, versionId: board.ids.itemId(), wording: `Extra reason number ${k} for opening the library on one more day.`, context: "" });
  const { page, argument } = await setUp(board, 1280);
  const far = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".sm-board [data-node]")].filter((node) => node.getBoundingClientRect().top > 2.5 * window.innerHeight).map((node) => node.dataset.node!));
  expect(far.length).toBeGreaterThan(0);
  const caught = await clickAndCatch(page, `[data-node="${argument}"] .sm-stack-button`);
  expect(caught.filter((each) => each.row && far.includes(each.row))).toEqual([]);
  await finish(page);
});

test("A-04 M-15: a row that the move pushes out of the window, or brings into it, starts at the size it had", async ({ board }) => {
  for (let k = 0; k < 6; k++) await board.api("jordan_w").post("arguments", { id: board.ids.itemId(), optionId: board.demo.options.no, versionId: board.ids.itemId(), wording: `Extra reason number ${k} for keeping the library closed on the one day of the week when nobody who works there has to come in, and when the building can be cleaned and repaired without anyone in the way.`, context: "" });
  const { page, argument } = await setUp(board, 1280);
  const press = async (button: string) => {
    await page.evaluate(([argument, button]) => document.querySelector<HTMLElement>(`[data-node="${argument}"] ${button}`)!.click(), [argument, button] as const);
    await settled(page);
  };
  // The window ends where a row of the other column is on screen while this one is folded, and below it once it's open.
  const folded = await places(page);
  await press(".sm-stack-button");
  const unfolded = await places(page);
  await press(".sm-fold");
  const crossing = Object.keys(folded).find((key) => key.startsWith("card:") && folded[key]!.left > 600 && folded[key]!.top > 400 && unfolded[key]!.top - folded[key]!.top > 60)!;
  const height = Math.round(unfolded[crossing]!.top - 10);
  await page.setViewportSize({ width: 1280, height });
  await settled(page);
  const onScreen = async () => Object.fromEntries(Object.entries(await places(page)).filter(([, box]) => box.top < height && box.top + box.height > 0));
  for (const button of [".sm-stack-button", ".sm-fold"]) {
    const before = await onScreen();
    await clickAndCatch(page, `[data-node="${argument}"] ${button}`);
    await frameAt(page, 0);
    expect(apart(await onScreen(), before), button).toEqual([]);
    await finish(page);
    expect(crossing in (await onScreen()), "the row crosses the window's edge").toBe(button === ".sm-fold");
  }
});

test("A-08 A-01 M-15: a column hides and comes back by transforms alone, and nothing in the other column is stretched", async ({ board }) => {
  const { page } = await setUp(board, 1280, { as: "maya.chen" });
  const before = await places(page);
  await page.locator(`#sm-col-${board.demo.options.yes} .sm-column-tools [aria-haspopup="menu"]`).click();
  expectSmooth(await clickAndCatch(page, '[role="menu"] [data-action="hide-col"]'));
  for (const ms of [0, 80, 210]) {
    await frameAt(page, ms);
    expect(await stretched(page), `${ms} ms`).toEqual([]);
    expect(await loose(page), `${ms} ms`).toEqual([]);
  }
  await finish(page);
  expectSmooth(await clickAndCatch(page, ".sm-col-hidden .sm-column-head"));
  await frameAt(page, 210);
  expect(await loose(page)).toEqual([]);
  await finish(page);
  expect(apart(await places(page), before)).toEqual([]);
});
