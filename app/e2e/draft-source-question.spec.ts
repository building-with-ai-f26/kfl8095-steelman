// The note on sources behind a "?" (the builder's note of Dec 16, M7-1; A-03,
// A-05): "Remove the 'You can add source links after you save' or maybe like
// hide it under a hoverable '?' icon". A new argument's draft and a new
// version's draft no longer print the sentence. A question mark at the
// footer's left, where the AI form has Search, shows it on hover, keyboard
// focus, and a press, through the same info button as the settings' hints
// (InfoHint), and ✓ is still described by it. Escape closes the bubble and
// leaves the draft open.
//
// Compared with credible products (AGENTS.md rule 12, from memory): GitHub's
// and Figma's forms put a help question mark beside the control it explains,
// with the help text in a tooltip; GOV.UK ties a hint to its control so a
// screen reader hears it with the control.

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import { row } from "./support/screen.ts";

const LEAD = "Sunday is the only free day for many people who work weekdays.";
const HINT = "You can add source links after you save.";
const bubble = (page: Page) => page.locator(".sm-info-bubble:not(:empty)");

async function expectQuestion(page: Page, form: Locator, save: string): Promise<void> {
  // Not printed on the card at rest.
  await expect(form.getByText(HINT).filter({ visible: true })).toHaveCount(0);
  const question = form.getByRole("button", { name: "About source links" });
  await expect(question.locator("svg.lucide-circle-help")).toHaveCount(1);
  // At the footer's left, on the line of ✕ and ✓.
  const [q, close] = await Promise.all([question.boundingBox(), form.getByRole("button", { name: "Close draft" }).boundingBox()]);
  expect(q!.x).toBeLessThan(close!.x);
  expect(Math.abs(q!.y + q!.height / 2 - (close!.y + close!.height / 2))).toBeLessThanOrEqual(1);
  await expect(form.getByRole("button", { name: save })).toHaveAccessibleDescription(HINT);

  // Hover.
  await question.hover();
  await expect(bubble(page)).toHaveText(HINT);
  await expect(bubble(page)).toBeInViewport();
  await page.mouse.move(0, 0);
  await expect(bubble(page)).toHaveCount(0);
  // Keyboard focus, then Escape closes it and the draft stays open.
  await question.focus();
  await expect(bubble(page)).toHaveText(HINT);
  await page.keyboard.press("Escape");
  await expect(bubble(page)).toHaveCount(0);
  await expect(form).toBeVisible();
  // A press announces it.
  await page.keyboard.press("Enter");
  await expect(bubble(page)).toHaveText(HINT);
  await expect(bubble(page)).toHaveAttribute("role", "status");
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  await page.keyboard.press("Escape");
}

for (const width of [1280, 375]) {
  test(`M7-1, A-03, A-05: at ${width} px, both written drafts keep the note on sources behind a question mark at the footer's left`, async ({ board }) => {
    const page = await board.open("maya.chen", { width });
    if (width < 860) await page.getByRole("tab", { name: /^Yes/ }).click();

    await page.getByRole("button", { name: "Add an argument for Yes" }).click();
    const idea = page.getByRole("form", { name: "New argument for Yes" });
    await expectQuestion(page, idea, "Add your argument");
    await idea.getByRole("button", { name: "Close draft" }).click();

    await row(page, LEAD).getByRole("button", { name: "Compare 2 wordings of this argument" }).click();
    await row(page, LEAD).getByRole("button", { name: "Suggest a better version" }).click();
    await expectQuestion(page, row(page, LEAD).getByRole("form", { name: "Suggest a version" }), "Add your version");
  });
}
