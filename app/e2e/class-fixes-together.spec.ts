// The class simulation's fixes with the question's context (I-09), together on
// one board (J-02, M-03, I-05; December 17): with three sides at 1280 px, the
// Owner opens Settings, which lies over the board without squeezing it, writes
// the context in its new field, and closes the board. The context's chevron
// shows under the question, a hidden wording still shows only its note until
// pressed, and Timing shows only Closed with Reopen. On a phone the same
// Settings holds the Context field and the closed Timing.

import type { Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import { find } from "./support/screen.ts";

const LINS = "Students need a quiet place to study before Monday exams.";
const CONTEXT = "Read chapters 3–4 of Urban Mobility before class.";

const panel = (page: Page) => page.getByRole("dialog", { name: "Settings" });
const narrowestClaim = (page: Page) => page.locator(".sm-board .sm-claim").evaluateAll((claims) => Math.min(...claims.map((claim) => claim.getBoundingClientRect().width)));

for (const width of [1280, 375]) {
  test(`I-09, J-02, M-03, I-05: at ${width} px, Settings' Context field, the drawer over three sides, a hidden wording's note, and a closed board's Timing work together`, async ({ board }) => {
    await board.api("maya.chen").post("options", { id: board.ids.itemId(), name: "Pilot it on a few Sundays first" });
    const { version } = await find(board, LINS);
    await board.api("maya.chen").put(`versions/${version}/hidden`, { reason: "offtopic" });
    const owner = await board.open("maya.chen", { width });
    await owner.goto(`/b/${board.demo.board}/v/${version}`);
    const card = owner.locator(`[data-card="${version}"]`);
    await expect(card.locator(".sm-removed-note")).toHaveText("Removed by a moderator · Off-topic");

    await owner.locator(".sm-head").getByRole("button", { name: "Settings" }).click();
    await expect(panel(owner)).toBeVisible();
    if (width === 1280) expect(await narrowestClaim(owner)).toBeGreaterThanOrEqual(160);

    await panel(owner).getByRole("textbox", { name: "Context" }).fill(CONTEXT);
    await panel(owner).getByRole("textbox", { name: "Context" }).blur();
    const timing = panel(owner).getByRole("region", { name: "Timing" });
    await timing.getByRole("button", { name: "Close now" }).click();
    await expect(timing.getByRole("button", { name: "Reopen" })).toBeVisible();
    await expect(timing).not.toContainText("Closes");
    await expect(panel(owner).getByRole("textbox", { name: "Context" })).toHaveValue(CONTEXT);
    await panel(owner).getByRole("button", { name: "Close settings" }).click();

    const toggle = owner.locator(".sm-head").getByRole("button", { name: "Context" });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await expect(owner.locator("#sm-question-context-text")).toHaveText(CONTEXT);

    await expect(owner.getByText(LINS)).toHaveCount(0);
    await card.getByRole("button", { name: "Removed by a moderator · Off-topic" }).click();
    await expect(card.locator(".sm-removed-claim")).toHaveText(LINS);
    expect((await board.api("maya.chen").snapshot()).board.context).toBe(CONTEXT);
  });
}
