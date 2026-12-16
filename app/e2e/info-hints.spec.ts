// The settings' AI headings and hints behind an info icon (K-01, M-07,
// M4d-12), as the builder asked on December 15: "limit dialogue as much as
// possible and focus on icons and intuitive design that doesn't need an
// explanation". A steelman's Settings and a space's settings each say "AI"
// once, as a heading with the robot, an info icon whose hint shows on hover,
// keyboard focus, and tap, and the switch on the heading's line, as the
// account card does. The account page's Usage analytics hint moves behind the
// same icon. The app's own tooltip (Hints.tsx) shows each hint.

import AxeBuilder from "@axe-core/playwright";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { TEST_POSTHOG, expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";

const STEELMAN_HINT = "While AI is off, Steelman runs no AI on this steelman and nobody can post an AI draft here. A person’s own agent can still read what that person can read.";
const SPACE_HINT = "While AI is off, Steelman runs no AI on this space’s steelmen and nobody can post an AI draft in them. A person’s own agent can still read what that person can read.";
const ANALYTICS_HINT = "Steelman sends PostHog the pages you visit, what you click, and replays of your screen. Anything you type is hidden.";
const SPACE_OFF = "AI is off for this space.";

const aiGroup = (scope: Locator) => scope.getByRole("region", { name: "AI", exact: true });
/** The hint's bubble beside its info button: a status region, so a press announces it (the second reader's findings). */
const hint = (page: Page) => page.locator(".sm-info-bubble:not(:empty)");
const quietPostHog = (context: BrowserContext) => context.route(`${TEST_POSTHOG.host}/**`, (route) => route.fulfill({ contentType: "text/javascript", body: "" }));

async function expectCleanScan(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);
}

async function openSettings(page: Page): Promise<Locator> {
  await page.locator(".sm-head").getByRole("button", { name: "Settings" }).click();
  const drawer = page.getByRole("dialog", { name: "Settings" });
  await expect(drawer).toBeVisible();
  return drawer;
}

async function spaceWithBoard(board: TestBoard): Promise<string> {
  const space = board.ids.itemId();
  await board.api("maya.chen").post("../../spaces", { id: space, name: "Library friends" });
  await board.api("maya.chen").put("space", { space });
  return space;
}

/** The group says AI once, as its heading, and prints none of the hint. */
async function expectOneHeading(group: Locator, printed: string): Promise<void> {
  await expect(group.getByText(/^AI$/)).toHaveCount(1);
  await expect(group.getByRole("heading", { name: "AI", exact: true })).toHaveCount(1);
  await expect(group.locator(".sm-rrow-label", { hasText: /^AI$/ })).toHaveCount(0);
  await expect(group.getByText(printed).filter({ visible: true })).toHaveCount(0);
}

/** The hint shows on hover, on keyboard focus, and on a press, in a status region, and Escape and leaving close it. */
async function expectHint(page: Page, info: Locator, text: string): Promise<void> {
  await info.hover();
  await expect(hint(page)).toHaveText(text);
  await expect(hint(page)).toHaveAttribute("role", "status");
  await page.mouse.move(0, 0);
  await expect(hint(page)).toHaveCount(0);
  await info.focus();
  await page.keyboard.press("Shift+Tab");
  await expect(hint(page)).toHaveCount(0);
  await page.keyboard.press("Tab");
  await expect(info).toBeFocused();
  await expect(hint(page)).toHaveText(text);
  await page.keyboard.press("Escape");
  await expect(hint(page)).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(hint(page)).toHaveText(text);
  await page.keyboard.press("Escape");
}

/** The hint is in the accessibility tree once at rest: as the switch's description, never also as the button's name. */
async function expectHeardOnce(scope: Locator, text: string): Promise<void> {
  expect((await scope.ariaSnapshot()).split(text)).toHaveLength(1);
}

for (const width of [1280, 375]) {
  test(`M4d-12, K-01, M-07: at ${width} px, a steelman's Settings says AI once, and its hint is behind the info icon and describes the switch`, async ({ board }) => {
    const page = await board.open("maya.chen", { width });
    const group = aiGroup(await openSettings(page));
    await expectOneHeading(group, STEELMAN_HINT);
    const info = group.getByRole("button", { name: "About AI" });
    await expectHeardOnce(group, STEELMAN_HINT);
    await expect(group.getByRole("switch", { name: "AI", exact: true })).toHaveAccessibleDescription(STEELMAN_HINT);
    await expectHint(page, info, STEELMAN_HINT);
    await expectCleanScan(page);
  });

  test(`M4d-12, K-01, M-07: at ${width} px, a space's settings say AI once, with its hint behind the info icon, and the two feature rows stay`, async ({ board }) => {
    const space = await spaceWithBoard(board);
    const page = await board.open("maya.chen", { width, at: `/s/${space}/settings` });
    const card = aiGroup(page.locator("main"));
    await expectOneHeading(card, SPACE_HINT);
    await expect(card.getByRole("switch", { name: "AI", exact: true })).toHaveAccessibleDescription(SPACE_HINT);
    for (const label of ["Evidence checks", "AI drafts"]) await expect(card.getByRole("switch", { name: label, exact: true })).toBeVisible();
    await expectHeardOnce(card, SPACE_HINT);
    await expectHint(page, card.getByRole("button", { name: "About AI" }), SPACE_HINT);
    await expectCleanScan(page);
  });
}

test("M4d-12, K-01, M-07: with the space's AI off, the steelman's info icon leads with the reason, and the switch is faded and described by it", async ({ board }) => {
  await spaceWithBoard(board);
  const page = await board.open("maya.chen");
  const group = aiGroup(await openSettings(page));
  const said = `${SPACE_OFF} ${STEELMAN_HINT}`;
  const control = group.getByRole("switch", { name: "AI", exact: true });
  await expect(control).toHaveAttribute("aria-disabled", "true");
  await expect(control).toHaveAccessibleDescription(said);
  await expect(control).toHaveAttribute("data-tooltip", SPACE_OFF);
  await expectHint(page, group.getByRole("button", { name: "About AI" }), said);
  await expectCleanScan(page);
});

test("M4d-12, K-01, M-07: at 375 px on a touch screen, a tap on the info icon shows the hint, and the scan passes with it showing", async ({ board }) => {
  const page = await board.open("maya.chen", { width: 375, touch: true });
  const group = aiGroup(await openSettings(page));
  await group.getByRole("button", { name: "About AI" }).tap();
  await expect(hint(page)).toHaveText(STEELMAN_HINT);
  await expectCleanScan(page);
});

// A third reader's findings: a screen reader hears the hint from the button itself, the bubble's status region is in
// the tree before it fills, focus and hover don't read the hint a second time, a press announces it once, and the
// pointer can move from the button onto the bubble without it closing (WCAG 1.4.13).
test("M4d-12, K-01, M-07: the info button is described by the hint, its empty status region is in the tree, and a press announces the hint once", async ({ board }) => {
  const page = await board.open("maya.chen");
  const group = aiGroup(await openSettings(page));
  const info = group.getByRole("button", { name: "About AI" });
  await expect(info).toHaveAccessibleDescription(STEELMAN_HINT);
  await expect(group.getByRole("status")).toHaveCount(1);
  await expect(group.getByRole("status")).toHaveText("");
  // Focus shows the bubble for the eye; the hint is heard as the button's description, not read again from the bubble.
  await info.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(hint(page)).toHaveText(STEELMAN_HINT);
  expect((await group.ariaSnapshot()).split(STEELMAN_HINT)).toHaveLength(1);
  // A press puts the hint in the status region, so it is announced, once.
  await page.keyboard.press("Enter");
  await expect(hint(page)).toHaveText(STEELMAN_HINT);
  expect((await group.ariaSnapshot()).split(STEELMAN_HINT)).toHaveLength(2);
  await page.keyboard.press("Escape");
  await expect(hint(page)).toHaveCount(0);
  expect((await group.ariaSnapshot()).split(STEELMAN_HINT)).toHaveLength(1);
});

for (const width of [1280, 375]) {
  test(`M4d-12, K-01, M-07: at ${width} px, the pointer can move from the info button onto its bubble without it closing, and leaving both closes it`, async ({ board }) => {
    const page = await board.open("maya.chen", { width });
    const group = aiGroup(await openSettings(page));
    const info = group.getByRole("button", { name: "About AI" });
    await info.hover();
    await expect(hint(page)).toHaveText(STEELMAN_HINT);
    const from = (await info.boundingBox())!;
    const to = (await hint(page).boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.move(from.x + from.width / 2, to.y + to.height / 2, { steps: 12 });
    await expect(hint(page)).toHaveText(STEELMAN_HINT);
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 6 });
    await expect(hint(page)).toHaveText(STEELMAN_HINT);
    await page.keyboard.press("Escape");
    await expect(hint(page)).toHaveCount(0);
    await info.hover();
    await expect(hint(page)).toHaveText(STEELMAN_HINT);
    await page.mouse.move(2, 2, { steps: 6 });
    await expect(hint(page)).toHaveCount(0);
  });
}

/** With the bubble open by hover, the pointer moves along the row to the switch and clicks it there; the switch turns. */
async function clickSwitchPastBubble(page: Page, info: Locator, control: Locator, down: number): Promise<void> {
  const before = await control.getAttribute("aria-checked");
  await info.hover();
  await expect(hint(page)).toBeVisible();
  const box = (await control.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + down, { steps: 12 });
  await page.mouse.down();
  await page.mouse.up();
  await expect(control).toHaveAttribute("aria-checked", before === "true" ? "false" : "true");
}

for (const width of [1280, 375]) {
  test(`M4d-12, K-01, M-07: at ${width} px, with the account card's hint open by hover, a click on the switch's centre and 6 px below it turns the switch`, async ({ board }) => {
    const page = await board.open("omar_h", { width, at: "/account" });
    const card = page.getByRole("region", { name: "Your account" }).getByRole("region", { name: "AI", exact: true });
    const control = card.getByRole("switch", { name: "AI", exact: true });
    for (const down of [0, 6, 12]) await clickSwitchPastBubble(page, card.getByRole("button", { name: "About AI" }), control, down);
  });

  test(`M4d-12, K-01, M-07: at ${width} px, with the account card's hint open by keyboard focus, a mouse click low on the switch turns it`, async ({ board }) => {
    const page = await board.open("omar_h", { width, at: "/account" });
    const card = page.getByRole("region", { name: "Your account" }).getByRole("region", { name: "AI", exact: true });
    const control = card.getByRole("switch", { name: "AI", exact: true });
    const info = card.getByRole("button", { name: "About AI" });
    for (const down of [0, 6, 12]) {
      const before = await control.getAttribute("aria-checked");
      await info.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await expect(hint(page)).toBeVisible();
      const box = (await control.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + down, { steps: 8 });
      await page.mouse.down();
      await page.mouse.up();
      await expect(control).toHaveAttribute("aria-checked", before === "true" ? "false" : "true");
    }
  });
}

/** With the bubble open, every other control in the screen's settings outside the bubble still takes a press at its centre. */
async function expectNothingCovered(scope: Locator): Promise<void> {
  const covered = await scope.evaluate((root) => {
    const bubble = document.querySelector(".sm-info-bubble:not(:empty)")!.getBoundingClientRect();
    return [...root.querySelectorAll<HTMLElement>("button, [role=switch], a, input, select, textarea")]
      .filter((control) => !control.classList.contains("sm-info"))
      .flatMap((control) => {
        const box = control.getBoundingClientRect();
        const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
        const inBubble = x >= bubble.left && x <= bubble.right && y >= bubble.top && y <= bubble.bottom;
        if (box.width === 0 || inBubble || y < 0 || y > window.innerHeight) return [];
        const hit = document.elementFromPoint(x, y);
        return hit && (control.contains(hit) || hit.contains(control)) ? [] : [control.getAttribute("aria-label") ?? control.textContent?.trim() ?? control.tagName];
      });
  });
  expect(covered).toEqual([]);
}

test("M4d-12, K-01, M-07: at 375 px, the open bubble's bridge covers no control in a steelman's Settings or a space's settings", async ({ board }) => {
  const space = await spaceWithBoard(board);
  const page = await board.open("maya.chen", { width: 375 });
  const drawer = await openSettings(page);
  await aiGroup(drawer).getByRole("button", { name: "About AI" }).hover();
  await expect(hint(page)).toBeVisible();
  await expectNothingCovered(drawer);

  await page.goto(`/s/${space}/settings`);
  const card = aiGroup(page.locator("main"));
  await card.getByRole("button", { name: "About AI" }).hover();
  await expect(hint(page)).toBeVisible();
  await expectNothingCovered(page.locator("main"));
});

test.describe("with a PostHog key", () => {
  test.use({ analytics: true });

  for (const width of [1280, 375]) {
    test(`M4d-12, K-01, M-07: at ${width} px, the account page's Usage analytics hint is behind the info icon and describes its switch`, async ({ board }) => {
      const page = await board.open("maya.chen", { width, prepare: quietPostHog });
      await page.goto("/account");
      const row = page.getByRole("region", { name: "Your account" }).locator(".sm-rrow", { hasText: "Usage analytics" });
      await expect(row.getByText(ANALYTICS_HINT).filter({ visible: true })).toHaveCount(0);
      await expect(row.getByRole("switch", { name: "Usage analytics" })).toHaveAccessibleDescription(ANALYTICS_HINT);
      await expectHint(page, row.getByRole("button", { name: "About usage analytics" }), ANALYTICS_HINT);
      // The bubble's bridge never covers the switch at the row's right end.
      for (const down of [0, 6, 12]) await clickSwitchPastBubble(page, row.getByRole("button", { name: "About usage analytics" }), row.getByRole("switch", { name: "Usage analytics" }), down);
      await expectCleanScan(page);
    });
  }
});
