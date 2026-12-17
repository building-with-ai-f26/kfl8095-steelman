// Deleting a steelman (I-08; the builder, December 17). Its Owner deletes it
// from its card's ⋯ menu on Your steelmen or from the bottom of its Settings,
// after one small question. Undo follows for ten seconds, and for 30 days it
// waits in Recently deleted, where it can be restored or deleted forever.
// Google Drive, Notion, Figma, GitHub, and Trello are compared in
// plans/build-plan.md.

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import { poll } from "./support/screen.ts";

const SIZES = [1280, 375] as const;
const QUESTION = "Should our library open on Sundays?";
const DAY = 86_400_000;

const posts = (page: Page): Locator => page.locator(".sm-feed-list > .sm-post");
const menuButton = (page: Page): Locator => page.getByRole("button", { name: `Options for ${QUESTION}` });
const dialog = (page: Page): Locator => page.getByRole("dialog", { name: "Delete this steelman?" });
const undoBar = (page: Page): Locator => page.locator(".sm-undo");
const deletedLink = (page: Page): Locator => page.locator("#sm-side").getByRole("link", { name: "Recently deleted" });
const gone = (page: Page): Locator => page.getByRole("heading", { level: 1, name: "This steelman was deleted." });
const back = (page: Page): Locator => page.getByRole("heading", { level: 1, name: QUESTION });
/** The polls a deleted steelman refuses, which the browser logs. */
const onlyRefused = (errors: string[]) => expect(errors.splice(0).filter((error) => !error.includes("status of 404"))).toEqual([]);

async function deleteFromHome(page: Page): Promise<void> {
  await menuButton(page).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await dialog(page).getByRole("button", { name: "Delete", exact: true }).click();
  await expect(undoBar(page)).toBeVisible();
}

test("I-08, E-03: the Owner deletes a steelman from its card's menu, and Undo brings it back where it was", async ({ board }) => {
  const page = await board.open("maya.chen");
  await page.goto("/");
  await expect(posts(page)).toHaveCount(1);
  await expect(deletedLink(page)).toHaveCount(0);

  // The keyboard opens the menu on Delete, and Escape goes back to the button.
  await menuButton(page).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Delete" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(menuButton(page)).toBeFocused();

  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toContainText(QUESTION);
  await expect(dialog(page).locator("p")).toHaveText("It disappears for everyone, and you can restore it for 30 days.");
  await expect(dialog(page).getByRole("button")).toHaveText(["Cancel", "Delete"]);
  // The keyboard starts on Cancel, and cancelling changes nothing.
  await expect(dialog(page).getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(menuButton(page)).toBeFocused();
  await expect(posts(page)).toHaveCount(1);

  await deleteFromHome(page);
  await expect(posts(page)).toHaveCount(0);
  await expect(undoBar(page)).toContainText("You deleted the steelman.");
  await expect(undoBar(page).getByRole("button", { name: "Undo" })).toBeFocused();
  await expect(deletedLink(page)).toBeVisible();

  await undoBar(page).getByRole("button", { name: "Undo" }).click();
  await expect(posts(page)).toHaveCount(1);
  await expect(undoBar(page)).toHaveCount(0);
  await expect(deletedLink(page)).toHaveCount(0);
  await expect(page.getByRole("link", { name: QUESTION })).toBeFocused();
  await page.getByRole("link", { name: QUESTION }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(QUESTION);
  expect(board.errors).toEqual([]);
});

test("I-08, E-03: the Undo bar stands where the steelman's card was, and the cards around it stay", async ({ board }) => {
  for (const question of ["Should the café stay open late?", "Should the gym open at six?"]) {
    board.clock.advance(60_000);
    await board.api("maya.chen").post("../../boards", { question, options: ["Yes", "No"], access: { general: "invited", linkRole: "voter" } });
  }
  const page = await board.open("maya.chen");
  await page.goto("/");
  await page.getByRole("button", { name: "Options for Should the café stay open late?" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await dialog(page).getByRole("button", { name: "Delete", exact: true }).click();
  const items = page.locator(".sm-feed-list > li");
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText("Should the gym open at six?");
  await expect(items.nth(1)).toContainText("You deleted the steelman.");
  await expect(items.nth(2)).toContainText(QUESTION);
});

test("I-08: the Undo bar goes after ten seconds, and the list then says it is empty", async ({ board }) => {
  const page = await board.open("maya.chen");
  await page.goto("/");
  await deleteFromHome(page);
  await page.clock.runFor(10_000);
  await expect(undoBar(page)).toHaveCount(0);
  await expect(page.getByText("You have no steelmen yet.")).toBeVisible();
  await expect(deletedLink(page)).toBeVisible();
});

test("I-08, H-03: nobody but the Owner is offered Delete, on the card or on the board", async ({ board }) => {
  await board.setRole("jordan_w", "editor");
  const page = await board.open("jordan_w");
  await expect(page.getByRole("button", { name: "Settings", exact: true })).toHaveCount(0);
  await page.goto("/");
  await expect(posts(page)).toHaveCount(1);
  await expect(menuButton(page)).toHaveCount(0);
});

/** The board's own polls that were answered 404. */
function refusedPolls(page: Page): string[] {
  const refused: string[] = [];
  page.on("response", (response) => {
    if (response.status() === 404 && response.url().includes("/changes?")) refused.push(response.url());
  });
  return refused;
}
/**
 * One poll can land after the service deleted the steelman and before the page has its answer, and its 404 is right.
 * Nothing else may be in the console.
 */
function onlyOnePoll(errors: string[], refused: string[]): void {
  expect(refused.length).toBeLessThanOrEqual(1);
  expect(errors.splice(0)).toEqual(refused.map(() => "maya.chen: Failed to load resource: the server responded with a status of 404 (Not Found)"));
}

test("I-08, I-01, M-02: a poll that lands between the deletion and its answer changes nothing: Settings still leads to Your steelmen with Undo", async ({ board }) => {
  const page = await board.open("maya.chen");
  const refused = refusedPolls(page);
  let answered!: () => void;
  const poll404 = new Promise<void>((resolve) => (answered = resolve));
  await page.route("**/api/boards/*", async (route) => {
    if (route.request().method() !== "DELETE") return route.continue();
    const response = await route.fetch();
    await poll404;
    await route.fulfill({ response });
  });
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.locator("#sm-settings").getByRole("button", { name: "Delete steelman" }).click();
  const deletion = page.waitForRequest((request) => request.method() === "DELETE");
  await dialog(page).getByRole("button", { name: "Delete", exact: true }).click();
  await deletion;
  await expect.poll(async () => (await board.inDatabase((db) => db.selectFrom("board").select("deleted_at").where("id", "=", board.demo.board).executeTakeFirstOrThrow())).deleted_at).not.toBeNull();
  await poll(page);
  answered();
  await expect(page).toHaveURL(/\/$/);
  await expect(undoBar(page)).toContainText("You deleted the steelman.");
  await undoBar(page).getByRole("button", { name: "Undo" }).click();
  await expect(posts(page)).toHaveCount(1);
  expect(refused).toHaveLength(1);
  onlyOnePoll(board.errors, refused);
});

for (const width of SIZES) {
  test(`I-08, I-01: Settings ends with Delete steelman, which leads to Your steelmen with Undo, at ${width} px`, async ({ board }) => {
    const page = await board.open("maya.chen", { width });
    const refused = refusedPolls(page);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const button = page.locator("#sm-settings").getByRole("button", { name: "Delete steelman" });
    await button.click();
    await expect(dialog(page)).toContainText(QUESTION);
    const { violations } = await new AxeBuilder({ page }).include(".sm-preview").analyze();
    expect(violations).toEqual([]);
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect(button).toBeFocused();

    await button.click();
    await dialog(page).getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(undoBar(page)).toContainText("You deleted the steelman.");
    await expect(posts(page)).toHaveCount(0);
    await undoBar(page).getByRole("button", { name: "Undo" }).click();
    await expect(posts(page)).toHaveCount(1);
    onlyOnePoll(board.errors, refused);
  });
}

test("I-08, I-05: a closed steelman is deleted the same way", async ({ board }) => {
  await board.api("maya.chen").put("closed", {});
  const page = await board.open("maya.chen");
  const refused = refusedPolls(page);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.locator("#sm-settings").getByRole("button", { name: "Delete steelman" }).click();
  await dialog(page).getByRole("button", { name: "Delete", exact: true }).click();
  await expect(undoBar(page)).toBeVisible();
  onlyOnePoll(board.errors, refused);
});

test("I-08, M-06: an open tab says the steelman was deleted at its next poll, and so does its link; someone it was never shared with learns nothing", async ({ board }) => {
  await board.api("maya.chen").put("access", { general: "invited", linkRole: "voter" });
  const page = await board.open("jordan_w", { missingBoards: true });
  await board.api("maya.chen").delete(`../${board.demo.board}`);
  await poll(page);
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveText("This steelman was deleted.");
  await expect(heading).toBeFocused();
  await page.reload();
  await expect(heading).toHaveText("This steelman was deleted.");
  await expect(page.getByRole("main").getByRole("link")).toHaveText(["Go to Your steelmen"]);
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations).toEqual([]);

  // Someone with no way in reads what they would for a link that never was one.
  await board.inDatabase((db) => db.deleteFrom("board_member").where("account_id", "=", board.demo.people.jordan_w).execute());
  await page.reload();
  await expect(heading).toHaveText("This steelman doesn’t exist");
  // The open tab's poll, which learned of it.
  expect(board.errors.splice(0).every((error) => error.includes("status of 404"))).toBe(true);
});

for (const width of SIZES) {
  test(`I-08: Recently deleted lists it with its days left, restores it, and deletes it forever, at ${width} px`, async ({ board }) => {
    await board.api("maya.chen").delete(`../${board.demo.board}`);
    board.clock.advance(3 * DAY);
    const page = await board.open("maya.chen", { width, at: "/deleted" });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Recently deleted");
    const row = page.getByRole("list", { name: "Recently deleted" }).getByRole("listitem");
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(QUESTION);
    await expect(row).toContainText("27 days left");
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);

    await row.getByRole("button", { name: `Restore ${QUESTION}` }).click();
    const open = row.getByRole("link", { name: `Open ${QUESTION}` });
    await expect(open).toBeFocused();
    await open.click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(QUESTION);

    await board.api("maya.chen").delete(`../${board.demo.board}`);
    await page.goto("/deleted");
    const forever = row.getByRole("button", { name: `Delete ${QUESTION} forever` });
    await forever.click();
    const asked = page.getByRole("dialog", { name: "Delete this steelman forever?" });
    await expect(asked.locator("p")).toHaveText("You can’t undo this.");
    await expect(asked.getByRole("button")).toHaveText(["Cancel", "Delete forever"]);
    await asked.getByRole("button", { name: "Cancel" }).click();
    await expect(forever).toBeFocused();
    await forever.click();
    await asked.getByRole("button", { name: "Delete forever" }).click();
    await expect(page.getByText("You have no recently deleted steelmen.")).toBeVisible();
    await page.reload();
    await expect(page.getByText("You have no recently deleted steelmen.")).toBeVisible();
    expect(board.errors).toEqual([]);
  });
}

// ── Delete forever, when something else happened to the steelman first ──

for (const [what, first, said] of [
  ["restored in another tab", "restore", "The steelman was restored, so it wasn’t deleted."],
  ["erased in another tab", "erase", "The steelman is deleted forever."],
  ["past its 30 days", "wait", "The steelman’s 30 days are up, and it is erased within a day."],
] as const) {
  test(`I-08: Delete forever on a steelman ${what} says what is true of it`, async ({ board }) => {
    await board.api("maya.chen").delete(`../${board.demo.board}`);
    const page = await board.open("maya.chen", { at: "/deleted", missingBoards: true });
    const row = page.getByRole("list", { name: "Recently deleted" }).getByRole("listitem");
    await row.getByRole("button", { name: `Delete ${QUESTION} forever` }).click();
    if (first === "restore") await board.api("maya.chen").put("restore", {});
    if (first === "erase") await board.api("maya.chen").delete(`../deleted/${board.demo.board}`);
    if (first === "wait") board.clock.advance(30 * DAY);
    await page.getByRole("dialog").getByRole("button", { name: "Delete forever" }).click();
    await expect(page.getByRole("status").filter({ hasText: said })).toHaveText(said);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    if (first === "restore") {
      const open = row.getByRole("link", { name: `Open ${QUESTION}` });
      await expect(open).toBeFocused();
      await open.click();
      await expect(back(page)).toBeVisible();
    } else {
      await expect(page.getByText("You have no recently deleted steelmen.")).toBeVisible();
      await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    }
    onlyRefused(board.errors);
  });
}

test("I-08: Delete forever that can't learn what happened says it failed, and keeps the steelman in the list", async ({ board }) => {
  await board.api("maya.chen").delete(`../${board.demo.board}`);
  const page = await board.open("maya.chen", { at: "/deleted", missingBoards: true });
  const row = page.getByRole("list", { name: "Recently deleted" }).getByRole("listitem");
  await row.getByRole("button", { name: `Delete ${QUESTION} forever` }).click();
  await board.api("maya.chen").put("restore", {});
  await page.route("**/api/boards/deleted", (route) => route.abort());
  await page.getByRole("dialog").getByRole("button", { name: "Delete forever" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveText("Steelman couldn’t delete it. Try again.");
  await expect(row).toHaveCount(1);
  expect(board.errors.splice(0).filter((error) => !error.includes("status of 404") && !error.includes("ERR_FAILED"))).toEqual([]);
});

test("I-08: Delete on the card of a steelman that was erased in another tab says it was already deleted, and offers no Undo", async ({ board }) => {
  const page = await board.open("maya.chen", { missingBoards: true });
  await page.goto("/");
  await menuButton(page).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await board.api("maya.chen").delete(`../${board.demo.board}`);
  await board.api("maya.chen").delete(`../deleted/${board.demo.board}`);
  await dialog(page).getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog(page).getByRole("alert")).toHaveText("This steelman was already deleted.");
  await expect(undoBar(page)).toHaveCount(0);
  onlyRefused(board.errors);
});

test("I-08: Delete says why it failed and keeps the steelman when Steelman can't be reached", async ({ board }) => {
  const page = await board.open("maya.chen");
  await page.goto("/");
  await page.route("**/api/boards/*", (route) => (route.request().method() === "DELETE" ? route.abort() : route.continue()));
  await menuButton(page).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await dialog(page).getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog(page).getByRole("alert")).toHaveText("Steelman couldn’t delete it. Try again.");
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(posts(page)).toHaveCount(1);
  // The one request the test refused.
  expect(board.errors.splice(0)).toEqual(["maya.chen: Failed to load resource: net::ERR_FAILED"]);
});

test("I-08, J-03: History says who deleted and who restored the steelman", async ({ board }) => {
  await board.api("maya.chen").delete(`../${board.demo.board}`);
  await board.api("maya.chen").put("restore", {});
  const page = await board.open("jordan_w");
  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(page.locator("#sm-history, .sm-drawer").first()).toContainText("deleted the steelman.");
  await expect(page.locator("#sm-history, .sm-drawer").first()).toContainText("restored the steelman.");
});

// ── An open tab, while the steelman is deleted and then restored ──

for (const width of SIZES) {
  test(`I-08, M-02, A-03: a new argument being typed when the steelman is deleted is there, with the cursor in it, once it is restored, at ${width} px`, async ({ board }) => {
    const page = await board.open("jordan_w", { width, missingBoards: true });
    await page.locator(".sm-add-idea").first().click();
    const wording = page.locator(".sm-draft-claim").first();
    await wording.fill("Students need a quiet room at weekends.");
    await wording.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(8, 8));

    await board.api("maya.chen").delete(`../${board.demo.board}`);
    await poll(page);
    await expect(gone(page)).toBeFocused();
    await expect(wording).toBeHidden();
    // The board is hidden with everything on it: the keyboard reaches none of it, and Escape closes nothing there.
    await expect(page.getByRole("button", { name: "History", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Tab");
    await expect(page.locator(":focus")).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations).toEqual([]);

    await board.api("maya.chen").put("restore", {});
    await poll(page);
    await expect(back(page)).toBeVisible();
    await expect(gone(page)).toHaveCount(0);
    await expect(wording).toHaveValue("Students need a quiet room at weekends.");
    await expect(wording).toBeFocused();
    await page.keyboard.type(" and parents");
    await expect(wording).toHaveValue("Students and parents need a quiet room at weekends.");
    onlyRefused(board.errors);
  });
}

test("I-08, M-02, A-06, D-01: an edit and a comment being typed are kept the same way", async ({ board }) => {
  const page = await board.open("maya.chen", { missingBoards: true });
  // Her own wording, being edited, and then a comment in the panel beside it.
  await page.getByRole("button", { name: "Options for this version" }).first().click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const edit = page.locator(".sm-draft-claim").first();
  await edit.fill("An edit that isn't saved yet.");
  await page.locator(".sm-head").getByRole("button", { name: /comments? on this question$/i }).click();
  const comment = page.getByRole("dialog", { name: "Comments" }).getByRole("textbox");
  await comment.fill("Is this about every branch?");
  // The same Owner deletes it from somewhere else, as from their phone.
  await board.api("maya.chen").delete(`../${board.demo.board}`);
  await poll(page);
  await expect(gone(page)).toBeVisible();
  await expect(comment).toBeHidden();
  await board.api("maya.chen").put("restore", {});
  await poll(page);
  await expect(comment).toHaveValue("Is this about every branch?");
  await expect(comment).toBeFocused();
  await expect(edit).toHaveValue("An edit that isn't saved yet.");
  onlyRefused(board.errors);
});

test("I-08, M-02, B-01: a vote pressed after the deletion waits, and counts once the steelman is restored", async ({ board }) => {
  const page = await board.open("jordan_w", { missingBoards: true });
  const vote = page.getByRole("group", { name: /^Importance: / }).first().getByRole("button").first();
  const pressed = await vote.getAttribute("aria-pressed");
  await board.api("maya.chen").delete(`../${board.demo.board}`);
  await vote.click();
  await expect(gone(page)).toBeVisible();
  await board.api("maya.chen").put("restore", {});
  await poll(page);
  await expect(back(page)).toBeVisible();
  await expect(vote).not.toHaveAttribute("aria-pressed", pressed!);
  await poll(page);
  await page.reload();
  await expect(vote).not.toHaveAttribute("aria-pressed", pressed!);
  onlyRefused(board.errors);
});

test("I-08, M-02: a menu that was open doesn't stay over the message", async ({ board }) => {
  const page = await board.open("jordan_w", { missingBoards: true });
  await page.getByRole("button", { name: "Options for this version" }).first().click();
  await expect(page.getByRole("menu")).toBeVisible();
  await board.api("maya.chen").delete(`../${board.demo.board}`);
  await poll(page);
  await expect(gone(page)).toBeVisible();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.locator(".sm-menu")).toBeHidden();
  onlyRefused(board.errors);
});

// ── Fields that save when the cursor leaves them, which hiding the board makes it do ──

const optionsMenu = (page: Page, option: string): Locator => page.locator(`.sm-column[aria-label="${option}"]`).locator(".sm-column-tools [aria-haspopup='menu']");
const FIELDS = [
  {
    name: "the question in Settings",
    ids: "I-01",
    words: "Should every branch open on Sundays?",
    open: async (page: Page) => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      return page.locator("#sm-question");
    },
    saved: (page: Page) => expect(page.getByRole("heading", { level: 1 })).toHaveText("Should every branch open on Sundays?"),
  },
  {
    name: "a closing date in Settings",
    ids: "I-05",
    words: "2027-03-04",
    open: async (page: Page) => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("button", { name: "Add a date" }).click();
      const date = page.getByLabel("Closing date");
      await expect(date).toBeVisible();
      await expect(page.getByRole("button", { name: "Remove the closing time" })).toBeEnabled();
      return date;
    },
    saved: (page: Page) => expect(page.locator("#sm-status")).toContainText("The board closes on"),
  },
  {
    name: "a new option's name",
    ids: "A-07",
    words: "Only in term time",
    open: async (page: Page) => {
      await page.getByRole("button", { name: "Add an option" }).click();
      return page.getByRole("textbox", { name: "Option name" });
    },
    saved: (page: Page) => expect(page.locator('.sm-column[aria-label="Only in term time"]')).toBeVisible(),
  },
  {
    name: "an option being renamed",
    ids: "A-07",
    words: "Yes, every week",
    open: async (page: Page) => {
      await optionsMenu(page, "Yes").click();
      await page.getByRole("menuitem", { name: "Rename" }).click();
      return page.getByRole("textbox", { name: "Option name" });
    },
    saved: (page: Page) => expect(page.locator('.sm-column[aria-label="Yes, every week"]')).toBeVisible(),
  },
] as const;

for (const field of FIELDS) {
  for (const when of ["while it is being typed", "just before Enter"] as const) {
    test(`I-08, M-02, ${field.ids}: ${field.name} keeps its words when the steelman is deleted ${when}, and saves them once it is restored`, async ({ board }) => {
      const page = await board.open("maya.chen", { missingBoards: true });
      const box = await field.open(page);
      await box.fill(field.words);
      const writes: string[] = [];
      page.on("request", (request) => {
        if (request.method() !== "GET") writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
      });
      await board.api("maya.chen").delete(`../${board.demo.board}`);
      if (when === "just before Enter") await box.press("Enter");
      else await poll(page);
      await expect(gone(page)).toBeVisible();
      await expect(box).toBeHidden();
      expect(writes).toHaveLength(when === "just before Enter" ? 1 : 0);

      await board.api("maya.chen").put("restore", {});
      await poll(page);
      await expect(box).toBeVisible();
      await expect(box).toHaveValue(field.words);
      await expect(box).toBeFocused();
      await expect(page.locator(".sm-problem")).toHaveCount(0);
      await box.press("Enter");
      await field.saved(page);
      onlyRefused(board.errors);
    });
  }
}
