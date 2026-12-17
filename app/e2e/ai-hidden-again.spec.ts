// What the page does when its question about AI fails or comes late (K-04,
// after the second reader of Dec 17). A failed answer is asked again after 1,
// 2, 4, and 8 seconds, and again on Try again; an answer that comes late and
// says AI is on still turns it on, since losing Check and the drafts without a
// word is worse than controls that appear late; and where AI is off, nothing
// of it ever shows. Also: a sign-in through the real screens where AI is off,
// and a purchase list that couldn't be read.

import type { BrowserContext, Page, Route } from "@playwright/test";
import { aiWords, expectNoAi } from "./support/ai-words.ts";
import { expect, test } from "./support/board.ts";
import { QUESTION, signInByCode, test as signIn } from "./support/sign-in.ts";

const account = (page: Page) => page.getByRole("region", { name: "Your account" });
const aiCard = (page: Page) => account(page).getByRole("region", { name: "AI", exact: true });

/** Your account, read to its end. */
async function accountRead(page: Page, timeout = 5_000): Promise<void> {
  await expect(account(page).getByRole("heading", { name: "Your statistics" })).toBeVisible({ timeout });
  await page.waitForLoadState("networkidle");
}

/** Answers the first question about AI with `first`, and every later one as the service does. */
const firstAnswer = (first: (route: Route) => Promise<void> | void) => async (context: BrowserContext) => {
  let asked = 0;
  await context.route("**/api/config", (route) => (asked++ === 0 ? first(route) : route.fallback()));
};
const failsOnce = firstAnswer((route) => route.fulfill({ status: 503, body: "" }));
/** Holds the first answer until the test lets it go, and at least 6 seconds. */
function heldLate(): { prepare: (context: BrowserContext) => Promise<void>; release(): void } {
  let release = () => {};
  const released = new Promise<void>((done) => (release = done));
  return {
    release: () => release(),
    prepare: firstAnswer(async (route) => {
      await Promise.all([released, new Promise((done) => setTimeout(done, 6_000))]);
      await route.fallback();
    }),
  };
}

/** The first answer's 503 is the browser's own console error, which these tests ask for. */
const forgetTheRefusal = (errors: string[]) => errors.splice(0, errors.length, ...errors.filter((error) => !error.includes("status of 503")));

for (const shown of [true, false]) {
  const where = shown ? "where AI is on" : "where AI is off";
  test.describe(where, () => {
    test.use({ aiShown: shown });

    test(`K-04: ${where}, a question about AI that fails once is asked again, and the page shows AI exactly ${shown ? "as on staging" : "as in production"}`, async ({ board }) => {
      const page = await board.open("maya.chen", { at: "/account", prepare: failsOnce });
      await accountRead(page);
      if (shown) await expect(aiCard(page)).toBeVisible();
      else expect(await aiWords(page)).toEqual([]);
      forgetTheRefusal(board.errors);
    });

    test(`K-04: ${where}, an answer six seconds late ${shown ? "still turns AI on" : "leaves the page without AI"}`, async ({ board }) => {
      test.slow();
      const late = heldLate();
      const page = await board.open("maya.chen", { at: "/account", prepare: late.prepare });
      // After five seconds the page is drawn without AI.
      await expect(account(page).getByRole("heading", { name: "Your statistics" })).toBeVisible({ timeout: 10_000 });
      await page.waitForTimeout(500);
      expect(await aiWords(page)).toEqual([]);
      late.release();
      if (shown) await expect(aiCard(page)).toBeVisible({ timeout: 10_000 });
      else {
        await page.waitForResponse((response) => response.url().endsWith("/api/config"), { timeout: 10_000 }).catch(() => {});
        await page.waitForTimeout(500);
        expect(await aiWords(page)).toEqual([]);
      }
    });
  });
}

for (const shown of [true, false]) {
  const where = shown ? "where AI is on" : "where AI is off";
  signIn.describe(where, () => {
    signIn.use({ aiShown: shown });

    signIn(`K-04, L-01: ${where}, after Steelman couldn't be reached at all, Try again asks about AI again`, async ({ site }) => {
      const page = await site.browse();
      await signInByCode(site, page, "robin@school.example.edu", "robin_n");
      await page.clock.install();
      let tries = 0;
      await page.context().route("**/api/config", (route) => (tries++, route.abort()));
      await page.context().route("**/api/auth/get-session", (route) => route.abort());
      await page.goto("/account");
      await expect(page.getByRole("heading", { name: "Couldn’t reach Steelman" })).toBeVisible();
      // Every question about AI is asked and fails, 1, 2, 4, and 8 seconds apart: five tries, and then no more.
      await expect.poll(async () => (await page.clock.runFor(1_000), tries), { timeout: 30_000 }).toBe(5);
      await page.clock.runFor(30_000);
      expect(tries).toBe(5);
      await page.context().unroute("**/api/config");
      await page.context().unroute("**/api/auth/get-session");
      await page.getByRole("button", { name: "Try again" }).click();
      await accountRead(page);
      if (shown) await expect(aiCard(page)).toBeVisible();
      else expect(await aiWords(page)).toEqual([]);
      site.errors.splice(0, site.errors.length, ...site.errors.filter((error) => !error.includes("ERR_FAILED")));
    });
  });
}

signIn.describe("where AI is off, through the real sign-in screens", () => {
  signIn.use({ aiShown: false });

  for (const width of [1280, 375]) {
    signIn(`K-04, L-01: at ${width} px, signing in with an emailed code says nothing of AI or credits on the way, nor on the first pages after`, async ({ site }) => {
      const page = await site.browse({ width });
      const email = `pat.${width}@school.example.edu`;
      await page.goto("/sign-in");
      await expect(page.getByLabel("Email")).toBeVisible();
      await expectNoAi(page, "the sign-in card");
      await page.getByLabel("Email").fill(email);
      await page.getByRole("button", { name: "Email me a code" }).click();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Check your email");
      await expectNoAi(page, "Check your email");
      await page.getByLabel("Code").fill(site.codeFor(email));
      await page.getByRole("button", { name: "Sign in" }).click();
      // Signing up writes the starter steelman, which takes a while on a busy machine.
      await expect(page.getByLabel("Username")).toBeVisible({ timeout: 15_000 });
      await expectNoAi(page, "Choose a username");
      await page.getByLabel("Username").fill(`pat_${width}`);
      await page.getByRole("button", { name: "Continue" }).click();

      await expect(page.getByText("Does a hot dog count as a sandwich?").first()).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expectNoAi(page, "Home after signing up");
      await page.goto(site.boardPath);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(QUESTION);
      await expectNoAi(page, "the first steelman opened");
      await page.goto("/account");
      await accountRead(page);
      await expectNoAi(page, "Your account");
    });
  }
});

test.describe("where AI is off, for someone with a purchase whose purchases can't be read", () => {
  test.use({ aiShown: false, payments: true });

  test("K-04: Purchases says it couldn't read them, and Try again brings back the purchase and its Refund", async ({ board }) => {
    const started = (await board.api("omar_h").post("../../account/purchases", { pack: "pack10" })) as { purchase: string };
    await board.payPurchase(started.purchase);
    const page = await board.open("omar_h", { at: "/account", prepare: (context) => context.route("**/api/account/purchases", (route) => route.fulfill({ status: 500, body: "" })) });
    const purchases = account(page).getByRole("region", { name: "Purchases" });
    await expect(purchases.getByText("Steelman couldn’t read your purchases.")).toBeVisible();
    await expect(aiCard(page)).toHaveCount(0);

    await page.context().unroute("**/api/account/purchases");
    await purchases.getByRole("button", { name: "Try again" }).click();
    await expect(purchases.getByRole("button", { name: /^Refund/ })).toBeVisible();
    await expect(purchases.getByText("Steelman couldn’t read your purchases.")).toHaveCount(0);
    board.errors.splice(0, board.errors.length, ...board.errors.filter((error) => !error.includes("status of 500")));
  });
});
