// AI and credits show only where AI can be started (K-04, the builder's
// decision of Dec 17: "Yes, hide them"). The service says what it can start
// (GET /api/config), and the page draws AI's controls from that. These tests
// hold each state: production with no AI queue, as it ran until December 21
// and runs again when AI is turned off there, where nothing says AI or credits
// anywhere; production with the queue, which shows every control, as staging
// does; and a service that starts checks and no drafts, which is what the
// version before December 21 says there after a rollback. They also hold what a person
// already has: an earlier check can still be read, and a purchase refunded.

import type { BrowserContext, Locator, Page, Route } from "@playwright/test";
import { sql } from "kysely";
import { grantCredits } from "../server/src/credits.ts";
import { saveCheckResult, saveSnapshot } from "../server/src/check-results.ts";
import { readPage, said } from "../server/test/runner/check-world.ts";
import { aiWords, expectNoAi } from "./support/ai-words.ts";
import { expect, test } from "./support/board.ts";
import type { JobsOption, TestBoard } from "./support/board.ts";
import { USERNAME, test as deployed } from "./support/production.ts";
import { find } from "./support/screen.ts";

const LEAD = "Sunday is the only free day for many people who work weekdays.";
/** The starter steelman's first argument for Yes, which cites a source (server/src/starter-content.ts). */
const CITED = "A sandwich is a filling between slices of bread or inside a split roll.";
const SURVEY = "https://example.org/survey";
const WIDTHS = [1280, 375] as const;

const drawer = (page: Page): Locator => page.getByRole("dialog", { name: "Settings" });
const account = (page: Page): Locator => page.getByRole("region", { name: "Your account" });
const aiRegion = (scope: Locator | Page): Locator => scope.getByRole("region", { name: "AI", exact: true });
const card = (page: Page, wording = LEAD): Locator => page.locator(".sm-card").filter({ has: page.locator(".sm-claim", { hasText: wording }) });

/** Opens the side with this wording (a phone shows one side at a time), and the wording's card. */
async function openCard(page: Page, width: number, wording = LEAD): Promise<void> {
  if (width === 375) await page.getByRole("tab", { name: /^Yes/ }).click();
  await card(page, wording).getByRole("button", { name: wording }).click();
  await expect(card(page, wording).getByRole("region", { name: "Evidence and its assessment" })).toBeVisible();
}

deployed.describe("the service as production runs it with AI turned off, with no AI queue", () => {
  deployed.describe.configure({ timeout: 90_000 });

  for (const width of WIDTHS) {
    deployed(`K-04, K-02, K-03: at ${width} px, no page outside a steelman says AI or credits, by eye or to a screen reader`, async ({ production }) => {
      const page = await production.browse(width);

      await page.goto("/");
      await expect(page.getByText("Does a hot dog count as a sandwich?").first()).toBeVisible();
      if (width === 375) await page.getByRole("button", { name: "Spaces", exact: true }).click();
      await expectNoAi(page, "Home");

      await page.goto("/new");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expectNoAi(page, "New steelman");

      await page.goto(`/s/${production.space}`);
      await expect(page.getByRole("heading", { level: 1 })).toContainText("Debate club");
      await expectNoAi(page, "a space's page");

      await page.goto(`/s/${production.space}/settings`);
      // Members is the card before AI's, and the page is idle once its reads are done.
      await expect(page.getByRole("heading", { name: "Members" })).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expectNoAi(page, "a space's settings");

      for (const [path, shown] of [["/spaces/new", "Untitled space"], ["/spaces/find", "Find spaces"], ["/deleted", "Recently deleted"], [`/u/${USERNAME}`, USERNAME]] as const) {
        await page.goto(path);
        await expect(page.getByRole("heading", { level: 1 })).toContainText(shown);
        await page.waitForLoadState("networkidle");
        await expectNoAi(page, path);
      }

      await page.goto("/account");
      await expect(account(page).getByRole("heading", { name: "Your statistics" })).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expectNoAi(page, "Your account");
      await account(page).getByRole("button", { name: "Delete account" }).click();
      await expect(page.getByRole("heading", { name: "Delete your account?" })).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expectNoAi(page, "Delete account");
    });

    deployed(`K-04, K-02, K-03, I-01: at ${width} px, nothing on a steelman with sources says AI or credits: its cards, forms, menus, settings, history, and tour`, async ({ production }) => {
      const page = await production.browse(width);
      await page.goto(`/b/${production.starter}`);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Does a hot dog count as a sandwich?");
      if (width === 375) await page.getByRole("tab", { name: /^Yes/ }).click();
      await expectNoAi(page, "the board");

      // A card with a source, opened, where Check would be.
      const cited = page.locator(".sm-card").filter({ has: page.locator(".sm-claim", { hasText: CITED }) });
      await cited.getByRole("button", { name: CITED }).click();
      await expect(cited.getByRole("heading", { name: "Does the evidence back this wording?" })).toBeVisible();
      await expect(cited.getByText("Merriam-Webster").first()).toBeVisible();
      await expectNoAi(page, "an opened card with a source");
      await cited.getByRole("button", { name: "Options for this version" }).click();
      await expect(page.getByRole("menuitem").first()).toBeVisible();
      await expectNoAi(page, "a card's menu");
      await page.keyboard.press("Escape");

      // The two forms an AI draft would share.
      await page.getByRole("button", { name: "Write another wording of this argument" }).first().click();
      const wordingForm = page.getByRole("form", { name: "Suggest a version" });
      if (!(await wordingForm.isVisible())) await page.getByRole("button", { name: "Suggest a better version" }).first().click();
      await expect(wordingForm).toBeVisible();
      await expectNoAi(page, "a new wording's form");
      await wordingForm.getByRole("button", { name: "Close draft" }).click();
      await page.getByRole("button", { name: "Add an argument for Yes" }).click();
      await expect(page.getByRole("form", { name: "New argument for Yes" })).toBeVisible();
      await expectNoAi(page, "a new argument's form");
      await page.getByRole("form", { name: "New argument for Yes" }).getByRole("button", { name: "Close draft" }).click();

      await page.locator(".sm-head").getByRole("button", { name: "Settings" }).click();
      await expect(drawer(page).getByRole("region", { name: "Timing" })).toBeVisible();
      await expectNoAi(page, "a steelman's settings");
      await drawer(page).getByRole("button", { name: "Close settings" }).click();

      await page.getByRole("button", { name: "History" }).click();
      await expect(page.locator(".sm-history")).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expectNoAi(page, "a steelman's history");

      await page.goto(`/b/${production.starter}?tour`);
      const next = page.getByRole("button", { name: "Next", exact: true });
      await expect(next).toBeVisible();
      for (let step = 1; await next.isVisible(); step++) {
        await expectNoAi(page, `the tour's step ${step}`);
        await next.click();
      }
      await expectNoAi(page, "the tour's last step");
    });
  }

  deployed("K-04: the credits every new account starts with are kept, though nothing shows them", async ({ production }) => {
    const page = await production.browse(1280);
    const answer = await page.request.get("/api/account/credits");
    expect(await answer.json()).toMatchObject({ balance: 25 });
    expect(await (await page.request.get("/api/config")).json()).toEqual({ analytics: null });
  });
});

/** AI on for the demo board, and the lead wording citing one source. Answers the wording and the source. */
async function boardWithSource(board: TestBoard): Promise<{ version: string; rev: number; source: string }> {
  await board.api("maya.chen").put("ai", { on: true });
  const { version } = await find(board, LEAD);
  const source = board.ids.itemId();
  await board.api("maya.chen").post(`versions/${version}/sources`, { id: source, name: "The survey", locator: SURVEY, finding: "", backsUp: "", limits: "" });
  // Citing a source makes a new revision.
  const { rev } = await find(board, LEAD);
  return { version, rev, source };
}

test.describe("where no AI can be started", () => {
  test.use({ aiShown: false });

  for (const width of WIDTHS) {
    test(`K-02, K-04: at ${width} px, the result of an earlier check can still be opened and read, and no new one is offered`, async ({ board }) => {
      const { version, rev, source } = await boardWithSource(board);
      await board.inDatabase(async (db) => {
        const at = board.clock.now();
        const job = board.ids.itemId();
        await sql`insert into ai_job (id, kind, board_id, version_id, rev, asked_by, price, price_version, cost_cap_usd, state, created_at)
                  values (${job}, 'check', ${board.demo.board}, ${version}, ${rev}, ${board.demo.people.jordan_w}, 1, 'v1', 0.05, 'done', ${at})`.execute(db);
        await db.transaction().execute(async (trx) => {
          const snapshot = await saveSnapshot(trx, { board: board.demo.board, source, askedUrl: SURVEY, finalUrl: SURVEY, fetchedAt: at, status: 200, contentType: "text/html", sizeBytes: 100, read: true, notReadReason: null, textHash: "t1", text: "The survey." });
          await saveCheckResult(trx, { job, board: board.demo.board, version, rev, verdict: "supports", model: "fake", promptFingerprint: "f1", at, sources: [{ source, snapshot, outcome: "supports", quote: "Most weekday visitors work.", basis: "The survey says so.", limits: "It covers one city." }] });
        });
      });
      const page = await board.open("jordan_w", { width });
      await openCard(page, width);

      const robot = card(page).locator(".sm-evcheck-head .sm-ai-glyph");
      await expect(robot).toHaveAccessibleName("AI says the sources support this wording.");
      await robot.click();
      await expect(card(page).locator(".sm-evcheck-panel")).toContainText("This check was asked for by jordan_w");
      await expect(card(page).locator(".sm-ai-check")).toHaveCount(0);
      await expect(page.locator(".sm-jobs")).toHaveCount(0);
    });
  }

  test("K-04: an answer that says nothing about AI, can't be read, or never comes means no AI, and the page is still drawn", async ({ board }) => {
    const page = await board.open("maya.chen");
    const answers: ((route: Route) => Promise<void> | void)[] = [
      (route) => route.fulfill({ status: 500, body: "" }),
      (route) => route.abort(),
      (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<html>Gateway</html>" }),
      (route) => route.fulfill({ json: { analytics: null, ai: { checks: "yes" } } }),
      () => {},
    ];
    for (const answer of answers) {
      await page.route("**/api/config", answer);
      await page.goto("/account");
      await page.clock.runFor(6_000);
      await expect(account(page).getByRole("heading", { name: "Your statistics" })).toBeVisible();
      await page.waitForLoadState("load");
      expect(await aiWords(page)).toEqual([]);
      await page.unroute("**/api/config");
    }
    // The first answer's refusal is the browser's own console error, which this test asks for.
    board.errors.length = 0;
  });
});

test.describe("where no AI can be started, and a person has bought credits", () => {
  test.use({ aiShown: false, payments: true });

  for (const width of WIDTHS) {
    test(`K-04: at ${width} px, they see their purchase and can refund it, with no AI switch and nothing to buy`, async ({ board }) => {
      const page = await board.open("omar_h", { width, at: "/account" });
      await expect(account(page).getByRole("heading", { name: "Your statistics" })).toBeVisible();
      await page.waitForLoadState("networkidle");
      expect(await aiWords(page), "before they buy any").toEqual([]);

      const started = (await board.api("omar_h").post("../../account/purchases", { pack: "pack10" })) as { purchase: string };
      await board.payPurchase(started.purchase);
      await page.reload();
      const purchases = account(page).getByRole("region", { name: "Purchases" });
      await expect(purchases.locator(".sm-credits > .sm-rrow .sm-rrow-value")).toHaveText("90");
      await expect(purchases.getByRole("switch")).toHaveCount(0);
      await expect(purchases.getByRole("button", { name: "Buy credits" })).toHaveCount(0);
      await expect(aiRegion(page)).toHaveCount(0);

      // Delete account says what is lost, since they have some, and leads to the refund.
      await account(page).getByRole("button", { name: "Delete account" }).click();
      await expect(page.getByText("Your 90 bought credits are lost.")).toBeVisible();
      await page.getByRole("button", { name: "Refund first" }).click();
      await expect(purchases.getByRole("button", { name: /^Refund/ })).toBeFocused();
      await page.keyboard.press("Enter");
      await page.getByRole("dialog").getByRole("button", { name: /^Refund/ }).click();
      await expect(purchases.getByRole("status").filter({ hasText: "Steelman took back 90 credits" })).toBeVisible();
      await expect(purchases.locator(".sm-credits > .sm-rrow .sm-rrow-value")).toHaveText("0");
    });
  }
});

const PAGES = { [SURVEY]: readPage(SURVEY) };
const withAi = (environment: JobsOption["environment"]): JobsOption => ({ environment, check: { pages: PAGES, answers: [said("supports")] }, wordingDraft: {}, argumentDraft: {} });

/** Maya's own space, and what she sees of AI in each place: the account page, the space's settings, the steelman's settings, a card, and a form. */
async function placesWithAi(board: TestBoard, page: Page): Promise<{ account: boolean; switches: string[]; drawer: boolean; check: boolean; robot: boolean; hints: string }> {
  const space = board.ids.itemId();
  await board.api("maya.chen").post("../../spaces", { id: space, name: "Library friends" });
  const inAccount = await (async () => {
    await page.goto("/account");
    await expect(account(page).getByRole("heading", { name: "Your statistics" })).toBeVisible();
    await page.waitForLoadState("networkidle");
    return (await aiRegion(account(page)).count()) === 1;
  })();
  await page.goto(`/s/${space}/settings`);
  await expect(page.getByRole("heading", { name: "Members" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  const switches = await page.getByRole("switch").evaluateAll((all) => all.map((one) => one.getAttribute("aria-label") ?? ""));
  const spaceHint = await page.locator(".sm-ai-head [hidden]").allTextContents();

  await page.goto(`/b/${board.demo.board}`);
  await openCard(page, 1280);
  await page.waitForLoadState("networkidle");
  const check = (await card(page).locator(".sm-ai-check").count()) === 1;
  await page.getByRole("button", { name: "Add an argument for Yes" }).click();
  await expect(page.getByRole("form", { name: "New argument for Yes" })).toBeVisible();
  const robot = (await page.getByRole("button", { name: "AI draft" }).count()) === 1;
  await page.locator(".sm-head").getByRole("button", { name: "Settings" }).click();
  await expect(drawer(page)).toBeVisible();
  const inDrawer = (await aiRegion(drawer(page)).count()) === 1;
  return { account: inAccount, switches, drawer: inDrawer, check, robot, hints: [...spaceHint, ...(await drawer(page).locator(".sm-ai-head [hidden]").allTextContents())].join(" ") };
}

/** Makes the service answer as the version before December 21 does in production: it starts checks and no drafts. */
async function checksOnly(context: BrowserContext): Promise<void> {
  await context.route("**/api/config", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), ai: { checks: true, drafts: false } } });
  });
  await context.route("**/api/account/jobs", async (route) => {
    const response = await route.fetch();
    // JSON leaves out what is undefined, so the list has no draft prices, as that version's has none.
    await route.fulfill({ response, json: { ...(await response.json()), draftPrices: undefined, sketchPrices: undefined } });
  });
}

test.describe("in production with AI's queue", () => {
  test.use({ jobs: withAi("production") });

  test("K-04, K-02, K-03: every place shows its controls, as on staging", async ({ board }) => {
    await boardWithSource(board);
    const page = await board.open("maya.chen");
    const places = await placesWithAi(board, page);
    expect(places).toMatchObject({ account: true, switches: ["AI", "Evidence checks", "AI drafts"], drawer: true, check: true, robot: true });
    expect(places.hints).toContain("nobody can post an AI draft here");
    expect(places.hints).toContain("nobody can post an AI draft in them");
  });

  test("K-04, K-02, K-03: where the service starts checks and no drafts, checks and credits show, and nothing about drafts does", async ({ board }) => {
    await boardWithSource(board);
    const page = await board.open("maya.chen", { prepare: checksOnly });
    const places = await placesWithAi(board, page);
    expect(places).toMatchObject({ account: true, switches: ["AI", "Evidence checks"], drawer: true, check: true, robot: false });
    expect(places.hints).toContain("Steelman runs no AI on this steelman.");
    expect(places.hints).not.toContain("draft");
  });
});

test.describe("where AI is on, as on staging", () => {
  test.use({ jobs: withAi("staging") });

  test("K-04, K-02, K-03: every place shows its controls, as before", async ({ board }) => {
    await boardWithSource(board);
    const page = await board.open("maya.chen");
    const places = await placesWithAi(board, page);
    expect(places).toMatchObject({ account: true, switches: ["AI", "Evidence checks", "AI drafts"], drawer: true, check: true, robot: true });
    expect(places.hints).toContain("nobody can post an AI draft here");
    expect(places.hints).toContain("nobody can post an AI draft in them");
  });

  for (const width of WIDTHS) {
    test(`K-04, M-12: at ${width} px, a slow answer about AI never shows a page that then gains AI's controls or moves`, async ({ board }) => {
      await boardWithSource(board);
      await board.inDatabase((db) => db.transaction().execute((trx) => grantCredits(trx, { account: board.demo.people["maya.chen"], amount: 5, causedBy: null, at: board.clock.now() })));
      const page = await board.open("maya.chen", { width });
      let answer = () => {};
      await page.route("**/api/config", async (route) => {
        await new Promise<void>((resolve) => (answer = resolve));
        await route.fallback();
      });
      // What the main part of the page holds each time it changes, so a frame without AI's card can't be missed.
      await page.addInitScript(() => {
        const seen: string[] = [];
        Object.assign(window, { __drawn: seen });
        new MutationObserver(() => {
          const main = document.querySelector("main");
          if (main) seen.push(main.querySelector("#sm-account-title, .sm-head") ? "page" : "other");
        }).observe(document, { childList: true, subtree: true });
      });
      await page.goto(`/b/${board.demo.board}`);
      await expect(page.locator("header.sm-site")).toBeVisible();
      await page.waitForTimeout(300);
      // Nothing of the board is drawn before the answer.
      expect(await page.evaluate(() => (window as unknown as { __drawn: string[] }).__drawn)).toEqual([]);
      answer();
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await openCard(page, width);
      await expect(card(page).locator(".sm-ai-check")).toBeVisible();
    });
  }
});
