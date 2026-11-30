// Remove from a space asks first (G-04, G-07, M3d-41; the builder's answer 10
// of Nov 29). Since M3d-35 a removal sticks, so Remove beside a person in
// Space settings' member list asks first, in place, as Leave's question in
// Spaces.tsx does, and as Slack, Discord, and GitHub confirm a removal. The
// question is a group named "Remove lin.zhao" that says she can't come back
// to POD 6 until an Admin or the Owner invites her again, with Cancel and
// Remove. Focus moves to Cancel when it opens and back to her Remove when it
// is cancelled. The question's Remove removes her, and the page says so as
// it did before. Maya, the space's Owner, does it at 1280 and 375 px. The row
// names her lin_zhao; the demo account is lin.zhao.

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";

const WIDTHS = [1280, 375] as const;
const SPACE_NAME = "POD 6";
const SENTENCE = (name: string) => `${name} can’t come back to ${SPACE_NAME} until an Admin or the Owner invites them again.`;

const announced = (page: Page): Locator => page.locator(".sm-space-edit .sm-live");
const members = (page: Page): Locator => page.getByRole("region", { name: /^Members/ });
const question = (page: Page, name: string): Locator => members(page).getByRole("group", { name: `Remove ${name}` });

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => document.getAnimations().length === 0);
  await page.clock.runFor(40);
}

async function expectNoAxeViolations(page: Page): Promise<void> {
  await settled(page);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

/** Maya's private space, with lin.zhao and jordan_w invited into it as Members. */
async function spaceWithTwo(board: TestBoard): Promise<string> {
  const space = board.ids.itemId();
  await board.api("maya.chen").post("../../spaces", { id: space, name: SPACE_NAME });
  await board.api("maya.chen").post(`../../spaces/${space}/invites`, { username: "lin.zhao", role: "member" });
  await board.api("maya.chen").post(`../../spaces/${space}/invites`, { username: "jordan_w", role: "member" });
  return space;
}

async function names(board: TestBoard, space: string): Promise<(string | null)[]> {
  const read = (await board.api("maya.chen").get(`../../spaces/${space}/people`)) as { people: { name: string | null }[] };
  return read.people.map((person) => person.name).sort();
}

for (const width of WIDTHS) {
  test(`G-04, G-07: at ${width} px, Remove asks first with the person's and the space's names, Cancel removes no one, and the question's Remove removes her`, async ({ board }) => {
    const space = await spaceWithTwo(board);
    const maya = await board.open("maya.chen", { width, at: `/s/${space}/settings` });
    await expect(maya.getByRole("main", { name: `Settings for ${SPACE_NAME}` })).toBeVisible();
    await expect(members(maya).getByRole("listitem")).toHaveCount(3);

    // Remove asks, in place of her Remove, and takes the focus to Cancel.
    await members(maya).getByRole("button", { name: "Remove lin.zhao" }).click();
    const asked = question(maya, "lin.zhao");
    await expect(asked).toBeVisible();
    await expect(asked).toHaveAccessibleDescription(SENTENCE("lin.zhao"));
    await expect(asked.getByRole("paragraph")).toHaveText(SENTENCE("lin.zhao"));
    await expect(asked.getByRole("button")).toHaveText(["Cancel", "Remove"]);
    await expect(asked.getByRole("button", { name: "Cancel" })).toBeFocused();
    await expect(members(maya).getByRole("button", { name: "Remove lin.zhao" })).toHaveCount(0);
    expect(await names(board, space)).toEqual(["jordan_w", "lin.zhao", "maya.chen"]);
    await expect(announced(maya)).toHaveText("");

    // The question fits the row, on a phone too, and passes the scan.
    const fits = await maya.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    expect(fits).toBe(true);
    const box = await asked.boundingBox();
    const list = await members(maya).getByRole("list").last().boundingBox();
    expect(box && list && box.x >= list.x - 1 && box.x + box.width <= list.x + list.width + 1).toBe(true);
    await expectNoAxeViolations(maya);

    // Cancel removes no one and gives the focus back to her Remove.
    await asked.getByRole("button", { name: "Cancel" }).click();
    await expect(asked).toHaveCount(0);
    await expect(members(maya).getByRole("button", { name: "Remove lin.zhao" })).toBeFocused();
    expect(await names(board, space)).toEqual(["jordan_w", "lin.zhao", "maya.chen"]);
    await expect(announced(maya)).toHaveText("");

    // The question's Remove removes her, and the page says so.
    await members(maya).getByRole("button", { name: "Remove lin.zhao" }).click();
    await question(maya, "lin.zhao").getByRole("button", { name: "Remove", exact: true }).click();
    await expect(announced(maya)).toHaveText("lin.zhao is no longer in the space.");
    await expect(members(maya).getByRole("listitem")).toHaveCount(2);
    await expect(question(maya, "lin.zhao")).toHaveCount(0);
    expect(await names(board, space)).toEqual(["jordan_w", "maya.chen"]);
  });

  test(`G-04, G-07: at ${width} px, the keyboard alone opens the question, cancels it, and removes the person`, async ({ board }) => {
    const space = await spaceWithTwo(board);
    const maya = await board.open("maya.chen", { width, at: `/s/${space}/settings` });
    await expect(members(maya).getByRole("listitem")).toHaveCount(3);

    const remove = members(maya).getByRole("button", { name: "Remove jordan_w" });
    await remove.focus();
    await maya.keyboard.press("Enter");
    const cancel = question(maya, "jordan_w").getByRole("button", { name: "Cancel" });
    await expect(cancel).toBeFocused();
    await maya.keyboard.press("Enter");
    await expect(question(maya, "jordan_w")).toHaveCount(0);
    await expect(remove).toBeFocused();
    expect(await names(board, space)).toEqual(["jordan_w", "lin.zhao", "maya.chen"]);

    // Space opens it too, and Tab goes from Cancel to the question's Remove.
    await maya.keyboard.press("Space");
    await expect(cancel).toBeFocused();
    await maya.keyboard.press("Tab");
    await expect(question(maya, "jordan_w").getByRole("button", { name: "Remove", exact: true })).toBeFocused();
    await maya.keyboard.press("Enter");
    await expect(announced(maya)).toHaveText("jordan_w is no longer in the space.");
    expect(await names(board, space)).toEqual(["lin.zhao", "maya.chen"]);
  });
}

test("G-04: one question is open at a time, so asking about someone else closes the first one and moves the focus to the new Cancel", async ({ board }) => {
  const space = await spaceWithTwo(board);
  const maya = await board.open("maya.chen", { width: 1280, at: `/s/${space}/settings` });
  await members(maya).getByRole("button", { name: "Remove lin.zhao" }).click();
  await expect(question(maya, "lin.zhao")).toBeVisible();
  await members(maya).getByRole("button", { name: "Remove jordan_w" }).click();
  await expect(question(maya, "lin.zhao")).toHaveCount(0);
  await expect(members(maya).getByRole("button", { name: "Remove lin.zhao" })).toBeVisible();
  await expect(question(maya, "jordan_w").getByRole("button", { name: "Cancel" })).toBeFocused();
  await expect(maya.getByRole("group", { name: /^Remove / })).toHaveCount(1);
});

test("G-04: while a removal is on its way nothing else can be asked or cancelled, and when it fails the question closes, the focus goes back to her Remove, and the page says why", async ({ board }) => {
  const space = await spaceWithTwo(board);
  const maya = await board.open("maya.chen", { width: 1280, at: `/s/${space}/settings` });
  await expect(members(maya).getByRole("listitem")).toHaveCount(3);

  // The removal is held until the test lets it go, and then it can't reach Steelman.
  let release = (): void => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let sent = 0;
  await maya.route(/\/spaces\/[^/]+\/people\/[^/?]+$/, async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    sent += 1;
    await held;
    await route.abort("internetdisconnected");
  });

  await members(maya).getByRole("button", { name: "Remove lin.zhao" }).click();
  const asked = question(maya, "lin.zhao");
  const confirm = asked.getByRole("button", { name: "Remove", exact: true });
  await confirm.click();
  await expect.poll(() => sent).toBe(1);
  await expect(confirm).toBeDisabled();
  await expect(asked.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await expect(members(maya).getByRole("button", { name: "Remove jordan_w" })).toBeDisabled();
  await expect(maya.getByRole("group", { name: /^Remove / })).toHaveCount(1);

  release();
  await expect(asked).toHaveCount(0);
  await expect(members(maya).getByRole("button", { name: "Remove lin.zhao" })).toBeFocused();
  await expect(members(maya).getByRole("button", { name: "Remove jordan_w" })).toBeEnabled();
  await expect(members(maya).getByRole("alert")).toHaveText("Your browser couldn’t reach Steelman. Try again.");
  await expect(announced(maya)).toHaveText("");
  expect(sent).toBe(1);
  expect(await names(board, space)).toEqual(["jordan_w", "lin.zhao", "maya.chen"]);
});
