// The working step's circle turns (M7-11, K-02). The builder, December 17: the indicators look "stagnant", and the one at
// work "should rotate to show it's 'working'". Google's and GitHub's progress circles turn the same way. The other
// steps' marks stay still, and under reduced motion so does this one.

import type { Locator, Page } from "@playwright/test";
import { grantCredits } from "../server/src/credits.ts";
import { POLL_MS, expect, test } from "./support/board.ts";

test.use({ jobs: { environment: "staging", script: "hold", wordingDraft: {}, argumentDraft: {} } });

/** The angle a mark is drawn at, in degrees. */
const angle = (mark: Locator) =>
  mark.evaluate((svg) => {
    const { rotate, transform } = getComputedStyle(svg);
    if (rotate !== "none") return Number.parseFloat(rotate);
    const { a, b } = new DOMMatrix(transform === "none" ? "" : transform);
    return Math.round((Math.atan2(b, a) * 180) / Math.PI);
  });

async function startDraft(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Add an argument for Yes" }).click();
  await page.getByRole("form", { name: "New argument for Yes" }).getByRole("button", { name: "AI draft", exact: true }).click();
  const form = page.getByRole("form", { name: "AI draft of a new argument" });
  await form.getByRole("switch", { name: "Search", exact: true }).click();
  await form.locator(".sm-ai-start").click();
  const steps = page.locator(".sm-new-idea .sm-research-steps");
  await expect.poll(async () => (await page.clock.runFor(POLL_MS), await steps.locator('[data-state="now"]').count())).toBe(1);
  return steps;
}

for (const motion of ["no-preference", "reduce"] as const) {
  test(`M7-11, K-02, M-04: the working step's circle ${motion === "reduce" ? "stays still under reduced motion" : "turns, and the other marks stay still"}`, async ({ board }) => {
    await board.api("maya.chen").put("ai", { on: true });
    await board.inDatabase((db) => db.transaction().execute((trx) => grantCredits(trx, { account: board.demo.people.jordan_w, amount: 12, causedBy: null, at: board.clock.now() })));
    const page = await board.open("jordan_w");
    await page.emulateMedia({ reducedMotion: motion });
    const steps = await startDraft(page);
    const angles = async (state: string) => {
      const mark = steps.locator(`[data-state="${state}"] svg`).first();
      const seen = new Set<number>();
      for (let i = 0; i < 6; i++) {
        seen.add(await angle(mark));
        await new Promise((resolve) => setTimeout(resolve, 70));
      }
      return seen.size;
    };
    if (motion === "reduce") expect(await angles("now")).toBe(1);
    else expect(await angles("now")).toBeGreaterThan(3);
    expect(await angles("next")).toBe(1);
    board.releaseStep();
  });
}
