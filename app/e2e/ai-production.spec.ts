// AI in production (K-02, K-03, K-04; the builder on December 21: "Okay let's
// deploy the AI material to prod."). A service whose environment is production
// and that has AI's queue shows what staging shows: Check, the drafts' robot,
// the switches, and the credits. A draft runs there from the form to the card.
// The test job, which runs a fake model, is never offered there. The fake model
// plays recorded answers: nothing searches the web or calls a model.

import type { Locator, Page } from "@playwright/test";
import { grantCredits } from "../server/src/credits.ts";
import { readPage, said } from "../server/test/runner/check-world.ts";
import { POLL_MS, expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";
import { find } from "./support/screen.ts";

const LEAD = "Sunday is the only free day for many people who work weekdays.";
/** What the fake model writes for a draft without sources (server/src/runner/fake-answers.ts fakeSketchAnswer). */
const SKETCH = "A short draft that the fake model wrote without any sources.";
const SURVEY = "https://example.org/survey";
const PAGES = { [SURVEY]: readPage(SURVEY) };

const card = (page: Page, wording: string): Locator => page.locator(".sm-card").filter({ has: page.locator(".sm-claim", { hasText: wording }) });

/** AI on for the demo board, the lead wording citing one source, and Jordan, a Contributor, with 12 credits. */
async function ready(board: TestBoard): Promise<void> {
  await board.api("maya.chen").put("ai", { on: true });
  const { version } = await find(board, LEAD);
  await board.api("maya.chen").post(`versions/${version}/sources`, { id: board.ids.itemId(), name: "The survey", locator: SURVEY, finding: "", backsUp: "", limits: "" });
  await board.inDatabase((db) => db.transaction().execute((trx) => grantCredits(trx, { account: board.demo.people.jordan_w, amount: 12, causedBy: null, at: board.clock.now() })));
}

const balanceOf = async (board: TestBoard): Promise<number> => ((await board.api("jordan_w").get("../../account/jobs")) as { balance: number }).balance;

test.describe("in production, with AI's queue", () => {
  test.use({ jobs: { environment: "production", check: { pages: PAGES, answers: [said("supports")] }, wordingDraft: { pages: PAGES }, argumentDraft: {} } });

  for (const width of [1280, 375]) {
    test(`K-02, K-03, K-04: at ${width} px, a wording shows Check, and a side's draft runs from its form to a card for 1 credit`, async ({ board }) => {
      await ready(board);
      const page = await board.open("jordan_w", { width });
      if (width === 375) await page.getByRole("tab", { name: /^Yes/ }).click();
      await card(page, LEAD).getByRole("button", { name: LEAD }).click();
      await expect(card(page, LEAD).locator(".sm-ai-check")).toBeVisible();

      await page.getByRole("button", { name: "Add an argument for Yes" }).click();
      await page.getByRole("form", { name: "New argument for Yes" }).getByRole("button", { name: "AI draft", exact: true }).click();
      const form = page.getByRole("form", { name: "AI draft of a new argument" });
      await expect(form.locator(".sm-ai-price")).toHaveText("1 credit");
      await form.locator(".sm-ai-start").click();
      await expect.poll(() => balanceOf(board)).toBe(11);
      await expect
        .poll(async () => {
          await page.clock.runFor(POLL_MS);
          return card(page, SKETCH).count();
        })
        .toBe(1);
    });
  }

  test("K-02, K-04: the Owner's settings have AI's switch and no Test job", async ({ board }) => {
    await ready(board);
    const page = await board.open("maya.chen");
    await page.locator(".sm-head").getByRole("button", { name: "Settings" }).click();
    const ai = page.getByRole("dialog", { name: "Settings" }).getByRole("region", { name: "AI", exact: true });
    await expect(ai.getByRole("switch")).toBeVisible();
    await expect(page.getByText("Test job")).toHaveCount(0);
  });
});
