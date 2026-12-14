// The two votes on a side's whole case in each side's header (M5-3, B-10, B-08), built from the approved mock-up
// docs/design/explorations/case-votes.html: a thumbs-up for "I agree with this case", and beside it a hexagon whose
// panel asks "Are the strongest arguments for the case represented here?", which only a reader who agrees with that
// side answers. Neither has visible words; each control's meaning is in its hint and its name, and each press is
// announced in a sentence.

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { POLL_MS, expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";

const SIZES = [
  { name: "1280", width: 1280 },
  { name: "375", width: 375 },
] as const;

const VOTE_WHY = "Voting and assessing evidence need “can vote” access.";
const CLOSED_WHY = "This board is closed.";

const status = (page: Page) => page.locator("#sm-status");
const pill = (page: Page) => page.locator(".sm-fresh");

/** A side's header on the board, or on Strongest case. */
function head(page: Page, board: TestBoard, side: "yes" | "no"): Locator {
  const id = board.demo.options[side];
  return page.locator(`.sm-column[data-option="${id}"] .sm-column-head`);
}
const name = (side: "yes" | "no") => (side === "yes" ? "Yes" : "No");
// Each name starts with what the control asks, and ends with the number it shows, in a sentence (label in name).
const thumb = (page: Page, board: TestBoard, side: "yes" | "no") => head(page, board, side).getByRole("button", { name: new RegExp(`^I agree with the case for ${name(side)}\\.`) });
const hexagon = (page: Page, board: TestBoard, side: "yes" | "no") => head(page, board, side).getByRole("button", { name: /^Are the strongest arguments for the case represented here\?/ });
// The question doesn't name the side; only one panel is open at a time.
const panel = (page: Page) => page.getByRole("dialog", { name: "Are the strongest arguments for the case represented here?" });
const count = (control: Locator) => control.locator(".sm-count");

/** On a phone the board shows one side at a time: its tab brings the other. */
async function showSide(page: Page, side: "yes" | "no", width: number): Promise<void> {
  if (width < 860) await page.getByRole("tablist", { name: "Sides" }).getByRole("tab", { name: new RegExp(`^${name(side)}`) }).click();
}

/** Other people's votes, straight through the API: each agrees with `side`, and answers as given (true, false, or no answer). */
async function othersVote(board: TestBoard, side: "yes" | "no", answers: Partial<Record<"maya.chen" | "lin.zhao" | "omar_h" | "tess.b", boolean | null>>): Promise<void> {
  const option = board.demo.options[side];
  for (const [person, answer] of Object.entries(answers) as ["maya.chen" | "lin.zhao" | "omar_h" | "tess.b", boolean | null][]) {
    await board.api(person).put(`options/${option}/agreement`, { agree: true });
    if (answer !== null) await board.api(person).put(`options/${option}/strongest`, { strongest: answer });
  }
}

/** The reader's own row on the service, as their board read sends it. */
async function serviceRow(board: TestBoard, side: "yes" | "no") {
  const snapshot = await board.api("jordan_w").snapshot();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return snapshot.options.find((option: any) => option.id === board.demo.options[side]).caseVotes;
}

/** Takes the cursor off the control last pressed, so a saved screenshot shows the header without a focus ring. */
async function blur(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

function writesSent(page: Page): string[] {
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && new URL(request.url()).pathname.startsWith("/api/boards/")) sent.push(`${request.method()} ${request.url()}`);
  });
  return sent;
}

async function expectNoAxeViolations(page: Page, where: string): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`), where).toEqual([]);
}

/** The hexagon's six edges, as drawn: each line's stroke and width. */
async function edges(control: Locator): Promise<{ stroke: string; width: string; dashed: boolean }[]> {
  return control.locator("svg line, svg polygon").evaluateAll((lines) =>
    lines.map((line) => ({ stroke: (line as SVGElement).style.stroke || line.getAttribute("stroke") || "", width: line.getAttribute("stroke-width") ?? "", dashed: line.hasAttribute("stroke-dasharray") || getComputedStyle(line).strokeDasharray !== "none" })),
  );
}

for (const size of SIZES) {
  test(`M5-3, B-10, B-08: both totals show before any press, the hexagon is locked with its hint, and pressing it says why at ${size.name} px`, async ({ board }) => {
    await othersVote(board, "yes", { "maya.chen": true, "lin.zhao": null });
    const page = await board.open("jordan_w", { width: size.width });
    const agree = thumb(page, board, "yes");
    const hex = hexagon(page, board, "yes");

    await expect(agree).toHaveAttribute("aria-pressed", "false");
    // The count shows from the first vote (the builder: "Show immediately.").
    await expect(count(agree)).toHaveText("2");
    await expect(agree).toHaveAttribute("data-tooltip", "I agree with this case.");
    await expect(agree).toHaveAccessibleDescription("");
    await expect(agree).toHaveAccessibleName("I agree with the case for Yes. 2 people agree with this case.");
    await expect(hex).toHaveAttribute("aria-disabled", "true");
    await expect(hex).not.toHaveAttribute("data-blocked");
    await expect(count(hex)).toHaveText("1");
    await expect(hex).toHaveAccessibleName("Are the strongest arguments for the case represented here? 1 person has answered.");
    await expect(hex).toHaveAttribute("data-tooltip", "Agree with this case first. The one person who answered says that the strongest arguments are represented here. The colour shows after 5 answers.");
    await expect(hex).toHaveAccessibleDescription("Agree with this case first. The one person who answered says that the strongest arguments are represented here. The colour shows after 5 answers.");
    // No words are drawn in the header beyond the side's name and the counts.
    await expect(head(page, board, "yes")).toHaveText(/^Yes\s*2\s*1\s*$/, { useInnerText: true });
    await expect(head(page, board, "yes")).toHaveScreenshot(`case-votes-head-start-${size.name}.png`);

    // Playwright won't press what's marked unavailable unless forced; a reader's click still lands on it.
    await hex.click({ force: true });
    await expect(status(page)).toHaveText("You can answer after you agree with the case for Yes.");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test(`M5-3, B-10, B-08: agree, Yes, take back, No, and un-agree, each with its sentence at ${size.name} px`, async ({ board }) => {
    const page = await board.open("jordan_w", { width: size.width });
    const agree = thumb(page, board, "yes");
    const hex = hexagon(page, board, "yes");
    await expect(count(agree)).toHaveText("0");
    await expect(agree).toHaveAccessibleName("I agree with the case for Yes. 0 people agree with this case.");

    await agree.click();
    await expect(status(page)).toHaveText("You agree with the case for Yes.");
    await expect(agree).toHaveAttribute("aria-pressed", "true");
    await expect(agree).toHaveAttribute("data-tooltip", "You agree with this case.");
    await expect(count(agree)).toHaveText("1");
    await expect(agree).toHaveAccessibleName("I agree with the case for Yes. 1 person agrees with this case.");
    await expect(hex).not.toHaveAttribute("aria-disabled", "true");
    await expect(hex).toHaveAccessibleDescription("You have not answered. Nobody has answered yet.");

    await hex.click();
    const open = panel(page);
    await expect(open).toBeVisible();
    await expect(hex).toHaveAttribute("aria-expanded", "true");
    await expect(open).toHaveText(/^Are the strongest arguments for the case represented here\?\s*Yes\s*No$/);
    await expect(open.getByRole("button", { name: "Yes" })).toBeFocused();
    if (size.width === 375) {
      const box = (await open.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(375);
    }
    await expect(open).toHaveScreenshot(`case-votes-panel-${size.name}.png`);

    await open.getByRole("button", { name: "Yes" }).click();
    await expect(status(page)).toHaveText("You said that the strongest arguments for Yes are represented here.");
    await expect(open.getByRole("button", { name: "Yes" })).toHaveAttribute("aria-pressed", "true");
    await expect(hex).toHaveAttribute("data-answered", "yes");
    await expect(count(hex)).toHaveText("1");
    await expect(hex).toHaveAccessibleDescription("You said that the strongest arguments are represented here. The one person who answered says that the strongest arguments are represented here. The colour shows after 5 answers.");

    await open.getByRole("button", { name: "Yes" }).click();
    await expect(status(page)).toHaveText("You took back your answer.");
    await expect(hex).not.toHaveAttribute("data-answered");
    await expect(count(hex)).toHaveText("0");

    await open.getByRole("button", { name: "No" }).click();
    await expect(status(page)).toHaveText("You said that the strongest arguments for Yes are not yet represented here.");
    await expect(hex).toHaveAttribute("data-answered", "no");
    await expect(hex).toHaveAttribute("data-tooltip", "You said that the strongest arguments are not yet represented here. The one person who answered says that the strongest arguments are not yet represented here. The colour shows after 5 answers.");

    await page.keyboard.press("Escape");
    await expect(open).toHaveCount(0);
    await expect(hex).toBeFocused();

    await agree.click();
    await expect(status(page)).toHaveText("You took back your agreement and your answer for Yes.");
    await expect(agree).toHaveAttribute("aria-pressed", "false");
    await expect(hex).toHaveAttribute("aria-disabled", "true");
    await expect(count(hex)).toHaveText("0");
    await expect.poll(() => serviceRow(board, "yes")).toEqual({ agree: 0, yes: 0, no: 0, myAgree: false, myStrongest: null });

    await agree.click();
    await expect(status(page)).toHaveText("You agree with the case for Yes.");
    await agree.click();
    await expect(status(page)).toHaveText("You took back your agreement with the case for Yes.");
  });

  test(`M5-3, B-10, B-08: a thumbs-up on the other side moves the agreement and takes back the answer on the side left at ${size.name} px`, async ({ board }) => {
    const page = await board.open("jordan_w", { width: size.width });

    await thumb(page, board, "yes").click();
    await hexagon(page, board, "yes").click();
    await panel(page).getByRole("button", { name: "Yes" }).click();
    await expect(status(page)).toHaveText("You said that the strongest arguments for Yes are represented here.");
    await page.keyboard.press("Escape");
    await blur(page);
    await expect(head(page, board, "yes")).toHaveScreenshot(`case-votes-head-answered-${size.name}.png`);

    await showSide(page, "no", size.width);
    await thumb(page, board, "no").click();
    await expect(status(page)).toHaveText("You now agree with the case for No instead of Yes, so your answer for Yes was taken back.");
    await expect(thumb(page, board, "no")).toHaveAttribute("aria-pressed", "true");
    await showSide(page, "yes", size.width);
    await expect(thumb(page, board, "yes")).toHaveAttribute("aria-pressed", "false");
    await expect(hexagon(page, board, "yes")).toHaveAttribute("aria-disabled", "true");
    await expect(count(hexagon(page, board, "yes"))).toHaveText("0");

    await thumb(page, board, "yes").click();
    await expect(status(page)).toHaveText("You now agree with the case for Yes instead of No.");
    await expect.poll(() => serviceRow(board, "yes")).toEqual({ agree: 1, yes: 0, no: 0, myAgree: true, myStrongest: null });
    expect(await serviceRow(board, "no")).toEqual({ agree: 0, yes: 0, no: 0, myAgree: false, myStrongest: null });
  });

  test(`M5-3, B-10: under 5 answers the lit edges are neutral gray, from the fifth they take the meter's colours, and no edge is ever dashed at ${size.name} px`, async ({ board }) => {
    await othersVote(board, "yes", { "maya.chen": true, "lin.zhao": true, "omar_h": true, "tess.b": false });
    const page = await board.open("jordan_w", { width: size.width });
    const hex = hexagon(page, board, "yes");

    await expect(count(hex)).toHaveText("4");
    let drawn = await edges(hex);
    expect(drawn).toHaveLength(6);
    // 3 of 4 say Yes: round(0.75 × 6) = 5 edges lit, in the meter's neutral gray.
    expect(drawn.filter((edge) => edge.width === "2.5").map((edge) => edge.stroke)).toEqual(Array(5).fill("var(--sm-cred-mid)"));
    expect(drawn.some((edge) => edge.dashed)).toBe(false);

    await thumb(page, board, "yes").click();
    await expect(count(thumb(page, board, "yes"))).toHaveText("5");
    await expect(thumb(page, board, "yes")).toHaveAccessibleName("I agree with the case for Yes. 5 people agree with this case.");
    await hex.click();
    await panel(page).getByRole("button", { name: "Yes" }).click();
    await page.keyboard.press("Escape");
    await expect(count(hex)).toHaveText("5");
    await expect(hex).toHaveAccessibleName("Are the strongest arguments for the case represented here? 5 people have answered.");
    await expect(hex).toHaveAccessibleDescription("You said that the strongest arguments are represented here. 4 of the 5 people who answered say that the strongest arguments are represented here.");
    drawn = await edges(hex);
    const lit = drawn.filter((edge) => edge.width === "2.5");
    expect(lit).toHaveLength(5);
    for (const edge of lit) expect(edge.stroke).toContain("color-mix");
    expect(drawn.some((edge) => edge.dashed)).toBe(false);
    await blur(page);
    await expect(head(page, board, "yes")).toHaveScreenshot(`case-votes-head-five-${size.name}.png`);
  });

  test(`M5-3, B-10, B-08: a Viewer sees the totals with both controls faded and the reason in the hint, and nothing is sent at ${size.name} px`, async ({ board }) => {
    await othersVote(board, "yes", { "maya.chen": true });
    await board.setRole("jordan_w", "viewer");
    const page = await board.open("jordan_w", { width: size.width });
    const sent = writesSent(page);
    const agree = thumb(page, board, "yes");
    const hex = hexagon(page, board, "yes");

    await expect(agree).toHaveAttribute("aria-disabled", "true");
    await expect(agree).toHaveAttribute("data-blocked", "");
    await expect(agree).toHaveAttribute("data-tooltip", VOTE_WHY);
    await expect(agree).toHaveAccessibleDescription(VOTE_WHY);
    await expect(count(agree)).toHaveText("1");
    await expect(hex).toHaveAttribute("data-blocked", "");
    await expect(hex).toHaveAttribute("data-tooltip", `${VOTE_WHY} The one person who answered says that the strongest arguments are represented here. The colour shows after 5 answers.`);
    await expect(count(hex)).toHaveText("1");
    await expect(head(page, board, "yes")).toHaveScreenshot(`case-votes-head-viewer-${size.name}.png`);

    await agree.click({ force: true });
    await hex.click({ force: true });
    await expect(agree).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(sent).toEqual([]);
  });
}

test("M5-3, B-10, B-08: on a closed steelman both controls are faded with the closed sentence in the hint", async ({ board }) => {
  await board.api("maya.chen").put("closed", {});
  const page = await board.open("tess.b");
  const sent = writesSent(page);

  await expect(thumb(page, board, "no")).toHaveAttribute("aria-disabled", "true");
  await expect(thumb(page, board, "no")).toHaveAttribute("data-tooltip", CLOSED_WHY);
  await expect(count(thumb(page, board, "no"))).toHaveText("0");
  await expect(hexagon(page, board, "no")).toHaveAttribute("data-tooltip", `${CLOSED_WHY} Nobody has answered yet.`);
  await thumb(page, board, "no").click({ force: true });
  await expect(thumb(page, board, "no")).toHaveAttribute("aria-pressed", "false");
  expect(sent).toEqual([]);
});

test("M5-3, B-10: a second browser sees the totals change after its next poll", async ({ board }) => {
  await othersVote(board, "yes", { "maya.chen": null, "lin.zhao": null, "omar_h": null, "tess.b": true });
  const page = await board.open("jordan_w");
  const other = await board.open("lin.zhao");
  await expect(count(thumb(other, board, "yes"))).toHaveText("4");
  await expect(count(hexagon(other, board, "yes"))).toHaveText("1");

  await thumb(page, board, "yes").click();
  await hexagon(page, board, "yes").click();
  await panel(page).getByRole("button", { name: "No" }).click();
  await expect.poll(() => serviceRow(board, "yes")).toMatchObject({ agree: 5, myStrongest: false });

  await other.clock.runFor(POLL_MS + 500);
  await expect(count(thumb(other, board, "yes"))).toHaveText("5");
  await expect(count(hexagon(other, board, "yes"))).toHaveText("2");
  await expect(hexagon(other, board, "yes")).toHaveAccessibleDescription("You have not answered. 1 of the 2 people who answered says that the strongest arguments are represented here. The colour shows after 5 answers.");
});

test("M5-3, B-10, B-08: presses made offline show at once and are sent on reconnecting", async ({ board }) => {
  const page = await board.open("jordan_w");
  await page.context().setOffline(true);

  await thumb(page, board, "no").click();
  await expect(thumb(page, board, "no")).toHaveAttribute("aria-pressed", "true");
  await hexagon(page, board, "no").click();
  await panel(page).getByRole("button", { name: "Yes" }).click();
  await expect(hexagon(page, board, "no")).toHaveAttribute("data-answered", "yes");
  await expect(count(hexagon(page, board, "no"))).toHaveText("1");
  await page.keyboard.press("Escape");
  await thumb(page, board, "yes").click();
  await expect(status(page)).toHaveText("You now agree with the case for Yes instead of No, so your answer for No was taken back.");
  await expect(count(hexagon(page, board, "no"))).toHaveText("0");
  await expect(pill(page)).toContainText("Offline");
  expect(await serviceRow(board, "yes")).toEqual({ agree: 0, yes: 0, no: 0, myAgree: false, myStrongest: null });

  await page.context().setOffline(false);
  await expect(pill(page)).toContainText("Back online");
  await expect.poll(() => serviceRow(board, "yes")).toEqual({ agree: 1, yes: 0, no: 0, myAgree: true, myStrongest: null });
  expect(await serviceRow(board, "no")).toEqual({ agree: 0, yes: 0, no: 0, myAgree: false, myStrongest: null });
  await expect(page.locator(".sm-problem")).toHaveCount(0);
  // The queue states the side left as taken back, which the service, which never had it, answers as already done.
  expect(board.errors).toEqual([]);
});

test("M5-3, B-10: when nobody who answered says Yes, the hexagon's sentence starts with None", async ({ board }) => {
  await othersVote(board, "yes", { "maya.chen": false, "lin.zhao": false, "omar_h": false });
  const page = await board.open("jordan_w");

  await expect(hexagon(page, board, "yes")).toHaveAccessibleDescription(
    "Agree with this case first. None of the 3 people who answered say that the strongest arguments are represented here. The colour shows after 5 answers.",
  );
});

test("M5-3, B-10: the keyboard reaches the thumbs-up, the hexagon, then comments; the panel's Tab, Shift+Tab, and Escape put the cursor back on the hexagon", async ({ board }) => {
  const page = await board.open("jordan_w");
  const agree = thumb(page, board, "yes");
  const hex = hexagon(page, board, "yes");
  const comments = head(page, board, "yes").getByRole("button", { name: /^Comment on this option|comments? on this option$/ });

  await agree.focus();
  await page.keyboard.press("Enter");
  await expect(agree).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Tab");
  await expect(hex).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(comments).toBeFocused();

  await hex.focus();
  await page.keyboard.press("Enter");
  const open = panel(page);
  await expect(open.getByRole("button", { name: "Yes" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(open.getByRole("button", { name: "No" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(open).toHaveCount(0);
  await expect(hex).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(open.getByRole("button", { name: "Yes" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(open).toHaveCount(0);
  await expect(hex).toBeFocused();

  await page.keyboard.press("Space");
  await expect(open).toBeVisible();
  await page.getByRole("heading", { level: 1 }).click();
  await expect(open).toHaveCount(0);
});

for (const size of SIZES) {
  test(`M5-3, B-10: the header and the open panel pass an accessibility scan at ${size.name} px`, async ({ board }) => {
    await othersVote(board, "yes", { "maya.chen": true, "lin.zhao": false, "omar_h": true, "tess.b": true });
    const page = await board.open("jordan_w", { width: size.width });
    await expectNoAxeViolations(page, "before any press");
    await thumb(page, board, "yes").click();
    await hexagon(page, board, "yes").click();
    const yes = panel(page).getByRole("button", { name: "Yes" });
    await yes.click();
    await expect(yes).toHaveAttribute("aria-pressed", "true");
    // Its colours change over a short transition; the scan reads them once it has ended.
    await expect.poll(() => yes.evaluate((button) => button.getAnimations().length)).toBe(0);
    await expectNoAxeViolations(page, "with the panel open");
  });
}

test("M5-3, B-10: at 375 px the header keeps both controls and the comments button on one line, with no sideways scroll", async ({ board }) => {
  await othersVote(board, "yes", { "lin.zhao": false, "omar_h": true, "tess.b": true });
  await board.api("lin.zhao").post("comments", { id: board.ids.itemId(), optionId: board.demo.options.yes, body: "A comment on the side." });
  // The Owner has the most in the header: the two votes, comments with a count, and Options for Yes.
  const page = await board.open("maya.chen", { width: 375 });
  await thumb(page, board, "yes").click();
  await expect(thumb(page, board, "yes")).toHaveAttribute("aria-pressed", "true");
  await page.mouse.move(0, 0);
  await blur(page);
  const tools = head(page, board, "yes").locator(".sm-column-tools > button");
  await expect(tools).toHaveCount(4);
  const tops = await tools.evaluateAll((buttons) => buttons.map((button) => Math.round(button.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1);
  const heading = await head(page, board, "yes").locator("h2").boundingBox();
  expect(Math.round(heading!.y + heading!.height / 2)).toBeGreaterThan(tops[0]!);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await expect(head(page, board, "yes")).toHaveScreenshot("case-votes-head-owner-375.png");
});

test("M5-3, B-10: Strongest case has the same two controls in each side's header, and they vote", async ({ board }) => {
  const page = await board.open("jordan_w");
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Strongest case", exact: true }).click();
  await expect(page.locator(".sm-case-column")).toHaveCount(2);

  await thumb(page, board, "no").click();
  await expect(status(page)).toHaveText("You agree with the case for No.");
  await hexagon(page, board, "no").click();
  await panel(page).getByRole("button", { name: "No" }).click();
  await expect(status(page)).toHaveText("You said that the strongest arguments for No are not yet represented here.");
  await expect.poll(() => serviceRow(board, "no")).toEqual({ agree: 1, yes: 0, no: 1, myAgree: true, myStrongest: false });
});

test("M5-3, B-10: a hidden column's strip shows what it showed before, without the votes", async ({ board }) => {
  const page = await board.open("jordan_w");
  await page.getByRole("button", { name: "Column view for No", exact: true }).click();
  await page.getByRole("menuitem", { name: "Hide this column" }).click();
  const strip = page.locator(`.sm-col-hidden[data-option="${board.demo.options.no}"]`);
  await expect(strip).toBeVisible();
  await expect(strip.getByRole("button")).toHaveCount(1);
  await expect(strip.getByRole("button", { name: /^Show No/ })).toBeVisible();
});
