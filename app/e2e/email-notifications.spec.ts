// Email notifications and the unsubscribe page (M3e-5, L-07, M-07). Your
// account has a group, Email notifications, after Sign in with, with two on
// and off rows, Replies and Closing soon, both on, as GitHub subscribes you to
// what you take part in. An account with no email has no group. An email's
// unsubscribe link opens a page that is readable signed out and changes
// nothing until its button is pressed, because mail scanners open links. The
// sealed value rides in the address's fragment, is taken out of the address
// once read, and never reaches PostHog, which doesn't start on that page.

import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { sealUnsubscribe } from "../server/src/unsubscribe.ts";
import { TEST_POSTHOG, expect as boardExpect, test as boardTest } from "./support/board.ts";
import { expect, signInByCode, test } from "./support/sign-in.ts";
import type { SignInSite } from "./support/sign-in.ts";

/** The e2e site's signing secret (support/sign-in.ts), which the link's key is derived from. Not a secret. */
const SECRET = "e2e-only-signing-key-not-a-secret-000000000000";
const LIN = "lin.zhao@example.test";

const group = (page: Page) => page.locator(".sm-rgroup").filter({ has: page.getByRole("heading", { name: "Email notifications" }) });
const toggle = (page: Page, name: string) => group(page).getByRole("switch", { name });

/** lin.zhao gets an email to sign in with, and signs in, on Your account. */
async function linOnAccount(site: SignInSite, width = 1280): Promise<Page> {
  await site.sql("update account set email = $1, email_verified = true where username = 'lin.zhao'", [LIN]);
  const page = await site.browse({ width });
  await signInByCode(site, page, LIN);
  await page.goto("/account");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your account");
  return page;
}

async function scan(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

test("L-07: both rows show on; turning Replies off says so, and it stays off after a reload", async ({ site }) => {
  const page = await linOnAccount(site);
  await expect(toggle(page, "Replies")).toHaveAttribute("aria-checked", "true");
  await expect(toggle(page, "Closing soon")).toHaveAttribute("aria-checked", "true");
  // After Sign in with.
  const headings = await page.locator(".sm-rgroup h2").allTextContents();
  expect(headings.indexOf("Email notifications")).toBe(headings.indexOf("Sign in with") + 1);

  await toggle(page, "Replies").click();
  await expect(toggle(page, "Replies")).toHaveAttribute("aria-checked", "false");
  await expect(page.locator("#sm-status")).toHaveText("Reply emails are off.");

  await page.reload();
  await expect(toggle(page, "Replies")).toHaveAttribute("aria-checked", "false");
  await expect(toggle(page, "Closing soon")).toHaveAttribute("aria-checked", "true");
});

test("L-07: by keyboard alone, Closing soon turns off and on again", async ({ site }) => {
  const page = await linOnAccount(site);
  await toggle(page, "Closing soon").focus();
  await page.keyboard.press("Space");
  await expect(toggle(page, "Closing soon")).toHaveAttribute("aria-checked", "false");
  await expect(page.locator("#sm-status")).toHaveText("Closing-soon emails are off.");
  await page.keyboard.press("Enter");
  await expect(toggle(page, "Closing soon")).toHaveAttribute("aria-checked", "true");
  await expect(page.locator("#sm-status")).toHaveText("Closing-soon emails are on.");
});

boardTest("L-07: an account with no email sees no Email notifications group", async ({ board }) => {
  const page = await board.open("jordan_w");
  await page.goto("/account");
  await boardExpect(page.getByRole("heading", { level: 1 })).toHaveText("Your account");
  await boardExpect(page.getByRole("heading", { name: "Email notifications" })).toHaveCount(0);
});

test("L-07, M-07: signed out, opening the link changes nothing, the address loses the link, and Stop emails turns that email off", async ({ site }) => {
  const token = sealUnsubscribe(SECRET, site.demo.people["lin.zhao"], "replies");
  const page = await site.browse();
  await page.goto(`/unsubscribe#${token}`);

  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Stop reply emails?");
  await expect(page.getByText("Steelman stops emailing you about replies to your comments.")).toBeVisible();
  expect(page.url()).not.toContain(token);
  expect(new URL(page.url()).pathname).toBe("/unsubscribe");

  // Nothing changed yet: Lin's account still reads on.
  const lin = await linOnAccount(site);
  await expect(toggle(lin, "Replies")).toHaveAttribute("aria-checked", "true");

  await page.getByRole("button", { name: "Stop emails" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Reply emails are off.");
  await expect(page.getByRole("link", { name: "Your account" })).toHaveAttribute("href", "/account");
  await lin.reload();
  await expect(toggle(lin, "Replies")).toHaveAttribute("aria-checked", "false");
  await expect(toggle(lin, "Closing soon")).toHaveAttribute("aria-checked", "true");
});

test("L-07: a link the service can't read says so and never says that anything changed", async ({ site }) => {
  const page = await site.browse();
  await page.goto("/unsubscribe#not-a-real-link");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("This link doesn’t work");
  await expect(page.getByText("You can change your email settings in Your account.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop emails" })).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText("off");
});

test("L-07: the unsubscribe page works by keyboard alone", async ({ site }) => {
  const token = sealUnsubscribe(SECRET, site.demo.people["lin.zhao"], "closing");
  const page = await site.browse();
  await page.goto(`/unsubscribe#${token}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Stop closing-soon emails?");
  // The title holds the keyboard's place, as a new page's does; the next Tab is the button.
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Stop emails" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Closing-soon emails are off.");
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
});

for (const width of [1280, 375]) {
  test(`L-07, M-04: Email notifications and the unsubscribe page pass an accessibility scan at ${width} px`, async ({ site }) => {
    const account = await linOnAccount(site, width);
    await expect(toggle(account, "Replies")).toBeVisible();
    await scan(account);

    const page = await site.browse({ width });
    await page.goto(`/unsubscribe#${sealUnsubscribe(SECRET, site.demo.people["lin.zhao"], "replies")}`);
    await expect(page.getByRole("button", { name: "Stop emails" })).toBeVisible();
    await scan(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.getByRole("button", { name: "Stop emails" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Reply emails are off.");
    await scan(page);
  });
}

test.describe("with a PostHog key", () => {
  test.use({ analytics: true });

  test("L-07, M-08: opening and using the page, then following its link to Your account, sends PostHog nothing that holds the link", async ({ site }) => {
    await site.sql("update account set email = $1, email_verified = true where username = 'lin.zhao'", [LIN]);
    const token = sealUnsubscribe(SECRET, site.demo.people["lin.zhao"], "replies");
    const sent: string[] = [];
    const page = await site.browse();
    await page.context().route(`${TEST_POSTHOG.host}/**`, (route) => {
      sent.push(route.request().url(), route.request().postData() ?? "");
      return route.fulfill({ contentType: "text/javascript", body: "" });
    });
    await signInByCode(site, page, LIN);

    await page.goto(`/unsubscribe#${token}`);
    await page.getByRole("button", { name: "Stop emails" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Reply emails are off.");
    // The page never starts PostHog: its stand-in was never put on it.
    expect(await page.evaluate(() => "posthog" in window)).toBe(false);
    await page.getByRole("link", { name: "Your account" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your account");
    const referrer = await page.evaluate(() => document.referrer);
    expect(referrer).not.toContain(token);

    for (const each of sent) expect(each).not.toContain(token.slice(0, 16));
  });
});

test("L-07: the daily email's link stops both kinds, after its button is pressed", async ({ site }) => {
  const token = sealUnsubscribe(SECRET, site.demo.people["lin.zhao"], "all");
  const page = await site.browse();
  await page.goto(`/unsubscribe#${token}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Stop daily emails?");
  await expect(page.getByText("Steelman stops emailing you about replies and steelmen that close soon.")).toBeVisible();
  await page.getByRole("button", { name: "Stop emails" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Daily emails are off.");
  const lin = await linOnAccount(site);
  await expect(toggle(lin, "Replies")).toHaveAttribute("aria-checked", "false");
  await expect(toggle(lin, "Closing soon")).toHaveAttribute("aria-checked", "false");
});
