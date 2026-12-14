// On a narrow screen, the question's line splits to each side, and the two
// axes are matching pills (M3d-48; B-06, M-03, A-01), as the prototype shows
// it (pull request 202; tests/build-1-manual.md, December 10). At 860 px and
// narrower the board shows one side at a time under the side tabs. The
// question's line forks into one branch for each tab, with a ring at the top
// of each tab, and the chosen tab's line runs straight down to its column's
// header. The branches are measured where the tab bar rests, so they stay
// still while the bar is pinned to the top of the window. Under each option's
// header two pills say which way the axes run: an up arrow and "Most
// important", and a left arrow and "Best articulated". An unfolded row's "1 of
// N" takes the pills' type. Wider than 860 px nothing of this shows.

import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import { row } from "./support/screen.ts";

const SUNDAY = "Sunday is the only free day for many people who work weekdays.";

interface Point {
  x: number;
  y: number;
}

/** Where a path starts and ends, following its M, L, H, and V commands. */
function ends(d: string): { start: Point; end: Point } {
  let at: Point = { x: 0, y: 0 };
  let start: Point | null = null;
  for (const [, command, args] of d.matchAll(/([MLHV])([^MLHV]*)/g)) {
    const n = args!.trim().split(/[\s,]+/).map(Number);
    if (command === "M" || command === "L") at = { x: n[0]!, y: n[1]! };
    if (command === "H") at = { ...at, x: n[0]! };
    if (command === "V") at = { ...at, y: n[0]! };
    start ??= at;
  }
  return { start: start!, end: at };
}

const near = (a: Point, b: Point) => Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1;

/** What's on screen, in the scene's coordinates: the question's foot, the tab bar at rest, each tab, and the column shown. */
function measure(page: Page) {
  return page.evaluate(() => {
    const scene = document.querySelector(".sm-scene")!.getBoundingClientRect();
    const rel = (element: Element) => {
      const b = element.getBoundingClientRect();
      return { x: b.left - scene.left, y: b.top - scene.top, w: b.width, h: b.height };
    };
    const question = rel(document.querySelector(".sm-head")!);
    const bar = document.querySelector<HTMLElement>(".sm-board > .sm-sides")!;
    const shift = new DOMMatrix(getComputedStyle(bar).transform).m42;
    const tabs = [...bar.querySelectorAll<HTMLElement>('[role="tab"]')].map((tab) => {
      const t = rel(tab);
      return { id: tab.getAttribute("aria-controls")!.replace(/^sm-col-/, ""), x: t.x + t.w / 2, chosen: tab.getAttribute("aria-selected") === "true" };
    });
    const shown = [...document.querySelectorAll<HTMLElement>(".sm-board .sm-column")].filter((c) => c.offsetParent !== null && c.dataset.option);
    const heads = shown.map((c) => ({ id: c.dataset.option!, ...rel(c.querySelector(".sm-column-head")!) }));
    const paths = [...document.querySelectorAll(".sm-links path")].map((path) => ({ to: path.getAttribute("data-to") ?? "", d: path.getAttribute("d") ?? "" }));
    const rings = [...document.querySelectorAll(".sm-links circle")].map((c) => ({ x: Number(c.getAttribute("cx")), y: Number(c.getAttribute("cy")) }));
    return { foot: { x: question.x + question.w / 2, y: question.y + question.h }, top: rel(bar).y - shift, tabs, heads, paths, rings };
  });
}

/** The problems with the forked line, or none: a branch and a ring for each tab, and one straight line from the chosen tab to its column. */
async function lineProblems(page: Page): Promise<string[]> {
  const m = await measure(page);
  const problems: string[] = [];
  const branches = m.paths.filter((path) => path.to.startsWith("side:"));
  if (branches.length !== m.tabs.length) problems.push(`${branches.length} branches for ${m.tabs.length} tabs`);
  for (const tab of m.tabs) {
    const branch = branches.find((path) => path.to === `side:${tab.id}`);
    if (!branch) {
      problems.push(`no branch to tab ${tab.id}`);
      continue;
    }
    const { start, end } = ends(branch.d);
    if (!near(start, m.foot)) problems.push(`tab ${tab.id}'s branch starts at ${JSON.stringify(start)}, not the question's foot ${JSON.stringify(m.foot)}`);
    if (!near(end, { x: tab.x, y: m.top })) problems.push(`tab ${tab.id}'s branch ends at ${JSON.stringify(end)}, not the tab's top ${JSON.stringify({ x: tab.x, y: m.top })}`);
    if (!m.rings.some((ring) => near(ring, { x: tab.x, y: m.top }))) problems.push(`no ring on tab ${tab.id}`);
  }
  const chosen = m.tabs.find((tab) => tab.chosen)!;
  const lines = m.paths.filter((path) => path.to.startsWith("option:"));
  if (lines.length !== 1 || m.heads.length !== 1) problems.push(`${lines.length} option lines for ${m.heads.length} columns shown`);
  else {
    const head = m.heads[0]!;
    if (lines[0]!.to !== `option:${chosen.id}` || head.id !== chosen.id) problems.push(`the line goes to ${lines[0]!.to}, and the chosen tab is ${chosen.id}`);
    const { start, end } = ends(lines[0]!.d);
    if (!near(start, { x: chosen.x, y: m.top })) problems.push(`the straight line starts at ${JSON.stringify(start)}, not the chosen tab ${JSON.stringify({ x: chosen.x, y: m.top })}`);
    if (!near(end, { x: chosen.x, y: head.y })) problems.push(`the straight line ends at ${JSON.stringify(end)}, not its header ${JSON.stringify({ x: chosen.x, y: head.y })}`);
  }
  return problems;
}

/** Waits until the layout stands still (the board's opening motion has ended) and the forked line is in place. */
async function settled(page: Page): Promise<void> {
  let last = "";
  await expect
    .poll(
      async () => {
        const problems = await lineProblems(page);
        const now = JSON.stringify(await measure(page));
        const still = now === last;
        last = now;
        return still ? problems : ["still moving"];
      },
      { intervals: [250] },
    )
    .toEqual([]);
}

async function unfold(page: Page): Promise<void> {
  await row(page, SUNDAY).getByRole("button", { name: "Compare 2 wordings of this argument" }).click();
  await expect(row(page, SUNDAY).locator(".sm-track")).toBeVisible();
}

async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

/** The parts of the desktop axis's type that the pills and the pager's caption share at every narrow width. */
const TYPE = ["fontFamily", "fontWeight", "textTransform", "color"] as const;

for (const width of [375, 820]) {
  test(`B-06, M-03, M3d-48: at ${width} px the tabs show, the two pills sit under the header with their arrows and words, and an unfolded row says "1 of 2" in their type`, async ({ board }) => {
    const page = await board.open("jordan_w", { width });
    await expect(page.getByRole("tab")).toHaveCount(2);
    await expect(page.getByRole("tab").first()).toBeVisible();

    const first = page.locator("section.sm-column").first();
    const pills = first.locator(".sm-col-axis .sm-axis-chip");
    await expect(pills).toHaveText(["Most important", "Best articulated"]);
    await expect(pills.first()).toBeVisible();
    await expect(pills.nth(1)).toBeVisible();
    await expect(pills.first().locator("svg.lucide-arrow-up")).toBeVisible();
    await expect(pills.nth(1).locator("svg.lucide-arrow-left")).toBeVisible();
    await expect(first.locator(".sm-col-axis")).toHaveAttribute("aria-hidden", "true");
    // Side by side, under the header.
    const head = (await first.locator(".sm-column-head").boundingBox())!;
    const [up, left] = [(await pills.first().boundingBox())!, (await pills.nth(1).boundingBox())!];
    expect(up.y).toBeGreaterThanOrEqual(head.y + head.height - 1);
    expect(Math.abs(up.y - left.y)).toBeLessThanOrEqual(1);
    expect(up.x + up.width).toBeLessThanOrEqual(left.x);
    expect(left.x + left.width).toBeLessThanOrEqual(width);
    // The desktop axis pill's border, card background, and shadow (.sm-axis-chip in the prototype's stylesheet).
    const look = await pills.first().evaluate((element) => {
      const probe = document.createElement("div");
      probe.style.cssText = "background:var(--sm-card);border:1px solid var(--sm-line)";
      element.parentElement!.append(probe);
      const want = getComputedStyle(probe);
      const [background, line] = [want.backgroundColor, want.borderTopColor];
      probe.remove();
      const style = getComputedStyle(element);
      return {
        border: [style.borderTopWidth, style.borderTopStyle, style.borderTopColor === line],
        background: style.backgroundColor === background,
        shadow: style.boxShadow !== "none",
      };
    });
    expect(look).toEqual({ border: ["1px", "solid", true], background: true, shadow: true });
    // No hex key shows beside them, and the phone's old line is gone.
    await expect(page.locator(".sm-hex-key:visible")).toHaveCount(0);

    await unfold(page);
    await expect(row(page, SUNDAY).locator(".sm-pager-text")).toHaveText("1 of 2");
    await expect(row(page, SUNDAY).locator(".sm-pager")).toBeVisible();
    await expect(row(page, SUNDAY).locator(".sm-pager-dots")).toBeVisible();
    await expect(page.locator(".sm-art-direction")).toHaveCount(0);
    await expect(page.locator(".sm-hex-key:visible")).toHaveCount(0);
    const typeOf = (selector: string) => page.locator(selector).first().evaluate((element, keys) => keys.map((key) => getComputedStyle(element)[key]), [...TYPE]);
    expect(await typeOf(".sm-idea.sm-open .sm-pager")).toEqual(await typeOf("section.sm-column .sm-axis-chip"));
    // The desktop axis's size and spacing (10 px, .07em); at 480 px and narrower the prototype tightens only the pills.
    const pager = await page.locator(".sm-idea.sm-open .sm-pager").evaluate((element) => [getComputedStyle(element).fontSize, getComputedStyle(element).letterSpacing]);
    expect(pager).toEqual(["10px", "0.7px"]);
  });

  test(`A-01, M-03, M3d-48: at ${width} px the question's line forks to each tab with a ring, and choosing the other side moves the straight line to its tab`, async ({ board }) => {
    const page = await board.open("jordan_w", { width });
    await settled(page);
    const yes = await measure(page);
    expect(yes.tabs.find((tab) => tab.chosen)!.id).toBe(board.demo.options.yes);

    await page.getByRole("tab", { name: /^No/ }).click();
    await settled(page);
    const no = await measure(page);
    expect(no.tabs.find((tab) => tab.chosen)!.id).toBe(board.demo.options.no);
    // The branches stay as they were; only the straight line moves.
    expect(no.paths.filter((path) => path.to.startsWith("side:"))).toEqual(yes.paths.filter((path) => path.to.startsWith("side:")));
  });

  test(`A-01, M-03, M3d-48: at ${width} px the tabs stay pinned to the top of the window while the side scrolls, and the branches don't move`, async ({ board }) => {
    const page = await board.open("jordan_w", { width });
    await page.setViewportSize({ width, height: 500 });
    await settled(page);
    const before = (await measure(page)).paths.filter((path) => path.to.startsWith("side:"));
    const bar = page.locator(".sm-board > .sm-sides");
    await expect(bar).not.toHaveClass(/sm-pinned/);

    await page.evaluate(() => window.scrollTo(0, document.querySelector(".sm-board > .sm-sides")!.getBoundingClientRect().top + window.scrollY + 120));
    await expect(bar).toHaveClass(/sm-pinned/);
    await expect.poll(async () => Math.round((await bar.boundingBox())!.y)).toBe(0);
    await settled(page);
    expect((await measure(page)).paths.filter((path) => path.to.startsWith("side:"))).toEqual(before);

    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(bar).not.toHaveClass(/sm-pinned/);
    await settled(page);
    expect((await measure(page)).paths.filter((path) => path.to.startsWith("side:"))).toEqual(before);
  });

  test(`M-03, M3d-48: at ${width} px a control focused under the pinned tabs scrolls clear of them`, async ({ board }) => {
    const page = await board.open("jordan_w", { width });
    await page.setViewportSize({ width, height: 500 });
    await settled(page);
    const bar = page.locator(".sm-board > .sm-sides");
    // The scroll padding in app.css keeps the bar's height and an 8 px gap clear.
    const [height, padding] = await bar.evaluate((element) => [(element as HTMLElement).offsetHeight, getComputedStyle(document.documentElement).scrollPaddingTop]);
    expect(padding).toBe(`${height + 8}px`);
    // A button well down the side shown, scrolled to sit just under the window's top edge, where the pinned tabs are.
    const target = page.locator(".sm-board .sm-column[data-option]:visible button:visible").filter({ visible: true });
    const index = await target.evaluateAll((buttons) => {
      const tabs = document.querySelector(".sm-board > .sm-sides")!.getBoundingClientRect();
      return buttons.findIndex((button) => button.getBoundingClientRect().top > tabs.bottom + 200);
    });
    expect(index).toBeGreaterThanOrEqual(0);
    const button = target.nth(index);
    await button.evaluate((element) => window.scrollTo(0, window.scrollY + element.getBoundingClientRect().top - 4));
    await expect(bar).toHaveClass(/sm-pinned/);
    await expect.poll(async () => Math.round((await bar.boundingBox())!.y)).toBe(0);

    await button.focus();
    await expect(button).toBeFocused();
    await expect
      .poll(async () => {
        const [tabs, focused] = [(await bar.boundingBox())!, (await button.boundingBox())!];
        return focused.y >= tabs.y + tabs.height;
      })
      .toBe(true);
  });

  test(`B-06, M-03, A-01, M3d-48: the accessibility scan passes at ${width} px with a row unfolded`, async ({ board }) => {
    const page = await board.open("jordan_w", { width });
    await unfold(page);
    await expect.poll(() => lineProblems(page)).toEqual([]);
    await expectNoAxeViolations(page);
  });
}

test("M-03, A-08, M3d-48: at 820 px the board shows one side at a time, offers no Column view, and the Settings button is its icon alone", async ({ board }) => {
  const contributor = await board.open("jordan_w", { width: 820 });
  await expect(contributor.locator(".sm-board .sm-column:visible")).toHaveCount(1);
  await expect(contributor.getByRole("button", { name: /^Column view for/ })).toHaveCount(0);

  const owner = await board.open("maya.chen", { width: 820 });
  await expect(owner.getByRole("button", { name: "Settings" })).toHaveAttribute("data-tooltip", "Settings");
  await expect(owner.locator(".sm-settings-button span")).toBeHidden();
});

test("M-03, M3d-48: at 375 px nothing scrolls sideways, with a row unfolded", async ({ board }) => {
  const page = await board.open("jordan_w", { width: 375 });
  await unfold(page);
  await expect.poll(() => lineProblems(page)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test("A-01, B-06, M3d-48: at 1280 px there are no tabs and no pills, and the lines run from the question to each header as before", async ({ board }) => {
  const page = await board.open("jordan_w");
  await expect(page.locator(".sm-board > .sm-sides")).toBeHidden();
  await expect(page.locator(".sm-axis-chip:visible")).toHaveCount(0);
  await expect
    .poll(async () => {
      const m = await page.evaluate(() => {
        const scene = document.querySelector(".sm-scene")!.getBoundingClientRect();
        const q = document.querySelector(".sm-head")!.getBoundingClientRect();
        const heads = [...document.querySelectorAll<HTMLElement>(".sm-board .sm-column")]
          .filter((c) => c.offsetParent !== null && c.dataset.option)
          .map((c) => {
            const h = c.querySelector(".sm-column-head")!.getBoundingClientRect();
            return { id: c.dataset.option!, x: h.left - scene.left + h.width / 2, y: h.top - scene.top };
          });
        const paths = [...document.querySelectorAll(".sm-links path")].map((path) => ({ to: path.getAttribute("data-to") ?? "", d: path.getAttribute("d") ?? "" }));
        return { foot: { x: q.left - scene.left + q.width / 2, y: q.bottom - scene.top }, heads, paths };
      });
      const problems: string[] = [];
      if (m.paths.some((path) => path.to.startsWith("side:"))) problems.push("a branch to a tab");
      if (m.heads.length !== 2) problems.push(`${m.heads.length} columns`);
      for (const head of m.heads) {
        const line = m.paths.find((path) => path.to === `option:${head.id}`);
        if (!line) problems.push(`no line to ${head.id}`);
        else if (!near(ends(line.d).start, m.foot) || !near(ends(line.d).end, head)) problems.push(`the line to ${head.id} is ${line.d}`);
      }
      return problems;
    })
    .toEqual([]);
});
