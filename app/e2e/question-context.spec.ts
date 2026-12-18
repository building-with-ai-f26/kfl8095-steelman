// A steelman's context (I-09, M7-2): the Owner writes it in Settings, under Question, or with Add context on New
// steelman. On the board it sits inside the question's card, right under the question, folded for everyone on every
// load. No word is drawn, only a chevron (the builder, December 17: "The expand indication is enough."), an icon
// button like the card's others, named "Context" with that hint. It points down when closed and up when open, and
// opens the whole text in place. A steelman without context shows nothing.

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import { poll, status } from "./support/screen.ts";

const TEXT = "Read chapters 3–4 of Urban Mobility before class.\nAdd at least one argument for each side and back it with a source.\nLink to the reading: https://example.edu/urbs210/reading-week-6";
const LINK = "https://example.edu/urbs210/reading-week-6";

const head = (page: Page) => page.locator(".sm-head");
const toggle = (page: Page) => head(page).getByRole("button", { name: "Context" });
const text = (page: Page) => page.locator("#sm-question-context-text");
const settings = (page: Page) => head(page).getByRole("button", { name: "Settings" });
const panel = (page: Page) => page.getByRole("dialog", { name: "Settings" });
const field = (page: Page) => panel(page).getByRole("textbox", { name: "Context" });

async function openSettings(page: Page): Promise<void> {
  await settings(page).click();
  await expect(panel(page)).toBeVisible();
}

/** Writes the context in Settings and leaves the field, which saves it, as leaving the question's field does. */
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

test("I-09: a steelman without context shows nothing under the question", async ({ board }) => {
  const page = await board.open("tess.b");

  await expect(toggle(page)).toHaveCount(0);
  await expect(text(page)).toHaveCount(0);
});

test("I-09: the Owner writes it in Settings, and the board shows it folded, then whole in place, links and line breaks kept", async ({ board }) => {
  const page = await board.open("maya.chen");
  await writeInSettings(page, TEXT);

  await expect(status(page)).toHaveText("The context was saved.");
  await expectClosed(page);
  await expect(toggle(page)).toHaveAttribute("aria-controls", "sm-question-context-text");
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

test("I-09: it is folded again on every load, and on Strongest case, through the same question card", async ({ board }) => {
  await board.api("maya.chen").put("context", { context: TEXT });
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

test("I-09, J-03: a second reader sees it on the next poll, and History says who changed it", async ({ board }) => {
  const page = await board.open("maya.chen");
  const other = await board.open("tess.b");
  await writeInSettings(page, TEXT);
  await expect(status(page)).toHaveText("The context was saved.");

  await poll(other);
  await expectClosed(other);
  await other.getByRole("button", { name: "History" }).click();
  await expect(other.locator(".sm-history")).toContainText("maya.chen changed the context.");
});

test("I-09: emptying the field removes it, and the chevron goes for everyone", async ({ board }) => {
  await board.api("maya.chen").put("context", { context: TEXT });
  const page = await board.open("maya.chen");
  const other = await board.open("tess.b");
  await expect(toggle(other)).toBeVisible();

  await openSettings(page);
  await expect(field(page)).toHaveValue(TEXT);
  await field(page).fill("");
  await panel(page).getByRole("button", { name: "Close settings" }).click();

  await expect(status(page)).toHaveText("The context was removed.");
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
  expect((await board.api("maya.chen").snapshot()).board).not.toHaveProperty("context");
});

test("I-09: context the service refuses leaves the board as it was, and the message says why", async ({ board }) => {
  const page = await board.open("maya.chen");
  await page.route("**/api/boards/*/context", (route) => route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ reason: "invalid" }) }));
  await writeInSettings(page, "Too long, as the service says.");

  await expect(page.locator(".sm-problem")).toContainText("Context can be at most 500 characters.");
  await expect(toggle(page)).toHaveCount(0);
  board.errors.splice(0);
});

test("I-09: the field takes at most 500 characters", async ({ board }) => {
  const page = await board.open("maya.chen");
  await openSettings(page);

  await expect(field(page)).toHaveAttribute("maxlength", "500");
});

test("I-09, I-05: on a closed steelman the field is read only, and the board still shows it", async ({ board }) => {
  await board.api("maya.chen").put("context", { context: TEXT });
  await board.api("maya.chen").put("closed", {});
  const page = await board.open("maya.chen");
  await openSettings(page);

  await expect(field(page)).toHaveAttribute("readonly", "");
  await expect(field(page)).toHaveValue(TEXT);
  await expectClosed(page);
});

test("I-09, F-01: New steelman offers Add context once there is a question, and the board starts with it", async ({ board }) => {
  const page = await board.open("lin.zhao", { at: "/new" });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("New steelman");
  const add = page.getByRole("button", { name: "Add context" });
  await expect(add).toHaveCount(0);

  await page.getByRole("textbox", { name: "Question" }).fill("Should 7th Avenue get a protected bike lane?");
  await add.click();
  const context = page.getByRole("textbox", { name: "Context" });
  await expect(context).toBeFocused();
  await expect(context).toHaveAttribute("maxlength", "500");
  await context.fill(TEXT);
  await page.getByRole("textbox", { name: "Option 1" }).fill("Build the protected lane");
  await page.getByRole("textbox", { name: "Option 2" }).fill("Keep parking, paint a lane");
  await page.getByRole("button", { name: "Create steelman" }).click();

  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Should 7th Avenue get a protected bike lane?");
  await expectClosed(page);
  await toggle(page).click();
  await expect(text(page)).toContainText("Add at least one argument");
});

test("I-09, M-04: keyboard only, the chevron opens and closes with Enter, and reads as a button named Context", async ({ board }) => {
  await board.api("maya.chen").put("context", { context: TEXT });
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
    await board.api("maya.chen").put("context", { context: TEXT });
    const page = await board.open("tess.b", { width });

    for (const open of [false, true]) {
      if (open) await toggle(page).click();
      const results = await new AxeBuilder({ page }).include(".sm-head").analyze();
      expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
  });
}

test("I-09, M-04: the chevron draws no word, and is named and hinted Context, the size of the card's other icon buttons", async ({ board }) => {
  await board.api("maya.chen").put("context", { context: TEXT });
  const page = await board.open("tess.b");

  await expect(toggle(page)).toHaveText("");
  await expect(toggle(page)).toHaveAttribute("data-tooltip", "Context");
  // Measured once both have settled, as the board may still be laying out.
  const history = head(page).getByRole("button", { name: "History" });
  await expect
    .poll(async () => {
      const [a, b] = [await toggle(page).boundingBox(), await history.boundingBox()];
      return a && b ? a.width === b.width && a.height === b.height : false;
    })
    .toBe(true);
  const chevron = (await toggle(page).boundingBox())!;
  expect(chevron.width).toBeGreaterThanOrEqual(24);
  // On its own line right under the question, where the question's text starts.
  const question = (await page.getByRole("heading", { level: 1 }).boundingBox())!;
  expect(chevron.y).toBeGreaterThanOrEqual(question.y + question.height - 1);
  expect(Math.abs(chevron.x + chevron.width / 2 - (question.x + 8.5))).toBeLessThan(6);
});

test("I-09, M-04: on a touch screen the chevron is 44 px", async ({ board }) => {
  await board.api("maya.chen").put("context", { context: TEXT });
  const page = await board.open("tess.b", { width: 375, touch: true });

  // Measured once it has settled, as the board may still be laying out.
  await expect
    .poll(async () => {
      const box = await toggle(page).boundingBox();
      return box ? [box.width, box.height] : null;
    })
    .toEqual([44, 44]);
});
