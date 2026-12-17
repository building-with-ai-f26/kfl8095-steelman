// The hexagon's hint, made short (M7-2; M5-3, B-10): the builder, Dec 16, "it gives like a paragraph description. This
// needs to be much shorter." One short hint, the same in the hint box and for a screen reader: the reader's own answer
// with the count, or what stands in their way (or the question), then the count. Nothing says the colour waits for 5
// answers, though it still does.

import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";

const QUESTION = "Are the strongest arguments for the case represented here?";
const VOTE_WHY = "Voting and assessing evidence need “can vote” access.";
const CLOSED_WHY = "This board is closed.";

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

test("M7-2, M5-3, B-10: a reader who doesn't agree yet is told to agree first, then the count", async ({ board }) => {
  await othersVote(board, { "maya.chen": true, "lin.zhao": false, "omar_h": true });
  const page = await board.open("jordan_w");
  await expectHint(hexagon(page, board), "2 of 3 voters who agree say the strongest arguments are below. Agree first to vote.");
  // With nobody answered on the other side, the hint is the one sentence.
  await expectHint(hexagon(page, board, "no"), "People who agree can vote on whether the strongest arguments are below.");
});

test("M7-2, M5-3, B-10: a reader who agrees and hasn't answered sees the question, then the count", async ({ board }) => {
  await othersVote(board, { "maya.chen": true });
  const page = await board.open("jordan_w");
  await thumb(page, board).click();
  await expectHint(hexagon(page, board), `${QUESTION} 1 person says yes.`);
});

test("M7-2, M5-3, B-10: a reader who answered alone sees only their answer", async ({ board }) => {
  const page = await board.open("jordan_w");
  await thumb(page, board).click();
  await expectHint(hexagon(page, board), QUESTION);
  await answer(page, board, true);
  await expectHint(hexagon(page, board), "You said yes.");
  await answer(page, board, false);
  await expectHint(hexagon(page, board), "You said no.");
});

test("M7-2, M5-3, B-10: a reader who answered among others sees the count with their own answer", async ({ board }) => {
  await othersVote(board, { "maya.chen": true, "lin.zhao": false });
  const page = await board.open("jordan_w");
  await thumb(page, board).click();
  await answer(page, board, true);
  await expectHint(hexagon(page, board), "2 of 3 people say yes, including you.");
  await answer(page, board, false);
  await expectHint(hexagon(page, board), "1 of 3 people says yes. You said no.");
});

test("M7-2, M5-3, B-10, B-08: a reader who can't vote sees the reason, then the count", async ({ board }) => {
  await othersVote(board, { "maya.chen": true, "lin.zhao": true });
  await board.setRole("jordan_w", "viewer");
  const viewer = await board.open("jordan_w");
  await expectHint(hexagon(viewer, board), `${VOTE_WHY} 2 of 2 voters who agree say the strongest arguments are below.`);

  await board.api("maya.chen").put("closed", {});
  const closed = await board.open("tess.b");
  await expectHint(hexagon(closed, board), `${CLOSED_WHY} 2 of 2 voters who agree say the strongest arguments are below.`);
  await expectHint(hexagon(closed, board, "no"), CLOSED_WHY);
});

test("M7-2, M5-3, B-10: nothing on the board mentions the colour or 5 answers, and the colour still waits for the fifth", async ({ board }) => {
  await othersVote(board, { "maya.chen": true, "lin.zhao": true, "omar_h": true });
  const page = await board.open("jordan_w");
  await thumb(page, board).click();
  await answer(page, board, true);
  const said = await page.evaluate(() => [document.body.innerText, ...[...document.querySelectorAll("[data-tooltip], [aria-label]")].map((each) => `${each.getAttribute("data-tooltip") ?? ""} ${each.getAttribute("aria-label") ?? ""}`), ...[...document.querySelectorAll("[hidden]")].map((each) => each.textContent ?? "")].join("\n"));
  expect(said).not.toMatch(/colou?r|5 answers|five answers/i);
  // 4 answers: the lit edges are still the meter's neutral gray.
  const lit = await hexagon(page, board).locator("svg line[stroke-width='2.5']").evaluateAll((lines) => lines.map((line) => (line as SVGElement).style.stroke));
  expect(lit.length).toBeGreaterThan(0);
  for (const stroke of lit) expect(stroke).toBe("var(--sm-cred-mid)");
});

test("M7-2, M5-3, B-10: when nobody who answered says yes, the count starts with None", async ({ board }) => {
  await othersVote(board, { "maya.chen": false, "lin.zhao": false, "omar_h": false });
  const page = await board.open("jordan_w");
  await expectHint(hexagon(page, board), "None of the 3 voters who agree say the strongest arguments are below. Agree first to vote.");
  await thumb(page, board).click();
  await answer(page, board, false);
  await expectHint(hexagon(page, board), "None of the 4 people say yes. You said no.");
});
