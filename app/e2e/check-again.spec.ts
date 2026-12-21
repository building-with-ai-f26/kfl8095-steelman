// Check again after a check that gave no verdict (K-02, K-04; the builder's
// decision of December 21). While asking again can't help, nobody is offered
// Check again, and the service refuses a page that hasn't heard yet. It comes
// back when the wording changes, or, when the cause may pass, an hour after
// the check, on a page that stays open. When every source ended for one cause,
// the progress card, the status line, and the robot say it. The runner reads
// saved pages and the fake model plays recorded answers: nothing opens a real
// page or calls a model.

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { grantCredits } from "../server/src/credits.ts";
import { notRead } from "../server/test/runner/check-world.ts";
import { POLL_MS, expect, test } from "./support/board.ts";
import type { JobsOption, TestBoard } from "./support/board.ts";
import { find, poll } from "./support/screen.ts";

const LEAD = "Sunday is the only free day for many people who work weekdays.";
const PAYWALL = "https://example.org/paywall";
const SLOW = "https://example.org/slow";
const REFUSES = "https://example.org/refuses";

const PAGES = { [PAYWALL]: notRead(PAYWALL, "preview"), [SLOW]: notRead(SLOW, "timeout"), [REFUSES]: notRead(REFUSES, "blocked", { status: 403 }) };
const jobs: JobsOption = { environment: "staging", check: { pages: PAGES, answers: [] } };

const card = (page: Page): Locator => page.locator(".sm-card").filter({ has: page.locator(".sm-claim", { hasText: LEAD }) });
const evidence = (page: Page): Locator => card(page).getByRole("region", { name: "Evidence and its assessment" });
const robot = (page: Page): Locator => evidence(page).locator(".sm-evcheck-head .sm-ai-glyph");
const checkButton = (page: Page): Locator => evidence(page).locator(".sm-ai-check");
const panel = (page: Page): Locator => evidence(page).locator(".sm-evcheck-panel");
const progress = (page: Page): Locator => page.getByRole("region", { name: "Evidence check" });

/** AI on, 3 credits each for jordan_w and maya.chen, and the wording citing these links. */
async function ready(board: TestBoard, links: string[]): Promise<void> {
  await board.api("maya.chen").put("ai", { on: true });
  for (const person of ["jordan_w", "maya.chen"] as const) {
    await board.inDatabase((db) => db.transaction().execute((trx) => grantCredits(trx, { account: board.demo.people[person], amount: 3, causedBy: null, at: board.clock.now() })));
  }
  const { version } = await find(board, LEAD);
  for (const [index, locator] of links.entries()) {
    await board.api("maya.chen").post(`versions/${version}/sources`, { id: board.ids.itemId(), name: `Source ${index + 1}`, locator, finding: "", backsUp: "", limits: "" });
  }
}

async function openCard(page: Page, width = 1280): Promise<void> {
  if (width === 375) await page.getByRole("tab", { name: /^Yes/ }).click();
  await card(page).getByRole("button", { name: LEAD }).click();
  await expect(evidence(page)).toBeVisible();
}

const tick = (page: Page) => page.clock.runFor(POLL_MS);

/** Presses Check and waits until the check has ended with no verdict and the robot shows it. */
async function checkAndWait(page: Page): Promise<void> {
  await checkButton(page).click();
  await expect.poll(async () => (await tick(page), await progress(page).textContent()), { timeout: 15_000 }).toContain("so your credit came back.");
  await expect(robot(page)).toHaveAttribute("data-verdict", "unread");
}

test.use({ jobs });

for (const width of [1280, 375]) {
  test(`K-02, K-04: at ${width} px, a check that met only a paywall offers nobody Check again, the panel says why, and an edit brings it back`, async ({ board }) => {
    await ready(board, [PAYWALL]);
    const page = await board.open("jordan_w", { width });
    const other = await board.open("maya.chen", { width });
    await openCard(page, width);
    await openCard(other, width);
    await expect(checkButton(page)).toHaveText("Check · 1 credit");
    await checkAndWait(page);
    await expect(checkButton(page)).toHaveCount(0);
    await poll(other);
    await expect(robot(other)).toHaveAttribute("data-verdict", "unread");
    await expect(checkButton(other)).toHaveCount(0);

    await robot(page).click();
    await expect(panel(page)).toContainText("AI could read only a preview, which isn’t enough to judge.");
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations.map((v) => v.id)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);

    const { version, rev } = await find(board, LEAD);
    await board.api("maya.chen").put(`versions/${version}`, { baseRev: rev, wording: LEAD, context: "Most of them work in shops." });
    await poll(page);
    await expect(checkButton(page)).toHaveText("Check again · 1 credit");
    await poll(other);
    await expect(checkButton(other)).toHaveText("Check again · 1 credit");
  });
}

test("K-02, K-04: a second person whose page hasn't heard of the check is refused in one sentence, and keeps their credits", async ({ board }) => {
  await ready(board, [PAYWALL]);
  const page = await board.open("jordan_w");
  const other = await board.open("maya.chen");
  await openCard(page);
  await openCard(other);
  await expect(checkButton(other)).toHaveText("Check · 1 credit");
  // Her browser's clock stands still, so no poll brings his result.
  await other.clock.pauseAt(await other.evaluate(() => Date.now() + 1_000));
  await checkAndWait(page);
  await checkButton(other).click();
  await expect(evidence(other).getByRole("status")).toHaveText("AI couldn’t judge any source, and nothing has changed since that check.");
  // The browser logs the refusal it was given.
  await expect.poll(() => board.errors.length).toBe(1);
  expect(board.errors.splice(0)[0]).toContain("409");
  expect(await board.inDatabase(async (db) => (await db.selectFrom("ai_job").select("asked_by").execute()).map((job) => job.asked_by))).toEqual([board.demo.people.jordan_w]);
});

for (const width of [1280, 375]) {
  test(`K-02, K-04: at ${width} px, after a check that met a slow site, Check again comes back on an open page an hour later, and works`, async ({ board }) => {
    await ready(board, [SLOW]);
    const page = await board.open("jordan_w", { width });
    await openCard(page, width);
    await checkAndWait(page);
    await expect(checkButton(page)).toHaveCount(0);

    // Both clocks move on together. Nothing on the board changes, and the page isn't loaded again.
    const pass = async (minutes: number) => {
      board.clock.advance(minutes * 60_000);
      await page.clock.fastForward(minutes * 60_000);
    };
    await pass(58);
    await tick(page);
    await expect(checkButton(page)).toHaveCount(0);
    await pass(3);
    await expect(checkButton(page)).toHaveText("Check again · 1 credit");
    await checkButton(page).click();
    await expect.poll(async () => (await tick(page), await board.inDatabase(async (db) => (await db.selectFrom("ai_job").select("id").where("state", "=", "failed").execute()).length))).toBe(2);
    await expect.poll(async () => (await tick(page), await checkButton(page).count())).toBe(0);
    await expect(robot(page)).toHaveAttribute("data-verdict", "unread");
  });
}

for (const width of [1280, 375]) {
  test(`K-02, K-04: at ${width} px, a site that turned AI away is named on the progress card, to a screen reader, and on the robots, and different causes aren't`, async ({ board }) => {
    await ready(board, [REFUSES]);
    const page = await board.open("jordan_w", { width });
    const other = await board.open("maya.chen", { width });
    await openCard(page, width);
    await checkAndWait(page);
    await expect(progress(page)).toContainText("The site turned AI’s reader away, so your credit came back.");
    await expect(page.getByRole("status").filter({ hasText: "The site turned AI’s reader away, so your credit came back." })).toHaveCount(1);
    await expect(robot(page)).toHaveAccessibleName("The site turned AI’s reader away, so the check cost nothing.");
    await poll(other);
    const face = card(other).locator(".sm-card-meta .sm-ai-glyph");
    await expect(face).toHaveAccessibleName("The site turned AI’s reader away, so the check cost nothing.");
    await expect(face).toHaveAttribute("data-tooltip", "The site turned AI’s reader away, so the check cost nothing.");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);

    // A second source with another cause is a new revision, and its check names neither cause.
    const { version } = await find(board, LEAD);
    await board.api("maya.chen").post(`versions/${version}/sources`, { id: board.ids.itemId(), name: "Source 2", locator: PAYWALL, finding: "", backsUp: "", limits: "" });
    await poll(page);
    await checkButton(page).click();
    await expect.poll(async () => (await tick(page), await robot(page).getAttribute("aria-label"))).toBe("AI couldn’t judge any source, so the check cost nothing.");
  });
}
