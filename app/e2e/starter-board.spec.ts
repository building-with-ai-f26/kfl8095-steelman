// The steelman every new account starts with (M-09, E-03; the builder's
// decision of December 17), as a new person meets it: they sign up in the
// browser, find "Does a hot dog count as a sandwich?" on Home, and open it.

import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./support/sign-in.ts";
import type { SignInSite } from "./support/sign-in.ts";

const STARTER = "Does a hot dog count as a sandwich?";
const HINT = "The first arguments and votes here are from example people.";
/** Where a check of the pictures keeps them, when one is asked for. */
const PICTURES = process.env.STARTER_PICTURES;

/** Signs up from the sign-in card, as a new person does, and ends on Home. */
async function signUp(site: SignInSite, page: Page, name: string): Promise<void> {
  const email = `${name}@school.example.edu`;
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a code" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Check your email");
  await page.getByLabel("Code").fill(site.codeFor(email));
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByLabel("Username").fill(name);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("link", { name: STARTER })).toBeVisible();
}
const picture = async (page: Page, name: string) => {
  if (PICTURES) await page.screenshot({ path: `${PICTURES}/${name}.png`, fullPage: true });
};

for (const width of [1280, 375]) {
  test(`M-09, E-03: at ${width} px, a new person's first Home has the starter steelman, marked Example, and it opens with the best wording first and its sources`, async ({ site }) => {
    const page = await site.browse(width === 375 ? { phone: true } : { width });
    await signUp(site, page, `starter_${width}`);

    const post = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: STARTER }) });
    await expect(post).toContainText("You");
    await expect(post.getByRole("img", { name: HINT })).toHaveText("Example");
    await expect(page.getByText("No steelmen yet.")).toHaveCount(0);
    expect((await new AxeBuilder({ page }).analyze()).violations.map((violation) => violation.id)).toEqual([]);
    await picture(page, `home-${width}`);

    await page.getByRole("link", { name: STARTER }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(STARTER);
    const tag = page.getByRole("img", { name: HINT });
    await expect(tag).toHaveText("Example");
    await expect(page.getByRole("list", { name: "About this question" }).getByRole("button")).toHaveText("Invited only");

    // Example people voted on each side, both hints read well, and the reader's own controls aren't pressed (B-10). A
    // phone shows one side at a time.
    for (const [side, agree, hint] of [
      ["Yes", 6, "5 of 6 voters who agree say the strongest arguments are below. Agree first to vote."],
      ["No", 5, "3 of 5 voters who agree say the strongest arguments are below. Agree first to vote."],
    ] as const) {
      if (width === 375) await page.getByRole("tab", { name: new RegExp(`^${side}`) }).click();
      await expect(page.getByRole("button", { name: `I agree with the case for ${side}. ${agree} people agree with this case.` })).toHaveAttribute("aria-pressed", "false");
      const hexagon = page.locator(`button.hx[data-tooltip="${hint}"]`);
      await expect(hexagon).toBeVisible();
      await expect(hexagon).not.toHaveAttribute("data-answered");
      await picture(page, `steelman-${side.toLowerCase()}-${width}`);
    }
    if (width === 375) await page.getByRole("tab", { name: /^Yes/ }).click();

    // The wording that says it best leads, and its writer is plainly an example, with no profile to open.
    const best = page.locator(".sm-card").filter({ hasText: "A sandwich is a filling between slices of bread or inside a split roll." }).first();
    await expect(best).toBeVisible();
    await expect(best).toContainText("example.relish");
    await expect(page.getByRole("link", { name: /^example\./ })).toHaveCount(0);
    await picture(page, `steelman-${width}`);

    // Its evidence opens with the source and what the example people made of it.
    await best.getByRole("button", { name: "Expand card" }).click();
    const evidence = best.getByRole("region", { name: "Evidence and its assessment" });
    await expect(evidence).toContainText("Merriam-Webster");
    await picture(page, `steelman-evidence-${width}`);
    expect((await new AxeBuilder({ page }).analyze()).violations.map((violation) => violation.id)).toEqual([]);
  });
}
