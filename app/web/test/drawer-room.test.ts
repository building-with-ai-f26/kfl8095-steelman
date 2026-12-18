import { expect, test } from "vitest";
import { drawerMakesRoom } from "../src/board/drawer.ts";

// When an open drawer moves the board aside (M-03; the class simulation of
// December 17): only at 1200 px and wider, and only when each side keeps
// about 340 px; otherwise the drawer lies over the board's right edge.

test("M-03: below 1200 px the drawer never makes room", () => {
  expect(drawerMakesRoom(1199, 1)).toBe(false);
});

test("M-03: at 1280 px, two sides keep their width beside the drawer and three don't", () => {
  expect(drawerMakesRoom(1280, 2)).toBe(true);
  expect(drawerMakesRoom(1280, 2, 0, true)).toBe(true);
  expect(drawerMakesRoom(1280, 3)).toBe(false);
});

test("M-03: at 1920 px, three sides and the Add an option column keep their width, and five sides don't", () => {
  expect(drawerMakesRoom(1920, 3, 0, true)).toBe(true);
  expect(drawerMakesRoom(1920, 5)).toBe(false);
});

test("M-03: a folded side counts as its narrow strip, not as a side", () => {
  expect(drawerMakesRoom(1280, 2, 1)).toBe(true);
});
