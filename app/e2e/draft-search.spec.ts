// The two drafts in the form, with one button for web search (M4g-8, K-03,
// K-01, K-04). In AI mode, the row's and the side's forms show a globe named
// "Search" beside Start, not pressed at first, so the cheaper draft without
// sources is the default. Start's face follows it. A draft with Search off
// spends 1 credit, runs one step, "Writing", and posts with no sources, and
// its byline's hover says so. The fake model plays recorded answers: nothing
// searches the web, opens a real page, or calls a model.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { grantCredits } from "../server/src/credits.ts";
import { readPage } from "../server/test/runner/check-world.ts";
import { POLL_MS, expect, test } from "./support/board.ts";
import type { JobsOption, TestBoard } from "./support/board.ts";
import { find, poll } from "./support/screen.ts";

const LEAD = "Sunday is the only free day for many people who work weekdays.";
/** What the fake model writes for a draft without sources (server/src/runner/fake-answers.ts fakeSketchAnswer). */
const SKETCH = "A short draft that the fake model wrote without any sources.";
const SHOTS = process.env.M4G_SHOTS;
const SEARCH_HOVER = { row: "AI also reads the sources, searches the web for more, and checks each one it cites.", side: "AI also searches the web and checks each source it cites." };
const NO_SOURCES = "It read this steelman and no sources. AI can be wrong, so check it before you vote.";
const PRIVACY =
  "When you ask AI for a draft with Search off, Steelman sends OpenRouter the steelman’s question, each option’s name, the first wording of every visible argument, the row’s visible wordings when the draft is for a row, and your note if you wrote one, and it sends no source text and no search queries.";

/** The source the row's first wording cites, for the draft that spends 6 credits: without one it posts nothing and the credits come back (Dec 17). */
const SURVEY = "https://example.org/survey";

const drafts = (script?: JobsOption["script"]): JobsOption => ({ environment: "staging", ...(script ? { script } : {}), wordingDraft: { pages: { [SURVEY]: readPage(SURVEY) } }, argumentDraft: {} });

const leadRow = (page: Page): Locator => page.locator(".sm-idea").filter({ has: page.locator(".sm-claim", { hasText: LEAD }) }).first();
const track = (page: Page): Locator => leadRow(page).locator(".sm-track");

type Where = "row" | "side";
const writeForm = (page: Page, where: Where): Locator => page.getByRole("form", { name: where === "row" ? "Suggest a version" : "New argument for Yes" });
const aiForm = (page: Page, where: Where): Locator => page.getByRole("form", { name: where === "row" ? "AI draft of a clearer wording" : "AI draft of a new argument" });
const globe = (page: Page, where: Where): Locator => aiForm(page, where).getByRole("switch", { name: "Search", exact: true });
const start = (page: Page, where: Where): Locator => aiForm(page, where).locator(".sm-ai-start");
const price = (page: Page, where: Where): Locator => aiForm(page, where).locator(".sm-ai-price");
const running = (page: Page, where: Where): Locator => (where === "row" ? track(page).locator(".sm-research") : page.locator(".sm-new-idea .sm-research"));
const sketched = (page: Page): Locator => page.locator(".sm-card").filter({ has: page.locator(".sm-claim", { hasText: SKETCH }) });
const progress = (page: Page, where: Where): Locator => page.getByRole("region", { name: where === "row" ? "AI wording" : "AI argument" });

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

async function ready(board: TestBoard, credits = 12): Promise<void> {
  await board.api("maya.chen").put("ai", { on: true });
  await board.inDatabase((db) => db.transaction().execute((trx) => grantCredits(trx, { account: board.demo.people.jordan_w, amount: credits, causedBy: null, at: board.clock.now() })));
}

/** Opens the row's or the side's form under Yes, which a phone shows first, and switches it to AI. */
async function openAi(page: Page, where: Where, width: number): Promise<void> {
  if (width === 375) await page.getByRole("tab", { name: /^Yes/ }).click();
  if (where === "row") {
    await leadRow(page).getByRole("button", { name: "Compare 2 wordings of this argument" }).click();
    await track(page).getByRole("button", { name: "Suggest a better version" }).click();
  } else {
    await page.getByRole("button", { name: "Add an argument for Yes" }).click();
  }
  await writeForm(page, where).getByRole("button", { name: "AI draft", exact: true }).click();
  await expect(aiForm(page, where)).toBeVisible();
}

async function tick(page: Page): Promise<void> {
  await page.clock.runFor(POLL_MS);
}

async function balanceOf(board: TestBoard): Promise<number> {
  return ((await board.api("jordan_w").get("../../account/jobs")) as { balance: number }).balance;
}

const middle = (box: { y: number; height: number }) => box.y + box.height / 2;

/**
 * Nothing wraps or leaves the card: the pen and the robot share the top line, Close and Start share the bottom line,
 * Search is under the pen and to the left of Close, and every button sits inside the card.
 */
async function oneLine(page: Page, where: Where): Promise<void> {
  const form = aiForm(page, where);
  const box = async (target: Locator) => (await target.boundingBox())!;
  const [pen, robot, search, close, go, card] = await Promise.all([
    box(form.getByRole("button", { name: "Write it yourself" })),
    box(form.getByRole("button", { name: "AI draft", exact: true })),
    box(globe(page, where)),
    box(form.getByRole("button", { name: "Close" })),
    box(start(page, where)),
    box(form),
  ]);
  expect(Math.abs(middle(pen) - middle(robot))).toBeLessThanOrEqual(1);
  expect(Math.abs(middle(close) - middle(go))).toBeLessThanOrEqual(1);
  expect(search.y).toBeGreaterThan(pen.y + pen.height);
  expect(search.x + search.width).toBeLessThan(close.x);
  for (const one of [pen, robot, search, close, go]) {
    expect(one.x).toBeGreaterThanOrEqual(card.x);
    expect(one.x + one.width).toBeLessThanOrEqual(card.x + card.width);
  }
}

test.describe("with the fake model", () => {
  test.use({ jobs: drafts() });

  for (const width of [1280, 375]) {
    for (const where of ["row", "side"] as const) {
      test(`M4g-8, K-03, K-04: at ${width} px, the ${where}'s globe starts not pressed, works by mouse and keyboard, and changes Start's price`, async ({ board }) => {
        await ready(board);
        const page = await board.open("jordan_w", { width });
        await openAi(page, where, width);
        await expect(globe(page, where)).toHaveAttribute("aria-checked", "false");
        await expect(aiForm(page, where).locator(".sm-ai-search")).toHaveAttribute("data-tooltip", SEARCH_HOVER[where]);
        await expect(globe(page, where)).toHaveAccessibleDescription(SEARCH_HOVER[where]);
        await expect(aiForm(page, where).locator(".sm-ai-search svg.lucide-globe")).toHaveCount(1);
        await expect(price(page, where)).toHaveText("1 credit");
        await expect(start(page, where)).toHaveAccessibleName("Start the AI draft for 1 credit.");
        await oneLine(page, where);
        await cleanScan(page);
        await shot(page, `${where}-form-search-off`, width);

        // By mouse.
        await globe(page, where).click();
        await expect(globe(page, where)).toHaveAttribute("aria-checked", "true");
        await expect(price(page, where)).toHaveText("6 credits");
        await oneLine(page, where);
        await cleanScan(page);
        await shot(page, `${where}-form-search-on`, width);

        // By keyboard: Space and Enter each press it, with the shared focus ring 3 px away.
        await globe(page, where).focus();
        await page.keyboard.press("Space");
        await expect(globe(page, where)).toHaveAttribute("aria-checked", "false");
        await expect(price(page, where)).toHaveText("1 credit");
        await page.keyboard.press("Enter");
        await expect(globe(page, where)).toHaveAttribute("aria-checked", "true");
        await expect(globe(page, where)).toHaveCSS("outline-offset", "3px");
        await expect(globe(page, where)).toHaveCSS("outline-style", "solid");
        if (width === 375) {
          // The switch's press area, which reaches past its drawn track (pages.css).
          const box = await globe(page, where).evaluate((element) => {
            const area = getComputedStyle(element, "::before");
            return { width: parseFloat(area.width), height: parseFloat(area.height) };
          });
          expect(box.height).toBeGreaterThanOrEqual(44);
          expect(box.width).toBeGreaterThanOrEqual(44);
        }
      });
    }
  }

  test("M4g-8, K-04: the lock shows when the credits are short for the chosen draft only", async ({ board }) => {
    await ready(board, 5);
    const page = await board.open("jordan_w");
    await openAi(page, "row", 1280);
    await expect(start(page, "row")).not.toHaveAttribute("data-locked");
    await globe(page, "row").click();
    await expect(start(page, "row")).toHaveAttribute("data-locked", "");
    await expect(start(page, "row")).toHaveAttribute("data-tooltip", "This costs 6 credits, and you have 5.");
    await globe(page, "row").click();
    await expect(start(page, "row")).not.toHaveAttribute("data-locked");
  });

  test("M4g-8, K-04: a row's draft with Search on spends 6 credits", async ({ board }) => {
    await ready(board);
    const { version } = await find(board, LEAD);
    await board.api("maya.chen").post(`versions/${version}/sources`, { id: board.ids.itemId(), name: "The survey", locator: SURVEY, finding: "", backsUp: "", limits: "" });
    const page = await board.open("jordan_w");
    await openAi(page, "row", 1280);
    await globe(page, "row").click();
    await start(page, "row").click();
    await expect.poll(() => balanceOf(board)).toBe(6);
    const jobs = (await board.api("jordan_w").get("../../account/jobs")) as { running: { kind: string }[] };
    expect(jobs.running.map((job) => job.kind)).toEqual(["wording_draft"]);
  });

  test("M4g-8, M-07, K-03: the privacy page and the Product Page's privacy page hold the sentence on a draft with Search off", async ({ board }) => {
    const page = await board.open("jordan_w");
    await page.goto("/privacy");
    await expect(page.locator("main")).toContainText(PRIVACY);
    const docs = (await readFile(join(import.meta.dirname, "..", "..", "docs", "privacy.html"), "utf8")).replace(/\s+/g, " ").replace(/'/g, "’");
    expect(docs).toContain(PRIVACY);
  });
});

test.describe("with the fake model's answer held", () => {
  test.use({ jobs: drafts("hold") });

  for (const width of [1280, 375]) {
    for (const where of ["row", "side"] as const) {
      test(`M4g-8, K-03, K-04, K-01: at ${width} px, the ${where}'s draft with Search off spends 1 credit, shows one step, Writing, and lands with no sources`, async ({ board }) => {
        await ready(board);
        const page = await board.open("jordan_w", { width });
        await openAi(page, where, width);
        await start(page, where).click();
        await expect.poll(async () => (await tick(page), await running(page, where).locator("li").allTextContents())).toEqual(["Writing"]);
        await expect(running(page, where).locator('[data-state="now"]')).toHaveText("Writing");
        await expect(progress(page, where)).toContainText(where === "row" ? "The AI wording is being written." : "The AI argument is being written.");
        expect(await balanceOf(board)).toBe(11);
        const jobs = (await board.api("jordan_w").get("../../account/jobs")) as { running: { kind: string }[] };
        expect(jobs.running.map((job) => job.kind)).toEqual([where === "row" ? "wording_sketch" : "argument_sketch"]);
        await cleanScan(page);
        await shot(page, `${where}-running-search-off`, width);

        expect(board.releaseStep()).toBe(0);
        await expect.poll(async () => (await tick(page), await progress(page, where).textContent()), { timeout: 15_000 }).toContain(where === "row" ? "AI added a wording at the end of the row." : "AI added an argument at the bottom of the side.");
        await expect.poll(async () => (await tick(page), await sketched(page).count())).toBe(1);
        await expect(sketched(page).locator(".sm-ai-byline")).toHaveText("jordan_w’s AI");
        // It cites nothing.
        const snapshot = await board.api("maya.chen").snapshot();
        const version = (snapshot.versions as { wording: string | null; sourceIds: string[] }[]).find((one) => one.wording === SKETCH);
        expect(version?.sourceIds).toEqual([]);
        expect(await balanceOf(board)).toBe(11);
        // The byline's hover says it read no sources.
        await page.clock.runFor(1_000);
        await sketched(page).locator(".sm-ai-byline .sm-ai-glyph").hover();
        await expect(sketched(page).locator(".sm-ai-about")).toContainText(NO_SOURCES);
        await cleanScan(page);
        await shot(page, `${where}-landed-no-sources`, width);
        if (where === "row") expect((await find(board, SKETCH)).argument).toBe((await find(board, LEAD)).argument);
        await poll(page);
      });
    }
  }
});
