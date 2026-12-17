// The notice of a rise (K-04, M4j-7; plans/build-plan.md, M4j, "The notice in
// the app"). In the 30 days before a raise takes effect, the action's Start
// button adds one sentence to its hint, and the account page's Credits card
// shows the same sentence with a calendar. The face keeps the old price until
// the date, and on the date it shows the new one and the sentence is gone.
// GitHub's Copilot docs announce a change of rate as one dated sentence that
// names the feature and its new rate, and Adobe shows a feature's credits by
// its button; the sentence does both, and nothing else is added.

import { mkdir } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { grantCredits } from "../server/src/credits.ts";
import { expect, test } from "./support/board.ts";
import type { JobsOption, TestBoard } from "./support/board.ts";

const LEAD = "Sunday is the only free day for many people who work weekdays.";
const DAY = 86_400_000;
/** 20 days after the service's noon on November 16. */
const NOTICE = "AI wording without Search will cost 2 credits from December 6.";
const SHOTS = process.env.M4J_SHOTS;

const drafts: JobsOption = { environment: "staging", wordingDraft: {}, argumentDraft: {} };
const leadRow = (page: Page): Locator => page.locator(".sm-idea").filter({ has: page.locator(".sm-claim", { hasText: LEAD }) }).first();
const track = (page: Page): Locator => leadRow(page).locator(".sm-track");
const aiForm = (page: Page): Locator => page.getByRole("form", { name: "AI draft of a clearer wording" });
const start = (page: Page): Locator => aiForm(page).locator(".sm-ai-start");
const price = (page: Page): Locator => aiForm(page).locator(".sm-ai-price");
const aiGroup = (page: Page): Locator => page.getByRole("region", { name: "Your account" }).getByRole("region", { name: "AI", exact: true });
const cardNotice = (page: Page): Locator => aiGroup(page).locator(".sm-price-notice");

async function cleanScan(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);
}

async function ready(board: TestBoard): Promise<void> {
  await board.api("maya.chen").put("ai", { on: true });
  await board.inDatabase((db) => db.transaction().execute((trx) => grantCredits(trx, { account: board.demo.people.jordan_w, amount: 12, causedBy: null, at: board.clock.now() })));
  // The reprice raised the draft without sources from 1 credit to 2, taking effect in 20 days.
  await board.inDatabase((db) =>
    db
      .insertInto("ai_price")
      .values({ kind: "wording_sketch", credits: 2, cost_cap_usd: "0.18", effective_at: new Date(board.clock.now().getTime() + 20 * DAY), multiple: "2.9", reason: "raise", paused: false, created_at: board.clock.now() })
      .execute(),
  );
}

async function openAi(page: Page, width: number): Promise<void> {
  if (width === 375) await page.getByRole("tab", { name: /^Yes/ }).click();
  await leadRow(page).getByRole("button", { name: "Compare 2 wordings of this argument" }).click();
  await track(page).getByRole("button", { name: "Suggest a better version" }).click();
  await page.getByRole("form", { name: "Suggest a version" }).getByRole("button", { name: "AI draft", exact: true }).click();
  await expect(aiForm(page)).toBeVisible();
}

async function shot(page: Page, name: string, width: number): Promise<void> {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}-${width}.png`, fullPage: false });
}

test.describe("a rise waiting", () => {
  test.use({ jobs: drafts });

  for (const width of [1280, 375]) {
    test(`M4j-7, K-04: at ${width} px, Start's hint and the Credits card say the rise, the face keeps the old price, and on the date the face shows the new one and the sentence is gone`, async ({ board }) => {
      await ready(board);
      const page = await board.open("jordan_w", { width });
      await openAi(page, width);

      await expect(price(page)).toHaveText("1 credit");
      await expect(start(page)).toHaveAttribute("data-tooltip", NOTICE);
      await expect(start(page)).toHaveAccessibleDescription(NOTICE);
      await start(page).hover();
      await cleanScan(page);
      await shot(page, "start-hint", width);
      // Search on is the researched draft, which has no rise waiting.
      await aiForm(page).getByRole("switch", { name: "Search", exact: true }).click();
      await expect(price(page)).toHaveText("10 credits");
      await expect(start(page)).toHaveAttribute("data-tooltip", "Start");

      await page.goto("/account");
      await expect(cardNotice(page)).toHaveText(NOTICE);
      await expect(cardNotice(page).locator("svg.lucide-calendar")).toHaveCount(1);
      await cleanScan(page);
      await shot(page, "credits-card-notice", width);

      board.clock.advance(20 * DAY);
      await page.goto("/account");
      await expect(aiGroup(page).locator(".sm-credits")).toBeVisible();
      await expect(cardNotice(page)).toHaveCount(0);
      const later = await board.open("jordan_w", { width });
      await openAi(later, width);
      await expect(price(later)).toHaveText("2 credits");
      await expect(start(later)).toHaveAttribute("data-tooltip", "Start");
    });
  }
});

test.describe("no rise waiting", () => {
  test.use({ jobs: drafts });

  test("M4j-7, K-04: with no raise waiting, Start has no hint and the Credits card has no notice", async ({ board }) => {
    await board.api("maya.chen").put("ai", { on: true });
    const page = await board.open("jordan_w");
    await openAi(page, 1280);
    await expect(price(page)).toHaveText("1 credit");
    await expect(start(page)).toHaveAttribute("data-locked", "");
    // jordan_w has no credits, so the hint is the lock's sentence alone.
    await expect(start(page)).toHaveAttribute("data-tooltip", "You’re out of AI credits.");
    await page.goto("/account");
    await expect(aiGroup(page).locator(".sm-credits")).toBeVisible();
    await expect(cardNotice(page)).toHaveCount(0);
  });
});
