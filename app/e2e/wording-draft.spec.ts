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
import { readPage } from "../server/test/runner/check-world.ts";
import { POLL_MS, expect, test } from "./support/board.ts";
import type { JobsOption, TestBoard } from "./support/board.ts";
import { find, poll, status } from "./support/screen.ts";

const LEAD = "Sunday is the only free day for many people who work weekdays.";
const NOTE = "the second clause";
const SHOTS = process.env.M4F4_SHOTS;

/** The source the rows' first wordings cite, which a draft carries over: without one it posts nothing (Dec 17). */
const SURVEY = "https://example.org/survey";

const drafts = (script?: JobsOption["script"], answers?: readonly RecordedAnswer[]): JobsOption => ({ environment: "staging", ...(script ? { script } : {}), wordingDraft: { pages: { [SURVEY]: readPage(SURVEY) }, ...(answers ? { answers } : {}) } });
const answered = (wording: string): RecordedAnswer => ({ delayMs: 10, costUsd: 0.002, outcome: { kind: "answer", output: { wording } } });
const failure: RecordedAnswer = { delayMs: 10, costUsd: 0, outcome: { kind: "failure", reason: "The fake model failed." } };

const leadRow = (page: Page): Locator => page.locator(".sm-idea").filter({ has: page.locator(".sm-claim", { hasText: LEAD }) }).first();
const track = (page: Page): Locator => leadRow(page).locator(".sm-track");
const unfold = (page: Page): Promise<void> => leadRow(page).getByRole("button", { name: "Compare 2 wordings of this argument" }).click();
const plus = (page: Page): Locator => track(page).getByRole("button", { name: "Suggest a better version" });
const writeForm = (page: Page): Locator => page.getByRole("form", { name: "Suggest a version" });
const aiForm = (page: Page): Locator => page.getByRole("form", { name: "AI draft of a clearer wording" });
// The middle dot on its face is hidden from a screen reader (M4f-4, K-03: the second reader's fix), so its name is this.
const start = (page: Page): Locator => aiForm(page).getByRole("button", { name: "Start the AI draft for 6 credits.", exact: true });
const note = (page: Page): Locator => aiForm(page).getByRole("textbox", { name: "What to improve (optional)" });
const running = (page: Page): Locator => track(page).locator(".sm-research");
const progress = (page: Page): Locator => page.getByRole("region", { name: "AI wording" });
const drafted = (page: Page): Locator => track(page).locator(".sm-card").filter({ has: page.locator(".sm-claim", { hasText: FAKE_DRAFT_OPENING }) });

async function cleanScan(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);
}

async function shot(page: Page, name: string, width: number, pointerAway = false): Promise<void> {
  if (!SHOTS) return;
  // In the form's shots the pointer leaves the toggle, so its hint doesn't cover the row.
  if (pointerAway) await page.mouse.move(width - 2, 898);
  await page.screenshot({ path: `${SHOTS}/${name}-${width}.png`, fullPage: false });
}

/** Each sentence the page's live regions hold, from the outermost regions only, so a region inside another counts once. */
async function liveText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const live = '[role="status"], [role="alert"], [aria-live]:not([aria-live="off"])';
    return [...document.querySelectorAll(live)]
      .filter((region) => !region.parentElement?.closest(live))
      .map((region) => region.textContent ?? "")
      .join(" ");
  });
}

const times = (text: string, sentence: string) => text.split(sentence).length - 1;

const STUDENTS = "Students need a quiet place to study before Monday exams.";
const studentsRow = (page: Page): Locator => page.locator(".sm-idea").filter({ has: page.locator(".sm-claim", { hasText: STUDENTS }) }).first();

/** AI on for the demo board, a source on two rows' first wordings, and `credits` for jordan_w, a Contributor. */
async function ready(board: TestBoard, credits = 12): Promise<void> {
  await board.api("maya.chen").put("ai", { on: true });
  for (const wording of [LEAD, STUDENTS]) {
    const { version } = await find(board, wording);
    await board.api("maya.chen").post(`versions/${version}/sources`, { id: board.ids.itemId(), name: "The survey", locator: SURVEY, finding: "", backsUp: "", limits: "" });
  }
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
  await aiForm(page).getByRole("switch", { name: "Search", exact: true }).click();
  if (note) await aiForm(page).getByRole("textbox", { name: "What to improve (optional)" }).fill(note);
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
      await expect(writeForm(page).getByRole("button", { name: "AI draft", exact: true })).toHaveAttribute("data-tooltip", "AI reads this row and writes a clearer wording of the same idea.");
      await toAi(page);
      await expect(aiForm(page).getByRole("button", { name: "AI draft", exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect(note(page)).toHaveAttribute("placeholder", "What to improve (optional)");
      await expect(note(page)).toHaveAttribute("maxlength", "200");
      await expect(aiForm(page).locator(".sm-ai-price")).toHaveText("6 credits");
      await expect(start(page)).toHaveAccessibleDescription("");
      // The scan's label-in-name rule, which isn't on by default, still passes.
      expect((await new AxeBuilder({ page }).withRules(["label-content-name-mismatch"]).analyze()).violations).toEqual([]);
      await cleanScan(page);
      await shot(page, "ai-form", width, true);

      await start(page).click();
      // The runner reads the row, then the fake model holds its answer at the write.
      await expect.poll(async () => (await tick(page), await running(page).locator('[data-state="now"]').textContent())).toBe("Writing a clearer wording");
      await expect(aiForm(page)).toHaveCount(0);
      await expect(running(page).locator(".sm-research-title")).toHaveText("jordan_w’s AI");
      await expect(running(page)).toHaveAccessibleName("jordan_w’s AI is drafting a clearer wording.");
      await expect(running(page).locator('[data-state="done"]')).toHaveText(["Reading the wordings in this row", "Searching the web for sources on this idea", "Reading the sources and what it found"]);
      await expect(running(page).locator(".sm-research-focus")).toHaveText(`“${NOTE}”`);
      await expect(running(page).getByRole("img", { name: "Your note" })).toHaveAttribute("data-tooltip", "Your note");
      await expect(running(page).getByRole("button", { name: "Stop the AI draft" })).toBeFocused();
      // The row's card shows the steps, so the progress card shows the job short, with its own Stop (M4f-4, K-03: the
      // second reader's fix).
      await expect(progress(page).locator(".sm-research-steps")).toHaveCount(0);
      await expect(progress(page)).toContainText("The AI wording is writing a clearer wording.");
      await expect(progress(page).getByRole("button", { name: "Stop the AI wording" })).toBeVisible();
      expect(await balanceOf(board)).toBe(6);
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
      // One event, one announcement: the progress card says the wording was added, and the board adds only what's new.
      await expect(status(page)).toHaveText("The new wording starts with no articulation votes.");
      const said = await liveText(page);
      expect(times(said, "AI added a wording at the end of the row.")).toBe(1);
      expect(times(said, "The new wording starts with no articulation votes.")).toBe(1);
      await expect(running(page)).toHaveCount(0);
      await expect(plus(page)).toBeVisible();
      expect(await balanceOf(board)).toBe(6);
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
    // No note, no line for one.
    await expect(running(page).getByRole("img", { name: "Your note" })).toHaveCount(0);
    await running(page).getByRole("button", { name: "Stop the AI draft" }).click();
    await expect(progress(page)).toContainText("You stopped the AI draft, and your 6 credits came back.");
    await expect(running(page)).toHaveCount(0);
    await expect(plus(page)).toBeFocused();
    expect(await balanceOf(board)).toBe(12);
    board.releaseStep();
  });

  test("M4f-4, K-03: a draft that lands while the reader has another row unfolded with its form open leaves that row, its form, the focus, and the page where they were", async ({ board }) => {
    await ready(board);
    const page = await board.open("jordan_w");
    await openPlus(page, 1280);
    await toAi(page, "");
    await start(page).click();
    await expect.poll(async () => (await tick(page), await running(page).locator('[data-state="now"]').textContent())).toBe("Writing a clearer wording");
    // The reader opens another row's form and starts writing there.
    await studentsRow(page).getByRole("button", { name: "Write another wording of this argument" }).click();
    await studentsRow(page).getByRole("button", { name: "Suggest a better version" }).click();
    const other = studentsRow(page).getByRole("textbox", { name: "Your version", exact: true });
    await other.fill("A quieter place helps.");
    await expect(other).toBeFocused();
    const top = await page.evaluate(() => window.scrollY);
    expect(board.releaseStep()).toBe(0);
    await expect.poll(async () => (await tick(page), await progress(page).textContent()), { timeout: 15_000 }).toContain("AI added a wording at the end of the row.");
    await expect.poll(async () => (await tick(page), await status(page).textContent())).toBe("The new wording starts with no articulation votes.");
    await page.clock.runFor(1_000);
    await expect(other).toBeFocused();
    await expect(other).toHaveValue("A quieter place helps.");
    await expect(track(page)).toHaveCount(0);
    expect(await page.evaluate(() => window.scrollY)).toBe(top);
  });

  test("M4f-4, K-03: at 375 px, a draft that ends while the focus is on the page moves neither the focus nor the page", async ({ board }) => {
    await ready(board);
    const page = await board.open("jordan_w", { width: 375 });
    await openPlus(page, 375);
    await toAi(page, "");
    await start(page).click();
    await expect.poll(async () => (await tick(page), await running(page).locator('[data-state="now"]').textContent())).toBe("Writing a clearer wording");
    // The reader leaves the card and reads further down the page, in a short window, so the row is out of sight.
    await page.setViewportSize({ width: 375, height: 420 });
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(track(page)).not.toBeInViewport();
    // Every way a script moves the page or the focus is counted from here on.
    await page.evaluate(() => {
      const moves: string[] = [];
      (window as unknown as { moves: string[] }).moves = moves;
      const scrollIntoView = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function (...args: Parameters<Element["scrollIntoView"]>) {
        moves.push("scrollIntoView");
        return scrollIntoView.apply(this, args);
      };
      const focus = HTMLElement.prototype.focus;
      HTMLElement.prototype.focus = function (options?: FocusOptions) {
        moves.push(options?.preventScroll ? "focus without scrolling" : "focus");
        return focus.call(this, options);
      };
      for (const name of ["scrollTo", "scrollBy", "scroll"] as const) {
        const original = window[name];
        window[name] = ((...args: unknown[]) => (moves.push(`window.${name}`), (original as (...a: unknown[]) => void).apply(window, args))) as never;
      }
    });
    expect(board.releaseStep()).toBe(0);
    await expect.poll(async () => (await tick(page), await progress(page).textContent()), { timeout: 15_000 }).toContain("AI added a wording at the end of the row.");
    await expect.poll(async () => (await tick(page), await drafted(page).count())).toBe(1);
    await page.clock.runFor(1_000);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    // Nothing moved the page or took the focus. (The browser's own scroll anchoring may still shift the page as the row
    // above changes height, as it does for any new wording.)
    expect(await page.evaluate(() => (window as unknown as { moves: string[] }).moves)).toEqual([]);
  });

  test("M4f-4, K-03: a Stop the service didn't take is said only on that draft's card, not on the next draft in the row", async ({ board }) => {
    await ready(board, 20);
    const page = await board.open("jordan_w");
    await openPlus(page, 1280);
    await toAi(page, "");
    await start(page).click();
    await expect.poll(async () => (await tick(page), await running(page).locator('[data-state="now"]').textContent())).toBe("Writing a clearer wording");
    await page.route("**/api/account/jobs/*/stop", (route) => route.fulfill({ status: 500, body: "" }));
    await running(page).getByRole("button", { name: "Stop the AI draft" }).click();
    await expect(running(page)).toContainText("Steelman couldn’t stop the AI wording. Try again.");
    await page.unroute("**/api/account/jobs/*/stop");
    expect(board.releaseStep()).toBe(0);
    await expect.poll(async () => (await tick(page), await drafted(page).count()), { timeout: 15_000 }).toBe(1);
    await plus(page).click();
    await toAi(page, "");
    await start(page).click();
    await expect.poll(async () => (await tick(page), await running(page).locator('[data-state="now"]').textContent())).toBe("Writing a clearer wording");
    await expect(running(page)).not.toContainText("couldn’t stop");
    board.releaseStep();
    // The browser logs the 500 itself; this test expects it.
    board.errors.length = 0;
  });

  test("M4f-4, K-03: a draft of a row that was combined into another shows its running card on the row it went into", async ({ board }) => {
    await ready(board);
    const page = await board.open("jordan_w");
    await studentsRow(page).getByRole("button", { name: "Write another wording of this argument" }).click();
    await studentsRow(page).getByRole("button", { name: "Suggest a better version" }).click();
    await page.getByRole("form", { name: "Suggest a version" }).getByRole("button", { name: "AI draft", exact: true }).click();
    await aiForm(page).getByRole("switch", { name: "Search", exact: true }).click();
    await start(page).click();
    await expect.poll(async () => (await tick(page), await studentsRow(page).locator(".sm-research [data-state='now']").textContent())).toBe("Writing a clearer wording");
    // The Owner combines the row's only wording into the lead's row.
    const students = await find(board, STUDENTS);
    const lead = await find(board, LEAD);
    expect(await board.api("maya.chen").post(`versions/${students.version}/combine`, { into: lead.argument })).toMatchObject({ status: "done" });
    await expect.poll(async () => (await tick(page), await studentsRow(page).count())).toBe(0);
    // The moved wording waits for the reader's Update, so the row may still count two.
    await leadRow(page).getByRole("button", { name: /^Compare \d wordings of this argument$/ }).click();
    await expect(running(page).locator('[data-state="now"]')).toHaveText("Writing a clearer wording");
    await expect(plus(page)).toHaveCount(0);
    board.releaseStep();
  });

  test("M4f-4, K-03: on a touch screen the toggle, Start, the note, and Stop are a fingertip tall and wide, and a mouse keeps the prototype's sizes", async ({ board }) => {
    await ready(board);
    const size = async (target: Locator) => (await target.boundingBox()) ?? { width: 0, height: 0 };
    // A mouse keeps the prototype's sizes.
    const desk = await board.open("jordan_w", { width: 1280 });
    await unfold(desk);
    await plus(desk).click();
    expect((await size(writeForm(desk).getByRole("button", { name: "AI draft", exact: true }))).height).toBeLessThan(44);
    await desk.close();
    const phone = await board.open("jordan_w", { width: 375, touch: true });
    await phone.getByRole("tab", { name: /^Yes/ }).tap();
    await leadRow(phone).getByRole("button", { name: "Compare 2 wordings of this argument" }).tap();
    await plus(phone).tap();
    const pen = writeForm(phone).getByRole("button", { name: "Write it yourself" });
    const robot = writeForm(phone).getByRole("button", { name: "AI draft", exact: true });
    for (const target of [pen, robot]) {
      const box = await size(target);
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
    await robot.tap();
    await expect(aiForm(phone)).toBeVisible();
    await aiForm(phone).getByRole("switch", { name: "Search", exact: true }).tap();
    for (const [name, target] of Object.entries({ pen: aiForm(phone).getByRole("button", { name: "Write it yourself" }), robot: aiForm(phone).getByRole("button", { name: "AI draft", exact: true }), start: start(phone), note: note(phone), close: aiForm(phone).getByRole("button", { name: "Close" }) })) {
      const box = await size(target);
      expect(Math.min(box.width, box.height), name).toBeGreaterThanOrEqual(44);
    }
    await start(phone).tap();
    await expect.poll(async () => (await tick(phone), await running(phone).locator('[data-state="now"]').textContent())).toBe("Writing a clearer wording");
    for (const [name, target] of Object.entries({ row: running(phone).getByRole("button", { name: "Stop the AI draft" }), progress: progress(phone).getByRole("button", { name: "Stop the AI wording" }) })) {
      const box = await size(target);
      expect(Math.min(box.width, box.height), name).toBeGreaterThanOrEqual(44);
    }
    board.releaseStep();
  });
});

test.describe("with a failing model", () => {
  test.use({ jobs: drafts("steps", [failure]) });

  for (const width of [1280, 375]) {
    test(`M4f-4, K-04: at ${width} px, a draft the model fails says so, and the credits come back`, async ({ board }) => {
      await ready(board);
      const page = await board.open("jordan_w", { width });
      await draftAndWait(page, width, "AI couldn’t write a wording, and your 6 credits came back.");
      await expect(running(page)).toHaveCount(0);
      await expect(drafted(page)).toHaveCount(0);
      expect(await balanceOf(board)).toBe(12);
      await shot(page, "failed", width);
    });
  }
});

test.describe("with a model that repeats the row's lead", () => {
  test.use({ jobs: drafts("steps", [answered(LEAD.toUpperCase())]) });

  test("M4f-4, K-04: a draft equal to a wording in the row isn't posted, says so, and the credits come back", async ({ board }) => {
    await ready(board);
    const page = await board.open("jordan_w");
    await draftAndWait(page, 1280, "AI’s wording matched one already in the row, so it wasn’t posted, and your 6 credits came back.");
    expect(await balanceOf(board)).toBe(12);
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
      await expect(start(page)).toHaveAttribute("data-tooltip", "This costs 6 credits, and you have 1.");
      await expect(start(page)).toHaveAccessibleDescription("This costs 6 credits, and you have 1.");
      // Hovered or focused, the lock takes the check's place, and the price beside Search stays readable (M4f-4, K-03:
      // the second reader's fix).
      if (width === 1280) {
        await start(page).hover();
        await expect(aiForm(page).locator(".sm-ai-price")).toHaveText("6 credits");
        await expect(aiForm(page).locator(".sm-ai-price")).toHaveCSS("opacity", "1");
        await expect(start(page).locator("svg")).toHaveCSS("opacity", "0.12");
        await expect.poll(() => start(page).evaluate((button) => getComputedStyle(button, "::after").opacity)).toBe("1");
        const lock = await start(page).evaluate((button) => {
          const after = getComputedStyle(button, "::after");
          const price = button.closest("form")!.querySelector(".sm-ai-price")!.getBoundingClientRect();
          const box = button.getBoundingClientRect();
          return { lockLeft: box.left + parseFloat(after.left), lockRight: box.left + parseFloat(after.left) + parseFloat(after.width), buttonRight: box.right, priceRight: price.right };
        });
        expect(lock.lockLeft).toBeGreaterThanOrEqual(lock.priceRight);
        expect(lock.lockRight).toBeLessThanOrEqual(lock.buttonRight);
      }
      // The lock makes it aria-disabled, which Playwright won't press unless told to.
      await start(page).click({ force: true });
      await tick(page);
      await expect(aiForm(page)).toBeVisible();
      await expect(progress(page)).toHaveCount(0);
      expect(((await board.api("jordan_w").get("../../account/jobs")) as { running: unknown[]; balance: number })).toMatchObject({ running: [], balance: 1 });
      await cleanScan(page);
      await shot(page, "locked", width, true);
    });
  }

  test("M4f-4, K-03: the note is kept while the row's form is open, when the reader switches to the pen and back, and starts empty after Close", async ({ board }) => {
    await ready(board);
    const page = await board.open("jordan_w");
    await openPlus(page, 1280);
    await toAi(page);
    await aiForm(page).getByRole("button", { name: "Write it yourself" }).click();
    await expect(writeForm(page)).toBeVisible();
    await writeForm(page).getByRole("button", { name: "AI draft", exact: true }).click();
    await expect(note(page)).toHaveValue(NOTE);
    // The field keeps its name once the note is written over its placeholder.
    await expect(aiForm(page).locator("textarea")).toHaveAccessibleName("What to improve (optional)");
    await aiForm(page).getByRole("button", { name: "Close" }).click();
    await plus(page).click();
    await writeForm(page).getByRole("button", { name: "AI draft", exact: true }).click();
    await expect(note(page)).toHaveValue("");
  });

  test("M4f-4, K-03: the form's status line is in the page while empty, so a refused start is announced", async ({ board }) => {
    await ready(board);
    const page = await board.open("jordan_w");
    await openPlus(page, 1280);
    await toAi(page);
    await expect(aiForm(page).getByRole("status")).toHaveCount(1);
    await expect(aiForm(page).getByRole("status")).toHaveText("");
    // The service refuses the start for the hourly limit on drafts.
    await page.route("**/arguments/*/drafts", (route) => route.fulfill({ status: 200, json: { status: "refused", reason: "draft_hourly_limit", limit: 5 } }));
    await start(page).click();
    await expect(aiForm(page).getByRole("status")).toHaveText("You’ve started 5 AI drafts in the last hour. Try again later.");
  });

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

// The row draft's words after December 15 (M4f-9, K-03, K-01): the robot's
// hint says the draft searches, with no price, and a landed draft's hover
// says what its search found. The fake model's search finds only the row's
// own links, which a draft never opens twice, so it found no page to read.
test.describe("the words of a draft that searches", () => {
  test.use({ jobs: drafts() });

  for (const width of [1280, 375]) {
    test(`M4f-9, K-03, K-01: at ${width} px, the hint says the draft searches, and a landed draft's hover says what its search found`, async ({ board }) => {
      await ready(board);
      const page = await board.open("jordan_w", { width });
      await openPlus(page, width);
      const robotToggle = writeForm(page).getByRole("button", { name: "AI draft", exact: true });
      await expect(robotToggle).toHaveAttribute("data-tooltip", "AI reads this row and writes a clearer wording of the same idea.");
      await expect(robotToggle).toHaveAccessibleDescription("AI reads this row and writes a clearer wording of the same idea.");
      await cleanScan(page);
      await toAi(page);
      await start(page).click();
      await expect.poll(async () => (await tick(page), await drafted(page).count()), { timeout: 20_000 }).toBe(1);
      const glyph = drafted(page).locator(".sm-ai-byline .sm-ai-glyph");
      await glyph.hover();
      await expect(drafted(page).locator(".sm-ai-about")).toContainText("It searched the web and found no page it could read.");
      await cleanScan(page);
    });
  }
});
