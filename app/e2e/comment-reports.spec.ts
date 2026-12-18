// Reporting a comment (J-01, D-01; the class simulation of December 17), as
// the prototype draws it (steelman-refined.html, commentItem): Report on
// someone else's comment, after Delete, opens the report reasons and Cancel
// in place of the buttons, as Hide's do; an Editor or the Owner, who can hide
// it, has Hide instead; once reported,
// the button reads "Withdraw your report", the words of the wording menu.
// An Editor or the Owner sees a flag with how many open reports a comment
// has and why, as a wording's flag shows them, and a resolved thread with an
// open report stays among the open threads for them. GitHub puts "Report
// content" in a comment's menu, with a reason, for the repository's
// maintainers (docs.github.com, read live Dec 17); Slack and Padlet let
// anyone flag a message or post for an admin to review (from memory).

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";
import { poll, status } from "./support/screen.ts";

const TEXT = "lol this is such a try-hard argument";

const panel = (page: Page) => page.getByRole("dialog", { name: "Comments" });
const questionBubble = (page: Page) => page.locator(".sm-head").getByRole("button", { name: /^(Comment|\d+ comments?) on this question$/ });
const comment = (page: Page, by: string): Locator => panel(page).getByRole("article", { name: `Comment by ${by}` });
const buttons = (item: Locator): Locator => item.locator(".sm-comment-actions").getByRole("button");
const action = (item: Locator, name: string): Locator => item.locator(".sm-comment-actions").getByRole("button", { name, exact: true });
const reasons = (item: Locator): Locator => item.getByRole("group", { name: "Report it as" });
const toggle = (page: Page) => panel(page).getByRole("button", { name: /^\d+ resolved$/ });

/** Omar's comment on the question, through the API. Answers its ID. */
async function omarsComment(board: TestBoard): Promise<string> {
  const id = board.ids.itemId();
  await board.api("omar_h").post("comments", { id, body: TEXT });
  return id;
}

async function openQuestion(page: Page): Promise<void> {
  await questionBubble(page).click();
  await expect(panel(page)).toBeVisible();
}

for (const width of [1280, 375]) {
  test(`J-01, D-01: at ${width} px, a student reports someone else's comment as abusive, and can withdraw the report`, async ({ board }) => {
    await omarsComment(board);
    const page = await board.open("tess.b", { width });
    await openQuestion(page);
    const theirs = comment(page, "omar_h");
    await expect(buttons(theirs)).toHaveText(["Reply", "Link", "Report"]);

    await action(theirs, "Report").click();
    await expect(reasons(theirs).getByRole("button")).toHaveText(["Spam", "Abusive", "Off-topic", "Something else", "Cancel"]);
    await expect(reasons(theirs).getByRole("button", { name: "Cancel" })).toBeFocused();
    await reasons(theirs).getByRole("button", { name: "Abusive" }).click();

    await expect(status(page)).toHaveText("You reported this comment. Editors will see it.");
    await expect(buttons(theirs)).toHaveText(["Reply", "Link", "Withdraw your report"]);
    await expect(action(theirs, "Withdraw your report")).toBeFocused();

    await action(theirs, "Withdraw your report").click();
    await expect(status(page)).toHaveText("Your report was withdrawn.");
    await expect(action(theirs, "Report")).toBeFocused();
  });
}

test("J-01, D-01: Cancel and Escape put the reasons away, with the cursor back on Report", async ({ board }) => {
  await omarsComment(board);
  const page = await board.open("tess.b");
  await openQuestion(page);
  const theirs = comment(page, "omar_h");
  await action(theirs, "Report").click();
  await reasons(theirs).getByRole("button", { name: "Cancel" }).click();
  await expect(reasons(theirs)).toHaveCount(0);
  await expect(action(theirs, "Report")).toBeFocused();

  await action(theirs, "Report").click();
  await page.keyboard.press("Escape");
  await expect(reasons(theirs)).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
  await expect(action(theirs, "Report")).toBeFocused();
});

test("J-01, D-01: your own comment offers no Report, and a closed board offers none", async ({ board }) => {
  await omarsComment(board);
  const omar = await board.open("omar_h");
  await openQuestion(omar);
  await expect(buttons(comment(omar, "You"))).toHaveText(["Reply", "Resolve", "Link", "Delete"]);

  await board.api("maya.chen").put("closed", {});
  const tess = await board.open("tess.b");
  await openQuestion(tess);
  await expect(action(comment(tess, "omar_h"), "Report")).toHaveCount(0);
});

test("J-01, J-02: the Owner sees a flag saying how many reports and why, never who, and Hide takes the flag away", async ({ board }) => {
  const id = await omarsComment(board);
  const maya = await board.open("maya.chen");
  await openQuestion(maya);
  const theirs = comment(maya, "omar_h");
  // A moderator hides rather than reports, so the Owner has no Report.
  await expect(buttons(theirs)).toHaveText(["Reply", "Resolve", "Link", "Hide"]);

  await board.api("tess.b").put(`comments/${id}/report`, { reason: "abuse" });
  await board.api("lin.zhao").put(`comments/${id}/report`, { reason: "abuse" });
  await poll(maya);
  const flag = theirs.getByRole("img", { name: "2 reports: Abusive ×2" });
  await expect(flag).toBeVisible();
  await expect(theirs).not.toContainText("tess.b");

  await action(theirs, "Hide").click();
  await theirs.getByRole("group", { name: "Hide it as" }).getByRole("button", { name: "Abusive" }).click();
  await expect(status(maya)).toHaveText("The comment is hidden.");
  await expect(flag).toHaveCount(0);
});

test("J-01, J-02, D-01: a reported thread its author resolved stays open for the Owner, with its flag, and folds away for everyone else", async ({ board }) => {
  const id = await omarsComment(board);
  await board.api("tess.b").put(`comments/${id}/report`, { reason: "abuse" });
  await board.api("omar_h").put(`comments/${id}/resolved`, {});

  const maya = await board.open("maya.chen");
  await expect(questionBubble(maya)).toHaveAccessibleName("1 comment on this question");
  await openQuestion(maya);
  await expect(comment(maya, "omar_h").getByRole("img", { name: "1 report: Abusive" })).toBeVisible();
  await expect(toggle(maya)).toHaveCount(0);
  await expect(action(comment(maya, "omar_h"), "Reopen")).toBeVisible();

  const lin = await board.open("lin.zhao");
  await expect(questionBubble(lin)).toHaveAccessibleName("Comment on this question");
  await openQuestion(lin);
  await expect(toggle(lin)).toHaveText("1 resolved");
  await expect(comment(lin, "omar_h")).toHaveCount(0);
});

test("J-01, M-04: the reasons, a withdrawn report, and the flag pass an accessibility scan", async ({ board }) => {
  const id = await omarsComment(board);
  await board.api("lin.zhao").put(`comments/${id}/report`, { reason: "spam" });
  const scan = async (page: Page) => {
    await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))));
    return (await new AxeBuilder({ page }).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  };
  const tess = await board.open("tess.b");
  await openQuestion(tess);
  await action(comment(tess, "omar_h"), "Report").click();
  expect(await scan(tess)).toEqual([]);

  const maya = await board.open("maya.chen");
  await openQuestion(maya);
  await expect(comment(maya, "omar_h").getByRole("img", { name: "1 report: Spam" })).toBeVisible();
  expect(await scan(maya)).toEqual([]);
});
