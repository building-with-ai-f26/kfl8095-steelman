// The test job, the progress card, and Stop (K-04, K-02, M4c-5;
// plans/ai-buildout.md §5, "Before", "Not enough credits has one sign",
// "During", and "Afterwards"). Outside production, a steelman's Owner starts a
// test job from the Settings drawer's AI group; its button's face carries the
// price. A progress card at the shell shows the job's steps, the current one
// marked, and Stop, on every page and after a reload, since it's rebuilt from
// the person's own job list. When the job ends the card says what happened
// in one sentence and can be closed. The fake model runs in the test's own
// service, its steps held until the test lets each one go.

import AxeBuilder from "@axe-core/playwright";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { grantCredits } from "../server/src/credits.ts";
import { POLL_MS, TEST_POSTHOG, expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";

const settingsButton = (page: Page) => page.locator(".sm-head").getByRole("button", { name: "Settings" });
const drawer = (page: Page) => page.getByRole("dialog", { name: "Settings" });
const testRow = (page: Page) => drawer(page).locator(".sm-test-job");
const startButton = (page: Page) => testRow(page).getByRole("button", { name: "Start · 1 credit for the test job" });
const card = (page: Page) => page.getByRole("region", { name: "Test job" });
const step = (page: Page, state: "done" | "now" | "next") => card(page).locator(`.sm-research-steps [data-state="${state}"]`);
const usage = (page: Page): Locator => page.getByRole("list", { name: "Credit usage" });
/** Since M4d-10 the usage list is in the account page's folded History. */
// Since Dec 16 History shows 5 lines and expands only with more.
async function openHistory(page: Page): Promise<void> {
  await expect(page.getByRole("region", { name: "AI", exact: true }).getByText("History", { exact: true })).toBeVisible();
  const button = page.getByRole("region", { name: "AI", exact: true }).getByRole("button", { name: "History" });
  if ((await button.count()) > 0) await button.click();
}

async function expectCleanScan(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);
}

/** AI on for the demo board, and `credits` for its Owner, maya.chen. */
async function ready(board: TestBoard, credits: number): Promise<void> {
  await board.api("maya.chen").put("ai", { on: true });
  if (credits > 0) await board.inDatabase((db) => db.transaction().execute((trx) => grantCredits(trx, { account: board.demo.people["maya.chen"], amount: credits, causedBy: null, at: board.clock.now() })));
}

async function openSettings(page: Page): Promise<void> {
  await settingsButton(page).click();
  await expect(drawer(page)).toBeVisible();
}

/** Moves the browser's clock on to the card's next request for the job list, and lets the answer arrive. */
async function nextPoll(page: Page): Promise<void> {
  const answered = page.waitForResponse((response) => response.url().endsWith("/api/account/jobs"));
  await page.clock.runFor(POLL_MS);
  await answered;
}

/** Presses Tab until the control has the focus, never counting presses (as board-settings.spec.ts does). */
async function tabTo(page: Page, target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  for (let presses = 0; presses < 200; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab never reached the control");
}

test.describe("on staging, with the fake model's steps held", () => {
  test.use({ jobs: { environment: "staging", script: "hold" } });

  for (const width of [1280, 375]) {
    test(`M4c-5, K-04: at ${width} px, the Owner starts a test job, the card follows its steps across pages and a reload, and Stop gives the credit back`, async ({ board }) => {
      await ready(board, 3);
      const page = await board.open("maya.chen", { width });
      await openSettings(page);
      await expect(testRow(page)).toContainText("Test job");
      await expect(startButton(page)).toHaveText("Start · 1 credit");
      await expect(startButton(page)).not.toHaveAttribute("data-locked");

      await startButton(page).click();
      await expect(card(page)).toBeVisible();
      // The runner claims the job and names its first step, then the fake model holds it.
      await expect(step(page, "now")).toHaveText("First step");
      await expect(step(page, "next")).toHaveText(["Second step", "Third step"]);
      await expect(page.getByRole("status").filter({ hasText: "The test job is on the first step." })).toHaveCount(1);

      board.releaseStep();
      await expect.poll(async () => (await nextPoll(page), await step(page, "now").textContent())).toBe("Second step");
      await expect(step(page, "done")).toHaveText("First step");
      await expectCleanScan(page);

      // The account page is a plain link, which loads the page: the card is rebuilt from the job list.
      await page.getByRole("link", { name: "Your account" }).click();
      await expect(page).toHaveURL(/\/account$/);
      await expect(step(page, "now")).toHaveText("Second step");
      await openHistory(page);
      // Since Dec 16 History lists no AI use.
      await expect(usage(page).getByRole("listitem")).toHaveCount(1);
      await expect(usage(page)).not.toContainText("You spent 1 credit.");
      await page.reload();
      await expect(step(page, "now")).toHaveText("Second step");
      await openHistory(page);

      // Stop, from the keyboard.
      const stop = card(page).getByRole("button", { name: "Stop the test job" });
      await tabTo(page, stop);
      await page.keyboard.press("Enter");
      await expect(card(page)).toContainText("You stopped the test job, and your credit came back.");
      await expect(card(page).locator(".sm-research-steps")).toHaveCount(0);
      // The balance, read again on this page, has the credit back, and History lists neither the spend nor its refund.
      await expect(page.getByRole("region", { name: "AI", exact: true }).locator(".sm-credits > .sm-rrow .sm-rrow-value")).toHaveText("3");
      const items = usage(page).getByRole("listitem");
      await expect(items).toHaveCount(1);
      await expect(usage(page)).not.toContainText("Steelman gave 1 credit back.");
      await expectCleanScan(page);

      // Closed, it stays closed after a reload.
      await card(page).getByRole("button", { name: "Close the note about the test job" }).click();
      await expect(card(page)).toHaveCount(0);
      await page.reload();
      await openHistory(page);
      await expect(usage(page)).toBeVisible();
      await expect(card(page)).toHaveCount(0);
    });
  }

  for (const width of [1280, 375]) {
    test(`M4c-5, K-02: at ${width} px, Start closes the drawer so the card shows, and the card sits under the drawer when it opens again`, async ({ board }) => {
      // One credit, so the drawer opens again with no credits left and the card open, and the scan covers both.
      await ready(board, 1);
      const page = await board.open("maya.chen", { width });
      await openSettings(page);
      await startButton(page).click();
      await expect(drawer(page)).toHaveCount(0);
      await expect(card(page)).toBeVisible();
      await expect(step(page, "now")).toHaveText("First step");
      // On a phone the card sits at the bottom of the screen, clear of the question.
      const question = (await page.locator(".sm-head").boundingBox())!;
      const box = (await card(page).boundingBox())!;
      expect(box.y >= question.y + question.height || box.y + box.height <= question.y, "the card covers the question").toBe(true);

      await openSettings(page);
      const controls = drawer(page).locator("button, input, select, textarea, a[href]");
      for (const control of [drawer(page).getByRole("button", { name: "Close settings" }), controls.last()]) {
        await control.scrollIntoViewIfNeeded();
        const at = (await control.boundingBox())!;
        const onTop = await drawer(page).evaluate((element, [x, y]) => element.contains(document.elementFromPoint(x!, y!)), [at.x + at.width / 2, at.y + at.height / 2]);
        expect(onTop, "the drawer's control is on top").toBe(true);
      }
      await expect(startButton(page)).toHaveAttribute("data-locked", "");
      await expectCleanScan(page);
    });
  }

  test("M4c-5, K-02: a Stop the service doesn't take says so on the card", async ({ board }) => {
    await ready(board, 3);
    await board.api("maya.chen").post("test-jobs", {});
    const page = await board.open("maya.chen");
    await page.route("**/api/account/jobs/*/stop", (route) => route.fulfill({ status: 500, body: "" }));
    await expect(step(page, "now")).toHaveText("First step");
    await card(page).getByRole("button", { name: "Stop the test job" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Steelman couldn’t stop the test job. Try again." })).toHaveCount(1);
    await expect(card(page)).toContainText("Steelman couldn’t stop the test job. Try again.");
    // The browser logs the 500 itself; this test expects it.
    board.errors.length = 0;
  });

  test("M4c-5, K-04: with no credits the button fades, shows the lock, takes the keyboard's focus, and starts nothing", async ({ board }) => {
    await ready(board, 0);
    const page = await board.open("maya.chen");
    await openSettings(page);
    const button = startButton(page);
    await expect(button).toHaveText("Start · 1 credit");
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).toHaveAttribute("data-locked", "");
    await expect(button).toHaveAttribute("data-tooltip", "You’re out of AI credits.");
    await expect(button).toHaveAccessibleDescription("You’re out of AI credits.");

    await tabTo(page, button);
    // The lock shows over it while it has the keyboard's focus.
    await expect.poll(() => button.evaluate((element) => getComputedStyle(element, "::after").opacity)).toBe("1");
    const asked = page.waitForResponse((response) => response.url().endsWith("/api/account/jobs"));
    await page.keyboard.press("Enter");
    await page.reload();
    await asked;
    expect(await board.inDatabase((db) => db.selectFrom("ai_job").select("id").execute())).toEqual([]);
    await expect(card(page)).toHaveCount(0);
    await expectCleanScan(page);
  });
});

test.describe("on staging, with a fake model that fails the second step", () => {
  test.use({ jobs: { environment: "staging", script: "fail", stepMs: 200 } });

  test("M4c-5, K-02: a job the fake model fails says so, and its credit came back", async ({ board }) => {
    await ready(board, 2);
    const page = await board.open("maya.chen");
    await openSettings(page);
    await startButton(page).click();
    await expect(card(page)).toBeVisible();
    await expect.poll(async () => (await nextPoll(page), await card(page).textContent())).toContain("The test job failed, and your credit came back.");
  });
});

test.describe("on staging, with analytics asking", () => {
  test.use({ jobs: { environment: "staging", script: "hold" }, analytics: true });

  for (const width of [1280, 375]) {
    test(`M4c-5, K-02: at ${width} px, the card doesn't cover the analytics notice, and nothing scrolls sideways`, async ({ board }) => {
      await ready(board, 2);
      await board.api("maya.chen").post("test-jobs", {});
      const page = await board.open("maya.chen", { width, prepare: (context: BrowserContext) => context.route(`${TEST_POSTHOG.host}/**`, (route) => route.fulfill({ contentType: "text/javascript", body: "" })) });
      const notice = page.getByRole("region", { name: "Analytics" });
      await expect(notice).toBeVisible();
      await expect(card(page)).toBeVisible();
      const a = (await notice.boundingBox())!;
      const b = (await card(page).boundingBox())!;
      const overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
      expect(overlap, "the card and the notice overlap").toBe(false);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);
    });
  }
});

test.describe("in production", () => {
  test.use({ jobs: { environment: "production" } });

  test("M4c-5, K-04: there is no Test job row and no card", async ({ board }) => {
    await ready(board, 3);
    const page = await board.open("maya.chen");
    await openSettings(page);
    await expect(drawer(page).getByRole("region", { name: "AI", exact: true })).toBeVisible();
    await expect(testRow(page)).toHaveCount(0);
    await expect(page.locator(".sm-job")).toHaveCount(0);
  });
});
