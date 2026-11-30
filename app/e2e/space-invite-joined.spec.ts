// An invite makes someone who joined a space by themselves an heir (G-04,
// M3d-38; the builder's answer 4 of Nov 29), in the browser: lin.zhao joins
// Maya's public space, POD 6, and Maya invites her as a Member in Space
// settings. The invite records her as invited, so the page says she is now a
// Member, as every other invite does, instead of saying she is already one.
// The row names her lin_zhao; the demo account is lin.zhao.

import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/board.ts";

const SPACE_NAME = "POD 6";
const announced = (page: Page): Locator => page.locator(".sm-space-edit .sm-live");

test("G-04: lin.zhao joins a public space, and its Owner invites her as a Member in Space settings and reads that she is now a Member", async ({ board }) => {
  const space = board.ids.itemId();
  await board.api("maya.chen").post("../../spaces", { id: space, name: SPACE_NAME });
  await board.api("maya.chen").put(`../../spaces/${space}/visibility`, { visibility: "public" });
  await board.api("lin.zhao").post(`../../spaces/${space}/join`, {});

  const maya = await board.open("maya.chen", { width: 1280, at: `/s/${space}/settings` });
  await expect(maya.getByRole("main", { name: `Settings for ${SPACE_NAME}` })).toBeVisible();
  const members = maya.getByRole("region", { name: /^Members/ });
  await expect(members.getByRole("combobox", { name: "Role for lin.zhao" })).toHaveValue("member");

  await members.getByRole("textbox", { name: "Invite by username" }).fill("lin.zhao");
  await expect(members.getByRole("combobox", { name: "Role", exact: true })).toHaveValue("member");
  await members.getByRole("button", { name: "Invite" }).click();

  await expect(announced(maya)).toHaveText(`lin.zhao is now a Member of ${SPACE_NAME}.`);
  await expect(maya.locator("#sm-space-invite-error")).toHaveCount(0);
  await expect(members.getByRole("combobox", { name: "Role for lin.zhao" })).toHaveValue("member");
});
