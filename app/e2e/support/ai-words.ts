// Everything a page says, by eye or to a screen reader, and whether any of it
// is about AI or credits (K-04, Dec 17).

import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

const ABOUT_AI = /\bAIs?\b|\bA\.I\.|artificial intelligence|\bcredits?\b|\brobots?\b/i;

/**
 * Every piece of text the page holds, shown or not: its text, the words a control is named, described, or hinted with,
 * and the browser's own accessibility tree. Text that is there but hidden counts too, since a press could show it.
 */
async function everythingSaid(page: Page): Promise<string[]> {
  const inPage = await page.evaluate(() => {
    const said: string[] = [document.title];
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const parent = texts.currentNode.parentElement;
      if (parent && !parent.closest("script, style")) said.push(texts.currentNode.textContent ?? "");
    }
    for (const element of document.body.querySelectorAll("*")) {
      for (const name of ["aria-label", "aria-description", "aria-roledescription", "aria-valuetext", "title", "alt", "placeholder", "data-tooltip", "data-drop-label"]) said.push(element.getAttribute(name) ?? "");
      if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) said.push(element.value);
    }
    return said;
  });
  return [...inPage, ...(await page.locator("body").ariaSnapshot()).split("\n")].map((text) => text.trim()).filter(Boolean);
}

/** The page's words about AI or credits, so a test can say it has some. */
export const aiWords = async (page: Page): Promise<string[]> => (await everythingSaid(page)).filter((text) => ABOUT_AI.test(text));

/** Says the page holds no word about AI or credits, and no robot or switch of AI's. `where` names the place in a failure. */
export async function expectNoAi(page: Page, where: string): Promise<void> {
  expect(await aiWords(page), where).toEqual([]);
  await expect(page.locator(".lucide-bot, .sm-ai, .sm-ai-glyph, .sm-ai-head, .sm-ai-card, .sm-mode-toggle, .sm-jobs"), `${where}: AI's own marks`).toHaveCount(0);
}
