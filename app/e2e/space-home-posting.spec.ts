// Who a public space's Home offers New steelman to, in the browser (G-05,
// G-07, M3d-44). Since M3d-34 only a public space's Admins and its Owner put
// boards in it. Its Home now says so to a Member: the empty list says that no
// steelmen are in the space yet and that only its admins add them, with no
// New steelman button, and the top bar's New steelman starts a steelman
// outside the space. An Admin, the Owner, and every member of a private space
// see both as before (spaces.spec.ts, E-08). GitHub hides New on an
// organization's repositories page from members who can't create
// repositories (from memory), and this copies that. The prototype offers
// every joined space to everyone in it, so this departs from it on purpose,
// as M3d-34 did. The test makes the space public in the database, as
// public-space-posting.spec.ts does, and leaves it empty.

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { SPACE_ADMINS_POST } from "@steelman/shared";
import { expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";

const WIDTHS = [1280, 375] as const;
const SPACE_NAME = "Quokka commons";
const EMPTY = "No steelmen are in this space yet.";
/** A full sentence (AGENTS.md rule 13). */
const SENTENCE = /^[A-Z0-9][^]* [^]*[.?]$/;

const card = (page: Page): Locator => page.getByRole("region", { name: `About ${SPACE_NAME}` }).filter({ visible: true });
const mainLink = (page: Page): Locator => page.getByRole("main").getByRole("link", { name: "New steelman" });
const topLink = (page: Page): Locator => page.getByRole("banner").getByRole("link", { name: "New steelman" });

/** Maya makes an empty public space, with jordan_w a Member of it. */
async function publicSpace(board: TestBoard): Promise<string> {
  const id = board.ids.itemId();
  await board.api("maya.chen").post("../../spaces", { id, name: SPACE_NAME, about: "Pod 6 tries its steelmen here first.", canvas: "sage" });
  await board.api("maya.chen").post(`../../spaces/${id}/invites`, { username: "jordan_w", role: "member" });
  await board.setSpaceVisibility(id, "public");
  return id;
}

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => document.getAnimations().length === 0);
  await page.clock.runFor(40);
}

async function expectNoAxeViolations(page: Page): Promise<void> {
  await settled(page);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

for (const width of WIDTHS) {
  test(`G-05, G-07: at ${width} px, a Member of an empty public space reads why there's no New steelman button, and the top bar's starts outside the space`, async ({ board }) => {
    const space = await publicSpace(board);
    const jordan = await board.open("jordan_w", { width, at: `/s/${space}` });
    await expect(card(jordan)).toBeVisible();

    const empty = jordan.locator(".sm-feed-empty");
    await expect(empty.locator("p")).toHaveText([EMPTY, SPACE_ADMINS_POST]);
    for (const line of await empty.locator("p").allInnerTexts()) expect(line.trim()).toMatch(SENTENCE);
    await expect(mainLink(jordan)).toHaveCount(0);
    await expect(topLink(jordan)).toHaveAttribute("href", "/new");
    await expectNoAxeViolations(jordan);

    // The URL check guards the top bar's link. The empty Space below would
    // read "" even with ?space= in the URL, since NewSteelman drops a space a
    // Member can't post in (M3d-34).
    await topLink(jordan).click();
    await expect(jordan).toHaveURL(/\/new$/);
    await expect(jordan.getByRole("heading", { level: 1 })).toHaveText("New steelman");
    await expect(jordan.getByRole("combobox", { name: "Space", exact: true })).toHaveValue("");
    await expect(jordan.getByRole("combobox", { name: "Permissions" })).toHaveValue("link");
  });

  test(`G-05, G-07: at ${width} px, an Admin of an empty public space keeps both New steelman links, which start on the space`, async ({ board }) => {
    const space = await publicSpace(board);
    await board.api("maya.chen").put(`../../spaces/${space}/people/${board.demo.people["jordan_w"]}`, { role: "admin" });
    const jordan = await board.open("jordan_w", { width, at: `/s/${space}` });
    await expect(card(jordan)).toBeVisible();

    await expect(jordan.locator(".sm-feed-empty p")).toHaveText([EMPTY]);
    await expect(jordan.getByText(SPACE_ADMINS_POST)).toHaveCount(0);
    await expect(mainLink(jordan)).toHaveAttribute("href", `/new?space=${space}`);
    await expect(topLink(jordan)).toHaveAttribute("href", `/new?space=${space}`);
    await expectNoAxeViolations(jordan);

    await mainLink(jordan).click();
    await expect(jordan.getByRole("combobox", { name: "Space", exact: true })).toHaveValue(space);
  });
}
