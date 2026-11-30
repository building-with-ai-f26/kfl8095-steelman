// Share tells the truth when a board's Owner isn't in its space (H-02,
// M3d-40; the builder's Nov 29 answer 6). Tess, a Member of Maya's space,
// makes her own board in it and shares it with everyone in the space, then
// leaves the space. The row calls her joe. Her board no longer opens through
// the space (M3d-34), so Share's hint says so in two sentences, under General
// access, where Google Drive says who can open a file (checked live on Nov
// 29). General access keeps "Everyone in the space" selected, because that is
// the saved setting, and choosing Invited only puts the hint back to today's.

import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";

const SIZES = [
  { name: "desktop", width: 1280 },
  { name: "375", width: 375 },
] as const;

const CLOSED = "You aren’t in this steelman’s space, so no one can open it through the space.";
const NOW = "Only invited people can open it now.";

const pill = (page: Page) => page.getByRole("button", { name: /^(Anyone with the link|Invited only|Everyone in .+)$/ });
const panel = (page: Page) => page.getByRole("dialog", { name: "Share" });
const general = (page: Page) => page.getByRole("combobox", { name: "General access" });

/** Maya's space, with tess.b a Member; Tess's own board in it, shared with everyone in it; and then Tess leaves. */
async function tessLeaves(board: TestBoard): Promise<string> {
  const space = board.ids.itemId();
  await board.api("maya.chen").post("../../spaces", { id: space, name: "POD 6" });
  await board.api("maya.chen").post(`../../spaces/${space}/invites`, { username: "tess.b", role: "member" });
  const tesss = ((await board.api("tess.b").post("../../boards", { question: "Should Pod 6 share one notebook?", options: ["One notebook", "One each"], space, access: { general: "space", linkRole: "voter" } })) as { board: string }).board;
  await board.api("tess.b").delete(`../../spaces/${space}/people/${board.demo.people["tess.b"]}`);
  return tesss;
}

for (const size of SIZES) {
  test(`H-02: at ${size.name} width, Tess opens Share after she leaves the space, and the hint says no one can open her board through it`, async ({ board }) => {
    const tesss = await tessLeaves(board);
    const owner = await board.open("tess.b", { at: `/b/${tesss}`, width: size.width });

    await pill(owner).click();
    await expect(general(owner)).toHaveValue("space");
    await expect(general(owner).locator("option:checked")).toHaveText("Everyone in the space");
    await expect(panel(owner)).toContainText(CLOSED);
    await expect(panel(owner)).toContainText(NOW);
    // A space role gives no one anything now, so its menu isn't shown.
    await expect(owner.getByRole("combobox", { name: "Space role" })).toHaveCount(0);

    const results = await new AxeBuilder({ page: owner }).analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  });
}

test("H-02: Tess can still choose Invited only, and the hint goes back to today's", async ({ board }) => {
  const tesss = await tessLeaves(board);
  const owner = await board.open("tess.b", { at: `/b/${tesss}` });

  await pill(owner).click();
  await general(owner).selectOption("invited");

  await expect(general(owner)).toHaveValue("invited");
  await expect(panel(owner)).toContainText("Only invited people can open it. Anyone who can open it can comment.");
  await expect(panel(owner)).not.toContainText(CLOSED);
  // The service already reads the access as invited once Tess has left (M3d-34), so only the field going shows the write.
  await expect.poll(async () => (await board.api("tess.b").get(`../${tesss}`)) as Record<string, unknown>).not.toHaveProperty("spaceClosed");
  await expect.poll(async () => (await board.api("tess.b").get(`../${tesss}`)) as unknown).toMatchObject({ access: { general: "invited" } });
  // The choice stays after the service's answer, so it wasn't put back.
  await expect(general(owner)).toHaveValue("invited");
  await expect(panel(owner)).toContainText("Only invited people can open it. Anyone who can open it can comment.");
});
