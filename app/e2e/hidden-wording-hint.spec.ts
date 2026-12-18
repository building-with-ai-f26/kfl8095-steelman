// The hidden wording's note tells a screen reader what pressing it does
// (J-02, rule 13; the second reader, December 17): its name is the note,
// "Removed by a moderator · Spam", and its description is a sentence that
// says pressing shows what it said, or hides it again once shown.

import { expect, test } from "./support/board.ts";
import { find } from "./support/screen.ts";

const LEAD = "Students need a quiet place to study before Monday exams.";

test("J-02: the note's description says pressing shows what the wording said, then that pressing hides it", async ({ board }) => {
  const { version } = await find(board, LEAD);
  await board.api("maya.chen").put(`versions/${version}/hidden`, { reason: "spam" });
  const owner = await board.open("maya.chen");
  const show = owner.locator(`[data-card="${version}"]`).getByRole("button", { name: "Removed by a moderator · Spam" });

  await expect(show).toHaveAccessibleDescription("Press to show what it said.");
  await show.click();
  await expect(show).toHaveAccessibleDescription("Press to hide what it said.");
});
