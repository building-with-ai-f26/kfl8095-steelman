// Email addresses and sign-in codes stay out of screen replays (M-08, L-01, L-04). PostHog masks what is typed into a
// field, but the page also shows the email you asked a code for, and the code boxes repeat each digit you type. PostHog
// leaves out anything inside ph-no-capture, so each of those must sit inside it. The privacy page says replays hide
// what you type and your email. On Nov 30, a tester's replay showed both (Build 4).

import type { Page } from "@playwright/test";
import { expect, signInByCode, test } from "./support/sign-in.ts";

/**
 * Everything on the page that shows `email` or a typed code digit outside ph-no-capture: text, attribute values, and
 * the code boxes. An empty list means a replay shows none of it.
 */
async function shownToReplays(page: Page, email: string): Promise<string[]> {
  return page.evaluate((email) => {
    const found: string[] = [];
    const hidden = (element: Element | null) => !!element?.closest(".ph-no-capture");
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.textContent?.toLowerCase().includes(email) && !hidden(node.parentElement)) found.push(`text in <${node.parentElement?.tagName.toLowerCase()}>: ${node.textContent.trim()}`);
    }
    for (const element of document.body.querySelectorAll("*")) {
      if (hidden(element)) continue;
      for (const attribute of element.attributes) {
        // A field's value is masked by PostHog's maskAllInputs, so only other attributes count.
        if (attribute.name !== "value" && attribute.value.toLowerCase().includes(email)) found.push(`${attribute.name} on <${element.tagName.toLowerCase()}>`);
      }
    }
    for (const box of document.querySelectorAll(".sm-code-box")) {
      if (box.textContent && !hidden(box)) found.push(`code digit ${box.textContent}`);
    }
    return found;
  }, email.toLowerCase());
}

const SAM = "sam.reyes@school.example.edu";

test("M-08, L-01: on Check your email, a replay shows neither the email nor the code typed so far", async ({ site }) => {
  const page = await site.browse();
  await page.goto(site.boardPath);
  await page.getByLabel("Email").fill(SAM);
  await page.getByRole("button", { name: "Email me a code" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Check your email");
  await page.getByLabel("Code").fill("123456");
  await expect(page.locator(".sm-code-box").last()).toHaveText("6");
  expect(await shownToReplays(page, SAM)).toEqual([]);

  // A wrong code keeps the digits in the boxes, with an error.
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  expect(await shownToReplays(page, SAM)).toEqual([]);

  // Send a new code says the email again.
  await page.getByRole("button", { name: "Send a new code" }).click();
  await expect(page.getByText(/^We sent a new code to/)).toBeVisible();
  expect(await shownToReplays(page, SAM)).toEqual([]);
});

test("M-08, L-04: confirming a new email, a replay shows neither address nor the code typed so far", async ({ site }) => {
  const OLD = "ana.lu@school.example.edu";
  const NEW = "ana.lu@home.example.org";
  const page = await site.browse();
  await signInByCode(site, page, OLD, "ana_lu");
  await page.goto("/account");
  const card = page.getByRole("region", { name: "Your account" });
  expect(await shownToReplays(page, OLD)).toEqual([]);
  await card.locator(".sm-rrow", { hasText: "Email" }).first().getByRole("button", { name: "Change" }).click();
  await card.getByLabel("New email").fill(NEW);
  await card.getByRole("button", { name: "Send code" }).click();
  const confirm = card.getByRole("group", { name: "Confirm your new email" });
  await expect(confirm).toBeVisible();
  await confirm.getByLabel("Code").fill("123456");
  await expect(confirm.locator(".sm-code-box").last()).toHaveText("6");
  expect(await shownToReplays(page, NEW)).toEqual([]);
  expect(await shownToReplays(page, OLD)).toEqual([]);
});
