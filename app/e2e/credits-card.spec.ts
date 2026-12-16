// The account page's AI card (K-04, K-01, M-07, M4d-10), as the builder
// approved it on December 15: one "AI" heading with the robot and an info
// icon that carries the hint, a switch at the heading's right end, a Credits
// row with the balance and one "Buy credits" button, a "Buy credits" dialog
// with one row a pack and the price as the button (Stripe's pricing table and
// app stores' in-app purchase rows), and History under it, which since Dec 16
// shows its five newest lines and expands only with more. The switch follows the
// WAI-ARIA Authoring Practices' switch pattern. The service's Stripe is the
// fake (server/src/payments/stripe.ts), and the test sends its signed event.

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page, Route } from "@playwright/test";
import { grantCredits, spendCredits } from "../server/src/credits.ts";
import { expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";

const HINT = "While AI is off, Steelman shows you no AI tools or checks, and you can’t spend credits.";
const CHECKOUT = "https://checkout.stripe.test/";
const aiGroup = (page: Page): Locator => page.getByRole("region", { name: "Your account" }).getByRole("region", { name: "AI", exact: true });
const aiSwitch = (page: Page): Locator => aiGroup(page).getByRole("switch", { name: "AI", exact: true });
const balance = (page: Page): Locator => aiGroup(page).locator(".sm-credits > .sm-rrow .sm-rrow-value");
const buyButton = (page: Page): Locator => aiGroup(page).getByRole("button", { name: "Buy credits", exact: true });
const dialog = (page: Page): Locator => page.getByRole("dialog", { name: "Buy credits" });
const priceButton = (page: Page, name: string): Locator => dialog(page).getByRole("button", { name, exact: true });
const historyButton = (page: Page): Locator => aiGroup(page).getByRole("button", { name: "History" });
const usage = (page: Page): Locator => aiGroup(page).getByRole("list", { name: "Credit history" });
const entry = (page: Page, label: string): Locator => usage(page).getByRole("listitem").filter({ has: page.locator(".sm-credit-label", { hasText: new RegExp(`^${label}`) }) });
/** Since M4d-13 a purchase lives on its line in History's one list. */
const purchaseLine = (page: Page): Locator => usage(page).locator("li[data-purchase]");
const status = (page: Page): Locator => page.locator("#sm-status");

async function expectCleanScan(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);
}

/** Presses Tab until the control has the focus, never counting presses (as ai-switches.spec.ts does). */
async function tabTo(page: Page, target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  for (let presses = 0; presses < 200; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab never reached the control");
}

/** Answers Stripe's made-up address with a page of its own, so the browser can arrive there. */
async function fakeCheckout(page: Page): Promise<void> {
  await page.context().route(`${CHECKOUT}**`, (route: Route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Stripe</title><h1>Fake checkout</h1>" }));
}

async function lastPurchase(board: TestBoard): Promise<string> {
  const row = await board.inDatabase((db) => db.selectFrom("credit_purchase").select("id").where("buyer", "=", board.demo.people.omar_h).orderBy("created_at", "desc").executeTakeFirstOrThrow());
  return row.id;
}

/** omar_h buys the $10 pack through the dialog, and Stripe says it is paid. */
async function boughtTen(board: TestBoard, page: Page): Promise<string> {
  await fakeCheckout(page);
  await buyButton(page).click();
  await priceButton(page, "Buy 90 credits for $10.").click();
  await page.waitForURL(`${CHECKOUT}**`);
  const purchase = await lastPurchase(board);
  await board.payPurchase(purchase);
  await page.goto(`/account?purchase=${purchase}`);
  await expect(aiGroup(page).getByRole("status").filter({ hasText: "Steelman added 90 credits." })).toBeVisible();
  return purchase;
}

/** Each of the row's parts sits on one line, and nothing in it scrolls sideways. */
async function expectOneLine(row: Locator): Promise<void> {
  const shape = await row.evaluate((element) => {
    const parts = [...element.children].map((child) => child.getBoundingClientRect());
    const middles = parts.map((box) => box.top + box.height / 2);
    return { spread: Math.max(...middles) - Math.min(...middles), overflow: element.scrollWidth - element.clientWidth, text: [...element.querySelectorAll("*")].every((part) => part.getClientRects().length <= 1) };
  });
  expect(shape.spread, "the parts share one line").toBeLessThanOrEqual(2);
  expect(shape.overflow, "nothing scrolls sideways").toBeLessThanOrEqual(0);
  expect(shape.text, "no text wraps").toBe(true);
}

for (const width of [1280, 375]) {
  test(`M4d-10, K-04, M-07: at ${width} px, the AI card says AI once, as its heading, and its switch turns AI off and on by mouse and keyboard`, async ({ board }) => {
    const page = await board.open("omar_h", { width, at: "/account" });
    const group = aiGroup(page);
    await expect(group.getByRole("heading", { level: 2, name: "AI", exact: true })).toBeVisible();
    await expect(group.getByRole("heading")).toHaveCount(1);
    await expect(group.getByText(/^AI$/)).toHaveCount(1);
    await expect(group.locator(".sm-rrow-label", { hasText: /^AI$/ })).toHaveCount(0);
    // The hint isn't printed: it is the switch's description and the info icon's hint.
    await expect(group.getByText(HINT).filter({ visible: true })).toHaveCount(0);
    await expect(aiSwitch(page)).toHaveAccessibleDescription(HINT);
    await expect(aiSwitch(page)).toHaveAttribute("aria-checked", "true");
    await expect(group.getByRole("button", { name: /^Turn (on|off)/ })).toHaveCount(0);
    await expect(group.locator(".sm-rrow-value", { hasText: /^(On|Off)$/ })).toHaveCount(0);
    await expectCleanScan(page);

    await aiSwitch(page).click();
    await expect(aiSwitch(page)).toHaveAttribute("aria-checked", "false");
    await expect(status(page)).toHaveText("AI is off for your account.");
    await expect(aiSwitch(page)).toBeFocused();
    await page.reload();
    await expect(aiSwitch(page)).toHaveAttribute("aria-checked", "false");

    await aiSwitch(page).focus();
    await page.keyboard.press("Space");
    await expect(aiSwitch(page)).toHaveAttribute("aria-checked", "true");
    await expect(status(page)).toHaveText("AI is on for your account.");
    await page.keyboard.press("Enter");
    await expect(aiSwitch(page)).toHaveAttribute("aria-checked", "false");
    await page.keyboard.press("Enter");
    await expect(aiSwitch(page)).toHaveAttribute("aria-checked", "true");
    await page.reload();
    await expect(aiSwitch(page)).toHaveAttribute("aria-checked", "true");
  });
}

test("M4d-10, K-04: a change the service refuses leaves the switch as it was and says so, and a second press while one is on its way sends nothing", async ({ board }) => {
  const page = await board.open("omar_h", { at: "/account" });
  await page.route("**/api/account/ai", (route) => (route.request().method() === "PUT" ? route.fulfill({ status: 500, body: "" }) : route.fallback()));
  await aiSwitch(page).click();
  await expect(status(page)).toHaveText("Steelman couldn’t change your AI setting. Try again.");
  await expect(aiSwitch(page)).toHaveAttribute("aria-checked", "true");
  await page.unroute("**/api/account/ai");

  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let puts = 0;
  await page.route("**/api/account/ai", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    puts += 1;
    await held;
    await route.fallback();
  });
  await aiSwitch(page).click();
  await aiSwitch(page).click();
  release();
  await expect(aiSwitch(page)).toHaveAttribute("aria-checked", "false");
  expect(puts).toBe(1);
  expect(board.errors.splice(0).every((error) => /status of 500/.test(error))).toBe(true);
});

test("M4d-10, K-04: the info icon beside the heading shows the hint on hover and on keyboard focus", async ({ board }) => {
  const page = await board.open("omar_h", { at: "/account" });
  // Since the second reader's findings the icon is a button named "About AI", and its bubble is a status region.
  const info = aiGroup(page).getByRole("button", { name: "About AI" });
  const bubble = aiGroup(page).locator(".sm-info-bubble:not(:empty)");
  await info.hover();
  await expect(bubble).toHaveText(HINT);
  await page.mouse.move(0, 0);
  await expect(bubble).toHaveCount(0);
  await tabTo(page, info);
  await expect(bubble).toHaveText(HINT);
});

test.describe("with buying on", () => {
  test.use({ payments: true });

  for (const width of [1280, 375]) {
    test(`M4d-10, K-04: at ${width} px, Buy credits opens a dialog with one sentence and a row a pack, each on one line, and Escape and Close return to Buy credits`, async ({ board }) => {
      const page = await board.open("omar_h", { width, at: "/account" });
      const creditsRow = aiGroup(page).locator(".sm-credits > .sm-rrow");
      await expect(creditsRow.locator(".sm-rrow-label")).toHaveText("Credits");
      await expect(balance(page)).toHaveText("0");
      await expect(aiGroup(page).getByRole("radio")).toHaveCount(0);
      await expect(creditsRow.getByRole("button")).toHaveText(["Buy credits"]);

      await buyButton(page).click();
      await expect(dialog(page)).toBeVisible();
      await expect(dialog(page).getByRole("heading", { name: "Buy credits" })).toBeVisible();
      await expect(dialog(page)).toHaveAccessibleDescription("AI drafts arguments and checks whether sources back them.");
      const rows = dialog(page).getByRole("listitem");
      await expect(rows).toHaveCount(3);
      expect(await rows.locator(".sm-pack-credits").allTextContents()).toEqual(["90 credits", "235 credits", "495 credits"]);
      await expect(rows.nth(0).getByRole("img")).toHaveCount(0);
      await expect(rows.nth(1).getByRole("img", { name: "This pack gives 4% more credits for each dollar." })).toHaveText("+4%");
      await expect(rows.nth(2).getByRole("img", { name: "This pack gives 10% more credits for each dollar." })).toHaveText("+10%");
      await expect(priceButton(page, "Buy 90 credits for $10.")).toHaveText("$10");
      await expect(priceButton(page, "Buy 235 credits for $25.")).toHaveText("$25");
      await expect(priceButton(page, "Buy 495 credits for $50.")).toHaveText("$50");
      for (const row of await rows.all()) await expectOneLine(row);
      await expectCleanScan(page);

      // Tab stays inside the dialog.
      const close = dialog(page).getByRole("button", { name: "Close" });
      await close.focus();
      await page.keyboard.press("Shift+Tab");
      await expect(priceButton(page, "Buy 495 credits for $50.")).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(close).toBeFocused();

      await page.keyboard.press("Escape");
      await expect(dialog(page)).toHaveCount(0);
      await expect(buyButton(page)).toBeFocused();
      await buyButton(page).click();
      await close.click();
      await expect(dialog(page)).toHaveCount(0);
      await expect(buyButton(page)).toBeFocused();
    });
  }

  test("M4d-10, K-04: each price button starts that pack's purchase in one click", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account" });
    await fakeCheckout(page);
    const packs: [string, number][] = [
      ["Buy 90 credits for $10.", 1000],
      ["Buy 235 credits for $25.", 2500],
      ["Buy 495 credits for $50.", 5000],
    ];
    for (const [name, cents] of packs) {
      await buyButton(page).click();
      await priceButton(page, name).click();
      await page.waitForURL(`${CHECKOUT}**`);
      expect(board.stripe!.requests.at(-1)?.cents).toBe(cents);
      await page.goto("/account");
    }
    expect(board.stripe!.requests.map((request) => request.cents)).toEqual([1000, 2500, 5000]);
  });

  test("M4d-10, K-04: the pressed price button shows it is waiting, and a refusal or Stripe failing is said inside the dialog", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account" });
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/account/purchases", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await held;
      await route.fulfill({ status: 429, contentType: "application/json", body: JSON.stringify({ status: "refused", reason: "hourly_limit", limit: 10 }) });
    });
    await buyButton(page).click();
    const ten = priceButton(page, "Buy 90 credits for $10.");
    await ten.click();
    await expect(ten).toHaveAttribute("data-busy", "");
    await expect(ten).toBeDisabled();
    release();
    await expect(dialog(page).getByRole("status")).toHaveText("You’ve started 10 purchases in the last hour. Try again later.");
    await expect(ten).toBeEnabled();
    await page.unroute("**/api/account/purchases");

    board.stripe!.failWith("api_connection_error");
    await priceButton(page, "Buy 235 credits for $25.").click();
    await expect(dialog(page).getByRole("status")).toHaveText("Stripe couldn’t start the payment, so nothing was charged. Try again.");
    await expect(page).toHaveURL(/\/account$/);
    expect(board.errors.splice(0).every((error) => /status of (429|502)/.test(error))).toBe(true);
  });

  test("M4d-10, K-04: while a purchase is starting, Escape, Close, and the scrim leave the dialog open, and a refusal then shows inside it", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account" });
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/account/purchases", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await held;
      await route.fulfill({ status: 429, contentType: "application/json", body: JSON.stringify({ status: "refused", reason: "hourly_limit", limit: 10 }) });
    });
    await buyButton(page).click();
    await priceButton(page, "Buy 90 credits for $10.").click();
    const close = dialog(page).getByRole("button", { name: "Close" });
    await expect(close).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Escape");
    await close.click({ force: true });
    await page.mouse.click(5, 5);
    await expect(dialog(page)).toBeVisible();
    release();
    await expect(dialog(page).getByRole("status")).toHaveText("You’ve started 10 purchases in the last hour. Try again later.");
    await expect(close).not.toHaveAttribute("aria-disabled");
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    expect(board.errors.splice(0).every((error) => /status of 429/.test(error))).toBe(true);
  });

  test("M4d-10, K-04: Escape while a purchase is starting doesn't stop it from going to Stripe's page", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account" });
    await fakeCheckout(page);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/account/purchases", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await held;
      await route.fallback();
    });
    await buyButton(page).click();
    await priceButton(page, "Buy 90 credits for $10.").click();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeVisible();
    release();
    await page.waitForURL(`${CHECKOUT}**`);
  });

  test("M4d-10, K-04: a price button pressed twice sends one request", async ({ board }) => {
    const page = await board.open("omar_h", { at: "/account" });
    await fakeCheckout(page);
    let posts = 0;
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname === "/api/account/purchases") posts += 1;
    });
    await buyButton(page).click();
    await priceButton(page, "Buy 90 credits for $10.").dblclick();
    await page.waitForURL(`${CHECKOUT}**`);
    expect(posts).toBe(1);
  });

  for (const width of [1280, 375]) {
    test(`M4d-10, K-04, K-01: at ${width} px, History shows every line while it has 5 or fewer, labels each entry, and Refund still works`, async ({ board }) => {
      await board.inDatabase((db) => db.transaction().execute((trx) => grantCredits(trx, { account: board.demo.people.omar_h, amount: 5, causedBy: null, at: board.clock.now() })));
      const page = await board.open("omar_h", { width, at: "/account" });
      await expect(entry(page, "Gift")).toHaveCount(1);
      await expect(historyButton(page)).toHaveCount(0);

      await boughtTen(board, page);
      // Spend 7 of the 95: the 5 granted go first, then 2 bought, which leaves 88 bought ones to refund.
      await board.inDatabase((db) => db.transaction().execute((trx) => spendCredits(trx, { account: board.demo.people.omar_h, price: 7, at: board.clock.now() })));
      await page.reload();
      await expect(purchaseLine(page)).toBeVisible();
      await expect(historyButton(page)).toHaveCount(0);
      const refund = purchaseLine(page).getByRole("button", { name: /^Refund/ });
      await expect(refund).toBeVisible();

      const sentences: [string, string][] = [
        ["Bought", "You bought 90 credits for $10."],
        ["Gift", "The builder gave you 5 credits."],
      ];
      for (const [label, sentence] of sentences) {
        // The hover title is on the visible label, and the tree holds the sentence once, from the hidden span.
        // Since M4d-13 the label's tooltip is the app's own, and a Bought line's sentence goes on with its purchase's.
        await expect(entry(page, label).locator('.sm-credit-label > [aria-hidden="true"]')).toHaveAttribute("data-tooltip", new RegExp(`^${sentence.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
        await expect(entry(page, label)).not.toHaveAttribute("title");
        expect((await entry(page, label).ariaSnapshot()).split(sentence)).toHaveLength(2);
        await expect(entry(page, label).locator(".sm-sr").first()).toHaveText(new RegExp(`^${sentence.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
        await expectOneLine(entry(page, label));
      }
      await expectCleanScan(page);

      await refund.click();
      await page.getByRole("dialog", { name: /^Refund/ }).getByRole("button", { name: /^Refund \$/ }).click();
      await expect(aiGroup(page).getByRole("status").filter({ hasText: "Steelman took back 88 credits" })).toBeVisible();
      await expect(entry(page, "Refund").locator('.sm-credit-label > [aria-hidden="true"]')).toHaveAttribute("data-tooltip", "Steelman took back 88 credits because money went back to your card.");
      await expectOneLine(entry(page, "Refund"));
      await expect(purchaseLine(page)).toContainText("Stripe is returning $9.77 to your card for 88 credits.");
      // The Bought line's tag says what went back, whole, on one line at every width.
      const tag = purchaseLine(page).locator(".sm-credit-tag");
      await expect(tag).toHaveText("Refunded · $9.77");
      expect(await tag.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      await expectOneLine(purchaseLine(page));
      // With 3 lines, History still shows them all on load, with no button.
      await page.reload();
      await expect(balance(page)).toHaveText("0");
      await expect(historyButton(page)).toHaveCount(0);
    });
  }

  test("M4d-10, K-04: with History collapsed and expanded, the card passes an accessibility scan at 375 px, and the History row doesn't wrap", async ({ board }) => {
    // Six lines, so History has its chevron (since Dec 16 it shows 5 lines and expands only with more).
    await board.inDatabase((db) =>
      db.transaction().execute(async (trx) => {
        for (let n = 0; n < 6; n++) await grantCredits(trx, { account: board.demo.people.omar_h, amount: 1, causedBy: null, at: board.clock.now() });
      }),
    );
    const page = await board.open("omar_h", { width: 375, at: "/account" });
    await expect(historyButton(page)).toHaveAttribute("aria-expanded", "false");
    await expectOneLine(historyButton(page));
    await expectCleanScan(page);
    await historyButton(page).click();
    await expect(historyButton(page)).toHaveAttribute("aria-expanded", "true");
    // The chevron turns over 0.12 s, and mid-turn its box is up to 3 px wider, so the row is measured once it has turned.
    await expect(historyButton(page).locator(".sm-history-chevron")).toHaveCSS("transform", "matrix(-1, 0, 0, -1, 0, 0)");
    await expectOneLine(historyButton(page));
    await expectCleanScan(page);
  });

  for (const width of [1280, 375]) {
    test(`M4d-13, K-04: at ${width} px, History is one list, and a refundable purchase's Bought line holds its price and a working Refund button`, async ({ board }) => {
      const page = await board.open("omar_h", { width, at: "/account" });
      await boughtTen(board, page);
      await page.reload();
      // With one line, History shows it on load, with no button.
      await expect(purchaseLine(page)).toBeVisible();
      await expect(historyButton(page)).toHaveCount(0);
      await expect(aiGroup(page).getByRole("list")).toHaveCount(1);
      await expect(aiGroup(page).getByRole("heading", { name: "Purchases" })).toHaveCount(0);
      const line = purchaseLine(page);
      await expect(line).toHaveCount(1);
      await expect(line.locator(".sm-credit-label")).toHaveText(/^Bought · \$10/);
      await expect(line.locator(".sm-credit-tag")).toHaveCount(0);
      const sentence = "You bought 90 credits for $10. 90 of these 90 credits are unused. They expire on Nov 16, 2027.";
      expect((await line.ariaSnapshot()).split(sentence)).toHaveLength(2);
      await expect(line.locator('.sm-credit-label > [aria-hidden="true"]')).toHaveAttribute("data-tooltip", sentence);
      await expect(line.locator("small")).toHaveCount(0);
      await expectOneLine(line);
      await expectCleanScan(page);

      const refund = line.getByRole("button", { name: /^Refund 90 credits/ });
      await refund.click();
      const question = page.getByRole("dialog", { name: "Refund 90 unused credits?" });
      await expect(question).toContainText("Steelman takes back 90 unused credits, and Stripe returns $10 to the card you paid with.");
      await question.getByRole("button", { name: "Refund $10" }).click();
      await expect(aiGroup(page).getByRole("status").filter({ hasText: "Steelman took back 90 credits, and Stripe is returning $10 to your card." })).toBeVisible();
      // A reversal's line says Refund with no money; the Bought line's tag says what went back, from the purchase.
      await expect(entry(page, "Refund").locator(".sm-credit-label > [aria-hidden]")).toHaveText("Refund");
      await expect(line.locator(".sm-credit-tag")).toHaveText("Refunded · $10");
      expect((await line.ariaSnapshot()).split("Stripe is returning $10 to your card for 90 credits.")).toHaveLength(2);
      await expect(line.getByRole("button")).toHaveCount(0);
      await expect(line).toBeFocused();
    });
  }

  test("M4d-13, K-04: a purchase with no credit entry yet has its own line at its date, tagged with where it stands", async ({ board }) => {
    const at = board.clock.now();
    await board.inDatabase((db) =>
      db
        .insertInto("credit_purchase")
        .values([
          { id: "started-one", buyer: board.demo.people.omar_h, pack: "pack25", credits: 235, cents: 2500, price_version: "v", state: "started", created_at: at },
          { id: "expired-one", buyer: board.demo.people.omar_h, pack: "pack10", credits: 90, cents: 1000, price_version: "v", state: "expired", created_at: new Date(at.getTime() - 60_000) },
        ])
        .execute(),
    );
    const page = await board.open("omar_h", { width: 375, at: "/account" });
    const lines = purchaseLine(page);
    await expect(lines).toHaveCount(2);
    await expect(lines.nth(0).locator(".sm-credit-label")).toHaveText(/^Purchase · \$25/);
    await expect(lines.nth(0).locator(".sm-credit-tag")).toHaveText("Not finished");
    await expect(lines.nth(0)).toContainText("You started buying 235 credits for $25. Stripe hasn’t confirmed this payment.");
    await expect(lines.nth(1).locator(".sm-credit-tag")).toHaveText("Not paid");
    await expect(lines.nth(1)).toContainText("The payment wasn’t finished, so nothing was charged.");
    for (const line of await lines.all()) await expectOneLine(line);
    await expectCleanScan(page);
  });

  test("M4d-13, K-04: an entry shows its date without the year this year, and with it otherwise, and keeps the full date on hover", async ({ board }) => {
    await board.inDatabase((db) =>
      db.transaction().execute(async (trx) => {
        await grantCredits(trx, { account: board.demo.people.omar_h, amount: 3, causedBy: null, at: new Date("2025-06-01T16:00:00.000Z") });
        await grantCredits(trx, { account: board.demo.people.omar_h, amount: 4, causedBy: null, at: board.clock.now() });
      }),
    );
    const page = await board.open("omar_h", { at: "/account" });
    const dates = usage(page).locator("time");
    await expect(dates).toHaveText(["Nov 16", "Jun 1, 2025"]);
    await expect(dates.first()).toHaveAttribute("title", /November 16, 2026/);
  });
});
