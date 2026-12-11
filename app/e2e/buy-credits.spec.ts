// Buying credits, purchases, and Refund on the account page (K-04, M4d-7;
// plans/ai-buildout.md §5 and §7). Where buying is on, the AI group gains the
// packs as choices and a Buy credits button under the balance, which sends
// the browser to Stripe's page (here the fake's address, answered by the
// test). Back on the success address the page says Stripe is confirming the
// payment until the purchase is paid, then what was added; back on the
// cancel address it says nothing was charged. Under the usage list,
// Purchases lists each one, and Refund asks first. Where buying is off there
// is no Buy control and no Purchases list. The service's Stripe is the fake
// (server/src/payments/stripe.ts), and the test sends its signed event.

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page, Route } from "@playwright/test";
import { grantCredits, spendCredits } from "../server/src/credits.ts";
import { expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";

const CHECKOUT = "https://checkout.stripe.test/";
const aiGroup = (page: Page): Locator => page.getByRole("region", { name: "Your account" }).getByRole("region", { name: "AI", exact: true });
const balance = (page: Page): Locator => aiGroup(page).locator(".sm-credits > .sm-rrow .sm-rrow-value");
const buyButton = (page: Page): Locator => aiGroup(page).getByRole("button", { name: "Buy credits" });
const pack = (page: Page, face: string): Locator => aiGroup(page).getByRole("radio", { name: face });
const purchases = (page: Page): Locator => aiGroup(page).getByRole("list", { name: "Purchases" });
const refundButton = (page: Page): Locator => purchases(page).getByRole("button", { name: /^Refund/ });
const question = (page: Page): Locator => page.getByRole("dialog");
const said = (page: Page, text: string): Locator => aiGroup(page).getByRole("status").filter({ hasText: text });

async function expectCleanScan(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);
}

/** Answers Stripe's made-up address with a page of its own, so the browser can arrive there. */
async function fakeCheckout(page: Page): Promise<void> {
  await page.context().route(`${CHECKOUT}**`, (route: Route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Stripe</title><h1>Fake checkout</h1>" }));
}

/** The purchase the service wrote last for this person. */
async function lastPurchase(board: TestBoard, person: keyof TestBoard["demo"]["people"]): Promise<string> {
  const row = await board.inDatabase((db) => db.selectFrom("credit_purchase").select("id").where("buyer", "=", board.demo.people[person]).orderBy("created_at", "desc").executeTakeFirstOrThrow());
  return row.id;
}

/** omar_h buys the $10 pack through the page, and Stripe says it is paid. Answers the purchase. */
async function boughtTen(board: TestBoard, page: Page): Promise<string> {
  await fakeCheckout(page);
  await pack(page, "$10 · 90 credits").check();
  await buyButton(page).click();
  await page.waitForURL(`${CHECKOUT}**`);
  const purchase = await lastPurchase(board, "omar_h");
  await board.payPurchase(purchase);
  await page.goto(`/account?purchase=${purchase}`);
  return purchase;
}

/** Spends credits straight in the database, as a job would. */
async function spend(board: TestBoard, price: number): Promise<void> {
  await board.inDatabase((db) => db.transaction().execute((trx) => spendCredits(trx, { account: board.demo.people.omar_h, price, at: board.clock.now() })));
}

test.describe("with buying on", () => {
  test.use({ payments: true });

  for (const width of [1280, 375]) {
    test(`M4d-7, K-04: at ${width} px, a person picks a pack, goes to Stripe's page, and back on the account page sees it confirming, then paid with its credits and expiry`, async ({ board }) => {
      const page = await board.open("omar_h", { width, at: "/account" });
      await fakeCheckout(page);
      await expect(balance(page)).toHaveText("0");
      // The three packs, in the list's order, the first chosen.
      await expect(aiGroup(page).getByRole("radio")).toHaveCount(3);
      expect(await aiGroup(page).getByRole("radio").evaluateAll((all) => all.map((radio) => radio.closest("label")?.textContent?.trim()))).toEqual(["$10 · 90 credits", "$25 · 235 credits", "$50 · 495 credits"]);
      await expect(pack(page, "$10 · 90 credits")).toBeChecked();
      await expect(aiGroup(page)).toContainText("You haven’t bought any credits yet.");
      await expectCleanScan(page);

      await pack(page, "$25 · 235 credits").check();
      await buyButton(page).click();
      await page.waitForURL(`${CHECKOUT}**`);
      expect(board.stripe!.requests.map((request) => request.cents)).toEqual([2500]);
      const purchase = await lastPurchase(board, "omar_h");

      // Back from Stripe before the payment is confirmed.
      await page.goto(`/account?purchase=${purchase}`);
      await expect(said(page, "Stripe is confirming your payment.")).toBeVisible();
      // The address loses its query, so a reload doesn't say it again.
      await expect(page).toHaveURL(/\/account$/);
      await expect(purchases(page).getByRole("listitem")).toHaveCount(1);
      await expect(purchases(page).getByRole("listitem").first()).toContainText("Not finished");

      // The page asks again in 3 seconds, and keeps asking while the purchase isn't paid.
      const asked = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/account/purchases");
      await page.clock.runFor(3_000);
      await asked;
      await expect(said(page, "Stripe is confirming your payment.")).toBeVisible();
      await board.payPurchase(purchase);
      await page.clock.runFor(3_000);
      await expect(said(page, "Steelman added 235 credits.")).toBeVisible();
      await expect(balance(page)).toHaveText("235");
      const row = purchases(page).getByRole("listitem").first();
      await expect(row).toContainText("Nov 16, 2026");
      await expect(row).toContainText("235 credits");
      await expect(row).toContainText("$25");
      await expect(row).toContainText("Paid");
      await expect(row).toContainText("235 of these 235 credits are unused.");
      await expect(row).toContainText("They expire on Nov 16, 2027.");
      await expect(aiGroup(page).getByRole("list", { name: "Credit usage" })).toContainText("You bought 235 credits.");
      await expectCleanScan(page);

      await page.reload();
      await expect(balance(page)).toHaveText("235");
      await expect(said(page, "Steelman added")).toHaveCount(0);
    });
  }

  test("M4d-7, K-04: a payment Stripe doesn't confirm in 2 minutes says the credits will appear when it does", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account" });
    await fakeCheckout(page);
    await buyButton(page).click();
    await page.waitForURL(`${CHECKOUT}**`);
    await page.goto(`/account?purchase=${await lastPurchase(board, "omar_h")}`);
    await expect(said(page, "Stripe is confirming your payment.")).toBeVisible();

    await page.clock.runFor(121_000);
    await expect(said(page, "Your credits will appear here when Stripe confirms the payment.")).toBeVisible();
  });

  test("M4d-7, K-04: leaving Stripe's page comes back to the cancel address, which says nothing was charged", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account" });
    await fakeCheckout(page);
    await buyButton(page).click();
    await page.waitForURL(`${CHECKOUT}**`);

    await page.goto("/account");
    await expect(said(page, "You left Stripe’s page, so nothing was charged.")).toBeVisible();
    await expect(balance(page)).toHaveText("0");

    await page.reload();
    await expect(balance(page)).toHaveText("0");
    await expect(said(page, "You left Stripe’s page")).toHaveCount(0);
  });

  for (const width of [1280, 375]) {
    test(`M4d-7, K-04: at ${width} px, Refund asks first, Cancel changes nothing, and Refund takes the unused credits back and marks the purchase refunded`, async ({ board }) => {
      const page = await board.open("omar_h", { width, at: "/account" });
      await boughtTen(board, page);
      await expect(balance(page)).toHaveText("90");
      await spend(board, 30);
      await page.reload();
      await expect(balance(page)).toHaveText("60");

      await refundButton(page).click();
      await expect(question(page)).toHaveAccessibleName("Refund 60 unused credits?");
      await expect(question(page)).toContainText("Steelman takes back 60 unused credits, and Stripe returns $6.66 to the card you paid with.");
      await expect(question(page).getByRole("button", { name: "Cancel" })).toBeFocused();
      await expectCleanScan(page);
      await question(page).getByRole("button", { name: "Cancel" }).click();
      await expect(question(page)).toHaveCount(0);
      await expect(refundButton(page)).toBeFocused();
      await expect(balance(page)).toHaveText("60");
      expect(board.stripe!.refundRequests).toEqual([]);

      await refundButton(page).click();
      await question(page).getByRole("button", { name: "Refund $6.66" }).click();
      await expect(said(page, "Steelman took back 60 credits, and Stripe is returning $6.66 to your card.")).toBeVisible();
      await expect(balance(page)).toHaveText("0");
      const row = purchases(page).getByRole("listitem").first();
      await expect(row).toContainText("Refunded");
      await expect(row).toContainText("Stripe returned $6.66 to your card for 60 credits.");
      await expect(refundButton(page)).toHaveCount(0);
      expect(board.stripe!.refundRequests.map((request) => request.cents)).toEqual([666]);
      await expectCleanScan(page);
    });
  }

  test("M4d-7, K-04: a purchase more than 14 days old has no Refund button", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account" });
    await boughtTen(board, page);
    await expect(refundButton(page)).toHaveCount(1);

    board.clock.advance(15 * 24 * 60 * 60_000);
    await page.reload();
    await expect(purchases(page).getByRole("listitem")).toHaveCount(1);
    await expect(refundButton(page)).toHaveCount(0);
  });

  test("M4d-7, K-04: each refusal of a refund, and Stripe failing or not answering, has its own sentence", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account" });
    const purchase = await boughtTen(board, page);
    await expect(balance(page)).toHaveText("90");
    const answers: [number, object, string][] = [
      [409, { status: "refused", reason: "not_paid" }, "This purchase isn’t paid, so there is nothing to refund."],
      [409, { status: "refused", reason: "disputed" }, "This payment is disputed with your bank, so Steelman can’t refund it."],
      [409, { status: "refused", reason: "too_late" }, "A purchase can be refunded only in the 14 days after you paid."],
      [409, { status: "refused", reason: "nothing_unused" }, "All of this purchase’s credits are used, so there is nothing to refund."],
      [429, { status: "refused", reason: "hourly_limit", limit: 10 }, "You’ve asked for 10 refunds in the last hour. Try again later."],
      [502, { status: "failed", reason: "stripe_unanswered", credits: 90 }, "Stripe hasn’t answered yet. Steelman is finishing the refund, and the 90 credits stay taken until it does."],
    ];
    for (const [status, body, sentence] of answers) {
      await page.route(`**/api/account/purchases/${purchase}/refund`, (route) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) }));
      await refundButton(page).click();
      await question(page).getByRole("button", { name: "Refund $10" }).click();
      await expect(said(page, sentence)).toBeVisible();
      await page.unroute(`**/api/account/purchases/${purchase}/refund`);
    }

    // Stripe refusing, for real: the service gives the credits back, and the page says so.
    board.stripe!.failRefundsWith("card_declined");
    await refundButton(page).click();
    await question(page).getByRole("button", { name: "Refund $10" }).click();
    await expect(said(page, "Stripe couldn’t make the refund, so your 90 credits are back. Try again later.")).toBeVisible();
    await expect(balance(page)).toHaveText("90");
    await expect(refundButton(page)).toHaveCount(1);
    // The browser logs each refused answer, which the page expects.
    expect(board.errors.splice(0).every((error) => /status of (409|429|502)/.test(error))).toBe(true);
  });

  test("M4d-7, K-04: a purchase Stripe can't start, and the hourly limit, each say why in one sentence", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account" });
    board.stripe!.failWith("api_connection_error");
    await buyButton(page).click();
    await expect(said(page, "Stripe couldn’t be reached, so nothing was charged. Try again.")).toBeVisible();
    await expect(buyButton(page)).toBeEnabled();
    await expect(page).toHaveURL(/\/account$/);
    board.stripe!.failWith(null);

    await page.route("**/api/account/purchases", (route) =>
      route.request().method() === "POST" ? route.fulfill({ status: 429, contentType: "application/json", body: JSON.stringify({ status: "refused", reason: "hourly_limit", limit: 10 }) }) : route.fallback(),
    );
    await buyButton(page).click();
    await expect(said(page, "You’ve started 10 purchases in the last hour. Try again later.")).toBeVisible();
    // The browser logs each refused answer, which the page expects.
    expect(board.errors.splice(0).every((error) => /status of (429|502)/.test(error))).toBe(true);
  });

  test("M4d-7, K-04: with the keyboard alone, a person picks the second pack and buys it, and refunds from the purchase list", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account" });
    await fakeCheckout(page);
    await pack(page, "$10 · 90 credits").focus();
    await page.keyboard.press("ArrowRight");
    await expect(pack(page, "$25 · 235 credits")).toBeChecked();
    await page.keyboard.press("Tab");
    await expect(buyButton(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await page.waitForURL(`${CHECKOUT}**`);
    const purchase = await lastPurchase(board, "omar_h");
    await board.payPurchase(purchase);
    await page.goto(`/account?purchase=${purchase}`);
    await expect(balance(page)).toHaveText("235");

    await refundButton(page).focus();
    await page.keyboard.press("Enter");
    await expect(question(page).getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(question(page)).toHaveCount(0);
    await expect(refundButton(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await expect(question(page).getByRole("button", { name: "Refund $25" })).toBeFocused();
    // Tab stays inside the question.
    await page.keyboard.press("Tab");
    await expect(question(page).getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Enter");
    await expect(said(page, "Steelman took back 235 credits, and Stripe is returning $25 to your card.")).toBeVisible();
    await expect(balance(page)).toHaveText("0");
    // The keyboard's place is on the purchase, now that its Refund button is gone.
    await expect(purchases(page).getByRole("listitem").first()).toBeFocused();
  });
});

test.describe("with the test job and buying on", () => {
  test.use({ payments: true, jobs: { environment: "staging", script: "hold" } });

  test("M4d-7, K-04: the short-credits hint says where to buy more", async ({ board }) => {
    await board.api("maya.chen").put("ai", { on: true });
    const page = await board.open("maya.chen");
    await page.locator(".sm-head").getByRole("button", { name: "Settings" }).click();
    const start = page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "Start · 1 credit for the test job" });
    await expect(start).toHaveAccessibleDescription("You’re out of AI credits. You can buy more in your account.");
  });
});

test.describe("with the test job and buying off", () => {
  test.use({ jobs: { environment: "staging", script: "hold" } });

  test("M4d-7, K-04: the short-credits hint doesn't name the account", async ({ board }) => {
    await board.api("maya.chen").put("ai", { on: true });
    const page = await board.open("maya.chen");
    await page.locator(".sm-head").getByRole("button", { name: "Settings" }).click();
    const start = page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "Start · 1 credit for the test job" });
    await expect(start).toHaveAccessibleDescription("You’re out of AI credits.");
  });
});

test.describe("with buying off", () => {
  test("M4d-7, K-04: there is no Buy control and no Purchases list, and past purchases still show", async ({ board }) => {
    await board.inDatabase((db) => db.transaction().execute((trx) => grantCredits(trx, { account: board.demo.people.omar_h, amount: 5, causedBy: null, at: board.clock.now() })));
    const page = await board.open("omar_h", { at: "/account" });
    await expect(balance(page)).toHaveText("5");
    await expect(buyButton(page)).toHaveCount(0);
    await expect(aiGroup(page).getByRole("radio")).toHaveCount(0);
    await expect(purchases(page)).toHaveCount(0);
    await expect(aiGroup(page).getByRole("heading", { name: "Purchases" })).toHaveCount(0);
    await expectCleanScan(page);

    // A purchase made while buying was on still shows, with nothing to press.
    await board.inDatabase((db) =>
      db.insertInto("credit_purchase").values({ id: "past-purchase", buyer: board.demo.people.omar_h, pack: "pack10", credits: 90, cents: 1000, price_version: "v", state: "expired", created_at: board.clock.now() }).execute(),
    );
    await page.reload();
    await expect(purchases(page).getByRole("listitem")).toHaveCount(1);
    await expect(purchases(page)).toContainText("Not paid");
    await expect(buyButton(page)).toHaveCount(0);
    await expect(purchases(page).getByRole("button")).toHaveCount(0);
  });
});
