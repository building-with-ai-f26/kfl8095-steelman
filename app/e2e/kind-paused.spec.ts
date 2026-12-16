// An action switched off mid-flow (K-04, M4j-8). A person has the AI form
// open when the weekly reprice switches the draft without sources off because
// it loses money. Start is refused with one plain sentence, nothing is spent,
// and the form then offers only what is still on. The fake model is never
// asked.

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { grantCredits } from "../server/src/credits.ts";
import { expect, test } from "./support/board.ts";
import type { JobsOption } from "./support/board.ts";

const LEAD = "Sunday is the only free day for many people who work weekdays.";
const PAUSED = "Steelman has turned this AI draft off for now, and your credits are untouched.";
const drafts: JobsOption = { environment: "staging", wordingDraft: {}, argumentDraft: {} };
const leadRow = (page: Page): Locator => page.locator(".sm-idea").filter({ has: page.locator(".sm-claim", { hasText: LEAD }) }).first();
const aiForm = (page: Page): Locator => page.getByRole("form", { name: "AI draft of a clearer wording" });

test.use({ jobs: drafts });

for (const width of [1280, 375]) {
  test(`M4j-8, K-04: at ${width} px, a draft switched off while its form is open is refused with one sentence, spends nothing, and leaves only what is on`, async ({ board }) => {
    await board.api("maya.chen").put("ai", { on: true });
    await board.inDatabase((db) => db.transaction().execute((trx) => grantCredits(trx, { account: board.demo.people.jordan_w, amount: 12, causedBy: null, at: board.clock.now() })));
    const page = await board.open("jordan_w", { width });
    if (width === 375) await page.getByRole("tab", { name: /^Yes/ }).click();
    await leadRow(page).getByRole("button", { name: "Compare 2 wordings of this argument" }).click();
    await leadRow(page).locator(".sm-track").getByRole("button", { name: "Suggest a better version" }).click();
    await page.getByRole("form", { name: "Suggest a version" }).getByRole("button", { name: "AI draft", exact: true }).click();
    await expect(aiForm(page).locator(".sm-ai-start")).toHaveText("Start · 1 credit");

    // The reprice switches the draft without sources off while the form is open.
    await board.inDatabase((db) =>
      db.insertInto("ai_price").values({ kind: "wording_sketch", credits: 1, cost_cap_usd: "0.09", effective_at: board.clock.now(), multiple: "0.8", reason: "pause", paused: true, created_at: board.clock.now() }).execute(),
    );
    await aiForm(page).locator(".sm-ai-start").click();

    await expect(aiForm(page).getByRole("status")).toHaveText(PAUSED);
    await expect(aiForm(page).locator(".sm-ai-start")).toHaveText("Start · 10 credits");
    await expect(aiForm(page).getByRole("button", { name: "Search", exact: true })).toHaveCount(0);
    expect(((await board.api("jordan_w").get("../../account/jobs")) as { balance: number; running: unknown[]; paused: string[] }).balance).toBe(12);
    expect(((await board.api("jordan_w").get("../../account/jobs")) as { running: unknown[] }).running).toEqual([]);
    // The refused start's 409 is the browser's only console line, as buy-credits.spec.ts allows for its refusals.
    expect(board.errors.splice(0).every((error) => /status of 409/.test(error))).toBe(true);
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations.map((v) => v.id)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);
  });
}
