// The sources a draft with Search on adds (K-03, K-02, K-01, C-01; the
// builder's words of December 17: "When AI searches sources, it should add the
// sources as evidence for the argument."). A draft that lands shows the pages
// it cites as evidence at once, with no reload: the count and the check's dot
// on the card, and in the opened card each source with its own verdict,
// quote, basis, and limits, whether it supports the wording or partly does.
// A row's draft that found no source posts nothing. The runner reads saved
// pages and the fake model plays recorded answers: nothing searches the web,
// opens a real page, or calls a model.

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { grantCredits } from "../server/src/credits.ts";
import type { RecordedAnswer } from "../server/src/runner/fake-answers.ts";
import { judged, searchFound, wroteArgument } from "../server/test/runner/argument-world.ts";
import { QUOTE, readPage } from "../server/test/runner/check-world.ts";
import { POLL_MS, expect, test } from "./support/board.ts";
import type { JobsOption, TestBoard } from "./support/board.ts";

const LEAD = "Sunday is the only free day for many people who work weekdays.";
const ROW_WORDING = "People who work all week can only visit the library if it opens on Sunday.";
const SIDE_WORDING = "Families with young children can only visit the library together at the weekend.";
const SURVEY = "https://example.org/survey";
const COUNT = "https://example.org/count";
const SHOTS = process.env.DRAFT_SOURCES_SHOTS;

const PAGES = { [SURVEY]: readPage(SURVEY), [COUNT]: readPage(COUNT) };
const partly: RecordedAnswer = { delayMs: 10, costUsd: 0.001, outcome: { kind: "answer", output: { verdict: "partly", quote: QUOTE, basis: "It says weekday visitors can’t come during working hours.", limits: "It covers one city, and it doesn’t say they can only visit on Sunday.", answerCut: false } } };
const wroteRow: RecordedAnswer = { delayMs: 10, costUsd: 0.002, outcome: { kind: "answer", output: { wording: ROW_WORDING, citations: [{ page: 1, title: "The city library’s survey of residents" }, { page: 2, title: "A count of Sunday visitors" }] } } };
const jobs = (check: RecordedAnswer[]): JobsOption => ({
  environment: "staging",
  wordingDraft: { pages: PAGES, search: [searchFound([SURVEY, COUNT])], answers: [wroteRow] },
  argumentDraft: { pages: PAGES, answers: [searchFound([SURVEY, COUNT]), wroteArgument(SIDE_WORDING, [1, 2])] },
  check: { pages: PAGES, answers: check },
});

type Where = "row" | "side";
const leadRow = (page: Page): Locator => page.locator(".sm-idea").filter({ has: page.locator(".sm-claim", { hasText: LEAD }) }).first();
const card = (page: Page, wording: string): Locator => page.locator(".sm-card").filter({ has: page.locator(".sm-claim", { hasText: wording }) });
const evidence = (page: Page, wording: string): Locator => card(page, wording).getByRole("region", { name: "Evidence and its assessment" });
const face = (page: Page, wording: string): Locator => card(page, wording).locator(".sm-card-meta .sm-ai-glyph");
const progress = (page: Page, where: Where): Locator => page.getByRole("region", { name: where === "row" ? "AI wording" : "AI argument" });

async function tick(page: Page): Promise<void> {
  await page.clock.runFor(POLL_MS);
}

async function cleanScan(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);
}

/** AI on for the demo board, and 12 credits for jordan_w, a Contributor, whose browser then opens the board. */
async function ready(board: TestBoard, width: number): Promise<Page> {
  await board.api("maya.chen").put("ai", { on: true });
  await board.inDatabase((db) => db.transaction().execute((trx) => grantCredits(trx, { account: board.demo.people.jordan_w, amount: 12, causedBy: null, at: board.clock.now() })));
  return board.open("jordan_w", { width });
}

/** Starts the row's or the side's draft with Search on, and waits until the progress card says how it ended. */
async function draft(page: Page, where: Where, width: number, ending: string): Promise<void> {
  if (width === 375) await page.getByRole("tab", { name: /^Yes/ }).click();
  if (where === "row") {
    await leadRow(page).getByRole("button", { name: "Compare 2 wordings of this argument" }).click();
    await leadRow(page).getByRole("button", { name: "Suggest a better version" }).click();
  } else {
    await page.getByRole("button", { name: "Add an argument for Yes" }).click();
  }
  await page.getByRole("form", { name: where === "row" ? "Suggest a version" : "New argument for Yes" }).getByRole("button", { name: "AI draft", exact: true }).click();
  const form = page.getByRole("form", { name: where === "row" ? "AI draft of a clearer wording" : "AI draft of a new argument" });
  await form.getByRole("switch", { name: "Search", exact: true }).click();
  await form.getByRole("button", { name: "Start the AI draft for 6 credits.", exact: true }).click();
  await expect.poll(async () => (await tick(page), await progress(page, where).textContent()), { timeout: 20_000 }).toContain(ending);
}

test.describe("with one page that partly supports the wording and one that supports it", () => {
  test.use({ jobs: jobs([partly, judged("supports")]) });

  for (const width of [1280, 375]) {
    for (const where of ["row", "side"] as const) {
      test(`K-03, K-02, K-01, C-01: at ${width} px, the ${where}'s draft lands with both pages as its evidence, each with its own verdict, with no reload`, async ({ board }) => {
        const wording = where === "row" ? ROW_WORDING : SIDE_WORDING;
        const page = await ready(board, width);
        // A reload would lose this.
        await page.evaluate(() => void ((window as unknown as { kept: boolean }).kept = true));
        await draft(page, where, width, where === "row" ? "AI added a wording at the end of the row." : "AI added an argument at the bottom of the side.");
        await expect.poll(async () => (await tick(page), await card(page, wording).count())).toBe(1);
        await page.clock.runFor(1_000);

        // The card's face counts the sources and shows the check's verdict for mixed sources.
        await expect(card(page, wording).getByRole("img", { name: "2 sources" })).toBeVisible();
        await expect(face(page, wording)).toHaveAttribute("data-verdict", "partly");
        await expect(face(page, wording)).toHaveAccessibleName("AI says the sources partly support this wording.");

        if (!(await evidence(page, wording).isVisible())) await face(page, wording).click();
        const titles = where === "row" ? ["The city library’s survey of residents", "A count of Sunday visitors"] : ["Page 1 title", "Page 2 title"];
        for (const title of titles) await expect(evidence(page, wording)).toContainText(title);

        // The check's panel lists each with its own verdict, as a person's own check does.
        await evidence(page, wording).locator(".sm-evcheck-head .sm-ai-glyph").click();
        const listed = evidence(page, wording).locator(".sm-evcheck-sources > li");
        await expect(listed).toHaveCount(2);
        await expect(listed.nth(0)).toContainText(titles[0]!);
        await expect(listed.nth(0)).toContainText("AI says this source partly supports the wording.");
        await expect(listed.nth(0)).toContainText(`“${QUOTE}”`);
        await expect(listed.nth(0)).toContainText("It covers one city, and it doesn’t say they can only visit on Sunday.");
        await expect(listed.nth(1)).toContainText(titles[1]!);
        await expect(listed.nth(1)).toContainText("AI says this source supports the wording.");
        expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);
        await cleanScan(page);
        if (SHOTS) {
          // A tall window, so the whole opened card shows as the page draws it.
          await page.setViewportSize({ width, height: 1_700 });
          await card(page, wording).scrollIntoViewIfNeeded();
          await page.clock.runFor(1_000);
          await page.mouse.move(width - 2, 898);
          await page.screenshot({ path: `${SHOTS}/${where}-sources-${width}.png` });
        }

        // The AI mark's hover says how many it added and how many only partly support it.
        await card(page, wording).locator(".sm-ai-byline .sm-ai-glyph").hover();
        await expect(card(page, wording).locator(".sm-ai-about")).toContainText("the 2 that its evidence check found to support this wording, and 1 of them supports it only partly.");
      });
    }
  }
});

test.describe("with pages that don't support the wording", () => {
  test.use({ jobs: jobs([judged("doesn't support"), judged("doesn't support")]) });

  for (const width of [1280, 375]) {
    test(`K-03, K-04: at ${width} px, a row's draft that found no source is replaced by one without sources, says so, and gives 5 credits back`, async ({ board }) => {
      const page = await ready(board, width);
      await draft(page, "row", width, "AI found no source that supports a clearer wording, so it added one without sources. It cost 1 credit, and 5 came back.");
      await tick(page);
      await expect(card(page, ROW_WORDING)).toHaveCount(0);
      expect(((await board.api("jordan_w").get("../../account/jobs")) as { balance: number }).balance).toBe(11);
      await cleanScan(page);
    });
  }
});
