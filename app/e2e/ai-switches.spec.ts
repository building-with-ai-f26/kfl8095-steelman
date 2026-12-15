// The AI switches on the three screens (K-04, M4b-2; plans/ai-buildout.md §5,
// "Where each screen lives in the app", and §13, answer 17). Each switch is
// the app's row: a label, "On" or "Off", and a "Turn on" or "Turn off"
// button, as the account page's usage analytics row is. A steelman's is a new
// "AI" group in its Owner's Settings drawer, before Timing; a space's is a
// new "AI" card after Members, for its Owner and Admins, with a row for each
// AI feature; a person's is a new "AI" group on the account page. While a
// space has AI off, a steelman's button in it is faded with the reason, and
// still reachable by keyboard, as a control a role can't use is.

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";
import { poll, status } from "./support/screen.ts";

const STEELMAN_HINT = "While AI is off, Steelman runs no AI on this steelman and nobody can post an AI draft here. A person’s own agent can still read what that person can read.";
const ACCOUNT_HINT = "While AI is off, Steelman shows you no AI tools or checks, and you can’t spend credits.";
const SPACE_OFF = "AI is off for this space.";

const settingsButton = (page: Page) => page.locator(".sm-head").getByRole("button", { name: "Settings" });
const drawer = (page: Page) => page.getByRole("dialog", { name: "Settings" });
const aiGroup = (scope: Locator) => scope.getByRole("region", { name: "AI", exact: true });
/** A row, found by what its button turns on or off ("AI for this space"), since "AI" also begins "AI drafts". */
const row = (scope: Locator, what: string) => scope.locator(".sm-rrow").filter({ has: scope.page().getByRole("button", { name: new RegExp(` ${what}$`) }) });
const value = (scope: Locator, what: string) => row(scope, what).locator(".sm-rrow-value");
const spaceStatus = (page: Page) => page.locator(".sm-space-edit .sm-live");

async function openSettings(page: Page): Promise<Locator> {
  await settingsButton(page).click();
  await expect(drawer(page)).toBeVisible();
  return drawer(page);
}

async function expectCleanScan(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);
}

/** Presses Tab until the control has the focus, never counting presses (as board-settings.spec.ts does). */
async function tabTo(page: Page, target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  for (let presses = 0; presses < 200; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab never reached the control");
}

/** Maya's space, with lin.zhao as an Admin and jordan_w as a Member, and the demo board in it. */
async function spaceWithBoard(board: TestBoard): Promise<string> {
  const space = board.ids.itemId();
  await board.api("maya.chen").post("../../spaces", { id: space, name: "Library friends" });
  await board.api("maya.chen").post(`../../spaces/${space}/invites`, { username: "lin.zhao", role: "admin" });
  await board.api("maya.chen").post(`../../spaces/${space}/invites`, { username: "jordan_w", role: "member" });
  await board.api("maya.chen").put("space", { space });
  return space;
}

for (const width of [1280, 375]) {
  test(`M4b-2, K-04: at ${width} px, the Owner turns AI on in Settings, a second browser shows On after its next poll, and History says so`, async ({ board }) => {
    const page = await board.open("maya.chen", { width });
    const other = await board.open("maya.chen", { width });
    const panel = await openSettings(page);

    // The AI group comes after Sharing and access and before Timing.
    const headings = await panel.getByRole("heading", { level: 3 }).allTextContents();
    expect(headings.indexOf("AI")).toBeGreaterThanOrEqual(0);
    expect(headings.indexOf("AI")).toBeLessThan(headings.indexOf("Timing"));
    const group = aiGroup(panel);
    await expect(row(group, "AI for this steelman")).toContainText(STEELMAN_HINT);
    await expect(value(group, "AI for this steelman")).toHaveText("Off");
    await expectCleanScan(page);

    const otherPanel = await openSettings(other);
    await expect(value(aiGroup(otherPanel), "AI for this steelman")).toHaveText("Off");

    await group.getByRole("button", { name: "Turn on AI for this steelman" }).click();
    await expect(value(group, "AI for this steelman")).toHaveText("On");
    await expect(status(page)).toHaveText("AI is on for this steelman.");
    await expect(group.getByRole("button", { name: "Turn off AI for this steelman" })).toBeFocused();

    await poll(other);
    await expect(value(aiGroup(otherPanel), "AI for this steelman")).toHaveText("On");
    await expectCleanScan(page);

    await panel.getByRole("button", { name: "Close settings" }).click();
    await page.getByRole("button", { name: "History" }).click();
    await expect(page.locator(".sm-history")).toContainText("maya.chen turned AI on.");
  });
}

test("M4b-2, K-04: an Editor has no Settings drawer, so no AI switch", async ({ board }) => {
  await board.setRole("tess.b", "editor");
  const page = await board.open("tess.b");
  await expect(page.getByRole("button", { name: "History" })).toBeVisible();
  await expect(settingsButton(page)).toHaveCount(0);
});

for (const width of [1280, 375]) {
  test(`M4b-2, K-04: at ${width} px, with the space's AI off the steelman's button is faded, says why, and takes keyboard focus`, async ({ board }) => {
    await spaceWithBoard(board);
    const page = await board.open("maya.chen", { width });
    const group = aiGroup(await openSettings(page));

    await expect(value(group, "AI for this steelman")).toHaveText("Off");
    await expect(row(group, "AI for this steelman")).toContainText(SPACE_OFF);
    await expect(row(group, "AI for this steelman")).not.toContainText(STEELMAN_HINT);
    const button = group.getByRole("button", { name: "Turn on AI for this steelman" });
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).toHaveAccessibleDescription(SPACE_OFF);
    expect(Number(await button.evaluate((element) => getComputedStyle(element).opacity))).toBeLessThan(1);
    await tabTo(page, button);
    await expect(button).toBeFocused();

    // Pressing it changes nothing.
    await page.keyboard.press("Enter");
    await expect(value(group, "AI for this steelman")).toHaveText("Off");
    expect((await board.api("maya.chen").snapshot()).ai).toEqual({ steelman: false, on: false, offBy: "space", checks: false, drafts: false });
    await expectCleanScan(page);
  });

  test(`M4b-2, K-04: at ${width} px, a space's Admin sees the AI card, turns AI on, and the two feature rows fade while it is off`, async ({ board }) => {
    const space = await spaceWithBoard(board);
    const page = await board.open("lin.zhao", { width, at: `/s/${space}/settings` });
    const card = aiGroup(page.locator("main"));
    await expect(card).toBeVisible();
    await expect(value(card, "AI for this space")).toHaveText("Off");

    for (const [label, what] of [["Evidence checks", "evidence checks for this space"], ["AI drafts", "AI drafts for this space"]] as const) {
      const button = row(card, what).getByRole("button", { name: `Turn on ${what}` });
      await expect(button).toHaveAttribute("aria-disabled", "true");
      await expect(row(card, what)).toContainText(SPACE_OFF);
      await expect(row(card, what)).toContainText(label);
      await tabTo(page, button);
    }
    await expectCleanScan(page);

    await card.getByRole("button", { name: "Turn on AI for this space" }).click();
    await expect(value(card, "AI for this space")).toHaveText("On");
    await expect(spaceStatus(page)).toHaveText("AI is on for this space.");
    for (const what of ["evidence checks for this space", "AI drafts for this space"]) {
      await expect(value(card, what)).toHaveText("On");
      await expect(row(card, what).getByRole("button")).not.toHaveAttribute("aria-disabled");
    }

    await row(card, "AI drafts for this space").getByRole("button", { name: "Turn off AI drafts for this space" }).click();
    await expect(value(card, "AI drafts for this space")).toHaveText("Off");
    await expect(spaceStatus(page)).toHaveText("AI drafts are off for this space.");
    expect(await board.api("lin.zhao").get(`../../spaces/${space}/ai`)).toEqual({ on: true, checks: true, drafts: false });
    await expectCleanScan(page);
  });
}

test("M4b-2, K-04: a space's Member doesn't see the AI card", async ({ board }) => {
  const space = await spaceWithBoard(board);
  const page = await board.open("jordan_w", { at: `/s/${space}/settings` });
  await expect(page.getByRole("heading", { name: "Members" })).toBeVisible();
  await expect(aiGroup(page.locator("main"))).toHaveCount(0);
});

for (const width of [1280, 375]) {
  test(`M4b-2, K-04: at ${width} px, the account's AI row turns off and on, and stays after a reload`, async ({ board }) => {
    const page = await board.open("omar_h", { width, at: "/account" });
    const group = aiGroup(page.getByRole("region", { name: "Your account" }));
    // Since M4d-10 the account's AI is a switch on the card's heading line, and its hint is the switch's description.
    const accountSwitch = group.getByRole("switch", { name: "AI", exact: true });
    await expect(accountSwitch).toHaveAccessibleDescription(ACCOUNT_HINT);
    await expect(accountSwitch).toHaveAttribute("aria-checked", "true");
    await expectCleanScan(page);

    await accountSwitch.click();
    await expect(accountSwitch).toHaveAttribute("aria-checked", "false");
    await expect(status(page)).toHaveText("AI is off for your account.");
    await expect(accountSwitch).toBeFocused();

    await page.reload();
    await expect(accountSwitch).toHaveAttribute("aria-checked", "false");
    await accountSwitch.click();
    await expect(accountSwitch).toHaveAttribute("aria-checked", "true");
    await expect(status(page)).toHaveText("AI is on for your account.");
    await page.reload();
    await expect(accountSwitch).toHaveAttribute("aria-checked", "true");
    await expectCleanScan(page);
  });
}
