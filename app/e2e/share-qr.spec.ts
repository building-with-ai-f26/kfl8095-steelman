// The Share dialog's QR code (M3d-47, H-02), in the browser: when General access is "Anyone with the link", a QR
// code for the link shows under Copy link, so a room can join from their phones, with Download under it, as Chrome's
// "Create QR code" dialog puts Download under its code (from memory). It shows for link access only, and it comes and
// goes as the access changes. Each code is read back by a reader written from the QR code standard, so the test
// knows the code carries the very link Copy link copies.

import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";
import type { TestBoard } from "./support/board.ts";
import { status } from "./support/screen.ts";
import { modulesFromPath, readQr } from "../web/test/support/qr-decode.ts";

const SIZES = [
  { name: "desktop", width: 1280 },
  { name: "375", width: 375 },
] as const;

const pill = (page: Page) => page.getByRole("button", { name: /^(Anyone with the link|Invited only|Everyone in .+)$/ });
const panel = (page: Page) => page.getByRole("dialog", { name: "Share" });
const general = (page: Page) => page.getByRole("combobox", { name: "General access" });
const code = (page: Page) => panel(page).getByRole("img", { name: "QR code for this steelman’s link" });

/** What the code on screen says, read from its drawing the way a phone reads it. */
async function readCode(page: Page): Promise<{ text: string; level: string; quiet: number }> {
  const { viewBox, path, count } = await code(page).evaluate((svg) => ({
    viewBox: svg.getAttribute("viewBox") ?? "",
    path: svg.querySelector("path")?.getAttribute("d") ?? "",
    count: Number(svg.getAttribute("data-modules")),
  }));
  const quiet = (Number(viewBox.split(" ")[2]) - count) / 2;
  const read = readQr(modulesFromPath(path, viewBox, quiet));
  return { text: read.text, level: read.level, quiet };
}

/** Maya makes POD 6 and puts the demo board in it, as space-access.spec.ts does. */
async function inPod6(board: TestBoard): Promise<void> {
  const space = board.ids.itemId();
  await board.api("maya.chen").post("../../spaces", { id: space, name: "POD 6" });
  await board.api("maya.chen").put("space", { space });
}

for (const size of SIZES) {
  test(`H-02, M-04: at ${size.name} width, link access shows a QR code of the copied link under Copy link, about 160 px square, and the scan passes`, async ({ board }) => {
    const owner = await board.open("maya.chen", { width: size.width });
    await pill(owner).click();
    await owner.clock.runFor(500);

    await expect(code(owner)).toBeVisible();
    const read = await readCode(owner);
    expect(read.text).toBe(new URL(`/b/${board.demo.board}`, owner.url()).href);
    expect(read.level).toBe("M");
    expect(read.quiet).toBe(4);
    // About 160 px square, and inside the panel at 375 px too.
    const box = (await code(owner).boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(140);
    expect(box.width).toBeLessThanOrEqual(180);
    expect(box.height).toBe(box.width);
    // Full black on white: nothing fades it, as the question's small icons are faded.
    expect(await code(owner).evaluate((svg) => getComputedStyle(svg).opacity)).toBe("1");
    const frame = (await panel(owner).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(frame.x);
    expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width);
    // Under Copy link, and Download under the code.
    const copyLink = (await owner.getByRole("button", { name: "Copy link" }).boundingBox())!;
    const download = (await panel(owner).getByRole("button", { name: "Download" }).boundingBox())!;
    expect(box.y).toBeGreaterThan(copyLink.y + copyLink.height);
    expect(download.y).toBeGreaterThan(box.y + box.height);
    expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // Copy link copies what the code says.
    await owner.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await owner.getByRole("button", { name: "Copy link" }).click();
    expect(await owner.evaluate(() => navigator.clipboard.readText())).toBe(read.text);

    const results = await new AxeBuilder({ page: owner }).analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  });

  test(`H-02: at ${size.name} width, invited-only access shows no QR code, and someone who isn't the Owner sees it only while the link lets people in`, async ({ board }) => {
    await board.api("maya.chen").put("access", { general: "invited", linkRole: "contributor" });
    const owner = await board.open("maya.chen", { width: size.width });
    await pill(owner).click();
    await expect(general(owner)).toHaveValue("invited");
    await expect(code(owner)).toHaveCount(0);
    await expect(panel(owner).getByRole("button", { name: "Download" })).toHaveCount(0);

    // Another browser learns of the change on its next poll, and the code appears there too.
    const reader = await board.open("jordan_w", { width: size.width });
    await pill(reader).click();
    await expect(code(reader)).toHaveCount(0);
    await board.api("maya.chen").put("access", { general: "link", linkRole: "contributor" });
    await reader.clock.runFor(10_000);
    await expect(code(reader)).toBeVisible();
  });

  test(`H-02: at ${size.name} width, space access shows no QR code`, async ({ board }) => {
    await inPod6(board);
    await board.api("maya.chen").put("access", { general: "space", linkRole: "contributor" });
    const owner = await board.open("maya.chen", { width: size.width });
    await pill(owner).click();
    await expect(general(owner)).toHaveValue("space");
    await expect(code(owner)).toHaveCount(0);
  });

  test(`H-02: at ${size.name} width, switching General access hides the QR code and brings it back`, async ({ board }) => {
    await inPod6(board);
    const owner = await board.open("maya.chen", { width: size.width });
    await pill(owner).click();
    await expect(code(owner)).toBeVisible();

    await general(owner).selectOption("invited");
    await expect(code(owner)).toHaveCount(0);
    await general(owner).selectOption("space");
    await expect(code(owner)).toHaveCount(0);
    await general(owner).selectOption("link");
    await expect(code(owner)).toBeVisible();
    expect((await readCode(owner)).text).toBe(new URL(`/b/${board.demo.board}`, owner.url()).href);
  });

  test(`H-02: at ${size.name} width, Download saves the QR code as a PNG`, async ({ board }) => {
    const reader = await board.open("jordan_w", { width: size.width });
    await pill(reader).click();
    await reader.clock.runFor(500);
    const count = Number(await code(reader).getAttribute("data-modules"));

    const downloading = reader.waitForEvent("download");
    await panel(reader).getByRole("button", { name: "Download" }).click();
    const download = await downloading;

    expect(download.suggestedFilename()).toBe("steelman-qr-code.png");
    const png = await readFile((await download.path())!);
    // A PNG's signature, then its IHDR chunk's width and height: ten pixels a module, quiet zone included.
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(png.readUInt32BE(16)).toBe((count + 8) * 10);
    expect(png.readUInt32BE(20)).toBe((count + 8) * 10);
    await expect(status(reader)).toHaveText("Your browser saved steelman-qr-code.png.");
  });
}
