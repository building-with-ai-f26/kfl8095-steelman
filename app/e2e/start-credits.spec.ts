// The credits every new account starts with (K-04, L-01; the builder's
// decision of December 17), as a new person sees them: they sign up in the
// browser, open their account page, and find 25 credits and where they came
// from. Nothing announces them.

import AxeBuilder from "@axe-core/playwright";
import { expect, signInByCode, test } from "./support/sign-in.ts";

for (const width of [1280, 375]) {
  test(`K-04, L-01: at ${width} px, a new person's account page shows 25 credits and says where they came from`, async ({ site }) => {
    const page = await site.browse({ width });
    await signInByCode(site, page, "new.person@school.example.edu", "new_person");
    await page.goto("/account");

    const card = page.getByRole("region", { name: "Your account" }).getByRole("region", { name: "AI", exact: true });
    await expect(card.locator(".sm-rrow-value")).toHaveText("25");
    const lines = card.getByRole("list", { name: "Credit history" }).getByRole("listitem");
    await expect(lines).toHaveCount(1);
    await expect(lines.first()).toContainText("Gift");
    await expect(lines.first()).toContainText("+25");
    await expect(lines.first()).toContainText("Steelman gave you 25 free credits to start with.");
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations.map((violation) => violation.id)).toEqual([]);
  });
}
