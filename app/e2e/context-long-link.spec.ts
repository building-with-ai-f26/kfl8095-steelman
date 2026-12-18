// A long address in a wording's Context wraps inside its card (A-02; the
// class simulation of December 17), rather than running past the card's
// edge. It stays plain text: the app makes no links in what people write,
// only in a source's own link field.

import type { Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";

const WORDING = "Car-free weekends cut local air pollution.";
const ADDRESS = "https://www.nyc.gov/html/dot/downloads/pdf/2012-10-measuring-the-street-report-with-appendices-and-methodology.pdf";

for (const width of [1280, 375]) {
  test(`A-02: at ${width} px, a long address in Context wraps inside the card and isn't made a link`, async ({ board }) => {
    await board.api("jordan_w").post("arguments", { id: board.ids.itemId(), optionId: board.demo.options.yes, versionId: board.ids.itemId(), wording: WORDING, context: `See ${ADDRESS} for the counts.` });
    const page: Page = await board.open("jordan_w", { width });
    const card = page.locator(".sm-card", { hasText: WORDING });
    await card.locator(".sm-claim-button").click();
    const brief = card.locator(".sm-card-context .sm-brief");
    await expect(brief).toContainText(ADDRESS);
    await expect(brief.getByRole("link")).toHaveCount(0);

    const [box, edge] = [(await brief.boundingBox())!, (await card.boundingBox())!];
    expect(box.x + box.width).toBeLessThanOrEqual(edge.x + edge.width);
    expect(await brief.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  });
}
