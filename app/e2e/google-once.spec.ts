// L-01: Continue with Google starts one Google sign-in, however often it is
// pressed while that one starts. Pressed twice, it once started two, and the
// second could fail to make the account the first was making ("unable to create
// user"; the report of December 17). The button is busy until the page leaves
// for Google, as Google's own sign-in button and GitHub's Primer loading button
// are, and is ready again if Google can't be reached.

import type { Page } from "@playwright/test";
import { QUESTION, expect, test } from "./support/sign-in.ts";

const heading = (page: Page) => page.getByRole("heading", { level: 1 });

test("L-01 A double click on Continue with Google starts one Google sign-in and signs you in", async ({ site }) => {
  site.google.signedInAs({ sub: "109300000000000000051", email: "twice.clicked@school.example.edu", emailVerified: true });
  const page = await site.browse();
  const starts: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/auth/sign-in/social") starts.push(request.url());
  });
  // A slow network: the answer that sends the browser to Google takes a moment.
  await page.route("**/api/auth/sign-in/social", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 500));
    await route.continue();
  });
  await page.goto(site.boardPath);

  const google = page.getByRole("button", { name: "Continue with Google" });
  await google.dblclick();
  await expect(google).toBeDisabled();
  await expect(heading(page)).toHaveText("Choose a username");
  expect(starts).toHaveLength(1);
  await page.getByLabel("Username").fill("twice_clicked");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(heading(page)).toHaveText(QUESTION);
  expect(starts).toHaveLength(1);
});

test("L-01 When Google sign-in can't start, Continue with Google is ready again and the next press works", async ({ site }) => {
  site.google.signedInAs({ sub: "109300000000000000052", email: "second.try@school.example.edu", emailVerified: true });
  const page = await site.browse();
  await page.goto(site.boardPath);
  // The first press can't reach the service.
  await page.route("**/api/auth/sign-in/social", (route) => route.abort(), { times: 1 });

  const google = page.getByRole("button", { name: "Continue with Google" });
  await google.click();
  await expect(page.getByText("Google sign-in isn’t available. Use a code instead.")).toBeVisible();
  await expect(google).toBeEnabled();
  site.errors.length = 0;

  await google.click();
  await expect(heading(page)).toHaveText("Choose a username");
});
