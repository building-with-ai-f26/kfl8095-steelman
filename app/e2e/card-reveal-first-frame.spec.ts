// The first frame of a card's details (A-02, M-15; unfold.ts, playReveal).
// A card's details grow open from no height. The browser can draw a frame a
// fraction of a millisecond before that growth starts. Without a backwards
// fill the details were drawn at full height in that frame and cut short in
// the next, so a control in them could vanish between a press and its
// release, and the click was lost. That is how a press on Check started
// nothing in CI on Dec 14 (K-02). The browser reaches that frame only by
// chance, so the test holds the growth there itself.

import { expect, test } from "./support/board.ts";

const LEAD = "Sunday is the only free day for many people who work weekdays.";

test("A-02 M-15, K-02: a card's details stay shut until they start to grow, so no control in them shows for a frame and then vanishes under a press", async ({ board }) => {
  const page = await board.open("jordan_w");
  // Every growth of a card's details is paused as it is made, so the test can hold it where it likes.
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, ...args: Parameters<Element["animate"]>) {
      const animation = animate.apply(this, args);
      if (this.matches(".sm-card-reveal")) animation.pause();
      return animation;
    };
  });
  const card = page.locator(".sm-card").filter({ has: page.locator(".sm-claim", { hasText: LEAD }) });
  const details = card.locator(":scope > .sm-card-reveal[id]");
  await card.getByRole("button", { name: LEAD }).click();
  await expect(details).not.toHaveAttribute("hidden");

  const before = await details.evaluate((reveal) => {
    const [growth] = reveal.getAnimations();
    if (!growth) return null;
    growth.currentTime = -1;
    const buttons = [...reveal.querySelectorAll("button")];
    const underPointer = buttons.filter((button) => {
      const box = button.getBoundingClientRect();
      return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest("button") === button;
    });
    return { height: reveal.getBoundingClientRect().height, buttons: buttons.length > 0, underPointer: underPointer.length };
  });
  expect(before).toEqual({ height: 0, buttons: true, underPointer: 0 });

  // Once the growth plays, the details reach their full height and their controls can be pressed.
  await details.evaluate((reveal) => reveal.getAnimations().forEach((growth) => growth.play()));
  await expect.poll(() => details.evaluate((reveal) => reveal.getAnimations().length)).toBe(0);
  expect(await details.evaluate((reveal) => reveal.getBoundingClientRect().height)).toBeGreaterThan(100);
});
