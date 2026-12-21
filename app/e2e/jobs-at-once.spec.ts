// The most AI jobs one person may have at once (K-04, K-02; the builder's
// decision of December 21). A person who already has 3 jobs queued presses
// Check: the service refuses the start, the card says why in its status
// line, which a screen reader announces, and the credit stays. Once one of
// their jobs is stopped, the same press starts the check.

import type { Locator, Page } from "@playwright/test";
import { grantCredits } from "../server/src/credits.ts";
import { startJob, stopJob } from "../server/src/runner/jobs.ts";
import { readPage, said } from "../server/test/runner/check-world.ts";
import { expect, test } from "./support/board.ts";
import { find } from "./support/screen.ts";

const LEAD = "Sunday is the only free day for many people who work weekdays.";
const SURVEY = "https://example.org/survey";
const SAID = "You can have 3 AI jobs running at once. Try again when one finishes.";

test.use({ jobs: { environment: "staging", script: "hold", check: { pages: { [SURVEY]: readPage(SURVEY) }, answers: [said("supports")] } } });

const card = (page: Page): Locator => page.locator(".sm-card").filter({ has: page.locator(".sm-claim", { hasText: LEAD }) });
const evidence = (page: Page): Locator => card(page).getByRole("region", { name: "Evidence and its assessment" });

for (const width of [1280, 375]) {
  test(`K-04, K-02: at ${width} px, Check with 3 jobs already queued says the limit in its status line, costs nothing, and works once one ends`, async ({ board }) => {
    const jordan = board.demo.people.jordan_w;
    await board.api("maya.chen").put("ai", { on: true });
    const { version } = await find(board, LEAD);
    await board.api("maya.chen").post(`versions/${version}/sources`, { id: board.ids.itemId(), name: "Survey", locator: SURVEY, finding: "", backsUp: "", limits: "" });
    const [first] = await board.inDatabase(async (db) => {
      await db.transaction().execute((trx) => grantCredits(trx, { account: jordan, amount: 5, causedBy: null, at: board.clock.now() }));
      const jobs: string[] = [];
      for (let n = 0; n < 3; n++) {
        const started = await startJob({ db, clock: board.clock, ids: board.ids }, { kind: "test", board: board.demo.board, person: jordan }, () => {});
        if (started.status !== "started") throw new Error(`The start was refused: ${JSON.stringify(started)}`);
        jobs.push(started.job.job);
      }
      return jobs;
    });
    const balance = () => board.inDatabase(async (db) => (await db.selectFrom("credit_account").select("balance").where("account_id", "=", jordan).executeTakeFirstOrThrow()).balance);

    const page = await board.open("jordan_w", { width });
    if (width === 375) await page.getByRole("tab", { name: /^Yes/ }).click();
    await card(page).getByRole("button", { name: LEAD }).click();
    const check = evidence(page).locator(".sm-ai-check");
    const line = evidence(page).locator(".sm-evcheck-said");
    await expect(line).toHaveRole("status");
    await expect(line).toHaveText("");

    await check.click();
    await expect(line).toHaveText(SAID);
    await expect(check).toBeVisible();
    // The browser itself logs a refused request. This one is expected, and any other error still fails the test.
    await expect.poll(() => board.errors.length).toBe(1);
    expect(board.errors.splice(0)[0]).toContain("429");
    expect(await balance()).toBe(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);

    await board.inDatabase((db) => stopJob({ db, clock: board.clock }, first!, jordan));
    await check.click();
    await expect(line).toHaveText("");
    // One credit came back from the stopped job, and the check took one.
    await expect.poll(balance).toBe(2);
    const kinds = await board.inDatabase((db) => db.selectFrom("ai_job").select("kind").where("asked_by", "=", jordan).where("state", "in", ["queued", "running"]).execute());
    expect(kinds.map((job) => job.kind).sort()).toEqual(["check", "test", "test"]);
  });
}
