// Who sees Resolve (D-01, J-02; the class simulation of December 17): a
// thread's author, the author of the wording it's on, and a moderator (an
// Editor or the Owner). A student could tuck a rude comment under "1
// resolved" before this. GitHub lets a pull request's author or someone with
// write access resolve a conversation (docs.github.com, read live Dec 17);
// Google Docs lets anyone who can comment (support.google.com/docs/answer/65129,
// read live Dec 17), which is what the class ran into.

import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import { find } from "./support/screen.ts";

const LEAD = "Sunday is the only free day for many people who work weekdays.";

const panel = (page: Page) => page.getByRole("dialog", { name: "Comments" });
const comment = (page: Page, by: string): Locator => panel(page).getByRole("article", { name: `Comment by ${by}` });
const buttons = (item: Locator): Locator => item.locator(".sm-comment-actions").getByRole("button");

async function openOn(page: Page, version: string): Promise<void> {
  await page.locator(`[data-comments="v:${version}"]`).first().click();
  await expect(panel(page)).toBeVisible();
}

test("D-01, J-02: on Maya's wording, Omar's thread offers Resolve to Omar and Maya, and not to Tess, another student", async ({ board }) => {
  const { version } = await find(board, LEAD);
  await board.api("omar_h").post("comments", { id: board.ids.itemId(), versionId: version, body: "This is such a try-hard argument." });

  const tess = await board.open("tess.b");
  await openOn(tess, version);
  await expect(buttons(comment(tess, "omar_h"))).toHaveText(["Reply", "Link", "Report"]);

  const omar = await board.open("omar_h");
  await openOn(omar, version);
  await expect(buttons(comment(omar, "You"))).toHaveText(["Reply", "Resolve", "Link", "Delete"]);

  const maya = await board.open("maya.chen");
  await openOn(maya, version);
  await expect(buttons(comment(maya, "omar_h"))).toHaveText(["Reply", "Resolve", "Link", "Hide"]);
});

test("D-01, J-02: an Editor sees Resolve on someone else's thread on someone else's wording", async ({ board }) => {
  const { version } = await find(board, LEAD);
  await board.api("omar_h").post("comments", { id: board.ids.itemId(), versionId: version, body: "This is such a try-hard argument." });
  await board.setRole("tess.b", "editor");

  const tess = await board.open("tess.b");
  await openOn(tess, version);
  await expect(buttons(comment(tess, "omar_h"))).toHaveText(["Reply", "Resolve", "Link", "Hide"]);
});
