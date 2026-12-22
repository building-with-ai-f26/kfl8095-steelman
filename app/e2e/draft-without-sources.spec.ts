// A draft with Search on always tries to end with one the person can read
// (K-02, K-03, K-04, K-01, A-03; the builder's decision of December 21). When
// no source backs it, the same job writes one without sources, for 1 credit,
// and the other 5 come back: the running card shows no reading and no check
// it won't do, the finished card says what happened and what it cost, and the
// robot's hover says that AI searched and wrote from the steelman alone. When
// sources only partly support a side's draft, it posts with them. The search,
// the pages, and the model's answers are recorded: nothing searches the web,
// opens a real page, or calls a model.

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { grantCredits } from "../server/src/credits.ts";
import type { RecordedAnswer } from "../server/src/runner/fake-answers.ts";
import { readPage } from "../server/test/runner/check-world.ts";
import { judged, searchFound, wroteArgument } from "../server/test/runner/argument-world.ts";
import { POLL_MS, expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";

const LEAD = "Sunday is the only free day for many people who work weekdays.";
const PAGE = "https://example.org/found";
const DISCARDED = "Families with young children can only visit the library together at the weekend.";
/** What the fake model writes for a draft without sources (server/src/runner/fake-answers.ts fakeSketchAnswer). */
const PLAIN = "A short draft that the fake model wrote without any sources.";
const HOVER = "It searched the web and found no source to use, so it wrote this from the steelman alone. AI can be wrong, so check it before you vote.";
const SHOTS = process.env.M4G_SHOTS;

type Where = "row" | "side";
const track = (page: Page): Locator => page.locator(".sm-idea").filter({ has: page.locator(".sm-claim", { hasText: LEAD }) }).first().locator(".sm-track");
const aiForm = (page: Page, where: Where): Locator => page.getByRole("form", { name: where === "row" ? "AI draft of a clearer wording" : "AI draft of a new argument" });
const running = (page: Page, where: Where): Locator => (where === "row" ? track(page).locator(".sm-research") : page.locator(".sm-new-idea .sm-research"));
const progress = (page: Page, where: Where): Locator => page.getByRole("region", { name: where === "row" ? "AI wording" : "AI argument" });
const card = (page: Page, wording: string): Locator => page.locator(".sm-card").filter({ has: page.locator(".sm-claim", { hasText: wording }) });

async function cleanScan(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);
}
async function shot(page: Page, name: string, width: number): Promise<void> {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${width}.png`, fullPage: false });
}
const tick = (page: Page) => page.clock.runFor(POLL_MS);
const balanceOf = async (board: TestBoard) => ((await board.api("jordan_w").get("../../account/jobs")) as { balance: number }).balance;

/** jordan_w, a Contributor with 12 credits, starts a draft with Search on for the row or the side. */
async function started(board: TestBoard, where: Where, width: number): Promise<Page> {
  await board.api("maya.chen").put("ai", { on: true });
  await board.inDatabase((db) => db.transaction().execute((trx) => grantCredits(trx, { account: board.demo.people.jordan_w, amount: 12, causedBy: null, at: board.clock.now() })));
  const page = await board.open("jordan_w", { width });
  if (width === 375) await page.getByRole("tab", { name: /^Yes/ }).click();
  if (where === "row") {
    await page.locator(".sm-idea").filter({ hasText: LEAD }).first().getByRole("button", { name: "Compare 2 wordings of this argument" }).click();
    await track(page).getByRole("button", { name: "Suggest a better version" }).click();
  } else await page.getByRole("button", { name: "Add an argument for Yes" }).click();
  await page.getByRole("form", { name: where === "row" ? "Suggest a version" : "New argument for Yes" }).getByRole("button", { name: "AI draft", exact: true }).click();
  await aiForm(page, where).getByRole("switch", { name: "Search", exact: true }).click();
  await aiForm(page, where).getByRole("button", { name: "Start the AI draft for 6 credits.", exact: true }).click();
  await expect(running(page, where)).toBeVisible();
  return page;
}

const step = (page: Page, where: Where) => running(page, where).locator('[data-state="now"]');
/** Whether the job has gone on to write without sources, read from the job itself, because a page can be a poll behind it. */
const withoutSources = (board: TestBoard) => board.inDatabase(async (db) => (await db.selectFrom("ai_job").select("draft_counts").executeTakeFirst())?.draft_counts?.withoutSources === 1);
/** Lets each held answer go until the job writes without sources, holds that one, and waits for the running card to show only these steps. */
async function untilSteps(board: TestBoard, page: Page, where: Where, steps: string[]): Promise<void> {
  await expect
    .poll(
      async () => {
        await tick(page);
        if (!(await withoutSources(board))) {
          board.releaseStep();
          // The runner's next look and its mark take a moment, so the draft without sources is seen before another is let go.
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        return running(page, where).locator(".sm-research-steps li").allTextContents();
      },
      { timeout: 20_000 },
    )
    .toEqual(steps);
}

const CASES = {
  side: {
    steps: ["Searching the web for a reason none of these arguments makes", "Writing the argument"],
    said: "AI found no source that supports a new argument, so it added one without sources. It cost 1 credit, and 5 came back.",
  },
  row: {
    steps: ["Reading the wordings in this row", "Searching the web for sources on this idea", "Writing a clearer wording"],
    said: "AI found no page it could read, so it added a wording without sources. It cost 1 credit, and 5 came back.",
  },
} as const;

test.describe("when no source backs the draft", () => {
  test.use({
    jobs: {
      environment: "staging",
      script: "hold",
      // The side's one page doesn't support its draft, and the row's search finds nothing and its own source can't be read.
      argumentDraft: { pages: { [PAGE]: readPage(PAGE) }, answers: [searchFound([PAGE]), wroteArgument(DISCARDED, [1])] },
      wordingDraft: { pages: {}, answers: [], search: [searchFound([])] },
      check: { pages: {}, answers: [judged("doesn't support")] },
    },
  });

  for (const width of [1280, 375]) {
    for (const where of ["side", "row"] as const) {
      test(`K-02, K-03, K-04, K-01: at ${width} px, the ${where}'s draft is written without sources for 1 credit, and the cards and the hover say so`, async ({ board }) => {
        const page = await started(board, where, width);
        expect(await balanceOf(board)).toBe(6);

        // While it writes without sources, the card shows no reading of what it found and no check.
        await untilSteps(board, page, where, [...CASES[where].steps]);
        await expect(step(page, where)).toHaveText(CASES[where].steps.at(-1)!);
        await cleanScan(page);
        await shot(page, `${where}-writing-without-sources`, width);
        board.releaseStep();

        await expect.poll(async () => (await tick(page), await progress(page, where).textContent()), { timeout: 15_000 }).toContain(CASES[where].said);
        await expect.poll(async () => (await tick(page), await card(page, PLAIN).count())).toBeGreaterThan(0);
        expect(await balanceOf(board)).toBe(11);
        await expect(page.getByText(DISCARDED)).toHaveCount(0);
        await expect(running(page, where)).toHaveCount(0);
        await page.clock.runFor(1_000);
        await card(page, PLAIN).first().getByRole("button", { name: "How AI wrote this" }).click();
        await expect(card(page, PLAIN).first().locator(".sm-ai-about")).toContainText(HOVER);
        await cleanScan(page);
        await shot(page, `${where}-landed-without-sources`, width);
      });
    }
  }
});

test.describe("when the sources only partly support a side's draft", () => {
  test.use({
    jobs: {
      environment: "staging",
      argumentDraft: { pages: { [PAGE]: readPage(PAGE) }, answers: [searchFound([PAGE]), wroteArgument(DISCARDED, [1]), { delayMs: 0, costUsd: 0.001, outcome: { kind: "answer", output: { givesUp: true, option: "Yes", wording: "", context: "" } } } satisfies RecordedAnswer] },
      check: { pages: {}, answers: [judged("partly")] },
    },
  });
  for (const width of [1280, 375]) {
    test(`K-03, K-04, C-01: at ${width} px, it posts with the page and its verdict, for its whole price`, async ({ board }) => {
      const page = await started(board, "side", width);
      await expect.poll(async () => (await tick(page), await progress(page, "side").textContent()), { timeout: 20_000 }).toContain("AI added an argument at the bottom of the side.");
      const drafted = page.locator(".sm-idea").filter({ has: page.locator(".sm-claim", { hasText: DISCARDED }) });
      await expect.poll(async () => (await tick(page), await drafted.count())).toBe(1);
      await expect(drafted.getByRole("region", { name: "Evidence and its assessment" })).toContainText("Page 1 title");
      expect(await balanceOf(board)).toBe(6);
      await page.clock.runFor(1_000);
      await drafted.getByRole("button", { name: "How AI wrote this" }).click();
      await expect(drafted.locator(".sm-ai-about")).toContainText("cites the 1 that its evidence check found to partly support this wording.");
      await cleanScan(page);
      await shot(page, "side-partly", width);
    });
  }
});
