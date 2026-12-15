// Every On/Off row in the app uses the switch (K-01, K-04, M-07, M4d-11), as
// the builder asked on December 15 after approving M4d-10's: a steelman's AI
// in its Settings drawer, a space's three AI rows, the account page's usage
// analytics, and the privacy page's usage analytics. Each is a button with the
// switch role, named by its label, as the WAI-ARIA Authoring Practices'
// switch pattern builds one; a click, Space, and Enter each turn it. The
// first-visit notice's Turn off is a one-time choice, not a setting, and stays.

import AxeBuilder from "@axe-core/playwright";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { TEST_POSTHOG, expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";
import { status } from "./support/screen.ts";

const STEELMAN_HINT = "While AI is off, Steelman runs no AI on this steelman and nobody can post an AI draft here. A person’s own agent can still read what that person can read.";
const SPACE_OFF = "AI is off for this space.";
const ANALYTICS_HINT = "Steelman sends PostHog the pages you visit, what you click, and replays of your screen. Anything you type is hidden.";

const aiGroup = (scope: Locator) => scope.getByRole("region", { name: "AI", exact: true });
const named = (scope: Locator, name: string) => scope.getByRole("switch", { name, exact: true });
const spaceStatus = (page: Page) => page.locator(".sm-space-edit .sm-live");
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
  await board.api("maya.chen").post(`../../spaces/${space}/invites`, { username: "lin.zhao", role: "admin" });
  await board.api("maya.chen").put("space", { space });
  return space;
}

/** Turns the switch by a click, then Space, then Enter, checking aria-checked each time. */
async function turnEachWay(control: Locator, from: boolean): Promise<void> {
  await control.click();
  await expect(control).toHaveAttribute("aria-checked", String(!from));
  await expect(control).toBeFocused();
  await control.page().keyboard.press("Space");
  await expect(control).toHaveAttribute("aria-checked", String(from));
  await control.page().keyboard.press("Enter");
  await expect(control).toHaveAttribute("aria-checked", String(!from));
}

for (const width of [1280, 375]) {
  test(`M4d-11, K-01, K-04: at ${width} px, a steelman's AI in Settings is a switch, turned by mouse, Space, and Enter`, async ({ board }) => {
    const page = await board.open("maya.chen", { width });
    const group = aiGroup(await openSettings(page));
    const control = named(group, "AI");
    await expect(control).toHaveAttribute("aria-checked", "false");
    await expect(control).toHaveAccessibleDescription(STEELMAN_HINT);
    await expect(group.getByRole("button", { name: /^Turn (on|off)/ })).toHaveCount(0);
    await expect(group.locator(".sm-rrow-value")).toHaveCount(0);
    await expectCleanScan(page);
    await turnEachWay(control, false);
    await expect(status(page)).toHaveText("AI is on for this steelman.");
    await expectCleanScan(page);
  });

  test(`M4d-11, K-01, K-04: at ${width} px, with the space's AI off the steelman's switch is faded, says why, takes focus, and changes nothing`, async ({ board }) => {
    await spaceWithBoard(board);
    const page = await board.open("maya.chen", { width });
    const control = named(aiGroup(await openSettings(page)), "AI");
    await expect(control).toHaveAttribute("aria-disabled", "true");
    // Since M4d-12 the reason leads the heading's info icon, which describes the switch.
    await expect(control).toHaveAccessibleDescription(`${SPACE_OFF} ${STEELMAN_HINT}`);
    await control.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    // Playwright waits for a control marked aria-disabled to be enabled, so the press is forced.
    await control.click({ force: true });
    await expect(control).toHaveAttribute("aria-checked", "false");
    expect((await board.api("maya.chen").snapshot()).ai?.steelman).toBe(false);
    await expectCleanScan(page);
  });

  test(`M4d-11, K-01, K-04: at ${width} px, a space's three AI rows are switches, and the two feature switches are blocked while AI is off`, async ({ board }) => {
    const space = await spaceWithBoard(board);
    const page = await board.open("lin.zhao", { width, at: `/s/${space}/settings` });
    const card = aiGroup(page.locator("main"));
    await expect(named(card, "AI")).toHaveAttribute("aria-checked", "false");
    for (const label of ["Evidence checks", "AI drafts"]) {
      await expect(named(card, label)).toHaveAttribute("aria-disabled", "true");
      await expect(named(card, label)).toHaveAccessibleDescription(SPACE_OFF);
    }
    await expect(card.getByRole("button", { name: /^Turn (on|off)/ })).toHaveCount(0);
    await expectCleanScan(page);

    await named(card, "AI").focus();
    await page.keyboard.press("Space");
    await expect(named(card, "AI")).toHaveAttribute("aria-checked", "true");
    await expect(spaceStatus(page)).toHaveText("AI is on for this space.");
    for (const label of ["Evidence checks", "AI drafts"]) {
      await expect(named(card, label)).toHaveAttribute("aria-checked", "true");
      await expect(named(card, label)).not.toHaveAttribute("aria-disabled");
    }
    await turnEachWay(named(card, "AI drafts"), true);
    await expect(spaceStatus(page)).toHaveText("AI drafts are off for this space.");
    expect(await board.api("lin.zhao").get(`../../spaces/${space}/ai`)).toEqual({ on: true, checks: true, drafts: false });
    await expectCleanScan(page);
  });
}

test("M4d-11, K-01, K-04: a space's switch the service refuses stays as it was and says so, and a second press on its way sends nothing", async ({ board }) => {
  const space = await spaceWithBoard(board);
  const page = await board.open("lin.zhao", { at: `/s/${space}/settings` });
  const card = aiGroup(page.locator("main"));
  const pattern = `**/api/spaces/${space}/ai`;
  await page.route(pattern, (route) => (route.request().method() === "GET" ? route.fallback() : route.fulfill({ status: 500, body: "" })));
  await named(card, "AI").click();
  await expect(spaceStatus(page)).toHaveText("Your browser couldn’t reach Steelman. Try again.");
  await expect(named(card, "AI")).toHaveAttribute("aria-checked", "false");
  await page.unroute(pattern);

  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let sent = 0;
  await page.route(pattern, async (route) => {
    if (route.request().method() === "GET") return route.fallback();
    sent += 1;
    await held;
    await route.fallback();
  });
  await named(card, "AI").click();
  await named(card, "AI").click();
  release();
  await expect(named(card, "AI")).toHaveAttribute("aria-checked", "true");
  expect(sent).toBe(1);
  expect(board.errors.splice(0).every((error) => /status of 500/.test(error))).toBe(true);
});

test.describe("with a PostHog key", () => {
  test.use({ analytics: true });

  for (const width of [1280, 375]) {
    test(`M4d-11, K-01, M-07: at ${width} px, the account page's usage analytics is a switch with its hint as its description`, async ({ board }) => {
      const page = await board.open("maya.chen", { width, prepare: quietPostHog });
      await page.goto("/account");
      const control = named(page.getByRole("region", { name: "Your account" }), "Usage analytics");
      await expect(control).toHaveAttribute("aria-checked", "true");
      await expect(control).toHaveAccessibleDescription(ANALYTICS_HINT);
      await expect(page.getByRole("region", { name: "Your account" }).getByRole("button", { name: /^Turn (on|off) usage analytics/ })).toHaveCount(0);
      await expectCleanScan(page);
      await turnEachWay(control, true);
      await expect(status(page)).toHaveText("Usage analytics are off. Nothing more is sent from this browser.");
      expect(await page.evaluate(() => localStorage.getItem("steelman-analytics"))).toBe("off");
      await expectCleanScan(page);
    });

    test(`M4d-11, K-01, M-07: at ${width} px, the privacy page's usage analytics is a switch, and its sentence says where it stands`, async ({ board }) => {
      const page = await board.open("maya.chen", { width, prepare: quietPostHog });
      await page.goto("/privacy");
      const control = named(page.locator("main"), "Usage analytics");
      await expect(control).toHaveAttribute("aria-checked", "true");
      await expect(control).toHaveAccessibleDescription("Usage analytics are on in this browser.");
      await expect(page.locator("main").getByRole("button", { name: /^Turn (on|off)/ })).toHaveCount(0);
      await control.click();
      await expect(control).toHaveAttribute("aria-checked", "false");
      await expect(page.locator("#sm-analytics-state")).toHaveText("Usage analytics are off in this browser.");
      await page.keyboard.press("Space");
      await expect(control).toHaveAttribute("aria-checked", "true");
      await expect(page.locator("#sm-analytics-state")).toHaveText("Usage analytics are on in this browser.");
      await expectCleanScan(page);
    });
  }
});

/** The contrast of the switch's track against the first background behind it that isn't transparent (WCAG's formula). */
async function trackContrast(control: Locator): Promise<number> {
  return control.evaluate((element) => {
    const rgb = (colour: string) => (colour.match(/[\d.]+/g) ?? []).map(Number);
    const opaque = (colour: string) => (rgb(colour)[3] ?? 1) > 0;
    let behind = element.parentElement;
    while (behind && !opaque(getComputedStyle(behind).backgroundColor)) behind = behind.parentElement;
    const luminance = (colour: string) => {
      const [r, g, b] = rgb(colour).slice(0, 3).map((c) => c / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const [a, b] = [luminance(getComputedStyle(element).backgroundColor), luminance(getComputedStyle(behind ?? document.body).backgroundColor)];
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
}

/** Whether a press 20 px from the track's centre, in each of the four directions, lands on the switch. */
async function hitsAround(control: Locator): Promise<boolean[]> {
  return control.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
    return [[20, 0], [-20, 0], [0, 20], [0, -20]].map(([dx, dy]) => document.elementFromPoint(x + dx!, y + dy!)?.closest('[role="switch"]') === element);
  });
}

test("M4d-11, K-01, M-07: an off switch's track has at least 3:1 contrast against its card, on the account page and in a steelman's Settings", async ({ board }) => {
  const page = await board.open("omar_h", { at: "/account" });
  const account = named(page.getByRole("region", { name: "Your account" }), "AI");
  await account.click();
  await expect(account).toHaveAttribute("aria-checked", "false");
  await page.mouse.move(0, 0);
  await expect.poll(() => trackContrast(account)).toBeGreaterThanOrEqual(3);

  const owner = await board.open("maya.chen");
  const steelman = named(aiGroup(await openSettings(owner)), "AI");
  await expect(steelman).toHaveAttribute("aria-checked", "false");
  await expect.poll(() => trackContrast(steelman)).toBeGreaterThanOrEqual(3);
});

test("M4d-11, K-01, M-07: at 375 px, a switch takes a press 20 px from its centre in every direction, a 44 px target", async ({ board }) => {
  const page = await board.open("omar_h", { width: 375, at: "/account" });
  const account = named(page.getByRole("region", { name: "Your account" }), "AI");
  await account.scrollIntoViewIfNeeded();
  expect(await hitsAround(account)).toEqual([true, true, true, true]);

  const owner = await board.open("maya.chen", { width: 375 });
  const steelman = named(aiGroup(await openSettings(owner)), "AI");
  await steelman.scrollIntoViewIfNeeded();
  expect(await hitsAround(steelman)).toEqual([true, true, true, true]);
});
