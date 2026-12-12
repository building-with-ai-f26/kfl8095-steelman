// The AI mark on the board (K-01, K-03, J-02, M-07, M4f-5), as the
// prototype draws a wording AI wrote (aiByline and .sm-card.sm-ai in
// docs/prototype/source/steelman-refined.html): the card's warm-gray
// background, and the byline "lin.zhao’s AI" beside the robot, which opens
// under the byline what it says: who asked and when, what the model read, and
// to read the sources. An Editor
// may hide it as "AI draft", which only a marked wording offers. After its
// author edits it the mark goes, and History says it started from an AI
// draft. No runner posts a draft yet (M4f-2), so each test seeds one in the
// database as the runner will leave it.

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { addAiDraft } from "../server/test/support/ai-draft.ts";
import { expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";
import { find, poll } from "./support/screen.ts";

const LEAD = "Sunday is the only free day for many people who work weekdays.";
const DRAFTED = "Many people who work on weekdays are free only on Sunday.";
const SHOTS = process.env.M4F5_SHOTS;

const card = (page: Page, versionId: string): Locator => page.locator(`[data-card="${versionId}"]`);
const robot = (page: Page, versionId: string): Locator => card(page, versionId).locator(".sm-ai-byline .sm-ai-glyph");
const historyPanel = (page: Page) => page.getByRole("dialog", { name: "History" });

/** A source on the first row's lead, and lin.zhao's AI draft of that row, which cites it. */
async function seed(board: TestBoard): Promise<{ version: string; argument: string }> {
  const lead = await find(board, LEAD);
  const source = board.ids.itemId();
  await board.api("maya.chen").post(`versions/${lead.version}/sources`, { id: source, name: "City library survey", locator: "https://example.org/survey", finding: "", backsUp: "", limits: "" });
  const { version } = await board.inDatabase((db) =>
    addAiDraft(db, board.ids, {
      board: board.demo.board,
      argument: lead.argument,
      asker: board.demo.people["lin.zhao"],
      wording: DRAFTED,
      sources: [source],
      counts: { wordings: 2, sources: 1, sourcesRead: 1 },
      at: board.clock.now(),
    }),
  );
  return { version, argument: lead.argument };
}

async function shot(page: Page, name: string, width: number): Promise<void> {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${width}.png`, fullPage: false });
}

async function cleanScan(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);
}

/** At 375 px the board shows one option at a time: the first row is under Yes. Its row is folded, so it unfolds it. */
async function showYes(page: Page, width: number): Promise<void> {
  if (width === 375) await page.getByRole("tab", { name: /^Yes/ }).click();
  await page.getByRole("button", { name: "Compare 3 wordings of this argument" }).click();
}

for (const width of [1280, 375]) {
  test(`M4f-5, K-01, K-03: a draft's card has the AI background and byline, and the robot's hint says who asked, what it read, and to read the sources (${width} px)`, async ({ board }) => {
    const { version } = await seed(board);
    const page = await board.open("tess.b", { width });
    await showYes(page, width);
    await card(page, version).scrollIntoViewIfNeeded();

    await expect(card(page, version)).toHaveClass(/\bsm-ai\b/);
    const background = await card(page, version).evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(background).toBe("rgb(243, 239, 231)");
    await expect(card(page, version).locator(".sm-ai-byline")).toHaveText("lin.zhao’s AI");
    await expect(card(page, version).locator(".sm-ai-byline").getByRole("link", { name: "lin.zhao’s AI" })).toHaveAttribute("href", "/u/lin.zhao");
    // An ordinary card keeps its byline as it was.
    const lead = await find(board, LEAD);
    await expect(card(page, lead.version)).not.toHaveClass(/\bsm-ai\b/);
    await expect(card(page, lead.version).locator(".sm-byline")).toHaveText("maya.chen");
    await shot(page, "card-face", width);

    const said =
      "On Nov 16, 2026, lin.zhao asked AI to write this. Claude Haiku 5.5 read the 2 wordings in this row and the source they cite. AI can be wrong, so read the sources before you vote.";
    await expect(robot(page, version)).toHaveAccessibleName("How AI wrote this");
    await expect(robot(page, version)).toHaveAttribute("aria-expanded", "false");
    await robot(page, version).hover();
    const about = card(page, version).locator(".sm-ai-about");
    await expect(about).toHaveText(said);
    await expect(robot(page, version)).toHaveAttribute("aria-expanded", "true");
    // It opens under the byline, so it never covers the wording it asks the reader to read, and it reads left to right.
    const claim = await card(page, version).locator(".sm-claim-button").boundingBox();
    const box = await about.boundingBox();
    expect(box!.y).toBeGreaterThanOrEqual(claim!.y + claim!.height);
    expect(await about.evaluate((element) => [getComputedStyle(element).textAlign, getComputedStyle(element).fontWeight])).toEqual(["left", "400"]);
    // The robot is drawn in the AI's ochre (--sm-ai, #A87D24), as every robot is, which has 3.26:1 on the AI tint.
    expect(await robot(page, version).evaluate((element) => getComputedStyle(element).color)).toBe("rgb(168, 125, 36)");
    await shot(page, "byline-hint", width);
    await cleanScan(page);
    await page.mouse.move(5, 5);
    await expect(about).toHaveCount(0);
    // A press keeps it open, and Escape closes it.
    await robot(page, version).click();
    await page.mouse.move(5, 5);
    await expect(about).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(about).toHaveCount(0);

    await card(page, version).getByRole("button", { name: DRAFTED }).click();
    await expect(card(page, version).getByRole("region", { name: "Context" })).toBeVisible();
    await expect(card(page, version)).toHaveClass(/\bsm-expanded\b/);
    await shot(page, "card-opened", width);
    await cleanScan(page);
  });

  test(`M4f-5, J-02: an Editor hides a draft as AI draft, and an ordinary wording's Hide menu keeps its four reasons (${width} px)`, async ({ board }) => {
    const { version } = await seed(board);
    await board.setRole("omar_h", "editor");
    const page = await board.open("omar_h", { width });
    await showYes(page, width);

    const lead = await find(board, LEAD);
    await card(page, lead.version).getByRole("button", { name: "Options for this version" }).click();
    await page.getByRole("menuitem", { name: "Hide" }).click();
    await expect(page.getByRole("menu", { name: "Hide it as" }).getByRole("menuitem")).toHaveText(["Spam", "Abusive", "Off-topic", "Something else"]);
    await page.keyboard.press("Escape");

    await card(page, version).scrollIntoViewIfNeeded();
    await card(page, version).getByRole("button", { name: "Options for this version" }).click();
    await page.getByRole("menuitem", { name: "Hide" }).click();
    const menu = page.getByRole("menu", { name: "Hide it as" });
    await expect(menu.getByRole("menuitem")).toHaveText(["Spam", "Abusive", "Off-topic", "Something else", "AI draft"]);
    await expect(menu.getByRole("menuitem", { name: "AI draft" }).locator("svg.lucide-bot")).toHaveCount(1);
    await shot(page, "hide-menu", width);
    await cleanScan(page);
    await menu.getByRole("menuitem", { name: "AI draft" }).click();

    await expect(card(page, version).locator(".sm-removed-note")).toHaveText("Removed by a moderator · AI draft");
    const reader = await board.open("tess.b", { width });
    await showYes(reader, width);
    await expect(card(reader, version).locator(".sm-removed-note")).toHaveText("Removed by a moderator · AI draft");

    await page.getByRole("button", { name: "History" }).click();
    await expect(historyPanel(page).getByRole("listitem").filter({ hasText: "as an AI draft" }).first()).toContainText(`omar_h hid “${DRAFTED}” as an AI draft.`);
  });

  test(`M4f-5, K-01, K-03: after lin.zhao edits the draft its mark goes, and History marks the edit with the robot that says it started as an AI draft (${width} px)`, async ({ board }) => {
    const { version } = await seed(board);
    const page = await board.open("tess.b", { width });
    await showYes(page, width);
    await expect(card(page, version)).toHaveClass(/\bsm-ai\b/);

    await board.api("lin.zhao").put(`versions/${version}`, { baseRev: 1, wording: "Sunday is the one free day for many weekday workers.", context: "" });
    await poll(page);
    await expect(card(page, version)).not.toHaveClass(/\bsm-ai\b/);
    await expect(card(page, version).locator(".sm-byline")).toHaveText("lin.zhao · edited");

    await page.getByRole("button", { name: "History" }).click();
    const entries = historyPanel(page).getByRole("listitem");
    const edited = entries.filter({ hasText: "edited" }).first();
    await expect(edited).toContainText("lin.zhao edited “Sunday is the one free day for many weekday workers.”");
    // The robot says it started as an AI draft, by its name and its hover, in place of a sentence (the builder's
    // decision of Dec 12).
    await expect(edited).not.toContainText("Started from");
    await expect(edited.getByRole("img", { name: "This wording started as an AI draft." })).toHaveAttribute("data-tooltip", "This wording started as an AI draft.");
    // The words are lin.zhao's own now, so the AI's addition doesn't quote them.
    await expect(entries.filter({ hasText: "’s AI added" }).first()).toContainText("lin.zhao’s AI added a wording.");
    await expect(entries.filter({ hasText: "’s AI added" }).first()).not.toContainText("Sunday is the one free day");
    await shot(page, "history", width);
    await cleanScan(page);
  });
}

test("M4f-5, K-01: on a touch screen the byline's robot is a fingertip tall and wide, a tap opens what it says under the byline, and a mouse keeps its size", async ({ board }) => {
  const { version } = await seed(board);
  const size = async (target: Locator) => (await target.boundingBox()) ?? { width: 0, height: 0 };
  const phone = await board.open("tess.b", { width: 375, touch: true });
  await showYes(phone, 375);
  await card(phone, version).scrollIntoViewIfNeeded();
  const box = await size(robot(phone, version));
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  await robot(phone, version).tap();
  await expect(card(phone, version).locator(".sm-ai-about")).toBeVisible();
  const desk = await board.open("tess.b", { width: 1280 });
  await showYes(desk, 1280);
  expect((await size(robot(desk, version))).height).toBeLessThan(44);
});

test("M4f-5, M-07, K-03: the privacy page holds the AI draft's two sentences", async ({ board }) => {
  const page = await board.open("tess.b", { at: "/privacy" });
  await expect(page.getByText("When you ask AI for a clearer wording, Steelman sends OpenRouter the steelman’s question", { exact: false })).toBeVisible();
  await expect(page.getByText("A wording AI wrote shows who asked for it. Steelman keeps a record of the AI job that wrote it, even after the wording is deleted.", { exact: false })).toBeVisible();
});
