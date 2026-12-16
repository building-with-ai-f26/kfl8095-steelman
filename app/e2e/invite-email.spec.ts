// Inviting by email on Share (M3e-4, H-01, H-05). The Owner types an address
// in Add people, whose placeholder is the prototype's "Username or email", and
// a pending invitation shows as the prototype's row: a mail icon in a dashed
// avatar, the address, and "Invited", as Notion labels one, with its role menu
// and Cancel invitation at the row's end, as Remove is. What happened is said
// under the field in a full sentence that never names the address, and the
// whole row is kept out of PostHog. The emailed link is the board's own:
// signed out it shows only Sign in, and the invited address then lands on the
// board at its role. Against the real service with sign-in turned on
// (support/sign-in.ts), and on the board fixture for the scan and screenshot.

import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { TEST_POSTHOG, expect as boardExpect, test as boardTest } from "./support/board.ts";
import { QUESTION, expect, signInByCode, test } from "./support/sign-in.ts";
import type { SignInSite } from "./support/sign-in.ts";

const OWNER = "maya.owner@example.test";
const INVITED = "lin.invited@example.test";
/** The service's clock in these sites, when it counts emails sent. */
const NOON = "2026-11-16T12:00:00Z";

const share = (page: Page) => page.getByRole("dialog", { name: "Share" });
const field = (page: Page) => share(page).getByRole("textbox", { name: "Add people" });
const newRole = (page: Page) => share(page).getByRole("combobox", { name: "Access level for new people" });
const inviteButton = (page: Page) => share(page).getByRole("button", { name: "Invite", exact: true });
const note = (page: Page) => share(page).locator(".sm-invite-note");
const fieldError = (page: Page) => share(page).locator("#sm-invite-error");
const pending = (page: Page) => share(page).locator(".sm-people > li.sm-invited");

async function openShare(page: Page): Promise<void> {
  await page.locator(".sm-head .sm-meta-vis .sm-meta-pill").click();
  await expect(share(page)).toBeVisible();
}

/** maya.chen, the demo board's Owner, gets an email to sign in with, and only invited people can open the board. */
async function ownerSignsIn(site: SignInSite): Promise<Page> {
  await site.sql("update account set email = $1, email_verified = true where username = 'maya.chen'", [OWNER]);
  await site.sql("update board set general_access = 'invited' where id = $1", [site.demo.board]);
  const page = await site.browse();
  await signInByCode(site, page, OWNER);
  await openShare(page);
  return page;
}

/** Signs in by email code on the page as it is, choosing a username if one is given, and stops wherever that lands. */
async function signInHere(site: SignInSite, page: Page, email: string, username?: string): Promise<void> {
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a code" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Check your email");
  await page.getByLabel("Code").fill(site.codeFor(email));
  await page.getByRole("button", { name: "Sign in" }).click();
  if (username !== undefined) {
    await page.getByLabel("Username").fill(username);
    await page.getByRole("button", { name: "Continue" }).click();
  }
}

async function inviteByEmail(page: Page, email: string, role = "voter"): Promise<void> {
  await newRole(page).selectOption(role);
  await field(page).fill(email);
  await inviteButton(page).click();
}

test("H-01, H-05: the Owner invites an address, it shows as pending with its role, and the sentence says so without the address", async ({ site }) => {
  const page = await ownerSignsIn(site);
  await expect(field(page)).toHaveAttribute("placeholder", "Username or email");

  await inviteByEmail(page, INVITED, "voter");

  await expect(note(page)).toHaveText("An invitation was sent. They can vote once they sign in with that address.");
  await expect(note(page)).toHaveAttribute("role", "status");
  await expect(field(page)).toHaveValue("");
  await expect(pending(page)).toHaveCount(1);
  await expect(pending(page)).toContainText(INVITED);
  await expect(pending(page)).toContainText("Invited");
  await expect(pending(page).getByRole("combobox", { name: `Access level for ${INVITED}` })).toHaveValue("voter");
  await expect(pending(page).getByRole("button", { name: `Cancel invitation to ${INVITED}` })).toBeVisible();
  await expect(pending(page).locator(".sm-avatar.sm-pending svg")).toHaveCount(1);
  await expect(pending(page)).toHaveClass(/ph-no-capture/);
  expect(site.sentAll(INVITED).filter((sent) => sent.kind === "invite")).toHaveLength(1);
  await expect(page.locator("#sm-status")).not.toContainText(INVITED);

  await page.reload();
  await openShare(page);
  await expect(pending(page)).toContainText(INVITED);
});

test("H-01: each sentence shows under the field and is read out", async ({ site }) => {
  const page = await ownerSignsIn(site);

  await field(page).fill("lin@example");
  await inviteButton(page).click();
  await expect(fieldError(page)).toHaveText("That email address doesn’t look right. Check it and try again.");
  await expect(fieldError(page)).toHaveAttribute("role", "alert");

  await inviteByEmail(page, INVITED, "voter");
  await expect(note(page)).toHaveText("An invitation was sent. They can vote once they sign in with that address.");

  await inviteByEmail(page, INVITED, "voter");
  await expect(fieldError(page)).toHaveText("That address already has an invitation.");

  await inviteByEmail(page, INVITED, "editor");
  await expect(note(page)).toHaveText("The invitation now says they can edit.");
  await expect(pending(page).getByRole("combobox")).toHaveValue("editor");

  await pending(page).getByRole("combobox").selectOption("contributor");
  await expect(note(page)).toHaveText("The invitation now says they can contribute.");

  // At the day's budget for invitation and daily emails, the invitation is kept and the Owner sends the link.
  for (let i = 0; i < 60; i++) await site.sql("insert into sign_in.sent_email (address_hash, sent_at) values ('daily-email-budget', $1)", [NOON]);
  await inviteByEmail(page, "kai.later@example.test", "viewer");
  await expect(note(page)).toHaveText("The invitation is saved, but the email wasn’t sent. Copy the link and send it yourself.");
  await expect(pending(page)).toHaveCount(2);

  await pending(page).filter({ hasText: "kai.later" }).getByRole("button", { name: /^Cancel invitation/ }).click();
  await expect(note(page)).toHaveText("The invitation was cancelled.");
  await expect(field(page)).toBeFocused();
  await expect(pending(page)).toHaveCount(1);

  for (const sentence of await share(page).locator(".sm-invite-note, #sm-invite-error").allInnerTexts()) expect(sentence).not.toContain("@");
});

test("H-01, H-05: signed out, the emailed link shows only Sign in; the invited address signs in by code and lands on the board at its role, and the Owner's list then shows its username", async ({ site }) => {
  const owner = await ownerSignsIn(site);
  await inviteByEmail(owner, INVITED, "voter");
  await expect(pending(owner)).toHaveCount(1);
  const link = site.sentAll(INVITED).find((sent) => sent.kind === "invite")!.invite!.link;
  expect(link).toBe(`${site.origin}${site.boardPath}`);

  const invited = await site.browse();
  await invited.goto(link);
  await expect(invited.getByLabel("Email")).toBeVisible();
  await expect(invited.getByText(QUESTION)).toHaveCount(0);

  await signInHere(site, invited, INVITED, "lin_invited");
  await expect(invited.getByRole("heading", { level: 1 })).toHaveText(QUESTION);
  await expect(invited).toHaveURL(link);
  await openShare(invited);
  await expect(share(invited).locator(".sm-people > li").filter({ hasText: "lin_invited" })).toContainText("can vote");

  await owner.reload();
  await openShare(owner);
  await expect(share(owner).locator(".sm-people > li").filter({ hasText: "lin_invited" })).toHaveCount(1);
  await expect(pending(owner)).toHaveCount(0);
});

test("H-01: a cancelled invitation leaves that address with the no-access card, and arrowing through the pending role menu never cancels", async ({ site }) => {
  const owner = await ownerSignsIn(site);
  await inviteByEmail(owner, INVITED, "voter");
  await expect(pending(owner)).toHaveCount(1);

  const menu = pending(owner).getByRole("combobox");
  await menu.focus();
  for (const key of ["ArrowDown", "ArrowDown", "ArrowUp", "ArrowDown"]) await menu.press(key);
  await expect(pending(owner)).toHaveCount(1);

  await pending(owner).getByRole("button", { name: `Cancel invitation to ${INVITED}` }).click();
  await expect(pending(owner)).toHaveCount(0);
  await expect(field(owner)).toBeFocused();

  const invited = await site.browse();
  await invited.goto(site.boardPath);
  await signInHere(site, invited, INVITED, "lin_invited");
  await expect(invited.getByRole("heading", { level: 1 })).toHaveText("You need access");
});

test("H-01: someone who isn't the Owner sees no pending address", async ({ site }) => {
  const owner = await ownerSignsIn(site);
  await inviteByEmail(owner, INVITED, "voter");
  await expect(pending(owner)).toHaveCount(1);
  await site.sql("update account set email = 'lin.zhao@example.test', email_verified = true where username = 'lin.zhao'");

  const other = await site.browse();
  await signInByCode(site, other, "lin.zhao@example.test");
  await openShare(other);
  await expect(share(other).locator(".sm-people > li").first()).toBeVisible();
  await expect(share(other).locator(".sm-invited")).toHaveCount(0);
  await expect(share(other)).not.toContainText(INVITED);
});

test.describe("with a PostHog key", () => {
  test.use({ analytics: true });

  test("H-01, M-08: nothing sent to PostHog holds the invited address", async ({ site }) => {
    await site.sql("update account set email = $1, email_verified = true where username = 'maya.chen'", [OWNER]);
    await site.sql("update board set general_access = 'invited' where id = $1", [site.demo.board]);
    const sent: string[] = [];
    const page = await site.browse();
    await page.context().route(`${TEST_POSTHOG.host}/**`, (route) => {
      sent.push(route.request().url(), route.request().postData() ?? "");
      return route.fulfill({ contentType: "text/javascript", body: RECORDER });
    });
    await page.goto(site.boardPath);
    await signInByCode(site, page, OWNER);
    // The first-visit notice: analytics stay on, so the recorder sees whatever the page would send.
    const ok = page.locator(".sm-analytics-ok");
    if (await ok.count()) await ok.click();
    await openShare(page);
    await inviteByEmail(page, INVITED, "voter");
    await expect(pending(page)).toHaveCount(1);
    await pending(page).getByRole("combobox").selectOption("editor");
    await expect(note(page)).toHaveText("The invitation now says they can edit.");
    await pending(page).getByRole("button", { name: /^Cancel invitation/ }).click();
    await expect(note(page)).toHaveText("The invitation was cancelled.");

    const calls = await page.evaluate(() => (window as unknown as { __posthogCalls?: unknown[] }).__posthogCalls ?? []);
    expect(JSON.stringify(calls)).not.toContain("lin.invited");
    for (const each of sent) expect(each).not.toContain("lin.invited");
  });
});

/** Stands in for PostHog's script: notes every call made to it, as profiles.spec.ts does. */
const RECORDER = `(() => {
  const queued = window.posthog;
  const calls = (window.__posthogCalls = []);
  for (const [key, options] of queued._i) calls.push(["init", key, options]);
  for (const call of queued) calls.push(call);
  window.posthog = new Proxy({ __loaded: true }, { get: (target, name) => (name in target ? target[name] : (...args) => void calls.push([name, ...args])) });
})();`;

for (const size of [
  { name: "desktop", width: 1280 },
  { name: "375", width: 375 },
] as const) {
  boardTest(`H-01, M-04: Share with a pending invitation passes an accessibility scan, and looks as saved, at ${size.name} width`, async ({ board }) => {
    await board.api("maya.chen").post("invites", { email: "lin.invited@example.test", role: "voter" });
    const owner = await board.open("maya.chen", { width: size.width });
    await owner.locator(".sm-head .sm-meta-vis .sm-meta-pill").click();
    await owner.clock.runFor(500);
    await boardExpect(pending(owner)).toHaveCount(1);

    const results = await new AxeBuilder({ page: owner }).analyze();
    boardExpect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
    await boardExpect(owner).toHaveScreenshot(`share-pending-${size.name}.png`, {
      mask: [owner.getByRole("img", { name: "QR code for this steelman’s link" })],
    });
  });
}

boardTest("H-01, M-03: at 375 px Add people's placeholder fits in its field", async ({ board }) => {
  const owner = await board.open("maya.chen", { width: 375 });
  await owner.locator(".sm-head .sm-meta-vis .sm-meta-pill").click();
  await owner.clock.runFor(500);
  const input = share(owner).getByRole("textbox", { name: "Add people" });
  await boardExpect(input).toHaveAttribute("placeholder", "Username or email");
  const room = await input.evaluate((element: HTMLInputElement) => {
    const style = getComputedStyle(element, "::placeholder");
    const context = document.createElement("canvas").getContext("2d")!;
    context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const own = getComputedStyle(element);
    return { text: context.measureText(element.placeholder).width, space: element.clientWidth - parseFloat(own.paddingLeft) - parseFloat(own.paddingRight) };
  });
  boardExpect(room.text).toBeLessThanOrEqual(room.space);
});

/** An address near the longest people really have: a 64-character local part and a long domain, with nothing to break at. */
const LONG_ADDRESS = `${"w".repeat(64)}@studentservicesdepartmentofeducation.example.test`;

for (const width of [320, 375, 1280]) {
  boardTest(`H-01, M-03: at ${width} px a long pending address and a long username leave every role menu and × inside Share`, async ({ board }) => {
    // The widest username there can be: 20 wide letters.
    await board.inDatabase((db) => db.updateTable("account").set({ username: "w".repeat(20) }).where("id", "=", board.demo.people["tess.b"]).execute());
    await board.api("maya.chen").post("invites", { email: LONG_ADDRESS, role: "voter" });
    const owner = await board.open("maya.chen", { width });
    await owner.locator(".sm-head .sm-meta-vis .sm-meta-pill").click();
    await owner.clock.runFor(500);
    await boardExpect(pending(owner)).toHaveCount(1);

    // The test-account switch is only in development and tests, and is wider than a phone by itself, so it is set aside.
    await owner.locator(".sm-test-user").evaluate((element: HTMLElement) => (element.style.display = "none"));
    boardExpect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const panel = (await share(owner).boundingBox())!;
    const rows = share(owner).locator(".sm-people > li");
    for (let i = 0; i < (await rows.count()); i++) {
      for (const control of await rows.nth(i).locator("select, button").all()) {
        const box = (await control.boundingBox())!;
        boardExpect(box.x, `row ${i}`).toBeGreaterThanOrEqual(panel.x);
        boardExpect(box.x + box.width, `row ${i}`).toBeLessThanOrEqual(panel.x + panel.width);
        await control.click({ trial: true });
      }
    }
    // The address is cut short on one line with "…", and whole in its hover title and its accessible names.
    const address = pending(owner).getByText(LONG_ADDRESS);
    await boardExpect(address).toHaveAttribute("title", LONG_ADDRESS);
    boardExpect(await address.evaluate((element) => [getComputedStyle(element).textOverflow, getComputedStyle(element).whiteSpace])).toEqual(["ellipsis", "nowrap"]);
    await boardExpect(share(owner).getByRole("button", { name: `Cancel invitation to ${LONG_ADDRESS}` })).toBeVisible();
    await boardExpect(share(owner).getByRole("combobox", { name: `Access level for ${LONG_ADDRESS}` })).toBeVisible();
  });
}
