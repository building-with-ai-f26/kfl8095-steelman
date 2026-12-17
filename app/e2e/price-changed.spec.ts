// A start whose button showed an old price (K-04, M4j-5; the second reader's
// finding). The job list is read only now and then, so after a reprice Start
// can still show the old price. Start sends the price it showed; the service
// refuses a start whose price moved, spends nothing, and answers the price
// now. The form then reads the job list again, so Start shows the new price,
// and says one sentence where the person pressed. As a shop's basket does when
// a price changes before checkout (Amazon and GOV.UK's "There is a problem"
// pattern, both from memory), the person sees the new price before anything
// is charged.

import type { Locator, Page } from "@playwright/test";
import { grantCredits } from "../server/src/credits.ts";
import { expect, test } from "./support/board.ts";
import type { JobsOption, TestBoard } from "./support/board.ts";

const LEAD = "Sunday is the only free day for many people who work weekdays.";
const SAID = "The price is now 2 credits, so Steelman spent nothing.";

const drafts: JobsOption = { environment: "staging", wordingDraft: {}, argumentDraft: {} };
const leadRow = (page: Page): Locator => page.locator(".sm-idea").filter({ has: page.locator(".sm-claim", { hasText: LEAD }) }).first();
const aiForm = (page: Page): Locator => page.getByRole("form", { name: "AI draft of a clearer wording" });
const start = (page: Page): Locator => aiForm(page).locator(".sm-ai-start");

async function balanceOf(board: TestBoard): Promise<number> {
  return ((await board.api("jordan_w").get("../../account/jobs")) as { balance: number }).balance;
}

test.use({ jobs: drafts });

test("M4j-5, K-04: Start with an old price is refused and spends nothing, says the price now, and then shows it", async ({ board }) => {
  await board.api("maya.chen").put("ai", { on: true });
  await board.inDatabase((db) => db.transaction().execute((trx) => grantCredits(trx, { account: board.demo.people.jordan_w, amount: 12, causedBy: null, at: board.clock.now() })));
  const page = await board.open("jordan_w", { width: 1280 });
  await leadRow(page).getByRole("button", { name: "Compare 2 wordings of this argument" }).click();
  await leadRow(page).locator(".sm-track").getByRole("button", { name: "Suggest a better version" }).click();
  await page.getByRole("form", { name: "Suggest a version" }).getByRole("button", { name: "AI draft", exact: true }).click();
  await expect(aiForm(page).locator(".sm-ai-price")).toHaveText("1 credit");

  // A reprice moves the draft without sources to 2 credits while the form is open.
  await board.inDatabase((db) =>
    db
      .insertInto("ai_price")
      .values({ kind: "wording_sketch", credits: 2, cost_cap_usd: "0.18", effective_at: board.clock.now(), multiple: "2.9", reason: "raise", paused: false, created_at: board.clock.now() })
      .execute(),
  );
  await start(page).click();
  await expect(aiForm(page)).toContainText(SAID);
  await expect(aiForm(page).locator(".sm-ai-price")).toHaveText("2 credits");
  expect(await balanceOf(board)).toBe(12);
  // The 409 is the refusal the form shows, not a fault.
  board.errors.splice(0);

  // Pressed again, at the price it now shows, the draft starts and costs 2 credits.
  await start(page).click();
  await expect(aiForm(page)).toHaveCount(0);
  await expect.poll(() => balanceOf(board)).toBe(10);
});
