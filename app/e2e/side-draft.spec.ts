// The side's AI draft on the board (M4g-5, K-03, K-04, A-03), as the
// prototype draws it (the research form and card in
// docs/prototype/source/steelman-refined.html): the plus at the bottom of a
// side opens the form, whose toggle switches to an AI draft with one optional
// field and Start, whose face carries the price. While the draft runs, a card
// above the plus shows the asker's byline, the four steps, and their note.
// When it lands, the argument joins the bottom of the side, opened for the
// asker with its source and its check's dot, and a second reader sees it
// after their next poll. The runner reads saved pages, the search's results
// are recorded, and the fake model plays recorded answers: nothing searches
// the web, opens a real page, or calls a model.

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { grantCredits } from "../server/src/credits.ts";
import type { RecordedAnswer } from "../server/src/runner/fake-answers.ts";
import { readPage } from "../server/test/runner/check-world.ts";
import { judged, searchFound, wroteArgument } from "../server/test/runner/argument-world.ts";
import { POLL_MS, expect, test } from "./support/board.ts";
import type { JobsOption, TestBoard } from "./support/board.ts";
import { poll, status } from "./support/screen.ts";

const SURVEY = "https://example.org/survey";
const NEW = "Families with young children can only visit the library together at the weekend.";
const NOTE = "families with children";
const SHOTS = process.env.M4G_SHOTS;

const sideDrafts = (verdict = "supports", script?: JobsOption["script"]): JobsOption => ({
  environment: "staging",
  ...(script ? { script } : {}),
  argumentDraft: { pages: { [SURVEY]: readPage(SURVEY) }, answers: [searchFound([SURVEY]), wroteArgument(NEW, [1])] },
  check: { pages: { [SURVEY]: readPage(SURVEY) }, answers: [judged(verdict)] as readonly RecordedAnswer[] },
});

const column = (page: Page): Locator => page.locator("section.sm-column[aria-label=\"Yes\"]");
const plus = (page: Page): Locator => page.getByRole("button", { name: "Add an argument for Yes" });
const writeForm = (page: Page): Locator => page.getByRole("form", { name: "New argument for Yes" });
const aiForm = (page: Page): Locator => page.getByRole("form", { name: "AI draft of a new argument" });
const start = (page: Page): Locator => aiForm(page).getByRole("button", { name: "Start the AI draft for 6 credits.", exact: true });
const note = (page: Page): Locator => aiForm(page).getByRole("textbox", { name: "What should it look into? (optional)" });
const running = (page: Page): Locator => page.locator(".sm-new-idea .sm-research");
const progress = (page: Page): Locator => page.getByRole("region", { name: "AI argument" });
const drafted = (page: Page): Locator => page.locator(".sm-idea").filter({ has: page.locator(".sm-claim", { hasText: NEW }) });

async function cleanScan(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);
}

async function shot(page: Page, name: string, width: number): Promise<void> {
  if (!SHOTS) return;
  await page.mouse.move(width - 2, 898);
  await page.screenshot({ path: `${SHOTS}/${name}-${width}.png`, fullPage: false });
}

/** AI on for the demo board, and `credits` for jordan_w, a Contributor. */
async function ready(board: TestBoard, credits = 12): Promise<void> {
  await board.api("maya.chen").put("ai", { on: true });
  if (credits > 0) await board.inDatabase((db) => db.transaction().execute((trx) => grantCredits(trx, { account: board.demo.people.jordan_w, amount: credits, causedBy: null, at: board.clock.now() })));
}

/** Opens the plus at the bottom of Yes (which a phone shows first). */
async function openPlus(page: Page, width: number): Promise<void> {
  if (width === 375) await page.getByRole("tab", { name: /^Yes/ }).click();
  await plus(page).click();
  await expect(writeForm(page)).toBeVisible();
}

async function toAi(page: Page, text = NOTE): Promise<void> {
  await writeForm(page).getByRole("button", { name: "AI draft", exact: true }).click();
  await expect(aiForm(page)).toBeVisible();
  await aiForm(page).getByRole("switch", { name: "Search", exact: true }).click();
  if (text) await note(page).fill(text);
}

async function tick(page: Page): Promise<void> {
  await page.clock.runFor(POLL_MS);
}

async function balanceOf(board: TestBoard): Promise<number> {
  return ((await board.api("jordan_w").get("../../account/jobs")) as { balance: number }).balance;
}

const step = (page: Page) => running(page).locator('[data-state="now"]');

test.describe("with the fake model's answers held", () => {
  test.use({ jobs: sideDrafts("supports", "hold") });

  for (const width of [1280, 375]) {
    test(`M4g-5, K-03, K-04, A-03: at ${width} px, a Contributor starts a side's AI draft with a note, the card shows the four steps, and the argument lands at the bottom of the side, opened for them, and for a second reader`, async ({ board }) => {
      await ready(board);
      const page = await board.open("jordan_w", { width });
      const other = await board.open("tess.b", { width });
      await openPlus(page, width);
      await expect(writeForm(page).getByRole("group", { name: "How to add the argument" })).toBeVisible();
      await expect(writeForm(page).getByRole("button", { name: "AI draft", exact: true })).toHaveAttribute("data-tooltip", "AI reads the arguments on this side, looks for a reason none of them makes, and writes it.");
      await toAi(page);
      await expect(note(page)).toHaveAttribute("placeholder", "What should it look into? (optional)");
      await expect(note(page)).toHaveAttribute("maxlength", "200");
      await expect(aiForm(page).locator(".sm-ai-price")).toHaveText("6 credits");
      await cleanScan(page);
      await shot(page, "side-ai-form", width);

      await start(page).click();
      await expect.poll(async () => (await tick(page), await step(page).textContent())).toBe("Searching the web for a reason none of these arguments makes");
      await expect(aiForm(page)).toHaveCount(0);
      await expect(running(page).locator(".sm-research-title")).toHaveText("jordan_w’s AI");
      await expect(running(page)).toHaveAccessibleName("jordan_w’s AI is drafting a new argument.");
      await expect(running(page).locator(".sm-research-focus")).toHaveText(`“${NOTE}”`);
      await expect(running(page).getByRole("img", { name: "Your note" })).toBeVisible();
      await expect(running(page).getByRole("button", { name: "Stop the AI draft" })).toBeFocused();
      // The card sits above the plus.
      const [cardBox, plusBox] = [await running(page).boundingBox(), await plus(page).boundingBox()];
      expect(cardBox!.y).toBeLessThan(plusBox!.y);
      expect(await balanceOf(board)).toBe(6);
      await cleanScan(page);
      await shot(page, "side-running", width);

      // The search answers, the fetcher reads the page, and the write holds.
      expect(board.releaseStep()).toBe(0);
      await expect.poll(async () => (await tick(page), await step(page).textContent()), { timeout: 15_000 }).toBe("Writing the argument");
      await expect(running(page).locator('[data-state="done"]')).toHaveText(["Searching the web for a reason none of these arguments makes", "Reading what it found"]);
      expect(board.releaseStep()).toBe(0);
      await expect.poll(async () => (await tick(page), await step(page).textContent()), { timeout: 15_000 }).toBe("Checking each source against the wording");
      expect(board.releaseStep()).toBe(0);

      await expect.poll(async () => (await tick(page), await progress(page).textContent()), { timeout: 15_000 }).toContain("AI added an argument at the bottom of the side.");
      await expect.poll(async () => (await tick(page), await drafted(page).count())).toBe(1);
      await expect(status(page)).toHaveText("The new argument starts with no votes.");
      await expect(running(page)).toHaveCount(0);
      // It joined the bottom of the side, with the AI mark, opened for the asker with its source and its check's dot.
      await expect(column(page).locator(".sm-idea").last()).toContainText(NEW);
      await expect(drafted(page).locator(".sm-ai-byline")).toHaveText("jordan_w’s AI");
      await expect(drafted(page).getByRole("region", { name: "Evidence and its assessment" })).toBeVisible();
      await expect(drafted(page).getByRole("region", { name: "Evidence and its assessment" })).toContainText("Page 1 title");
      await expect(drafted(page).locator(".sm-card-meta .sm-ai-glyph")).toBeVisible();
      expect(await balanceOf(board)).toBe(6);
      await page.clock.runFor(1_000);
      await cleanScan(page);
      await shot(page, "side-landed", width);

      await poll(other);
      if (width === 375) await other.getByRole("tab", { name: /^Yes/ }).click();
      await expect(drafted(other)).toHaveCount(1);
      await expect(drafted(other).locator(".sm-ai-byline")).toHaveText("jordan_w’s AI");
    });
  }

  test("M4g-5, K-03, K-04: Stop on the side's card ends the draft with the credits back, and the focus goes to the plus", async ({ board }) => {
    await ready(board);
    const page = await board.open("jordan_w");
    await openPlus(page, 1280);
    await toAi(page, "");
    await start(page).click();
    await expect.poll(async () => (await tick(page), await step(page).textContent())).toBe("Searching the web for a reason none of these arguments makes");
    await expect(running(page).locator(".sm-research-focus")).toHaveCount(0);
    await running(page).getByRole("button", { name: "Stop the AI draft" }).click();
    await expect.poll(async () => (await tick(page), await progress(page).textContent())).toContain("You stopped the AI draft, and your 6 credits came back.");
    await expect(running(page)).toHaveCount(0);
    await expect(plus(page)).toBeFocused();
    expect(await balanceOf(board)).toBe(12);
  });
});

test.describe("with a check that finds no support", () => {
  test.use({ jobs: sideDrafts("doesn't support") });

  test("M4g-5, K-03, K-04: a draft whose check supports no citation is replaced by one without sources, says so, and gives 5 credits back", async ({ board }) => {
    await ready(board);
    const page = await board.open("jordan_w");
    await openPlus(page, 1280);
    await toAi(page);
    await start(page).click();
    await expect.poll(async () => (await tick(page), await progress(page).textContent()), { timeout: 20_000 }).toContain("AI found no source that supports a new argument, so it added one without sources. It cost 1 credit, and 5 came back.");
    await expect(drafted(page)).toHaveCount(0);
    expect(await balanceOf(board)).toBe(11);
  });
});

test.describe("with the fake model", () => {
  test.use({ jobs: sideDrafts() });

  for (const width of [1280, 375]) {
    test(`M4g-5, K-04: at ${width} px, short credits fade the side's Start with the lock and start nothing`, async ({ board }) => {
      await ready(board, 1);
      const page = await board.open("jordan_w", { width });
      await openPlus(page, width);
      await toAi(page);
      await expect(start(page)).toHaveAttribute("data-locked", "");
      await expect(start(page)).toHaveAttribute("data-tooltip", "This costs 6 credits, and you have 1.");
      await start(page).click({ force: true });
      await tick(page);
      await expect(aiForm(page)).toBeVisible();
      expect(((await board.api("jordan_w").get("../../account/jobs")) as { running: unknown[]; balance: number })).toMatchObject({ running: [], balance: 1 });
      await cleanScan(page);
    });
  }

  test("M4g-5, K-03: with AI off for the steelman, the side's form has no toggle", async ({ board }) => {
    await board.inDatabase((db) => db.transaction().execute((trx) => grantCredits(trx, { account: board.demo.people.jordan_w, amount: 12, causedBy: null, at: board.clock.now() })));
    const page = await board.open("jordan_w");
    await openPlus(page, 1280);
    await expect(writeForm(page).getByRole("group", { name: "How to add the argument" })).toHaveCount(0);
    await expect(writeForm(page).getByRole("button", { name: "AI draft", exact: true })).toHaveCount(0);
  });
});
