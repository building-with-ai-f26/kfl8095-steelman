// The terms page (M-11): readable signed out at /terms, at desktop width and
// at 375 px with no sideways scroll, clean in the accessibility scan, and
// reached from the sign-in card's sentence and the first page's footer, as
// the privacy page is reached from the footer (privacy.spec.ts, first-page.spec.ts).

import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./support/sign-in.ts";

const SECTIONS = [
  "Who can use Steelman",
  "Your account",
  "What you post",
  "Rules for taking part",
  "Reports and moderation",
  "AI",
  "Credits and payments",
  "Deleting content and accounts",
  "Suspending and ending accounts",
  "A class project",
  "Disclaimers",
  "Limits of liability",
  "Changes to these terms",
  "Law and disputes",
  "Questions",
];

for (const width of [1280, 375]) {
  test(`M-11 M-04 The terms are readable signed out at ${width} px, with no sideways scroll, and pass the accessibility scan`, async ({ site }) => {
    const page = await site.browse({ width });
    await page.goto("/terms");

    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Terms");
    await expect(page.getByText(/^Updated \w+ \d{1,2}, \d{4}$/)).toBeVisible();
    expect(await page.getByRole("heading", { level: 2 }).allTextContents()).toEqual(SECTIONS);
    await expect(page.locator("main")).toContainText("You must be at least 13 years old to use Steelman.");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);

    await page.locator("main").getByRole("link", { name: "privacy page" }).first().click();
    await expect(page).toHaveURL("/privacy");
  });
}

test("M-11 L-01 The sign-in card's Terms link opens the terms, and its Privacy Policy link opens the privacy page", async ({ site }) => {
  const page = await site.browse();
  await page.goto(site.boardPath);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sign in");
  const sentence = page.locator(".sm-auth-terms");
  await expect(sentence).toHaveText("By continuing, you agree to Steelman’s Terms and Privacy Policy.");

  await sentence.getByRole("link", { name: "Terms" }).click();
  await expect(page).toHaveURL("/terms");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Terms");

  await page.goBack();
  await page.locator(".sm-auth-terms").getByRole("link", { name: "Privacy Policy" }).click();
  await expect(page).toHaveURL("/privacy");
});

test("M-11 L-10 The first page's footer links to the terms beside the privacy page", async ({ site }) => {
  const page = await site.browse();
  await page.goto("/");
  const footer = page.getByRole("contentinfo");
  await expect(footer.getByRole("link", { name: "Privacy" })).toBeVisible();
  await footer.getByRole("link", { name: "Terms" }).click();
  await expect(page).toHaveURL("/terms");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Terms");
});
