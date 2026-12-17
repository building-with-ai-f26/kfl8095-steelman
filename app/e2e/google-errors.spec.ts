// L-01: what the sign-in card says when Google sends the browser back with an
// error. Only an email Google couldn't confirm says to use a code; any other
// failure, such as a sign-in that was interrupted, says to try again, and
// trying again works. Cancelling at Google and a suspended account keep their
// own answers (sign-in.spec.ts, suspended.spec.ts).

import type { Page } from "@playwright/test";
import { expect, test } from "./support/sign-in.ts";

const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const DIDNT_FINISH = "Google sign-in didn’t finish. Try again.";
const UNCONFIRMED = "Google couldn’t confirm your email. Use a code instead.";

test("L-01 After a Google sign-in that couldn't make the account, the card says to try again, and Continue with Google signs you in", async ({ site }) => {
  site.google.signedInAs({ sub: "109300000000000000053", email: "try.again@school.example.edu", emailVerified: true });
  const page = await site.browse();
  // Where Better Auth sends the browser when a second sign-in for the same new email loses the race to make the account.
  await page.goto(`${site.boardPath}?error=unable_to_create_user`);

  await expect(page.getByText(DIDNT_FINISH)).toBeVisible();
  await expect(page.getByText(UNCONFIRMED)).toHaveCount(0);
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(heading(page)).toHaveText("Choose a username");
});

test("L-01 After a Google answer that doesn't match the sign-in that asked for it, the card says to try again, and Continue with Google signs you in", async ({ site }) => {
  site.google.signedInAs({ sub: "109300000000000000054", email: "stale.answer@school.example.edu", emailVerified: true });
  const page = await site.browse();
  // A Google answer this browser never asked for, as a replayed or doubled callback is: the service sends it home with ?error=state_mismatch.
  await page.goto("/api/auth/callback/google?state=not-a-state-this-browser-has&code=fake-code-0");
  await expect(page).toHaveURL(`${site.origin}/`);

  await expect(page.getByText(DIDNT_FINISH)).toBeVisible();
  await expect(page.getByText(UNCONFIRMED)).toHaveCount(0);
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(heading(page)).toHaveText("Choose a username");
});

test("L-01 Google's own failure to confirm the email still says to use a code", async ({ site }) => {
  const page = await site.browse();
  for (const error of ["unable_to_get_user_info", "email_not_found", "email_not_verified"]) {
    await page.goto(`${site.boardPath}?error=${error}`);
    await expect(page.getByText(UNCONFIRMED), error).toBeVisible();
    await expect(page.getByText(DIDNT_FINISH), error).toHaveCount(0);
  }
});
