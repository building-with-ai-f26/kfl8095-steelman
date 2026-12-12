// The row's AI draft on the board (K-03, K-01, K-04, A-05, M4f-4), as the
// prototype draws it (rowToggle and addSlot in
// docs/prototype/source/steelman-refined.html): the plus after a row's
// wordings opens the form, whose toggle switches to an AI draft with one
// optional field and Start, whose face carries the price. While the draft
// runs, the row's slot shows the asker's running card with its steps and
// their note, and the shell's progress card shows the job. When it lands,
// the wording rises in at the end of the row with the AI mark, and a second
// reader sees it after their next poll. The runner reads saved pages and the
// fake model plays recorded answers: nothing opens a real page or calls a
// model.

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { grantCredits } from "../server/src/credits.ts";
import { FAKE_DRAFT_OPENING } from "../server/src/runner/fake-answers.ts";
import type { RecordedAnswer } from "../server/src/runner/fake-answers.ts";
import { POLL_MS, expect, test } from "./support/board.ts";
import type { JobsOption, TestBoard } from "./support/board.ts";
import { find, poll, status } from "./support/screen.ts";

const LEAD = "Sunday is the only free day for many people who work weekdays.";
const NOTE = "the second clause";
const SHOTS = process.env.M4F4_SHOTS;

const drafts = (script?: JobsOption["script"], answers?: readonly RecordedAnswer[]): JobsOption => ({ environment: "staging", ...(script ? { script } : {}), wordingDraft: answers ? { answers } : {} });
const answered = (wording: string): RecordedAnswer => ({ delayMs: 10, costUsd: 0.002, outcome: { kind: "answer", output: { wording } } });
const failure: RecordedAnswer = { delayMs: 10, costUsd: 0, outcome: { kind: "failure", reason: "The fake model failed." } };

const leadRow = (page: Page): Locator => page.locator(".sm-idea").filter({ has: page.locator(".sm-claim", { hasText: LEAD }) }).first();
const track = (page: Page): Locator => leadRow(page).locator(".sm-track");
const unfold = (page: Page): Promise<void> => leadRow(page).getByRole("button", { name: "Compare 2 wordings of this argument" }).click();
const plus = (page: Page): Locator => track(page).getByRole("button", { name: "Suggest a better version" });
const writeForm = (page: Page): Locator => page.getByRole("form", { name: "Suggest a version" });
const aiForm = (page: Page): Locator => page.getByRole("form", { name: "AI draft of a clearer wording" });
const start = (page: Page): Locator => aiForm(page).getByRole("button", { name: "Start · 3 credits" });
const running = (page: Page): Locator => track(page).locator(".sm-research");
const progress = (page: Page): Locator => page.getByRole("region", { name: "AI wording" });
const drafted = (page: Page): Locator => track(page).locator(".sm-card").filter({ has: page.locator(".sm-claim", { hasText: FAKE_DRAFT_OPENING }) });

async function cleanScan(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);
}

async function shot(page: Page, name: string, width: number): Promise<void> {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${width}.png`, fullPage: false });
}

/** AI on for the demo board, and `credits` for jordan_w, a Contributor. */
async function ready(board: TestBoard, credits = 5): Promise<void> {
  await board.api("maya.chen").put("ai", { on: true });
  if (credits > 0) await board.inDatabase((db) => db.transaction().execute((trx) => grantCredits(trx, { account: board.demo.people.jordan_w, amount: credits, causedBy: null, at: board.clock.now() })));
}

/** Unfolds the first row (under Yes, which a phone shows first) and opens its plus. */
async function openPlus(page: Page, width: number): Promise<void> {
  if (width === 375) await page.getByRole("tab", { name: /^Yes/ }).click();
  await unfold(page);
  await plus(page).click();
  await expect(writeForm(page)).toBeVisible();
}

/** Switches the open form to AI and writes the note. */
async function toAi(page: Page, note = NOTE): Promise<void> {
  await writeForm(page).getByRole("button", { name: "AI draft", exact: true }).click();
  await expect(aiForm(page)).toBeVisible();
  if (note) await aiForm(page).getByRole("textbox", { name: "What AI should improve (optional)" }).fill(note);
}

async function tick(page: Page): Promise<void> {
  await page.clock.runFor(POLL_MS);
}

async function balanceOf(board: TestBoard): Promise<number> {
  return ((await board.api("jordan_w").get("../../account/jobs")) as { balance: number }).balance;
}

/** Starts a draft and waits until the progress card says how it ended. */
async function draftAndWait(page: Page, width: number, ending: string): Promise<void> {
  await openPlus(page, width);
  await toAi(page);
  await start(page).click();
  await expect.poll(async () => (await tick(page), await progress(page).textContent()), { timeout: 20_000 }).toContain(ending);
}

test.describe("with the fake model's answer held", () => {
  test.use({ jobs: drafts("hold") });

  for (const width of [1280, 375]) {
    test(`M4f-4, K-03, K-04, A-05: at ${width} px, a Contributor starts a row's AI draft with a note, the row shows its steps, and the wording lands at the end of the row for them and a second reader`, async ({ board }) => {
      await ready(board);
      const page = await board.open("jordan_w", { width });
      const other = await board.open("tess.b", { width });
      await openPlus(page, width);
      // The toggle, with writing pressed.
      await expect(writeForm(page).getByRole("group", { name: "How to add the wording" })).toBeVisible();
      await expect(writeForm(page).getByRole("button", { name: "Write it yourself" })).toHaveAttribute("aria-pressed", "true");
      await expect(writeForm(page).getByRole("button", { name: "AI draft", exact: true })).toHaveAttribute("data-tooltip", "AI draft: AI reads the wordings in this row and writes a clearer one of the same idea. It costs 3 credits.");
      await toAi(page);
      await expect(aiForm(page).getByRole("button", { name: "AI draft", exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect(aiForm(page).getByRole("textbox", { name: "What AI should improve (optional)" })).toHaveAttribute("placeholder", "What should it improve? (optional)");
      await expect(aiForm(page).getByRole("textbox", { name: "What AI should improve (optional)" })).toHaveAttribute("maxlength", "200");
      await expect(start(page)).toHaveText("Start · 3 credits");
      await expect(start(page)).toHaveAccessibleDescription("Start the AI draft. It costs 3 credits.");
      await cleanScan(page);
      await shot(page, "ai-form", width);

      await start(page).click();
      // The runner reads the row, then the fake model holds its answer at the write.
      await expect.poll(async () => (await tick(page), await running(page).locator('[data-state="now"]').textContent())).toBe("Writing a clearer wording");
      await expect(aiForm(page)).toHaveCount(0);
      await expect(running(page)).toContainText("jordan_w’s AI is drafting.");
      await expect(running(page).locator('[data-state="done"]')).toHaveText(["Reading the wordings in this row", "Reading the sources the first wording cites"]);
      await expect(running(page)).toContainText(`You asked it to improve “${NOTE}”.`);
      await expect(running(page).getByRole("button", { name: "Stop the AI draft" })).toBeFocused();
      await expect(progress(page).locator('[data-state="now"]')).toHaveText("Writing a clearer wording");
      expect(await balanceOf(board)).toBe(2);
      // Other readers see the plus as before.
      if (width === 375) await other.getByRole("tab", { name: /^Yes/ }).click();
      await unfold(other);
      await expect(plus(other)).toBeVisible();
      await expect(running(other)).toHaveCount(0);
      await cleanScan(page);
      await shot(page, "running", width);

      // The progress card follows from the account page.
      const account = await page.context().newPage();
      await account.clock.install();
      await account.goto("/account");
      await expect(progress(account).locator('[data-state="now"]')).toHaveText("Writing a clearer wording");
      await account.close();

      // Folded while it runs, the row unfolds when the wording lands.
      await leadRow(page).getByRole("button", { name: "Fold versions back into the stack" }).click();
      await expect(running(page)).toHaveCount(0);
      expect(board.releaseStep()).toBe(0);
      await expect.poll(async () => (await tick(page), await progress(page).textContent()), { timeout: 15_000 }).toContain("AI added a wording at the end of the row.");
      await expect.poll(async () => (await tick(page), await drafted(page).count())).toBe(1);
      await expect(track(page).locator(".sm-card").last()).toContainText(FAKE_DRAFT_OPENING);
      await expect(drafted(page)).toHaveClass(/\bsm-ai\b/);
      await expect(drafted(page).locator(".sm-ai-byline")).toHaveText("jordan_w’s AI");
      await expect(status(page)).toHaveText("jordan_w’s AI added a wording at the end of the row. It starts with no articulation votes.");
      await expect(running(page)).toHaveCount(0);
      await expect(plus(page)).toBeVisible();
      expect(await balanceOf(board)).toBe(2);
      // The row scrolls to the new card, which rises in and fades in as the person's own new wording does.
      await page.clock.runFor(1_000);
      await expect(drafted(page)).toBeInViewport();
      await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
      await shot(page, "landed", width);

      await poll(other);
      await expect(drafted(other)).toHaveCount(1);
      await expect(drafted(other).locator(".sm-ai-byline")).toHaveText("jordan_w’s AI");
    });
  }

  test("M4f-4, K-03, K-04: Stop in the row ends the draft with the credits back, and the focus goes to the plus", async ({ board }) => {
    await ready(board);
    const page = await board.open("jordan_w");
    await openPlus(page, 1280);
    await toAi(page, "");
    await start(page).click();
    await expect.poll(async () => (await tick(page), await running(page).locator('[data-state="now"]').textContent())).toBe("Writing a clearer wording");
    // No note, no sentence about one.
    await expect(running(page)).not.toContainText("You asked it");
    await running(page).getByRole("button", { name: "Stop the AI draft" }).click();
    await expect(progress(page)).toContainText("Your AI stopped, and your 3 credits came back.");
    await expect(running(page)).toHaveCount(0);
    await expect(plus(page)).toBeFocused();
    expect(await balanceOf(board)).toBe(5);
    board.releaseStep();
  });
});

test.describe("with a failing model", () => {
  test.use({ jobs: drafts("steps", [failure]) });

  for (const width of [1280, 375]) {
    test(`M4f-4, K-04: at ${width} px, a draft the model fails says so, and the credits come back`, async ({ board }) => {
      await ready(board);
      const page = await board.open("jordan_w", { width });
      await draftAndWait(page, width, "AI couldn’t write a wording, and your 3 credits came back.");
      await expect(running(page)).toHaveCount(0);
      await expect(drafted(page)).toHaveCount(0);
      expect(await balanceOf(board)).toBe(5);
      await shot(page, "failed", width);
    });
  }
});

test.describe("with a model that repeats the row's lead", () => {
  test.use({ jobs: drafts("steps", [answered(LEAD.toUpperCase())]) });

  test("M4f-4, K-04: a draft equal to a wording in the row isn't posted, says so, and the credits come back", async ({ board }) => {
    await ready(board);
    const page = await board.open("jordan_w");
    await draftAndWait(page, 1280, "AI’s wording matched one already in the row, so it wasn’t posted, and your 3 credits came back.");
    expect(await balanceOf(board)).toBe(5);
    expect(await track(page).locator(".sm-card").count()).toBe(2);
  });
});

test.describe("with the fake model", () => {
  test.use({ jobs: drafts() });

  for (const width of [1280, 375]) {
    test(`M4f-4, K-04: at ${width} px, short credits fade Start with the lock and start nothing`, async ({ board }) => {
      await ready(board, 1);
      const page = await board.open("jordan_w", { width });
      await openPlus(page, width);
      await toAi(page);
      await expect(start(page)).toHaveAttribute("data-locked", "");
      await expect(start(page)).toHaveAttribute("aria-disabled", "true");
      await expect(start(page)).toHaveAttribute("data-tooltip", "This costs 3 credits, and you have 1.");
      await expect(start(page)).toHaveAccessibleDescription("Start the AI draft. It costs 3 credits. This costs 3 credits, and you have 1.");
      // The lock makes it aria-disabled, which Playwright won't press unless told to.
      await start(page).click({ force: true });
      await tick(page);
      await expect(aiForm(page)).toBeVisible();
      await expect(progress(page)).toHaveCount(0);
      expect(((await board.api("jordan_w").get("../../account/jobs")) as { running: unknown[]; balance: number })).toMatchObject({ running: [], balance: 1 });
      await cleanScan(page);
      await shot(page, "locked", width);
    });
  }

  test("M4f-4, K-03: a Voter sees no plus after a row's wordings, as today", async ({ board }) => {
    await ready(board);
    await board.setRole("jordan_w", "voter");
    const page = await board.open("jordan_w");
    await unfold(page);
    await expect(track(page).locator(".sm-card")).toHaveCount(2);
    await expect(plus(page)).toHaveCount(0);
  });

  test("M4f-4, K-03: with AI off for the steelman, the row's form has no toggle", async ({ board }) => {
    await board.inDatabase((db) => db.transaction().execute((trx) => grantCredits(trx, { account: board.demo.people.jordan_w, amount: 5, causedBy: null, at: board.clock.now() })));
    const page = await board.open("jordan_w");
    await openPlus(page, 1280);
    await expect(writeForm(page).getByRole("group", { name: "How to add the wording" })).toHaveCount(0);
    await expect(writeForm(page).getByRole("button", { name: "AI draft", exact: true })).toHaveCount(0);
  });

  test("M4f-4, K-03: with the space's AI drafts off, the row's form has no toggle", async ({ board }) => {
    await ready(board);
    const space = board.ids.itemId();
    await board.api("maya.chen").post("../../spaces", { id: space, name: "Library friends" });
    await board.api("maya.chen").post(`../../spaces/${space}/invites`, { username: "jordan_w", role: "member" });
    await board.api("maya.chen").put("space", { space });
    await board.inDatabase((db) => db.updateTable("space").set({ ai_on: true, ai_checks: true, ai_drafts: false }).where("id", "=", space).execute());
    const page = await board.open("jordan_w");
    expect((await board.api("jordan_w").snapshot()).ai).toMatchObject({ on: true, drafts: false });
    await openPlus(page, 1280);
    await expect(writeForm(page).getByRole("button", { name: "AI draft", exact: true })).toHaveCount(0);
  });

  test("M4f-4, K-03: the draft's wording is the asker's, and the row keeps it at the end", async ({ board }) => {
    await ready(board);
    const page = await board.open("jordan_w");
    await openPlus(page, 1280);
    await toAi(page);
    await start(page).click();
    await expect.poll(async () => (await tick(page), await drafted(page).count()), { timeout: 20_000 }).toBe(1);
    const lead = await find(board, LEAD);
    const snapshot = await board.api("maya.chen").snapshot();
    const row = (snapshot.versions as { argumentId: string; wording: string | null; authorName: string }[]).filter((version) => version.argumentId === lead.argument);
    expect(row.find((version) => version.wording?.startsWith(FAKE_DRAFT_OPENING))?.authorName).toBe("jordan_w");
  });
});
