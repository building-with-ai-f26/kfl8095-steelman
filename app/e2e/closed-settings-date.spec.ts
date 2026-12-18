// Settings doesn't show an old closing date beside "Closed" (I-05; the class
// simulation of December 17): the professor set the board to close on Dec 22,
// closed it now on Dec 17, and Timing still showed "Closes 12/22/2026" above
// "Closed Dec 17". While the board is closed, Timing shows only "Closed" and
// Reopen; a closing time still ahead comes back with Reopen, as Google Forms
// shows its schedule only while it takes responses (from memory).

import type { Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";

test.use({ timezoneId: "America/New_York" });

const panel = (page: Page) => page.getByRole("dialog", { name: "Settings" });
const timing = (page: Page) => panel(page).getByRole("region", { name: "Timing" });

for (const width of [1280, 375]) {
  test(`I-05: at ${width} px, closed by hand with a closing time still ahead, Timing shows only Closed and Reopen, and Reopen brings the time back`, async ({ board }) => {
    await board.api("maya.chen").put("closing", { closesAt: "2026-11-22T16:45:00Z" });
    await board.api("maya.chen").put("closed", {});
    const owner = await board.open("maya.chen", { width });
    await owner.locator(".sm-head").getByRole("button", { name: "Settings" }).click();

    await expect(timing(owner)).toContainText("Closed Nov 16");
    await expect(timing(owner).getByLabel("Closing date", { exact: true })).toHaveCount(0);
    await expect(timing(owner)).not.toContainText("Closes");

    await timing(owner).getByRole("button", { name: "Reopen" }).click();
    await expect(timing(owner).getByLabel("Closing date", { exact: true })).toHaveValue("2026-11-22");
    await expect(timing(owner)).toContainText("Closes");
  });
}
