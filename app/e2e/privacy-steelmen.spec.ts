// The privacy page says "steelmen" and promises nothing about restores (M-07,
// M-08, M3d-45): the builder decided on Nov 29 (answers 16 and 17) that the
// page says "steelmen" in place of "boards" in every sentence, as the app's
// New steelman and Your steelmen do, and drops the sentence about restoring a
// backup until a runbook for restoring one exists. No claim changes its
// meaning. Read signed out, at desktop width and at 375 px. The date matches
// any date, as privacy.spec.ts matches it, so this test doesn't pin the day
// the version merges.

import AxeBuilder from "@axe-core/playwright";
import type { Browser, Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";

const SIZES = [1280, 375] as const;

/** A browser session nobody is signed in to, at the same service as the board's. */
async function signedOut(browser: Browser, origin: string, path: string, width: number): Promise<Page> {
  const context = await browser.newContext({ baseURL: origin, viewport: { width, height: 900 } });
  const page = await context.newPage();
  await page.goto(path);
  return page;
}

/** This version's sentence under "Changes to this page". */
const CHANGE = "This version uses the word steelman throughout, as the rest of Steelman does, and it no longer says what happens to deletions when we restore a backup.";

/** Each sentence this version changes, in the order the page has them (the test checks the order). */
const CHANGED = [
  // What we collect
  "We keep the arguments, wordings, context, and sources that you write on the steelmen you join.",
  "We keep the comments you write on steelmen, until you delete them.",
  "We keep the steelmen you are on, your role on each, and whether you were invited or came by the steelman’s link.",
  "If we suspend your account, you are signed out everywhere and can’t sign in again until we lift the suspension. What you wrote stays on its steelmen. We keep when we suspended your account, even after the account is deleted.",
  // Who sees what
  "Everyone who can open a steelman sees what you write there, with your username beside it. Your username links to your profile, which shows each signed-in person the arguments, wordings, and sources you added on the steelmen where they have a role.",
  "In a public space, only its admins and owner see its member list. Other members see your username only where you write and on the steelmen you are on.",
  "Everyone who can open a steelman sees the usernames of everyone on it, whether they were invited or came by its link.",
  "Everyone who can open a steelman sees its history. The history shows who did what there and when, including when you added each argument and wording. It never shows your votes.",
  "When you report that a source can’t be opened, everyone who can open that steelman sees that you reported it. The steelman’s history keeps a record of your report even after the report is cleared.",
  // Cookies and analytics
  "A replay shows what was on your screen, such as the steelmen you read, but it hides what you type and your email.",
  "Replays also hide usernames where steelmen, spaces, profiles, and Your account show them, and they hide space names, comments, sources, and the wordings on cards.",
  "They show a steelman’s question and the context of a card you open.",
  "The address of each page you visit goes to PostHog, and it includes the IDs of the steelmen, wordings, comments, and spaces you open.",
  "An event doesn’t say who you are, which steelman it was on, or what you wrote.",
  // How long we keep it
  "We keep what you write, and the record of changes to a steelman, for as long as the steelman exists.",
  "When two arguments are combined, we keep your earlier importance votes on them for as long as the steelman exists, so the combine can be undone.",
  "We keep daily backups of the database for 14 days and weekly backups for 8 weeks. Something deleted stays in a backup until it expires. The database can also be restored to any moment in the last 7 days.",
  // Your choices
  "What you wrote stays on its steelmen and is credited to deleted_account, so other people’s work keeps its context.",
  "A steelman you own in a space passes to the space’s owner, or else to its longest-standing admin. Otherwise the steelman passes to its longest-standing editor, or else to its longest-standing contributor. If no one can take it, the steelman is deleted with everything on it.",
  // Changes to this page
  CHANGE,
];

/** The restore sentence (answer 16) and the last version's sentence under "Changes to this page". */
const GONE = [
  "If we restore a backup, every deletion made since the backup was made is applied again.",
  "every deletion made since",
  "This version, from November 28, 2026",
];

for (const width of SIZES) {
  test(`M-07, M-08: signed out at ${width} px, the privacy page says steelmen and never boards, drops the restore sentence, and says what this version changed`, async ({ board, browser }) => {
    const origin = new URL((await board.open("jordan_w")).url()).origin;
    const page = await signedOut(browser, origin, "/privacy", width);
    const main = page.locator("main");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Privacy");

    await expect(page.locator(".sm-privacy-date")).toHaveText(/^Updated \w+ \d{1,2}, \d{4}$/);
    const text = (await main.innerText()).replace(/\s+/g, " ");
    expect(text.match(/\bboards?\b/gi) ?? []).toEqual([]);
    for (const sentence of CHANGED) await expect(main).toContainText(sentence);
    // In the order this list has them, which is the page's order.
    const at = CHANGED.map((sentence) => text.indexOf(sentence));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    for (const sentence of GONE) await expect(main).not.toContainText(sentence);

    // "Changes to this page" keeps its first sentence and then says what this version changed.
    const changes = page.getByRole("heading", { name: "Changes to this page" });
    await expect(changes.locator("xpath=following-sibling::p[1]")).toHaveText("We date each change at the top of this page, so the date shows when what we keep about you last changed.");
    await expect(changes.locator("xpath=following-sibling::p[2]")).toHaveText(CHANGE);

    // Every line is a sentence (rule 13); the date line is a label, as GitHub's "Effective date" is.
    const lines = (await page.locator("main li, main p:not(.sm-privacy-date)").allInnerTexts()).map((line) => line.replace(/\s+/g, " ").trim());
    expect(lines.length).toBeGreaterThan(20);
    expect(lines.filter((line) => !/^[A-Z0-9]/.test(line) || !/[.]$/.test(line))).toEqual([]);

    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  });
}
