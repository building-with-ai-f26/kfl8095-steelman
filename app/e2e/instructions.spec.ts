// A steelman's instructions (I-09, M7-2): the Owner writes them in Settings, under Question, or with Add instructions
// on New steelman. On the board they sit inside the question's card, under the question, folded for everyone on every
// load: one quiet row, "Instructions" with a chevron before it, as GitHub's and GOV.UK's collapsed details put the
// marker before the label (checked live, December 17). The chevron points down when closed and up when open (the
// builder, December 17). Pressing the row opens the whole text in place. A steelman without instructions shows nothing.

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import { poll, status } from "./support/screen.ts";

const TEXT = "Read chapters 3–4 of Urban Mobility before class.\nAdd at least one argument for each side and back it with a source.\nLink to the reading: https://example.edu/urbs210/reading-week-6";
const LINK = "https://example.edu/urbs210/reading-week-6";

const head = (page: Page) => page.locator(".sm-head");
const toggle = (page: Page) => head(page).getByRole("button", { name: "Instructions" });
const text = (page: Page) => page.locator("#sm-instructions-text");
const settings = (page: Page) => head(page).getByRole("button", { name: "Settings" });
const panel = (page: Page) => page.getByRole("dialog", { name: "Settings" });
const field = (page: Page) => panel(page).getByRole("textbox", { name: "Instructions" });

async function openSettings(page: Page): Promise<void> {
  await settings(page).click();
  await expect(panel(page)).toBeVisible();
}

/** Writes the instructions in Settings and leaves the field, which saves them, as leaving the question's field does. */
async function writeInSettings(page: Page, value: string): Promise<void> {
  await openSettings(page);
  await field(page).fill(value);
  await panel(page).getByRole("button", { name: "Close settings" }).click();
}

async function expectClosed(page: Page): Promise<void> {
  await expect(toggle(page)).toHaveAttribute("aria-expanded", "false");
  await expect(text(page)).toBeHidden();
  await expect(toggle(page).locator("svg.lucide-chevron-down")).toBeVisible();
}

/** Presses Tab until the control has the focus, never counting presses (as accessibility.spec.ts does). */
async function tabTo(page: Page, target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  for (let presses = 0; presses < 200; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab never reached the control");
}

test("I-09: a steelman without instructions shows nothing under the question", async ({ board }) => {
  const page = await board.open("tess.b");

  await expect(toggle(page)).toHaveCount(0);
  await expect(text(page)).toHaveCount(0);
});

test("I-09: the Owner writes them in Settings, and the board shows them folded, then whole in place, links and line breaks kept", async ({ board }) => {
  const page = await board.open("maya.chen");
  await writeInSettings(page, TEXT);

  await expect(status(page)).toHaveText("The instructions were saved.");
  await expectClosed(page);
  await expect(toggle(page)).toHaveAttribute("aria-controls", "sm-instructions-text");
  await toggle(page).click();
  await expect(toggle(page)).toHaveAttribute("aria-expanded", "true");
  await expect(toggle(page).locator("svg.lucide-chevron-up")).toBeVisible();
  await expect(text(page)).toBeVisible();
  expect(await text(page).innerText()).toBe(TEXT.replace(LINK, "example.edu/urbs210/reading-week-6"));
  const link = text(page).getByRole("link", { name: "example.edu/urbs210/reading-week-6" });
  await expect(link).toHaveAttribute("href", LINK);
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer nofollow ugc");
  // What someone wrote stays out of analytics (M-08).
  await expect(text(page)).toHaveClass(/ph-no-capture/);

  await toggle(page).click();
  await expectClosed(page);
});

test("I-09: they are folded again on every load, and on Strongest case, through the same question card", async ({ board }) => {
  await board.api("maya.chen").put("instructions", { instructions: TEXT });
  const page = await board.open("tess.b");
  await expectClosed(page);
  await toggle(page).click();
  await expect(text(page)).toBeVisible();

  await page.reload();
  await expectClosed(page);
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Strongest case", exact: true }).click();
  await expect(page.locator("#steelman-study")).toHaveAttribute("data-zoom", "case");
  await expectClosed(page);
  await toggle(page).click();
  await expect(text(page)).toContainText("Urban Mobility");
});

test("I-09, J-03: a second reader sees them on the next poll, and History says who changed them", async ({ board }) => {
  const page = await board.open("maya.chen");
  const other = await board.open("tess.b");
  await writeInSettings(page, TEXT);
  await expect(status(page)).toHaveText("The instructions were saved.");

  await poll(other);
  await expectClosed(other);
  await other.getByRole("button", { name: "History" }).click();
  await expect(other.locator(".sm-history")).toContainText("maya.chen changed the instructions.");
});

test("I-09: emptying the field removes them, and the row goes for everyone", async ({ board }) => {
  await board.api("maya.chen").put("instructions", { instructions: TEXT });
  const page = await board.open("maya.chen");
  const other = await board.open("tess.b");
  await expect(toggle(other)).toBeVisible();

  await openSettings(page);
  await expect(field(page)).toHaveValue(TEXT);
  await field(page).fill("");
  await panel(page).getByRole("button", { name: "Close settings" }).click();

  await expect(status(page)).toHaveText("The instructions were removed.");
  await expect(toggle(page)).toHaveCount(0);
  await poll(other);
  await expect(toggle(other)).toHaveCount(0);
});

test("I-09: Escape puts the field back as it was, and nothing is saved", async ({ board }) => {
  const page = await board.open("maya.chen");
  await openSettings(page);
  await field(page).fill("Not these.");
  await field(page).press("Escape");

  await expect(field(page)).toHaveValue("");
  await panel(page).getByRole("button", { name: "Close settings" }).click();
  await expect(toggle(page)).toHaveCount(0);
  expect((await board.api("maya.chen").snapshot()).board).not.toHaveProperty("instructions");
});

test("I-09: instructions the service refuses stay in the field, and the message says why", async ({ board }) => {
  const page = await board.open("maya.chen");
  await page.route("**/api/boards/*/instructions", (route) => route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ reason: "invalid" }) }));
  await writeInSettings(page, "Too long, as the service says.");

  await expect(page.locator(".sm-problem")).toContainText("Instructions can be at most 500 characters.");
  await expect(toggle(page)).toHaveCount(0);
  board.errors.splice(0);
});

test("I-09: the field takes at most 500 characters", async ({ board }) => {
  const page = await board.open("maya.chen");
  await openSettings(page);

  await expect(field(page)).toHaveAttribute("maxlength", "500");
});

test("I-09, I-05: on a closed steelman the field is read only, and the board still shows them", async ({ board }) => {
  await board.api("maya.chen").put("instructions", { instructions: TEXT });
  await board.api("maya.chen").put("closed", {});
  const page = await board.open("maya.chen");
  await openSettings(page);

  await expect(field(page)).toHaveAttribute("readonly", "");
  await expect(field(page)).toHaveValue(TEXT);
  await expectClosed(page);
});

test("I-09, F-01: New steelman offers Add instructions once there is a question, and the board starts with them", async ({ board }) => {
  const page = await board.open("lin.zhao", { at: "/new" });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("New steelman");
  const add = page.getByRole("button", { name: "Add instructions" });
  await expect(add).toHaveCount(0);

  await page.getByRole("textbox", { name: "Question" }).fill("Should 7th Avenue get a protected bike lane?");
  await add.click();
  const instructions = page.getByRole("textbox", { name: "Instructions" });
  await expect(instructions).toBeFocused();
  await expect(instructions).toHaveAttribute("maxlength", "500");
  await instructions.fill(TEXT);
  await page.getByRole("textbox", { name: "Option 1" }).fill("Build the protected lane");
  await page.getByRole("textbox", { name: "Option 2" }).fill("Keep parking, paint a lane");
  await page.getByRole("button", { name: "Create steelman" }).click();

  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Should 7th Avenue get a protected bike lane?");
  await expectClosed(page);
  await toggle(page).click();
  await expect(text(page)).toContainText("Add at least one argument");
});

test("I-09, M-04: keyboard only, the row opens and closes with Enter, and reads as a button named Instructions", async ({ board }) => {
  await board.api("maya.chen").put("instructions", { instructions: TEXT });
  const page = await board.open("tess.b");

  await tabTo(page, toggle(page));
  await page.keyboard.press("Enter");
  await expect(toggle(page)).toHaveAttribute("aria-expanded", "true");
  await expect(text(page)).toBeVisible();
  await page.keyboard.press("Enter");
  await expectClosed(page);
});

for (const width of [375, 1280]) {
  test(`I-09, M-04: folded and open, the board passes an accessibility scan at ${width} px with no sideways scroll`, async ({ board }) => {
    await board.api("maya.chen").put("instructions", { instructions: TEXT });
    const page = await board.open("tess.b", { width });

    for (const open of [false, true]) {
      if (open) await toggle(page).click();
      const results = await new AxeBuilder({ page }).include(".sm-head").analyze();
      expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
    // The row stays one quiet line, about as tall as the sharing pill.
    await toggle(page).click();
    expect((await toggle(page).boundingBox())!.height).toBeLessThan(36);
  });
}
