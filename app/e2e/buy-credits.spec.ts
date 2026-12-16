// Buying credits, purchases, and Refund on the account page (K-04, M4d-7;
// plans/ai-buildout.md §5 and §7). Where buying is on, the AI group gains the
// packs as choices and a Buy credits button under the balance, which sends
// the browser to Stripe's page (here the fake's address, answered by the
// test). Back on the success address the page says Stripe is confirming the
// payment until the purchase is paid, then what was added; back on the
// cancel address it says nothing was charged. History lists each purchase
// on its own line, and Refund asks first. Where buying is off there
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
const dialog = (page: Page): Locator => page.getByRole("dialog", { name: "Buy credits" });
const pack = (page: Page, name: string): Locator => dialog(page).getByRole("button", { name, exact: true });
const historyButton = (page: Page): Locator => aiGroup(page).getByRole("button", { name: "History" });
/** Since M4d-10 the packs are in the Buy credits dialog, and each price button starts its purchase. */
async function buy(page: Page, name = "Buy 90 credits for $10."): Promise<void> {
  await buyButton(page).click();
  await pack(page, name).click();
}
/** Since M4d-10 Purchases is in History, which since Dec 16 shows 5 lines and expands only with more. */
async function openHistory(page: Page): Promise<void> {
  await expect(aiGroup(page).getByText("History", { exact: true })).toBeVisible();
  if ((await historyButton(page).count()) > 0 && (await historyButton(page).getAttribute("aria-expanded")) === "false") await historyButton(page).click();
}
/** Since M4d-13 History is one list, and each purchase lives on its own line in it. */
const purchases = (page: Page): Locator => aiGroup(page).getByRole("list", { name: "Credit history" });
const purchaseLines = (page: Page): Locator => purchases(page).locator("li[data-purchase]");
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
  await buy(page);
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
      // The three packs, in the list's order, in the Buy credits dialog (M4d-10).
      await buyButton(page).click();
      await expect(dialog(page).getByRole("listitem").getByRole("button")).toHaveText(["$10", "$25", "$50"]);
      // Each pack's credits show beside its price.
      await expect(dialog(page).getByRole("listitem")).toHaveText([/^90 credits.*\$10$/, /^235 credits.*\$25$/, /^495 credits.*\$50$/]);
      await expect(pack(page, "Buy 90 credits for $10.")).toBeVisible();
      await page.keyboard.press("Escape");
      // Since M4d-13 History is one list, with no Purchases heading, and says so when it is empty.
      await expect(aiGroup(page)).toContainText("You haven’t used any credits yet.");
      await openHistory(page);
      await expect(aiGroup(page).getByRole("heading", { name: "Purchases" })).toHaveCount(0);
      await expectCleanScan(page);

      await buy(page, "Buy 235 credits for $25.");
      await page.waitForURL(`${CHECKOUT}**`);
      expect(board.stripe!.requests.map((request) => request.cents)).toEqual([2500]);
      const purchase = await lastPurchase(board, "omar_h");

      // Back from Stripe before the payment is confirmed.
      await page.goto(`/account?purchase=${purchase}`);
      await expect(said(page, "Stripe is confirming your payment.")).toBeVisible();
      // The address loses its query, so a reload doesn't say it again.
      await expect(page).toHaveURL(/\/account$/);
      await openHistory(page);
      await expect(purchaseLines(page)).toHaveCount(1);
      await expect(purchaseLines(page).first()).toContainText("Not finished");

      // The page asks again in 3 seconds, and keeps asking while the purchase isn't paid.
      const asked = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/account/purchases");
      await page.clock.runFor(3_000);
      await asked;
      await expect(said(page, "Stripe is confirming your payment.")).toBeVisible();
      await board.payPurchase(purchase);
      await page.clock.runFor(3_000);
      await expect(said(page, "Steelman added 235 credits.")).toBeVisible();
      await expect(balance(page)).toHaveText("235");
      const row = purchaseLines(page).first();
      // Since M4d-13 the date has no year in the current year, and a paid purchase is its "Bought" line, with no tag.
      await expect(row.locator("time")).toHaveText("Nov 16");
      await expect(row).toContainText("235 credits");
      await expect(row).toContainText("Bought · $25");
      await expect(row.locator(".sm-credit-tag")).toHaveCount(0);
      await expect(row).toContainText("235 of these 235 credits are unused.");
      await expect(row).toContainText("They expire on Nov 16, 2027.");
      await expect(aiGroup(page).getByRole("list", { name: "Credit history" })).toContainText("You bought 235 credits for $25.");
      await expectCleanScan(page);

      await page.reload();
      await expect(balance(page)).toHaveText("235");
      await expect(said(page, "Steelman added")).toHaveCount(0);
    });
  }

  test("M4d-7, K-04: a payment Stripe doesn't confirm in 2 minutes says to reload the page later to see the credits", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account" });
    await fakeCheckout(page);
    await buy(page);
    await page.waitForURL(`${CHECKOUT}**`);
    await page.goto(`/account?purchase=${await lastPurchase(board, "omar_h")}`);
    await expect(said(page, "Stripe is confirming your payment.")).toBeVisible();

    await page.clock.runFor(121_000);
    await expect(said(page, "Stripe hasn’t confirmed your payment yet. Reload this page later to see your credits.")).toBeVisible();
  });

  test("M4d-7, K-04: leaving Stripe's page comes back to the cancel address, which says nothing was charged", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account" });
    await fakeCheckout(page);
    await buy(page);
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
      // The button that moves money has the danger look of the app's other destructive buttons (sm-danger), at every
      // width, and turns the alert token's deeper red on hover rather than the prototype's grey.
      await page.mouse.move(0, 0);
      await expect(question(page).getByRole("button", { name: "Refund $6.66" })).toHaveCSS("background-color", "rgb(180, 67, 79)");
      await question(page).getByRole("button", { name: "Refund $6.66" }).hover();
      await expect(question(page).getByRole("button", { name: "Refund $6.66" })).toHaveCSS("background-color", "rgb(180, 35, 47)");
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
      const row = purchaseLines(page).first();
      // Since M4d-13 a finished refund is its own "Refund" entry, with the money.
      await expect(row.locator(".sm-credit-tag")).toHaveText("Refunded · $6.66");
      await expect(row).toContainText("Stripe is returning $6.66 to your card for 60 credits.");
      await expect(refundButton(page)).toHaveCount(0);
      expect(board.stripe!.refundRequests.map((request) => request.cents)).toEqual([666]);
      await expectCleanScan(page);
    });
  }

  test("M4d-6, K-04: Delete account says how many bought credits are lost, and Refund first closes it and goes to the Refund button", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account" });
    await boughtTen(board, page);
    await spend(board, 30);
    await page.reload();
    await expect(balance(page)).toHaveText("60");

    await page.getByRole("button", { name: "Delete account" }).click();
    const form = page.getByRole("group", { name: "Delete your account?" });
    await expect(form.getByText("Your 60 bought credits are lost.")).toBeVisible();
    await expectCleanScan(page);
    await form.getByRole("button", { name: "Refund first" }).click();
    await expect(form).toHaveCount(0);
    await expect(refundButton(page)).toBeFocused();

    // Past the 14 days nothing can be refunded, so the sentence stays and the button goes.
    board.clock.advance(15 * 24 * 60 * 60_000);
    await page.reload();
    await page.getByRole("button", { name: "Delete account" }).click();
    await expect(form.getByText("Your 60 bought credits are lost.")).toBeVisible();
    await expect(form.getByRole("button", { name: "Refund first" })).toHaveCount(0);
  });

  test("M4d-6, K-04: with no bought credits left, Delete account shows nothing new", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account" });
    await boughtTen(board, page);
    await spend(board, 90);
    await page.reload();
    await expect(balance(page)).toHaveText("0");

    await page.getByRole("button", { name: "Delete account" }).click();
    const form = page.getByRole("group", { name: "Delete your account?" });
    await expect(form.getByRole("textbox")).toBeFocused();
    await expect(form).not.toContainText("bought");
    await expect(form.getByRole("button", { name: "Refund first" })).toHaveCount(0);
  });

  test("M4d-7, K-04: a purchase more than 14 days old has no Refund button", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account" });
    await boughtTen(board, page);
    await expect(refundButton(page)).toHaveCount(1);

    board.clock.advance(15 * 24 * 60 * 60_000);
    await page.reload();
    await openHistory(page);
    await expect(purchaseLines(page)).toHaveCount(1);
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
      [502, { status: "failed", reason: "stripe_unanswered", credits: 90 }, "Stripe hasn’t answered yet, and Steelman is finishing the refund. If Stripe makes the refund, the money returns to your card. If Stripe can’t, your 90 credits come back."],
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
    await buy(page);
    await expect(said(page, "Stripe couldn’t start the payment, so nothing was charged. Try again.")).toBeVisible();
    await expect(pack(page, "Buy 90 credits for $10.")).toBeEnabled();
    await expect(page).toHaveURL(/\/account$/);
    board.stripe!.failWith(null);

    await page.route("**/api/account/purchases", (route) =>
      route.request().method() === "POST" ? route.fulfill({ status: 429, contentType: "application/json", body: JSON.stringify({ status: "refused", reason: "hourly_limit", limit: 10 }) }) : route.fallback(),
    );
    await pack(page, "Buy 90 credits for $10.").click();
    await expect(said(page, "You’ve started 10 purchases in the last hour. Try again later.")).toBeVisible();
    // The browser logs each refused answer, which the page expects.
    expect(board.errors.splice(0).every((error) => /status of (429|502)/.test(error))).toBe(true);
  });

  test("M4d-7, K-04: with the keyboard alone, a person picks the second pack and buys it, and refunds from the purchase list", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account" });
    await fakeCheckout(page);
    await buyButton(page).focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(pack(page, "Buy 235 credits for $25.")).toBeFocused();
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
    // The question opens once the purchases are read again, with the keyboard on Cancel.
    await expect(question(page).getByRole("button", { name: "Cancel" })).toBeFocused();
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
    await expect(purchaseLines(page).first()).toBeFocused();
  });

  test("M4d-7, K-04: Buy credits pressed twice sends one request", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account" });
    await fakeCheckout(page);
    let posts = 0;
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname === "/api/account/purchases") posts += 1;
    });
    await buyButton(page).click();
    await pack(page, "Buy 90 credits for $10.").dblclick();
    await page.waitForURL(`${CHECKOUT}**`);
    expect(posts).toBe(1);
    expect(board.stripe!.requests).toHaveLength(1);
  });

  test("M4d-7, K-04: the browser's Back from Stripe's page shows no message and leaves no stored key", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account" });
    await fakeCheckout(page);
    await buy(page);
    await page.waitForURL(`${CHECKOUT}**`);

    await page.goBack();
    await expect(page).toHaveURL(/\/account$/);
    await expect(balance(page)).toHaveText("0");
    await expect(buyButton(page)).toBeEnabled();
    await expect(aiGroup(page).getByRole("status").filter({ hasText: /\S/ })).toHaveCount(0);
    expect(await page.evaluate(() => sessionStorage.getItem("steelman.sentToStripe"))).toBeNull();
  });

  test("M4d-7, K-04: an address naming a purchase that isn't the person's own says nothing and doesn't ask again", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account?purchase=not-a-purchase-of-yours" });
    await expect(balance(page)).toHaveText("0");
    let reads = 0;
    page.on("request", (request) => {
      if (request.method() === "GET" && new URL(request.url()).pathname === "/api/account/purchases") reads += 1;
    });
    await expect(page).toHaveURL(/\/account$/);
    await page.clock.runFor(10_000);
    await expect(aiGroup(page).getByRole("status").filter({ hasText: /\S/ })).toHaveCount(0);
    expect(reads).toBe(0);
  });

  test("M4d-7, K-04: a purchase another person left in this tab says nothing to the next person, and signing out forgets it", async ({ board }) => {
    await board.inDatabase((db) =>
      db.insertInto("credit_purchase").values({ id: "omars-purchase", buyer: board.demo.people.omar_h, pack: "pack10", credits: 90, cents: 1000, price_version: "v", state: "started", created_at: board.clock.now() }).execute(),
    );
    const page = await board.open("maya.chen", { at: "/account" });
    await expect(balance(page)).toHaveText("0");
    await page.evaluate(() => sessionStorage.setItem("steelman.sentToStripe", "omars-purchase"));
    await page.reload();
    await expect(balance(page)).toHaveText("0");
    await expect(aiGroup(page).getByRole("status").filter({ hasText: /\S/ })).toHaveCount(0);
    expect(await page.evaluate(() => sessionStorage.getItem("steelman.sentToStripe"))).toBeNull();

    // Signing out forgets a purchase sent to Stripe in this tab.
    await page.evaluate(() => sessionStorage.setItem("steelman.sentToStripe", "omars-purchase"));
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL((url) => url.pathname === "/");
    expect(await page.evaluate(() => sessionStorage.getItem("steelman.sentToStripe"))).toBeNull();
    // Acting as a test account, there's no session to end, so the sign-out route answers 404, which the page expects.
    expect(board.errors.splice(0).every((error) => /status of 404/.test(error))).toBe(true);
  });

  test("M4d-7, K-04: signed out while the page is confirming a payment, the page stops asking", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account" });
    await fakeCheckout(page);
    await buy(page);
    await page.waitForURL(`${CHECKOUT}**`);
    await page.goto(`/account?purchase=${await lastPurchase(board, "omar_h")}`);
    await expect(said(page, "Stripe is confirming your payment.")).toBeVisible();

    // The session ends elsewhere, so the service answers that nobody is signed in.
    await page.route("**/api/account/purchases", (route) =>
      route.request().method() === "GET" ? route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ status: "refused", reason: "signed_out" }) }) : route.fallback(),
    );
    let reads = 0;
    page.on("request", (request) => {
      if (request.method() === "GET" && new URL(request.url()).pathname === "/api/account/purchases") reads += 1;
    });
    await page.clock.runFor(3_000);
    await expect(said(page, "You’ve been signed out. Reload the page to sign in.")).toBeVisible();
    await page.clock.runFor(30_000);
    expect(reads).toBe(1);
    // The browser logs the refused answer, which the page expects.
    expect(board.errors.splice(0).every((error) => /status of 401/.test(error))).toBe(true);
  });

  test("M4d-7, K-04: after Cancel in the refund question, a later read of the purchases leaves the keyboard where it is", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account" });
    await boughtTen(board, page);
    await expect(balance(page)).toHaveText("90");
    await refundButton(page).click();
    await question(page).getByRole("button", { name: "Cancel" }).click();
    await expect(refundButton(page)).toBeFocused();

    // A second purchase, back from Stripe unpaid, so the page reads the purchases every 3 seconds.
    await buy(page, "Buy 235 credits for $25.");
    await page.waitForURL(`${CHECKOUT}**`);
    await page.goto(`/account?purchase=${await lastPurchase(board, "omar_h")}`);
    await expect(said(page, "Stripe is confirming your payment.")).toBeVisible();
    await refundButton(page).click();
    await question(page).getByRole("button", { name: "Cancel" }).click();
    await expect(refundButton(page)).toBeFocused();
    await buyButton(page).focus();

    const asked = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/account/purchases");
    await page.clock.runFor(3_000);
    await asked;
    await page.clock.runFor(3_000);
    await expect(buyButton(page)).toBeFocused();
  });

  test("M4d-7, K-04: the refund question reads the purchases again, and the result gives the service's figures", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account" });
    await boughtTen(board, page);
    await expect(balance(page)).toHaveText("90");

    // Credits spent elsewhere after the page loaded: the question shows what is unused now.
    await spend(board, 30);
    await refundButton(page).click();
    await expect(question(page)).toHaveAccessibleName("Refund 60 unused credits?");
    await expect(question(page).getByRole("button", { name: "Refund $6.66" })).toBeVisible();

    // Credits spent while the question is open: the result says what the service took back and returned.
    await spend(board, 30);
    await question(page).getByRole("button", { name: "Refund $6.66" }).click();
    await expect(said(page, "Steelman took back 30 credits, and Stripe is returning $3.33 to your card.")).toBeVisible();
    expect(board.stripe!.refundRequests.map((request) => request.cents)).toEqual([333]);
  });

  test("M4d-7, K-04: a refund the service answers in an unknown way says Steelman doesn't know whether it went through, and reads the purchases again", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account" });
    const purchase = await boughtTen(board, page);
    await expect(balance(page)).toHaveText("90");
    await page.route(`**/api/account/purchases/${purchase}/refund`, (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Internal Server Error" }) }));
    await refundButton(page).click();
    const reread = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/account/purchases" && response.request().method() === "GET");
    await question(page).getByRole("button", { name: "Refund $10" }).click();
    await reread;
    await expect(said(page, "Steelman doesn’t know whether the refund went through. Your history below shows where it stands.")).toBeVisible();
    await expect(question(page)).toHaveCount(0);
    // The browser logs the failed answer, which the page expects.
    expect(board.errors.splice(0).every((error) => /status of 500/.test(error))).toBe(true);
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
    await expect(purchaseLines(page)).toHaveCount(0);
    await expect(aiGroup(page).getByRole("heading", { name: "Purchases" })).toHaveCount(0);
    await expectCleanScan(page);

    // A purchase made while buying was on still shows, with nothing to press.
    await board.inDatabase((db) =>
      db.insertInto("credit_purchase").values({ id: "past-purchase", buyer: board.demo.people.omar_h, pack: "pack10", credits: 90, cents: 1000, price_version: "v", state: "expired", created_at: board.clock.now() }).execute(),
    );
    await page.reload();
    await openHistory(page);
    await expect(purchaseLines(page)).toHaveCount(1);
    await expect(purchaseLines(page)).toContainText("Not paid");
    await expect(buyButton(page)).toHaveCount(0);
    await expect(purchaseLines(page).getByRole("button")).toHaveCount(0);
  });
});
