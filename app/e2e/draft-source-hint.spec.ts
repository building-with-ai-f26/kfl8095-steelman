// The builder's note after trying the app on Nov 29: a new argument's draft
// and a new version's draft say, in one small light line, that sources can be
// added after saving, since a card takes its sources only once it exists.
// GOV.UK's hint text is the model (from memory): grey, small, under the
// field, and read out with the control it explains.

import type { Locator } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import { row } from "./support/screen.ts";

const LEAD = "Sunday is the only free day for many people who work weekdays.";
const HINT = "You can add source links after you save.";

async function expectQuietHint(form: Locator): Promise<void> {
  const hint = form.getByText(HINT, { exact: true });
  await expect(hint).toBeVisible();
  const look = await hint.evaluate((element) => {
    const style = getComputedStyle(element);
    const quiet = getComputedStyle(document.querySelector("#steelman-study")!).getPropertyValue("--sm-quiet").trim();
    const probe = document.createElement("span");
    probe.style.color = quiet;
    document.body.append(probe);
    const quietColor = getComputedStyle(probe).color;
    probe.remove();
    return { size: parseFloat(style.fontSize), weight: Number(style.fontWeight), color: style.color, quietColor };
  });
  expect(look.size).toBeLessThanOrEqual(12);
  expect(look.weight).toBeLessThanOrEqual(400);
  expect(look.color).toBe(look.quietColor);
}

test("A-03, A-05: a new argument's draft and a new version's draft say in one quiet line that sources can be added after saving", async ({ board }) => {
  const page = await board.open("maya.chen");

  await page.getByRole("button", { name: "Add an argument for Yes" }).click();
  const idea = page.getByRole("form", { name: "New argument for Yes" });
  await expectQuietHint(idea);
  // Read out with the button that saves it, as GOV.UK ties a hint to its field.
  await expect(idea.getByRole("button", { name: "Add your argument" })).toHaveAccessibleDescription(HINT);
  await idea.getByRole("button", { name: "Close draft" }).click();

  await row(page, LEAD).getByRole("button", { name: "Compare 2 wordings of this argument" }).click();
  await row(page, LEAD).getByRole("button", { name: "Suggest a better version" }).click();
  const draft = row(page, LEAD).getByRole("form", { name: "Suggest a version" });
  await expectQuietHint(draft);
  await expect(draft.getByRole("button", { name: "Add your version" })).toHaveAccessibleDescription(HINT);
});
