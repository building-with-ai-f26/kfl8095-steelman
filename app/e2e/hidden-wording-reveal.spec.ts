// A hidden wording's text stays out of sight on a moderator's screen too
// (J-02; the class simulation of December 17), since a teacher's screen is
// often the projector: the Owner hid an off-topic argument, and its text
// stayed on the wall, struck through. Now the card says only "Removed by a
// moderator · Off-topic" for everyone, and an Editor or the Owner presses
// that line to show what it said, and again to put it away, as GitHub folds
// a hidden comment under "Show comment" (docs.github.com, read live Dec 17)
// and Slack shows a hidden message's text only on request (from memory).

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import { find } from "./support/screen.ts";

// Lin's wording, which the Owner, Maya, may hide and restore.
const LEAD = "Students need a quiet place to study before Monday exams.";

const card = (page: Page, versionId: string): Locator => page.locator(`[data-card="${versionId}"]`);

for (const width of [1280, 375]) {
  test(`J-02: at ${width} px, a wording the Owner hid shows no text on the Owner's screen until they press its note, and the note puts it away again`, async ({ board }) => {
    const { version } = await find(board, LEAD);
    await board.api("maya.chen").put(`versions/${version}/hidden`, { reason: "offtopic" });
    const owner = await board.open("maya.chen", { width });
    await owner.goto(`/b/${board.demo.board}/v/${version}`);

    const show = card(owner, version).getByRole("button", { name: "Removed by a moderator · Off-topic" });
    await expect(card(owner, version).locator(".sm-removed-note")).toHaveText("Removed by a moderator · Off-topic");
    await expect(owner.getByText(LEAD)).toHaveCount(0);
    await expect(show).toHaveAttribute("aria-expanded", "false");
    await expect(show).toHaveAttribute("data-tooltip", "Show what it said");

    await show.click();
    await expect(show).toHaveAttribute("aria-expanded", "true");
    await expect(show).toHaveAttribute("data-tooltip", "Hide what it said");
    await expect(card(owner, version).locator(".sm-removed-claim")).toHaveText(LEAD);
    await expect(card(owner, version).locator(".sm-removed-claim")).toHaveCSS("text-decoration-line", "line-through");

    await show.click();
    await expect(owner.getByText(LEAD)).toHaveCount(0);
    await expect(show).toBeFocused();
  });
}

test("J-02: someone who isn't a moderator gets the note as plain text, with nothing to press", async ({ board }) => {
  const { version } = await find(board, LEAD);
  await board.api("maya.chen").put(`versions/${version}/hidden`, { reason: "spam" });
  const reader = await board.open("tess.b");
  await reader.goto(`/b/${board.demo.board}/v/${version}`);
  await expect(card(reader, version).locator(".sm-removed-note")).toHaveText("Removed by a moderator · Spam");
  await expect(card(reader, version).getByRole("button")).toHaveCount(0);
});

test("J-02, J-03: Restore from the menu still brings the wording back while its text is out of sight", async ({ board }) => {
  const { version } = await find(board, LEAD);
  await board.api("maya.chen").put(`versions/${version}/hidden`, { reason: "spam" });
  const owner = await board.open("maya.chen");
  await owner.goto(`/b/${board.demo.board}/v/${version}`);
  await card(owner, version).getByRole("button", { name: "Options for this version" }).click();
  await owner.getByRole("menuitem", { name: "Restore" }).click();
  await expect(card(owner, version).locator(".sm-claim")).toHaveText(LEAD);
});

test("J-02, M-04: a hidden wording with its text shown passes an accessibility scan", async ({ board }) => {
  const { version } = await find(board, LEAD);
  await board.api("maya.chen").put(`versions/${version}/hidden`, { reason: "abuse" });
  const owner = await board.open("maya.chen");
  await owner.goto(`/b/${board.demo.board}/v/${version}`);
  await card(owner, version).getByRole("button", { name: "Removed by a moderator · Abusive" }).click();
  await owner.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))));
  const violations = (await new AxeBuilder({ page: owner }).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  expect(violations).toEqual([]);
});
