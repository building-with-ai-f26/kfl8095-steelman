// On a phone, finished AI notes collapse into one card (K-02, M-15). Found on
// staging on December 16: after two drafts finished, their two notes covered
// the lower half of a 375 px board, "Add an argument" included, until each was
// closed. Under 760 px, two or more ended jobs now show as one card, as Android
// groups notifications and Google Drive groups its uploads: a count, a chevron
// that opens the list, and an X that closes them all. A job still running keeps
// its own card. At 1280 px, nothing changes. The drafts here are the ones
// without sources (M4g-7), run by the fake model, its answers held until the
// test lets each go.

import AxeBuilder from "@axe-core/playwright";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { grantCredits } from "../server/src/credits.ts";
import { TEST_POSTHOG, expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";
import { find } from "./support/screen.ts";

const SHOTS = process.env.NOTES_SHOTS;
const LEAD = "Sunday is the only free day for many people who work weekdays.";
const STUDENTS = "Students need a quiet place to study before Monday exams.";
const WORDING_DONE = "AI added a wording at the end of the row.";
const ARGUMENT_DONE = "AI added an argument at the bottom of the side.";

const group = (page: Page): Locator => page.getByRole("region", { name: "2 AI notes" });
const chevron = (page: Page): Locator => group(page).getByRole("button", { name: /^(Show|Hide) the 2 notes$/ });
const closeAll = (page: Page): Locator => group(page).getByRole("button", { name: "Close both notes" });
const list = (page: Page): Locator => group(page).getByRole("list");
const plus = (page: Page): Locator => page.getByRole("button", { name: "Add an argument for Yes" });

async function cleanScan(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);
}

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
}

/** AI on for the demo board, and credits for jordan_w, a Contributor. */
async function ready(board: TestBoard): Promise<void> {
  await board.api("maya.chen").put("ai", { on: true });
  await board.inDatabase((db) => db.transaction().execute((trx) => grantCredits(trx, { account: board.demo.people.jordan_w, amount: 12, causedBy: null, at: board.clock.now() })));
}

type Jobs = { running: { kind: string }[]; ended: { kind: string; state: string }[] };
const jobsOf = (board: TestBoard) => board.api("jordan_w").get("../../account/jobs") as Promise<Jobs>;

/** jordan_w starts a wording draft on the lead's row and an argument draft on Yes, without sources, and both finish. */
async function finishTwo(board: TestBoard): Promise<void> {
  const lead = await find(board, LEAD);
  await board.api("jordan_w").post(`arguments/${lead.argument}/drafts`, { research: false });
  await board.api("jordan_w").post(`options/${board.demo.options.yes}/drafts`, { research: false });
  await expect.poll(async () => (board.releaseStep(), (await jobsOf(board)).ended.filter((job) => job.state === "done").length), { timeout: 20_000 }).toBe(2);
}

/** Every visible control in the card is at least 44 px each way. */
async function bigEnough(card: Locator): Promise<void> {
  for (const button of await card.getByRole("button").all()) {
    const box = (await button.boundingBox())!;
    expect(box.width, `${await button.getAttribute("aria-label")} is 44 px wide`).toBeGreaterThanOrEqual(44);
    expect(box.height, `${await button.getAttribute("aria-label")} is 44 px tall`).toBeGreaterThanOrEqual(44);
  }
}

test.use({ jobs: { environment: "staging", script: "hold", wordingDraft: {}, argumentDraft: {} } });

test("K-02, M-15: at 375 px, two finished drafts show as one closed card that leaves Add an argument free, and its chevron opens and closes the list", async ({ board }) => {
  await ready(board);
  await finishTwo(board);
  const page = await board.open("jordan_w", { width: 375 });
  await expect(group(page)).toBeVisible();
  await expect(page.locator(".sm-job")).toHaveCount(1);
  await expect(page.getByRole("region", { name: "AI wording" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "AI argument" })).toHaveCount(0);
  await expect(chevron(page)).toHaveAttribute("aria-expanded", "false");
  await expect(chevron(page)).toHaveAccessibleName("Show the 2 notes");
  await expect(list(page)).toBeHidden();
  // The screen reader's status line says both sentences once, though the list is closed.
  await expect(page.getByRole("status").filter({ hasText: WORDING_DONE }).filter({ hasText: ARGUMENT_DONE })).toHaveCount(1);
  const collapsed = (await group(page).boundingBox())!;
  console.log(`collapsed card at 375 px: ${collapsed.height} px tall`);
  expect(collapsed.height).toBeLessThanOrEqual(64);
  await bigEnough(group(page));
  await cleanScan(page);
  await shot(page, "two-collapsed-375");

  // The chevron opens the list, which names each job and says its sentence, each with its own X.
  await chevron(page).click();
  await expect(chevron(page)).toHaveAttribute("aria-expanded", "true");
  await expect(chevron(page)).toHaveAccessibleName("Hide the 2 notes");
  await expect(chevron(page)).toBeFocused();
  await expect(list(page)).toBeVisible();
  await expect(list(page).getByRole("listitem")).toHaveCount(2);
  await expect(list(page)).toContainText(`AI wording${WORDING_DONE}`);
  await expect(list(page)).toContainText(`AI argument${ARGUMENT_DONE}`);
  const open = (await group(page).boundingBox())!;
  expect(open.height, "the open card stays under half the screen").toBeLessThanOrEqual(0.5 * 900);
  await bigEnough(group(page));
  await expect(page.getByRole("status").filter({ hasText: WORDING_DONE }).filter({ hasText: ARGUMENT_DONE })).toHaveCount(1);
  await cleanScan(page);
  await shot(page, "two-open-375");
  // Pressed again, from the keyboard, it closes the list.
  await page.keyboard.press("Enter");
  await expect(chevron(page)).toHaveAttribute("aria-expanded", "false");
  await expect(list(page)).toBeHidden();

  // With the card closed, Add an argument at the foot of Yes can be pressed without closing anything.
  await page.getByRole("tab", { name: /^Yes/ }).click();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const at = (await plus(page).boundingBox())!;
  const reached = await plus(page).evaluate((button, [x, y]) => button.contains(document.elementFromPoint(x!, y!)), [at.x + at.width / 2, at.y + at.height / 2]);
  expect(reached, "Add an argument is on top at its middle").toBe(true);
  await plus(page).click();
  await expect(page.getByRole("form", { name: "New argument for Yes" })).toBeVisible();
});

test("K-02, M-15: at 375 px, one X closes one note, leaving the other on its own, two lines tall with its X beside its name", async ({ board }) => {
  await ready(board);
  await finishTwo(board);
  const page = await board.open("jordan_w", { width: 375 });
  await chevron(page).click();
  await list(page).getByRole("button", { name: "Close the note about the AI wording" }).click();
  await expect(group(page)).toHaveCount(0);
  const note = page.getByRole("region", { name: "AI argument" });
  await expect(note).toContainText(ARGUMENT_DONE);
  const close = note.getByRole("button", { name: "Close the note about the AI argument" });
  // The cursor goes to the note that's left, not to the page.
  await expect(close).toBeFocused();
  const box = (await note.boundingBox())!;
  console.log(`single note at 375 px: ${box.height} px tall`);
  expect(box.height).toBeLessThanOrEqual(90);
  // Its X sits beside its name, on the first line.
  const [title, x] = [(await note.locator(".sm-research-title").boundingBox())!, (await close.boundingBox())!];
  expect(Math.abs(x.y + x.height / 2 - (title.y + title.height / 2))).toBeLessThanOrEqual(6);
  await bigEnough(note);
  await cleanScan(page);
  await shot(page, "one-375");
  await page.reload();
  await expect(note).toBeVisible();
  await expect(page.getByRole("region", { name: "AI wording" })).toHaveCount(0);
});

test("K-02, M-15: at 375 px, Close all closes both notes, they stay closed after a reload, and the cursor goes to the question", async ({ board }) => {
  await ready(board);
  await finishTwo(board);
  const page = await board.open("jordan_w", { width: 375 });
  await expect(closeAll(page)).toHaveAttribute("data-tooltip", "Close");
  await closeAll(page).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".sm-job")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  // The job list is read when the page loads, so the card would show once it has arrived.
  const asked = page.waitForResponse((response) => response.url().endsWith("/api/account/jobs"));
  await page.reload();
  await asked;
  await expect(page.locator(".sm-head")).toBeVisible();
  await expect(page.locator(".sm-job")).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: WORDING_DONE })).toHaveCount(0);
});

test("K-02, M-15: at 375 px, a running draft keeps its own card above the collapsed card", async ({ board }) => {
  await ready(board);
  await finishTwo(board);
  const students = await find(board, STUDENTS);
  await board.api("jordan_w").post(`arguments/${students.argument}/drafts`, { research: false });
  await expect.poll(async () => (await jobsOf(board)).running.length).toBe(1);
  const page = await board.open("jordan_w", { width: 375 });
  await expect(group(page)).toBeVisible();
  const runningCard = page.locator('.sm-job[aria-busy="true"]');
  await expect(runningCard).toHaveCount(1);
  await expect(runningCard.getByRole("button", { name: "Stop the AI wording" })).toBeVisible();
  const [above, below] = [(await runningCard.boundingBox())!, (await group(page).boundingBox())!];
  expect(above.y + above.height).toBeLessThanOrEqual(below.y);
  await cleanScan(page);
  await shot(page, "running-and-two-375");
  while (board.releaseStep() > 0);
});

test("K-02, M-15: at 1280 px, two finished drafts still show as two cards, each with its own X", async ({ board }) => {
  await ready(board);
  await finishTwo(board);
  const page = await board.open("jordan_w", { width: 1280 });
  await expect(page.locator(".sm-job")).toHaveCount(2);
  await expect(page.getByRole("region", { name: "AI wording" })).toContainText(WORDING_DONE);
  await expect(page.getByRole("region", { name: "AI argument" })).toContainText(ARGUMENT_DONE);
  await expect(page.locator(".sm-jobs button[aria-expanded]")).toHaveCount(0);
  await expect(page.locator(".sm-job .sm-card-meta")).toHaveCount(2);
  await cleanScan(page);
  await shot(page, "two-1280");
});

test.describe("with the analytics notice showing", () => {
  test.use({ analytics: true });

  test("K-02, M-15: at 375 px, the page's foot keeps both the cards' height and the notice's height free", async ({ board }) => {
    await ready(board);
    await finishTwo(board);
    // PostHog's script is stood in for, so nothing reaches PostHog and the notice opens.
    const page = await board.open("jordan_w", { width: 375, prepare: (context: BrowserContext) => context.route(`${TEST_POSTHOG.host}/**`, (route) => route.fulfill({ contentType: "text/javascript", body: "" })) });
    await expect(group(page)).toBeVisible();
    await expect(page.getByRole("region", { name: "Analytics" })).toBeVisible();
    const space = await page.evaluate(() => {
      const root = document.querySelector<HTMLElement>("#steelman-study")!;
      const read = (name: string) => parseFloat(getComputedStyle(root).getPropertyValue(name)) || 0;
      return { jobs: read("--sm-jobs-space"), notice: read("--sm-notice-space"), padding: parseFloat(getComputedStyle(root).paddingBottom) };
    });
    expect(space.notice).toBeGreaterThan(0);
    expect(space.padding).toBeCloseTo(space.jobs + space.notice, 0);
  });
});
