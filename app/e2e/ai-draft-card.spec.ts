// The AI draft's card, as the builder asked on December 16 (M7-1; K-03, K-04,
// A-03, A-05): "every element should look very similar" to the written draft.
// The AI form now draws through the written draft's card (DraftShell): the same
// pen and robot in the same place, the same field's font, size, colour, and
// padding, the same height and footer, and the same ✕ and ✓, filled black.
// Its field's name is its placeholder. At the footer's left, the globe and
// "Search" label the settings' switch (Switch.tsx), with the price right
// beside it, "1 credit" or "10 credits". No dotted line is drawn on the form.
// Switching the pen to the robot moves nothing. Short credits keep the lock on
// ✓. Each check runs at 1280 px, and at 375 px and 320 px on a touch screen.
//
// Compared with credible products (AGENTS.md rule 12, from memory): ChatGPT's
// and Gemini's message boxes keep one composer whether a tool is on or off,
// with the tool's toggle at the composer's lower left and send at its lower
// right; Google's and Apple's settings turn a feature on with a switch beside
// its name, which is the switch the steelman's own AI setting uses.

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { grantCredits } from "../server/src/credits.ts";
import { expect, test } from "./support/board.ts";
import type { JobsOption, TestBoard } from "./support/board.ts";

const LEAD = "Sunday is the only free day for many people who work weekdays.";
const SHOTS = process.env.M7_SHOTS;
const drafts: JobsOption = { environment: "staging", wordingDraft: {}, argumentDraft: {} };

type Where = "row" | "side";
const FIELD = { row: "What to improve (optional)", side: "What should it look into? (optional)" };

const leadRow = (page: Page): Locator => page.locator(".sm-idea").filter({ has: page.locator(".sm-claim", { hasText: LEAD }) }).first();
const writeForm = (page: Page, where: Where): Locator => page.getByRole("form", { name: where === "row" ? "Suggest a version" : "New argument for Yes" });
const aiForm = (page: Page, where: Where): Locator => page.getByRole("form", { name: where === "row" ? "AI draft of a clearer wording" : "AI draft of a new argument" });
const search = (page: Page, where: Where): Locator => aiForm(page, where).getByRole("switch", { name: "Search" });
const check = (page: Page, where: Where): Locator => aiForm(page, where).locator(".sm-draft-foot > button").last();

async function ready(board: TestBoard, credits: number): Promise<void> {
  await board.api("maya.chen").put("ai", { on: true });
  if (credits > 0) await board.inDatabase((db) => db.transaction().execute((trx) => grantCredits(trx, { account: board.demo.people.jordan_w, amount: credits, causedBy: null, at: board.clock.now() })));
}

async function openWrite(page: Page, where: Where, width: number): Promise<void> {
  if (width < 860) await page.getByRole("tab", { name: /^Yes/ }).click();
  if (where === "row") {
    await leadRow(page).getByRole("button", { name: "Compare 2 wordings of this argument" }).click();
    await leadRow(page).locator(".sm-track").getByRole("button", { name: "Suggest a better version" }).click();
  } else {
    await page.getByRole("button", { name: "Add an argument for Yes" }).click();
  }
  await expect(writeForm(page, where)).toBeVisible();
}

interface Look {
  card: { x: number; y: number; width: number; height: number; background: string };
  toggle: { x: number; y: number; width: number; height: number };
  field: { font: string; color: string; padding: string; placeholder: string; x: number; y: number };
  foot: { y: number; height: number };
  close: { x: number; y: number; width: number; height: number; background: string };
  check: { x: number; y: number; width: number; height: number; background: string; color: string };
  dotted: string[];
  footInside: boolean;
}

/** What the form looks like, by computed style and position. */
async function look(form: Locator): Promise<Look> {
  return form.evaluate((element) => {
    // In the page's own coordinates, so a scroll to the focused field doesn't count as a move.
    const box = (target: Element) => {
      const r = target.getBoundingClientRect();
      return { x: Math.round(r.x + window.scrollX), y: Math.round(r.y + window.scrollY), width: Math.round(r.width), height: Math.round(r.height) };
    };
    const field = element.querySelector("textarea.sm-draft-claim")!;
    const style = getComputedStyle(field);
    const foot = element.querySelector(".sm-draft-foot")!;
    const buttons = [...foot.querySelectorAll(":scope > button")];
    const footBox = foot.getBoundingClientRect();
    const dotted = [element, ...element.querySelectorAll("*")]
      .filter((one) => {
        const s = getComputedStyle(one);
        return [s.borderTopStyle, s.borderRightStyle, s.borderBottomStyle, s.borderLeftStyle, s.outlineStyle].some((line) => line === "dotted");
      })
      .map((one) => one.className.toString() || one.tagName);
    return {
      card: { ...box(element), background: getComputedStyle(element).backgroundColor },
      toggle: box(element.querySelector(".sm-mode-toggle")!),
      field: { font: `${style.fontWeight} ${style.fontSize}/${style.lineHeight} ${style.fontFamily}`, color: style.color, padding: `${style.paddingTop} ${style.paddingRight} ${style.paddingLeft}`, placeholder: field.getAttribute("placeholder") ?? "", ...box(field) },
      foot: box(foot),
      close: { ...box(buttons[0]!), background: getComputedStyle(buttons[0]!).backgroundColor },
      check: { ...box(buttons[1]!), background: getComputedStyle(buttons[1]!).backgroundColor, color: getComputedStyle(buttons[1]!).color },
      dotted,
      // ✕ and ✓ sit in the footer, and Search and the price on one line inside the card: in the footer, or, in a card
      // too narrow for both, on their own line just above it, clear of ✕ and ✓.
      footInside: (() => {
        const card = element.getBoundingClientRect();
        const inside = (r: DOMRect, outer: DOMRect) => r.top >= outer.top - 0.5 && r.bottom <= outer.bottom + 0.5 && r.left >= outer.left - 0.5 && r.right <= outer.right + 0.5;
        const start = [...foot.querySelectorAll(".sm-draft-foot-start :is(button, label, .sm-ai-price)")].filter((one) => one.getClientRects().length > 0).map((one) => one.getBoundingClientRect());
        const middles = start.map((r) => r.top + r.height / 2);
        const oneLine = middles.every((middle) => Math.abs(middle - middles[0]!) <= 2);
        const ends = buttons.map((button) => button.getBoundingClientRect());
        const clear = start.every((r) => ends.every((end) => r.right <= end.left + 0.5 || r.bottom <= end.top + 0.5));
        return ends.every((end) => inside(end, footBox)) && start.every((r) => inside(r, card)) && oneLine && clear;
      })(),
    };
  });
}

/**
 * Nothing in the form reaches past the screen's edge. (At 320 px the staging header's test-user picker already does, before
 * this change, so the page's own width isn't the measure here.)
 */
async function noSidewaysScroll(page: Page): Promise<void> {
  const past = await page.evaluate(() =>
    [...document.querySelectorAll(".sm-compose-card, .sm-compose-card *")]
      .filter((one) => one.getClientRects().length > 0 && one.getBoundingClientRect().right > window.innerWidth + 0.5)
      .map((one) => `${one.tagName}.${one.className.toString()}`),
  );
  expect(past, "nothing in the form reaches past the screen's edge").toEqual([]);
}

async function cleanScan(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

async function shot(page: Page, form: Locator, name: string, keepPointer = false): Promise<void> {
  if (!SHOTS) return;
  if (!keepPointer) await page.mouse.move(2, 2);
  await form.screenshot({ path: `${SHOTS}/${name}.png` });
}

for (const width of [1280, 375, 320]) {
  const touch = width < 860;
  for (const where of ["row", "side"] as const) {
    test.describe(`at ${width} px, the ${where}'s form`, () => {
      test.use({ jobs: drafts });

      test(`M7-1, K-03, K-04: at ${width} px, the ${where}'s AI draft is the written draft's card, with Search as a switch beside the price and ✕ and ✓ where they were`, async ({ board }) => {
        await ready(board, 12);
        const page = await board.open("jordan_w", { width, ...(touch ? { touch: true as const } : {}) });
        await openWrite(page, where, width);
        const written = await look(writeForm(page, where));
        expect(written.footInside, "the written draft's footer keeps to one line inside the card").toBe(true);
        await shot(page, writeForm(page, where), `${where}-${width}-pen`);
        await writeForm(page, where).getByRole("button", { name: "AI draft", exact: true }).click();
        await expect(aiForm(page, where)).toBeVisible();
        const ai = await look(aiForm(page, where));
        await shot(page, aiForm(page, where), `${where}-${width}-robot-search-off`);

        // Nothing moves or changes size when the pen becomes the robot.
        expect(ai.card.height, "the card's height").toBeGreaterThanOrEqual(written.card.height - 1);
        expect(ai.card.height, "the card's height").toBeLessThanOrEqual(written.card.height + 1);
        expect({ x: ai.card.x, width: ai.card.width }).toEqual({ x: written.card.x, width: written.card.width });
        expect(ai.toggle).toEqual(written.toggle);
        expect(ai.foot.height).toBe(written.foot.height);
        expect(Math.abs(ai.foot.y - written.foot.y), "the footer stays where it was").toBeLessThanOrEqual(1);
        for (const button of ["close", "check"] as const) {
          expect({ x: ai[button].x, width: ai[button].width, height: ai[button].height }, button).toEqual({ x: written[button].x, width: written[button].width, height: written[button].height });
          expect(Math.abs(ai[button].y - written[button].y), button).toBeLessThanOrEqual(1);
        }
        expect(ai.check.background, "✓ is filled black, as the written draft's is").toBe(written.check.background);
        expect(ai.check.color).toBe(written.check.color);
        expect(ai.close.background).toBe(written.close.background);
        // The main field is set as the written draft's is, and its name is its placeholder.
        expect(ai.field.font).toBe(written.field.font);
        expect(ai.field.color).toBe(written.field.color);
        expect(ai.field.padding).toBe(written.field.padding);
        expect({ x: ai.field.x, y: ai.field.y }).toEqual({ x: written.field.x, y: written.field.y });
        await expect(aiForm(page, where).getByRole("textbox", { name: FIELD[where], exact: true })).toHaveAttribute("placeholder", FIELD[where]);
        await expect(aiForm(page, where).locator("label.sm-draft-label")).toHaveCount(0);
        // No dotted line anywhere on the form, and the AI's tint behind it.
        expect(ai.dotted).toEqual([]);
        expect(ai.card.background).toBe(await page.evaluate(() => {
          const probe = document.createElement("span");
          probe.style.color = getComputedStyle(document.querySelector("#steelman-study")!).getPropertyValue("--sm-ai-tint");
          document.body.append(probe);
          const color = getComputedStyle(probe).color;
          probe.remove();
          return color;
        }));
        expect(ai.footInside, "the footer keeps to one line inside the card").toBe(true);

        // The word "Search" shows beside the switch, but for a row's card on a 320 px phone, where only the globe fits.
        const word = aiForm(page, where).locator(".sm-ai-search-word");
        if (where === "row" && width === 320) await expect(word).toBeHidden();
        else await expect(word).toBeVisible();
        await expect(aiForm(page, where).locator(".sm-ai-search svg.lucide-globe")).toBeVisible();

        // Search is the settings' switch, off at first, with the price right beside it.
        await expect(search(page, where)).toHaveAttribute("aria-checked", "false");
        await expect(search(page, where)).toHaveClass(/sm-switch/);
        await expect(aiForm(page, where).locator(".sm-ai-price")).toHaveText("1 credit");
        await expect(check(page, where)).toHaveAccessibleName("Start the AI draft for 1 credit.");
        await expect(check(page, where)).toHaveAttribute("data-tooltip", "Start");
        const [switchBox, priceBox] = await Promise.all([search(page, where).boundingBox(), aiForm(page, where).locator(".sm-ai-price").boundingBox()]);
        expect(priceBox!.x - (switchBox!.x + switchBox!.width), "the price sits right beside the switch").toBeLessThanOrEqual(12);
        expect(priceBox!.x).toBeGreaterThan(switchBox!.x);
        await noSidewaysScroll(page);
        await cleanScan(page);

        // Turned on, the price is the researched draft's at once, and nothing moves.
        if (touch) await search(page, where).tap();
        else await search(page, where).click();
        await expect(search(page, where)).toHaveAttribute("aria-checked", "true");
        await expect(aiForm(page, where).locator(".sm-ai-price")).toHaveText("10 credits");
        await expect(check(page, where)).toHaveAccessibleName("Start the AI draft for 10 credits.");
        const on = await look(aiForm(page, where));
        expect(on.footInside, "the footer keeps to one line with Search on").toBe(true);
        expect({ x: on.check.x, y: on.check.y }).toEqual({ x: ai.check.x, y: ai.check.y });
        await shot(page, aiForm(page, where), `${where}-${width}-robot-search-on`);
        await noSidewaysScroll(page);

        // The keyboard turns it too, and a click on the globe's word does.
        if (!touch) {
          await search(page, where).focus();
          await page.keyboard.press("Space");
          await expect(search(page, where)).toHaveAttribute("aria-checked", "false");
          await aiForm(page, where).locator(".sm-ai-search label").click();
          await expect(search(page, where)).toHaveAttribute("aria-checked", "true");
        }

        // On a touch screen, ✕, ✓, the toggle, the "?" and the switch are a fingertip wide and tall.
        if (touch) {
          const sizes = await aiForm(page, where).evaluate((element) =>
            [...element.querySelectorAll(".sm-draft-foot > button, .sm-mode-toggle button")].map((one) => {
              const r = one.getBoundingClientRect();
              return { width: r.width, height: r.height };
            }),
          );
          for (const size of sizes) expect(size.width >= 44 && size.height >= 44, JSON.stringify(size)).toBe(true);
          const press = await search(page, where).evaluate((element) => {
            const before = getComputedStyle(element, "::before");
            const r = element.getBoundingClientRect();
            return { width: r.width - 2 * parseFloat(before.left), height: r.height - 2 * parseFloat(before.top) };
          });
          expect(press.width).toBeGreaterThanOrEqual(44);
          expect(press.height).toBeGreaterThanOrEqual(44);
        }

        // A refusal has its own place: under the field, and above Search, the price, and the footer.
        const order = await aiForm(page, where).evaluate((element) => {
          const said = element.querySelector(".sm-draft-said")!;
          said.textContent = "Steelman couldn’t start the AI draft. Try again.";
          const words = document.createRange();
          words.selectNodeContents(said);
          const bottom = words.getBoundingClientRect().bottom;
          const order = { field: element.querySelector("textarea")!.getBoundingClientRect().bottom, top: words.getBoundingClientRect().top, bottom, start: element.querySelector(".sm-draft-foot-start")!.getBoundingClientRect().top, foot: element.querySelector(".sm-draft-foot")!.getBoundingClientRect().top };
          said.textContent = "";
          return order;
        });
        expect(order.top).toBeGreaterThanOrEqual(order.field - 1);
        expect(order.bottom).toBeLessThanOrEqual(Math.min(order.start, order.foot) + 1);

        // Back to the pen: the written draft is where it was.
        await aiForm(page, where).getByRole("button", { name: "Write it yourself" }).click();
        expect((await look(writeForm(page, where))).check).toEqual(written.check);
      });

      test(`M7-1, K-03, K-04: at ${width} px, with too few credits the ${where}'s ✓ keeps the lock and says why`, async ({ board }) => {
        await ready(board, 0);
        const page = await board.open("jordan_w", { width, ...(touch ? { touch: true as const } : {}) });
        await openWrite(page, where, width);
        await writeForm(page, where).getByRole("button", { name: "AI draft", exact: true }).click();
        const button = check(page, where);
        await expect(button).toHaveAttribute("data-locked", "");
        await expect(button).toHaveAttribute("aria-disabled", "true");
        await expect(button).toHaveAccessibleName("Start the AI draft for 1 credit.");
        const why = await button.getAttribute("data-tooltip");
        expect(why).toMatch(/credit/);
        await expect(button).toHaveAccessibleDescription(why!);
        expect((await look(aiForm(page, where))).footInside).toBe(true);
        await shot(page, aiForm(page, where), `${where}-${width}-robot-locked`);
        if (!touch) {
          await button.hover();
          await shot(page, aiForm(page, where), `${where}-${width}-robot-locked-hover`, true);
        }
        await button.click({ force: true });
        await expect(aiForm(page, where)).toBeVisible();
      });
    });
  }
}
