// The builder's note after trying the app on Nov 29: unfolding a row and
// folding it back are one control that turns, the same black badge with the
// same chevron in the same place on the row. GOV.UK's details component and
// GitHub's file tree both keep one chevron in one spot and turn it to show the
// state (from memory). The fold badge points back where the wordings came from.

import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import { row } from "./support/screen.ts";

const LEAD = "Sunday is the only free day for many people who work weekdays.";
const STUDY = "Students need a quiet place to study before Monday exams.";

interface Toggle {
  /** The chevron's path, so that both controls draw the same icon. */
  path: string;
  /** The chevron's turn, from its computed transform: 0 or 180 degrees. */
  turn: number;
  badge: { width: number; height: number };
  icon: { width: number; height: number };
  /** The badge's centre from the row's right edge, and from the middle of the row's lead card. */
  fromRight: number;
  fromCardMiddle: number;
  right: number;
}

/** Where a row's unfold or fold control draws its badge, measured against the row and its lead card. */
async function measure(page: Page, node: Locator, button: Locator): Promise<Toggle> {
  await expect(button).toBeVisible();
  await page.clock.runFor(1000);
  return button.evaluate((element, nodeId) => {
    const icon = element.querySelector("svg")!;
    const badge = icon.parentElement!;
    const rowRect = document.querySelector(`[data-node="${nodeId}"]`)!.getBoundingClientRect();
    const card = document.querySelector(`[data-node="${nodeId}"] .sm-card[data-card]`)!.getBoundingClientRect();
    const b = badge.getBoundingClientRect();
    const i = icon.getBoundingClientRect();
    const transform = getComputedStyle(icon).transform;
    const a = transform === "none" ? 1 : new DOMMatrix(transform).a;
    return {
      path: [...icon.querySelectorAll("path")].map((path) => path.getAttribute("d")).join(" "),
      turn: Math.round(a) === -1 ? 180 : 0,
      badge: { width: Math.round(b.width), height: Math.round(b.height) },
      icon: { width: Math.round(i.width), height: Math.round(i.height) },
      fromRight: rowRect.right - (b.left + b.width / 2),
      fromCardMiddle: b.top + b.height / 2 - (card.top + card.height / 2),
      right: b.right,
    };
  }, await node.getAttribute("data-node"));
}

for (const width of [1280, 375] as const) {
  for (const [wording, unfoldName] of [
    [LEAD, "Compare 2 wordings of this argument"],
    [STUDY, "Write another wording of this argument"],
  ] as const) {
    test(`A-04: at ${width} px, ${wording === LEAD ? "a row with two wordings" : "a row with one wording"} unfolds and folds with the same chevron badge in the same place on the row`, async ({ board }) => {
      const page = await board.open("maya.chen", { width, ...(width < 640 ? { touch: true as const } : {}) });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const node = row(page, wording);

      const unfold = await measure(page, node, node.getByRole("button", { name: unfoldName }));
      await node.getByRole("button", { name: unfoldName }).click();
      const foldButton = node.getByRole("button", { name: "Fold versions back into the stack" });
      const fold = await measure(page, node, foldButton);

      // The same chevron, turned to point back once the row is open.
      expect(fold.path).toBe(unfold.path);
      expect(unfold.path).toBe("m9 18 6-6-6-6");
      expect(unfold.turn).toBe(0);
      expect(fold.turn).toBe(180);
      // The same size of badge and icon.
      expect(fold.badge).toEqual(unfold.badge);
      expect(fold.icon).toEqual(unfold.icon);
      // In the same place on the row: as far from its right edge, and level with the middle of the lead card.
      expect(Math.abs(fold.fromRight - unfold.fromRight)).toBeLessThanOrEqual(3);
      expect(Math.abs(fold.fromCardMiddle - unfold.fromCardMiddle)).toBeLessThanOrEqual(3);
      expect(fold.right).toBeLessThanOrEqual(width);

      // A click or tap on the badge folds it back, and the unfold control returns where it was. On a touch screen the
      // badge takes a press at least 44 px tall, and the cards beside it still take theirs.
      const reach = await foldButton.locator(".sm-fold-count").evaluate((badge) => badge.getBoundingClientRect().height - 2 * parseFloat(getComputedStyle(badge, "::before").top));
      if (width < 640) expect(reach).toBeGreaterThanOrEqual(44);
      if (width < 640) await foldButton.tap();
      else await foldButton.click();
      await expect(node.locator(".sm-track")).toHaveCount(0);
      const again = await measure(page, node, node.getByRole("button", { name: unfoldName }));
      expect(Math.abs(again.fromCardMiddle - unfold.fromCardMiddle)).toBeLessThanOrEqual(1);

      // The keyboard folds it back too.
      await node.getByRole("button", { name: unfoldName }).click();
      await foldButton.focus();
      await page.keyboard.press("Enter");
      await expect(node.locator(".sm-track")).toHaveCount(0);
    });
  }
}

// The second reader's check (Nov 29): an open row's fold badge sits 6 px past the row's right edge, so the track's
// cards and an open draft must stop before it. Otherwise the badge hides what is typed at the draft's right edge, and
// a press there folds the row while the person is writing.
for (const width of [1280, 375] as const) {
  test(`A-04: at ${width} px, an open row's cards and its version draft end before the fold badge, which draws its focus ring on itself`, async ({ board }) => {
    const page = await board.open("maya.chen", { width, ...(width < 640 ? { touch: true as const } : {}) });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const node = row(page, LEAD);
    await node.getByRole("button", { name: "Compare 2 wordings of this argument" }).click();
    await node.getByRole("button", { name: "Suggest a better version" }).click();
    await expect(node.getByRole("form", { name: "Suggest a version" })).toBeVisible();
    await page.clock.runFor(1000);
    const foldButton = node.getByRole("button", { name: "Fold versions back into the stack" });

    const layout = await foldButton.locator(".sm-fold-count").evaluate((badge) => {
      const track = badge.closest(".sm-idea")!.querySelector(".sm-track")!;
      // Scroll the cards to their end, so the last one is as far right as it goes.
      track.scrollLeft = track.scrollWidth;
      const b = badge.getBoundingClientRect();
      const before = getComputedStyle(badge, "::before");
      const press = { left: b.left + parseFloat(before.left), right: b.right - parseFloat(before.right), top: b.top + parseFloat(before.top), bottom: b.bottom - parseFloat(before.bottom) };
      const hits: string[] = [];
      for (const x of [press.left + 1, b.left + 1, b.left + b.width / 2]) {
        for (const y of [press.top + 1, b.top + b.height / 2, press.bottom - 1]) {
          for (const element of document.elementsFromPoint(x, y)) {
            if (track.contains(element)) hits.push(`${element.tagName.toLowerCase()}.${[...element.classList].join(".")} at ${Math.round(x)},${Math.round(y)}`);
          }
        }
      }
      return { pressLeft: press.left, trackRight: track.getBoundingClientRect().right, hits };
    });
    // Nothing in the track, a card or the draft, lies under the badge or under the area that takes its press.
    expect(layout.hits).toEqual([]);
    expect(layout.pressLeft).toBeGreaterThanOrEqual(layout.trackRight);

    // Keyboard focus draws its ring around the badge, as the stack's button draws its ring around itself, and not
    // around the tall strip that holds the badge.
    await page.keyboard.press("Shift");
    await foldButton.focus();
    const ring = await foldButton.evaluate((button) => {
      const badge = button.querySelector(".sm-fold-count")!;
      return { visible: button.matches(":focus-visible"), button: getComputedStyle(button).outlineStyle, badge: getComputedStyle(badge).outlineStyle, badgeWidth: getComputedStyle(badge).outlineWidth };
    });
    expect(ring).toEqual({ visible: true, button: "none", badge: "solid", badgeWidth: "2px" });
  });
}
