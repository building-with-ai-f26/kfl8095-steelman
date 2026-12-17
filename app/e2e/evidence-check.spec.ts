// The evidence check on the card (K-02, K-04, C-02, M4e-8; plans/ai-buildout.md
// §4, "When something goes wrong", and §5, "A check, when it's ready"). A
// person who can vote opens a card and presses Check, whose face carries the
// price. The progress card follows the check's steps. When it ends, the robot
// beside the meter shows the verdict's dot to everyone on their next poll,
// and the robot beside "Does the evidence back this wording?" opens the panel
// with each source's outcome, quote, basis, and limits, as "edited" opens its
// own. The runner reads saved pages and the fake model plays recorded
// answers: nothing opens a real page or calls a model.

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { grantCredits } from "../server/src/credits.ts";
import type { RecordedAnswer } from "../server/src/runner/fake-answers.ts";
import { QUOTE, TEXT, notRead, readPage, said } from "../server/test/runner/check-world.ts";
import { POLL_MS, expect, test } from "./support/board.ts";
import type { JobsOption, TestBoard } from "./support/board.ts";
import { find, poll } from "./support/screen.ts";

const LEAD = "Sunday is the only free day for many people who work weekdays.";
const STAFF = "Staff need a guaranteed day off.";
const SURVEY = "https://example.org/survey";
const SECOND = "https://example.org/second";
const DEAD = "https://example.org/gone";
const PAYWALL = "https://example.org/paywall";
const MARKUP = "https://example.org/markup";
/** A page whose text holds markup, which the panel must show as text. */
const MARKUP_TEXT = "The survey says <b>Sunday visitors</b> would come with their children if the library opened its doors at noon.";
const MARKUP_QUOTE = "<b>Sunday visitors</b> would come with their children if the library opened";

const PAGES = {
  [SURVEY]: readPage(SURVEY),
  [SECOND]: readPage(SECOND),
  [DEAD]: notRead(DEAD, "dead_link", { status: 404 }),
  [PAYWALL]: notRead(PAYWALL, "preview"),
  [MARKUP]: readPage(MARKUP, MARKUP_TEXT),
};
const checks = (answers: readonly RecordedAnswer[], script?: JobsOption["script"]): JobsOption => ({ environment: "staging", ...(script ? { script } : {}), check: { pages: PAGES, answers } });

const card = (page: Page, wording = LEAD): Locator => page.locator(".sm-card").filter({ has: page.locator(".sm-claim", { hasText: wording }) });
const face = (page: Page, wording = LEAD): Locator => card(page, wording).locator(".sm-card-meta .sm-ai-glyph");
const evidence = (page: Page, wording = LEAD): Locator => card(page, wording).getByRole("region", { name: "Evidence and its assessment" });
const robot = (page: Page, wording = LEAD): Locator => evidence(page, wording).locator(".sm-evcheck-head .sm-ai-glyph");
const checkButton = (page: Page, wording = LEAD): Locator => evidence(page, wording).locator(".sm-ai-check");
const panel = (page: Page, wording = LEAD): Locator => evidence(page, wording).locator(".sm-evcheck-panel");
const progress = (page: Page): Locator => page.getByRole("region", { name: "Evidence check" });

async function expectCleanScan(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);
}

/** AI on for the demo board, `credits` for jordan_w (a Contributor, who may vote), and the wording citing these links. */
async function ready(board: TestBoard, links: string[], credits = 3, wording = LEAD): Promise<string[]> {
  await board.api("maya.chen").put("ai", { on: true });
  if (credits > 0) await board.inDatabase((db) => db.transaction().execute((trx) => grantCredits(trx, { account: board.demo.people.jordan_w, amount: credits, causedBy: null, at: board.clock.now() })));
  const { version } = await find(board, wording);
  const ids: string[] = [];
  for (const [index, locator] of links.entries()) {
    const id = board.ids.itemId();
    await board.api("maya.chen").post(`versions/${version}/sources`, { id, name: `Source ${index + 1}`, locator, finding: "", backsUp: "", limits: "" });
    ids.push(id);
  }
  return ids;
}

async function openCard(page: Page, width: number, wording = LEAD): Promise<void> {
  if (width === 375) await page.getByRole("tab", { name: /^Yes/ }).click();
  await card(page, wording).getByRole("button", { name: wording }).click();
  await expect(evidence(page, wording)).toBeVisible();
}

/** Moves the browser's clock on by one poll, which asks for the job list and the board's changes. */
async function tick(page: Page): Promise<void> {
  await page.clock.runFor(POLL_MS);
}

/** Presses Check and waits until the progress card says how the check ended. */
async function checkAndWait(page: Page, ending: string): Promise<void> {
  await checkButton(page).click();
  await expect.poll(async () => (await tick(page), await progress(page).textContent()), { timeout: 15_000 }).toContain(ending);
}

/** Presses Tab until the control has the focus, never counting presses. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  for (let presses = 0; presses < 300; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab never reached the control");
}

test.describe("with the fake model's answers held", () => {
  test.use({ jobs: checks([said("supports")], "hold") });

  for (const width of [1280, 375]) {
    test(`M4e-8, K-02, K-04: at ${width} px, a Contributor starts a check, the progress card shows its steps, and a second reader sees the dot after their next poll`, async ({ board }) => {
      await ready(board, [SURVEY]);
      const page = await board.open("jordan_w", { width });
      const other = await board.open("tess.b", { width });
      await openCard(page, width);
      await expect(face(page)).toHaveCount(0);
      await expect(checkButton(page)).toHaveText("Check · 1 credit");

      await checkButton(page).click();
      // The start reads the board again, and the board's reads wait on the browser's clock.
      await expect.poll(async () => (await tick(page), await progress(page).count())).toBe(1);
      // The runner reads the saved page, then the fake model holds its answer.
      await expect.poll(async () => (await tick(page), await progress(page).locator('[data-state="now"]').textContent())).toBe("Checking each source");
      await expect(progress(page).locator('[data-state="done"]')).toHaveText("Reading the sources");
      await expect(progress(page).locator('[data-state="next"]')).toHaveText("Saving the result");
      await expect(page.getByRole("status").filter({ hasText: "The evidence check is checking each source." })).toHaveCount(1);
      await expect(face(page)).toHaveAccessibleName("AI is checking this wording.");
      await expect(robot(page)).toHaveClass(/sm-ai-busy/);
      await expect(checkButton(page)).toHaveCount(0);

      expect(board.releaseStep()).toBe(0);
      await expect.poll(async () => (await tick(page), await progress(page).textContent())).toContain("The evidence check finished.");
      await expect(face(page)).toHaveAttribute("data-verdict", "supports");
      await expect(face(page)).toHaveAccessibleName("AI says the sources support this wording.");
      // A current check with a verdict offers no Check again.
      await expect(checkButton(page)).toHaveCount(0);

      await poll(other);
      await expect(face(other)).toHaveAccessibleName("AI says the sources support this wording.");
      // The robot on the face opens the card.
      if (width === 375) await other.getByRole("tab", { name: /^Yes/ }).click();
      await face(other).click();
      await expect(evidence(other)).toBeVisible();

      // The panel opens on a press, with the source, its outcome, the quote, the basis, the limits, and who asked.
      await robot(page).click();
      await expect(panel(page)).toContainText("Source 1");
      await expect(panel(page)).toContainText("AI says this source supports the wording.");
      await expect(panel(page)).toContainText(`“${QUOTE}”`);
      await expect(panel(page)).toContainText("The survey asks residents about it.");
      await expect(panel(page)).toContainText("It covers one city.");
      await expect(panel(page)).toContainText("This check was asked for by jordan_w on Nov 16, 2026.");
      await expect(panel(page)).toContainText("Steelman’s test model answered, not a real AI model.");
      await expect(panel(page)).toContainText("AI judges only what each source says, not whether the source is trustworthy.");
      await expect(panel(page)).toContainText("AI reads all of a page’s text, including text a browser may not show.");
      // Nothing the model wrote is a link.
      await expect(panel(page).locator("a")).toHaveCount(0);
      await expectCleanScan(page);

      // From the keyboard: Enter on the robot opens it, and Escape closes it.
      await robot(page).click();
      await expect(panel(page)).toHaveCount(0);
      await tabTo(page, robot(page));
      await page.keyboard.press("Enter");
      await expect(panel(page)).toBeVisible();
      await expect(robot(page)).toHaveAttribute("aria-expanded", "true");
      await page.keyboard.press("Escape");
      await expect(panel(page)).toHaveCount(0);
    });
  }

  test("M4e-8, K-02: Check from the keyboard keeps the focus on the busy robot, hands it to the robot at the end, and the verdict is announced once", async ({ board }) => {
    await ready(board, [SURVEY]);
    const page = await board.open("jordan_w");
    await openCard(page, 1280);
    await tabTo(page, checkButton(page));
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await tick(page), await progress(page).locator('[data-state="now"]').textContent())).toBe("Checking each source");
    await expect(robot(page)).toHaveClass(/sm-ai-busy/);
    await expect(robot(page)).toBeFocused();

    expect(board.releaseStep()).toBe(0);
    await expect.poll(async () => (await tick(page), await progress(page).textContent())).toContain("The evidence check finished.");
    await expect(robot(page)).toHaveAttribute("data-verdict", "supports");
    await expect(robot(page)).toBeFocused();
    await expect(page.getByRole("status").filter({ hasText: "The evidence check finished." })).toHaveCount(1);
    await expect(page.getByRole("status").filter({ hasText: "AI says the sources support this wording." })).toHaveCount(1);
  });

  // The runner saves the result before it marks the job done, so a poll of the board can bring the verdict while the
  // job list still says the check is running (seen in CI on Dec 12). Here the job list is held at "running" until the
  // board has the result, then let go.
  test("M4e-8, K-02: the verdict is announced once when the board brings the result before the job list says the check ended", async ({ board }) => {
    await ready(board, [SURVEY]);
    const page = await board.open("jordan_w");
    let held: string | null = null;
    let lastRunning = "";
    await page.route("**/api/account/jobs", async (route) => {
      if (held !== null) return route.fulfill({ status: 200, contentType: "application/json", body: held });
      const response = await route.fetch();
      const body = await response.text();
      if ((JSON.parse(body) as { running: unknown[] }).running.length > 0) lastRunning = body;
      await route.fulfill({ response, body });
    });
    let resultSeen = false;
    page.on("response", (response) => {
      if (!response.url().includes("/changes?")) return;
      void response.text().then(
        (text) => {
          if (text.includes('"verdict":"supports"')) resultSeen = true;
        },
        // The test ended and its page closed while a poll's answer was still being read.
        () => undefined,
      );
    });
    await openCard(page, 1280);
    await checkButton(page).click();
    await expect.poll(async () => (await tick(page), await progress(page).locator('[data-state="now"]').textContent())).toBe("Checking each source");

    held = lastRunning;
    expect(board.releaseStep()).toBe(0);
    await expect.poll(async () => (await tick(page), resultSeen)).toBe(true);
    await expect(robot(page)).toHaveClass(/sm-ai-busy/);

    held = null;
    await expect.poll(async () => (await tick(page), await progress(page).textContent())).toContain("The evidence check finished.");
    await expect(robot(page)).toHaveAttribute("data-verdict", "supports");
    await expect(page.getByRole("status").filter({ hasText: "AI says the sources support this wording." })).toHaveCount(1);
  });

  for (const resultFirst of [false, true]) {
    test(`M4e-8, K-02: a card closed and opened again while its check runs announces the verdict once${resultFirst ? ", when the result came while it was closed" : ""}`, async ({ board }) => {
      await ready(board, [SURVEY]);
      const page = await board.open("jordan_w");
      let held: string | null = null;
      let lastRunning = "";
      await page.route("**/api/account/jobs", async (route) => {
        if (held !== null) return route.fulfill({ status: 200, contentType: "application/json", body: held });
        const response = await route.fetch();
        const body = await response.text();
        if ((JSON.parse(body) as { running: unknown[] }).running.length > 0) lastRunning = body;
        await route.fulfill({ response, body });
      });
      let resultSeen = false;
      page.on("response", (response) => {
        if (!response.url().includes("/changes?")) return;
        void response.text().then(
          (text) => {
            if (text.includes('"verdict":"supports"')) resultSeen = true;
          },
          // The test ended and its page closed while a poll's answer was still being read.
          () => undefined,
        );
      });
      await openCard(page, 1280);
      await checkButton(page).click();
      await expect.poll(async () => (await tick(page), await progress(page).locator('[data-state="now"]').textContent())).toBe("Checking each source");

      // The card closes while the check runs.
      await card(page).getByRole("button", { name: LEAD }).click();
      await expect(evidence(page)).toHaveCount(0);
      if (resultFirst) {
        held = lastRunning;
        expect(board.releaseStep()).toBe(0);
        await expect.poll(async () => (await tick(page), resultSeen)).toBe(true);
      }
      // It opens again while the job list still says the check is running.
      await openCard(page, 1280);
      await expect(robot(page)).toHaveClass(/sm-ai-busy/);

      if (resultFirst) held = null;
      else expect(board.releaseStep()).toBe(0);
      await expect.poll(async () => (await tick(page), await progress(page).textContent())).toContain("The evidence check finished.");
      await expect(robot(page)).toHaveAttribute("data-verdict", "supports");
      await expect(page.getByRole("status").filter({ hasText: "AI says the sources support this wording." })).toHaveCount(1);
    });
  }
});

test.describe("with two checks' answers held", () => {
  test.use({ jobs: checks([said("supports"), said("supports")], "hold") });

  test("M4e-8, K-02: after the reader stops their check, someone else's later verdict isn't announced to them as theirs", async ({ board }) => {
    await ready(board, [SURVEY]);
    const page = await board.open("jordan_w");
    await openCard(page, 1280);
    await checkButton(page).click();
    await expect.poll(async () => (await tick(page), await progress(page).locator('[data-state="now"]').textContent())).toBe("Checking each source");
    await progress(page).getByRole("button", { name: "Stop the evidence check" }).click();
    board.releaseStep();
    await expect.poll(async () => (await tick(page), await progress(page).textContent())).toContain("You stopped the evidence check");
    await expect(robot(page)).toHaveCount(0);

    // Someone else checks the same wording, and the reader's next poll brings their verdict.
    const { version, rev } = await find(board, LEAD);
    await board.inDatabase((db) => db.transaction().execute((trx) => grantCredits(trx, { account: board.demo.people["maya.chen"], amount: 1, causedBy: null, at: board.clock.now() })));
    await board.api("maya.chen").post(`versions/${version}/checks`, { rev });
    // Their answer is held too: it is let go on each try until their check is done.
    const theirs = () => board.inDatabase(async (db) => (await db.selectFrom("ai_job").select("state").where("asked_by", "=", board.demo.people["maya.chen"]).executeTakeFirst())?.state);
    await expect.poll(async () => (board.releaseStep(), await theirs()), { timeout: 15_000 }).toBe("done");
    await expect.poll(async () => (await tick(page), await robot(page).getAttribute("data-verdict"))).toBe("supports");
    await expect(page.getByRole("status").filter({ hasText: "AI says the sources support this wording." })).toHaveCount(0);
  });
});

test.describe("with a source that partly supports", () => {
  test.use({ jobs: checks([said("supports"), said("doesn't support")]) });

  test("M4e-8, K-02: a source that supports and one that doesn't make partly, and the panel shows each", async ({ board }) => {
    await ready(board, [SURVEY, SECOND]);
    const page = await board.open("jordan_w");
    await openCard(page, 1280);
    await checkAndWait(page, "The evidence check finished.");
    await expect(face(page)).toHaveAttribute("data-verdict", "partly");
    await expect(face(page)).toHaveAccessibleName("AI says the sources partly support this wording.");
    await robot(page).click();
    await expect(panel(page).getByText("AI says this source supports the wording.")).toHaveCount(1);
    await expect(panel(page).getByText("AI says this source doesn’t support the wording.")).toHaveCount(1);
  });
});

test.describe("with a source that doesn't support", () => {
  test.use({ jobs: checks([said("doesn't support")]) });

  test("M4e-8, K-02: a source that doesn't support makes the empty dot", async ({ board }) => {
    await ready(board, [SURVEY]);
    const page = await board.open("jordan_w");
    await openCard(page, 1280);
    await checkAndWait(page, "The evidence check finished.");
    await expect(face(page)).toHaveAttribute("data-verdict", "doesnt");
    await expect(face(page)).toHaveAccessibleName("AI says the sources don’t support this wording.");
  });

  test("M4e-8, K-02: after an edit the dot says out of date, and Check again appears", async ({ board }) => {
    await ready(board, [SURVEY]);
    const page = await board.open("jordan_w");
    await openCard(page, 1280);
    await checkAndWait(page, "The evidence check finished.");
    await expect(face(page)).toHaveAttribute("data-verdict", "doesnt");
    const { version, rev } = await find(board, LEAD);
    await board.api("maya.chen").put(`versions/${version}`, { baseRev: rev, wording: LEAD, context: "Most of them work in shops." });
    await poll(page);
    await expect(face(page)).toHaveAttribute("data-verdict", "stale");
    await expect(face(page)).toHaveAccessibleName("The wording or its sources changed after this check, so it’s out of date.");
    await expect(checkButton(page)).toHaveText("Check again · 1 credit");
  });

  test("M4e-8, K-02: an out-of-date check's panel says so in its first line", async ({ board }) => {
    await ready(board, [SURVEY]);
    const page = await board.open("jordan_w");
    await openCard(page, 1280);
    await checkAndWait(page, "The evidence check finished.");
    const { version, rev } = await find(board, LEAD);
    await board.api("maya.chen").put(`versions/${version}`, { baseRev: rev, wording: LEAD, context: "Most of them work in shops." });
    await poll(page);
    await robot(page).click();
    await expect(panel(page).locator(":scope > p").nth(1)).toHaveText("The wording or its sources changed after this check, so it’s out of date.");
    await expect(panel(page)).toContainText("AI says this source doesn’t support the wording.");
  });
});

test.describe("with a page AI can't read and a dead link", () => {
  test.use({ jobs: checks([said("supports")]) });

  test("M4e-8, K-04: a check that read nothing gives the credit back, says why, and offers nothing for a preview", async ({ board }) => {
    await ready(board, [PAYWALL], 1);
    const page = await board.open("jordan_w");
    await openCard(page, 1280);
    await checkAndWait(page, "AI couldn’t judge any source, so your credit came back.");
    await expect(face(page)).toHaveAttribute("data-verdict", "unread");
    await expect(face(page)).toHaveAccessibleName("AI couldn’t judge any source, so the check cost nothing.");
    await robot(page).click();
    await expect(panel(page)).toContainText("AI could read only a preview, which isn’t enough to judge. People with access can still assess it.");
    await expect(panel(page).getByRole("button")).toHaveCount(0);
    // The credit came back, so Check again isn't locked.
    await expect(checkButton(page)).toHaveText("Check again · 1 credit");
    await expect(checkButton(page)).not.toHaveAttribute("data-locked");
    await expect.poll(() => board.inDatabase(async (db) => (await db.selectFrom("credit_account").select("balance").where("account_id", "=", board.demo.people.jordan_w).executeTakeFirstOrThrow()).balance)).toBe(1);
  });

  test("M4e-8, C-02: a dead link's Can’t open it? marks the source unavailable on every wording that cites it", async ({ board }) => {
    const [, dead] = await ready(board, [SURVEY, DEAD]);
    const { version: staff } = await find(board, STAFF);
    await board.api("maya.chen").put(`versions/${staff}/sources/${dead}`, {});
    const page = await board.open("jordan_w");
    await openCard(page, 1280);
    await checkAndWait(page, "The evidence check finished.");
    await expect(face(page)).toHaveAccessibleName("AI says the sources support this wording. AI couldn’t read 1 of 2 sources.");
    await robot(page).click();
    const deadRow = panel(page).getByRole("listitem").filter({ hasText: "The link is dead." });
    await deadRow.getByRole("button", { name: "Can’t open it?" }).click();
    await expect(deadRow.getByRole("button")).toHaveCount(0);
    // A dead link marked after the check leaves it current.
    await expect(face(page)).toHaveAttribute("data-verdict", "supports");
    await openCard(page, 1280, STAFF);
    await expect(evidence(page, STAFF).locator(".sm-source-row").filter({ hasText: "Source 2" }).locator("summary")).toContainText("Unavailable");
  });

  test("M4e-8, K-02: the open panel isn't read again, and keeps the focus, when the board changes elsewhere", async ({ board }) => {
    await ready(board, [SURVEY, DEAD]);
    const page = await board.open("jordan_w");
    await openCard(page, 1280);
    await checkAndWait(page, "The evidence check finished.");
    let reads = 0;
    page.on("request", (request) => {
      if (request.method() === "GET" && /\/versions\/[^/]+\/check$/.test(new URL(request.url()).pathname)) reads++;
    });
    await robot(page).click();
    const report = panel(page).getByRole("button", { name: "Can’t open it?" });
    await report.focus();
    expect(reads).toBe(1);
    const { version: staff } = await find(board, STAFF);
    await board.api("maya.chen").post(`versions/${staff}/sources`, { id: board.ids.itemId(), name: "Elsewhere", locator: SECOND, finding: "", backsUp: "", limits: "" });
    // A poll brings the other wording's new source, and the board draws again.
    await poll(page);
    await expect(report).toBeFocused();
    await expect(panel(page)).not.toContainText("Steelman is loading the check.");
    expect(reads).toBe(1);
  });

  test("M4e-8, K-02: a check that ends before the job list is read shows its result at once, and Check isn't offered again", async ({ board }) => {
    await ready(board, [SURVEY]);
    const page = await board.open("jordan_w");
    await openCard(page, 1280);
    // The job list after the start answers only once the check has ended, as when a check ends quickly, and the
    // browser's clock stands still, so no poll brings the result.
    const states = () => board.inDatabase(async (db) => (await db.selectFrom("ai_job").select("state").execute()).map((row) => row.state));
    await page.route("**/api/account/jobs", async (route) => {
      // Before the start there is no job, and the list answers at once.
      if ((await states()).length > 0) await expect.poll(states, { timeout: 10_000 }).toEqual(["done"]);
      await route.continue();
    });
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
    await checkButton(page).click();
    await expect(face(page)).toHaveAttribute("data-verdict", "supports");
    await expect(checkButton(page)).toHaveCount(0);
  });
});

test.describe("with a model that fails", () => {
  test.use({ jobs: checks([{ delayMs: 0, costUsd: 0.001, outcome: { kind: "failure", reason: "The fake model failed." } }]) });

  test("M4e-8, K-04: a check that fails says so, gives the credit back, and leaves no dot", async ({ board }) => {
    await ready(board, [SURVEY], 1);
    const page = await board.open("jordan_w");
    await openCard(page, 1280);
    await checkAndWait(page, "AI couldn’t check this wording, and your credit came back.");
    await tick(page);
    await expect(face(page)).toHaveCount(0);
    await expect(checkButton(page)).toHaveText("Check · 1 credit");
    await expect(checkButton(page)).not.toHaveAttribute("data-locked");
  });
});

test.describe("with a quote that holds markup", () => {
  test.use({ jobs: checks([said("supports", { quote: MARKUP_QUOTE })]) });

  test("M4e-8, K-02: a quote that holds markup shows as text", async ({ board }) => {
    await ready(board, [MARKUP]);
    const page = await board.open("jordan_w");
    await openCard(page, 1280);
    await checkAndWait(page, "The evidence check finished.");
    await robot(page).click();
    await expect(panel(page).locator(".sm-evcheck-quote")).toHaveText(`“${MARKUP_QUOTE}”`);
    await expect(panel(page).locator(".sm-evcheck-quote *")).toHaveCount(0);
  });
});

test.describe("with checks ready", () => {
  test.use({ jobs: checks([said("supports"), said("supports")]) });

  test("M4e-8, K-04: with no credits Check fades, shows the lock, and starts nothing", async ({ board }) => {
    await ready(board, [SURVEY], 0);
    const page = await board.open("jordan_w");
    await openCard(page, 1280);
    const button = checkButton(page);
    await expect(button).toHaveText("Check · 1 credit");
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).toHaveAttribute("data-locked", "");
    await expect(button).toHaveAttribute("data-tooltip", "You’re out of AI credits.");
    await expect(button).toHaveAccessibleDescription("You’re out of AI credits.");
    await tabTo(page, button);
    await expect.poll(() => button.evaluate((element) => getComputedStyle(element, "::after").opacity)).toBe("1");
    await page.keyboard.press("Enter");
    // Its click starts nothing, although it looks disabled to Playwright.
    await button.click({ force: true });
    await tick(page);
    expect(await board.inDatabase((db) => db.selectFrom("ai_job").select("id").execute())).toEqual([]);
    await expect(progress(page)).toHaveCount(0);
  });

  test("M4e-8, K-02: a Viewer sees Check faded with its reason", async ({ board }) => {
    await ready(board, [SURVEY]);
    await board.setRole("tess.b", "viewer");
    const page = await board.open("tess.b");
    await openCard(page, 1280);
    const button = checkButton(page);
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).toHaveAttribute("data-blocked", "");
    await expect(button).toHaveAttribute("data-tooltip", "Only people who can vote can ask for an AI check.");
    await expect(button).toHaveAccessibleDescription("Only people who can vote can ask for an AI check.");
    await button.click({ force: true });
    await tick(page);
    expect(await board.inDatabase((db) => db.selectFrom("ai_job").select("id").execute())).toEqual([]);
  });

  for (const width of [1280, 375]) {
    test(`M4e-8, K-02: at ${width} px, AI off hides the dot, the button, and the panel, and nothing scrolls sideways`, async ({ board }) => {
      await ready(board, [SURVEY, SECOND]);
      const page = await board.open("jordan_w", { width });
      await openCard(page, width);
      await checkAndWait(page, "The evidence check finished.");
      await expect(face(page)).toHaveAttribute("data-verdict", "supports");
      await robot(page).click();
      await expect(panel(page)).toBeVisible();
      await expectCleanScan(page);

      await board.api("maya.chen").put("ai", { on: false });
      await poll(page);
      await expect(face(page)).toHaveCount(0);
      await expect(robot(page)).toHaveCount(0);
      await expect(panel(page)).toHaveCount(0);
      await expect(checkButton(page)).toHaveCount(0);
      await expect(evidence(page).getByRole("heading", { name: "Does the evidence back this wording?" })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);
    });
  }

  test("M4e-8, K-02: on a touch screen the robots and Check are a fingertip tall and the robots as wide, and a mouse keeps their size", async ({ board }) => {
    await ready(board, [SURVEY, SECOND]);
    const size = async (target: Locator) => (await target.boundingBox()) ?? { width: 0, height: 0 };
    const phone = await board.open("jordan_w", { width: 375, touch: true });
    await openCard(phone, 375);
    expect((await size(checkButton(phone))).height).toBeGreaterThanOrEqual(44);
    await checkAndWait(phone, "The evidence check finished.");
    for (const target of [face(phone), robot(phone)]) {
      const box = await size(target);
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
    const desk = await board.open("tess.b", { width: 1280 });
    await poll(desk);
    expect((await size(face(desk))).height).toBeLessThan(44);
  });

  test("M4e-8, K-02: a panel kept open doesn't open by itself when AI is turned off and on again", async ({ board }) => {
    await ready(board, [SURVEY]);
    const page = await board.open("jordan_w");
    await openCard(page, 1280);
    await checkAndWait(page, "The evidence check finished.");
    await robot(page).click();
    await expect(panel(page)).toBeVisible();
    // The pointer moves off, so only the press could keep the panel open: hovering the robot opens it, as it should.
    await page.mouse.move(0, 0);
    await board.api("maya.chen").put("ai", { on: false });
    await poll(page);
    await expect(robot(page)).toHaveCount(0);
    await board.api("maya.chen").put("ai", { on: true });
    await poll(page);
    await expect(robot(page)).toHaveAttribute("data-verdict", "supports");
    await expect(panel(page)).toHaveCount(0);
  });
});

test("M4e-8, K-02: with AI off, as every steelman starts, a card shows no robot and no Check", async ({ board }) => {
  const { version } = await find(board, LEAD);
  await board.api("maya.chen").post(`versions/${version}/sources`, { id: board.ids.itemId(), name: "Source 1", locator: SURVEY, finding: TEXT.slice(0, 40), backsUp: "", limits: "" });
  const page = await board.open("jordan_w");
  await openCard(page, 1280);
  await expect(card(page).locator(".sm-ai-glyph, .sm-ai-check")).toHaveCount(0);
});
