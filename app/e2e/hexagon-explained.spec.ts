// The hexagon's hint says what the vote means before you vote (M7-10, B-10, B-08). The builder, December 17: it "needs to
// explain that the vote represents that people who agree with the argument say the strongest arguments are represented
// below. Needs to be concise." The hint box also stays clear of the page's scrollbar, which covered its end.

import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";

const QUESTION = "Are the strongest arguments for the case represented here?";
const VOTE_WHY = "Voting and assessing evidence need “can vote” access.";

type Person = "maya.chen" | "lin.zhao" | "omar_h" | "tess.b";

function head(page: Page, board: TestBoard, side: "yes" | "no"): Locator {
  return page.locator(`.sm-column[data-option="${board.demo.options[side]}"] .sm-column-head`);
}
const hexagon = (page: Page, board: TestBoard, side: "yes" | "no" = "yes") => head(page, board, side).getByRole("button", { name: /^Are the strongest arguments for the case represented here\?/ });
const thumb = (page: Page, board: TestBoard) => head(page, board, "yes").getByRole("button", { name: /^I agree with the case for Yes\./ });
const panel = (page: Page) => page.getByRole("dialog", { name: QUESTION });

async function othersVote(board: TestBoard, answers: Partial<Record<Person, boolean | null>>): Promise<void> {
  const option = board.demo.options.yes;
  for (const [person, answer] of Object.entries(answers) as [Person, boolean | null][]) {
    await board.api(person).put(`options/${option}/agreement`, { agree: true });
    if (answer !== null) await board.api(person).put(`options/${option}/strongest`, { strongest: answer });
  }
}

/** The hint box's words and the screen reader's description are the same sentence. */
async function expectHint(hex: Locator, text: string): Promise<void> {
  await expect(hex).toHaveAttribute("data-tooltip", text);
  await expect(hex).toHaveAccessibleDescription(text);
}

async function answer(page: Page, board: TestBoard, yes: boolean): Promise<void> {
  await hexagon(page, board).click();
  await panel(page).getByRole("button", { name: yes ? "Yes" : "No" }).click();
  await page.keyboard.press("Escape");
}

test("M7-10, B-10: before a reader agrees, the hint says who voted and what their vote means, then what to do", async ({ board }) => {
  await othersVote(board, { "maya.chen": true, "lin.zhao": false, "omar_h": true });
  const page = await board.open("jordan_w");
  await expectHint(hexagon(page, board), "2 of 3 voters who agree say the strongest arguments are below. Agree first to vote.");
  await expectHint(hexagon(page, board, "no"), "People who agree can vote on whether the strongest arguments are below.");
  // Once you agree, you are asked the question itself.
  await thumb(page, board).click();
  await expectHint(hexagon(page, board), `${QUESTION} 2 of 3 people say yes.`);
  await answer(page, board, true);
  await expectHint(hexagon(page, board), "3 of 4 people say yes, including you.");
});

test("M7-10, B-10: one voter, and voters who all say no, each get a whole sentence", async ({ board }) => {
  await othersVote(board, { "maya.chen": true });
  const page = await board.open("jordan_w");
  await expectHint(hexagon(page, board), "1 voter who agrees says the strongest arguments are below. Agree first to vote.");
  await othersVote(board, { "maya.chen": false });
  await page.reload();
  await expectHint(hexagon(page, board), "1 voter who agrees says the strongest arguments are not below yet. Agree first to vote.");
  await othersVote(board, { "lin.zhao": false });
  await page.reload();
  await expectHint(hexagon(page, board), "None of the 2 voters who agree say the strongest arguments are below. Agree first to vote.");
});

test("M7-10, B-10: someone who can't vote reads why, then what the votes mean", async ({ board }) => {
  await othersVote(board, { "maya.chen": true, "lin.zhao": false });
  await board.setRole("jordan_w", "viewer");
  const page = await board.open("jordan_w");
  await expectHint(hexagon(page, board), `${VOTE_WHY} 1 of 2 voters who agree says the strongest arguments are below.`);
});

test("M7-10, B-10: the hint box stays clear of the page's scrollbar", async ({ board }) => {
  await othersVote(board, { "maya.chen": true, "lin.zhao": false, "omar_h": true });
  const page = await board.open("jordan_w", { width: 375 });
  // The test browser draws no scrollbar, so the page is told that one takes its last 15 px.
  await page.evaluate(() => Object.defineProperty(document.documentElement, "clientWidth", { get: () => window.innerWidth - 15 }));
  await hexagon(page, board).hover();
  const box = page.locator(".sm-hint");
  await expect(box).toBeVisible();
  const { x, width } = (await box.boundingBox())!;
  expect(x).toBeGreaterThanOrEqual(5);
  expect(x + width).toBeLessThanOrEqual(375 - 15 - 5);
});
