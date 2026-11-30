import { expect, test } from "vitest";
import type { SpaceSummary } from "@steelman/shared";
import { postsIn, spacesToPostIn } from "../src/spaces.ts";

// Whether a space's Home offers New steelman (M3d-44; G-05). Since M3d-34
// only a public space's Admins and its Owner put boards in it, so its Home
// offers New steelman only to them, and to every member of a private space,
// as GitHub hides New on an organization's repositories page from members
// who can't create repositories (from memory). The answer is the one New
// steelman's Space menu and the service give: canInSpace with postingIn.

const space = (id: string, visibility: string, role: SpaceSummary["role"]): SpaceSummary =>
  ({ id, name: `Space ${id}`, about: "", canvas: "stone", visibility, role, members: 3 }) as SpaceSummary;

test("G-05: a public space's Member can't post in it", () => {
  expect(postsIn(space("a", "public", "member"))).toBe(false);
});

test("G-05: a public space's Admin and its Owner can post in it", () => {
  expect(postsIn(space("a", "public", "admin"))).toBe(true);
  expect(postsIn(space("b", "public", "owner"))).toBe(true);
});

test("G-05: every member of a private space can post in it", () => {
  expect(postsIn(space("a", "private", "member"))).toBe(true);
  expect(postsIn(space("b", "private", "admin"))).toBe(true);
  expect(postsIn(space("c", "private", "owner"))).toBe(true);
});

test("G-05: a visibility the browser doesn't know counts as public, as the service treats it", () => {
  expect(postsIn(space("a", "community", "member"))).toBe(false);
  expect(postsIn(space("b", "community", "admin"))).toBe(true);
});

test("G-05: Home and the Space menu give the same answer for every space", () => {
  const mine = [space("a", "private", "member"), space("b", "public", "member"), space("c", "public", "admin"), space("d", "public", "owner"), space("e", "community", "member")];
  expect(mine.filter(postsIn)).toEqual(spacesToPostIn(mine));
});
