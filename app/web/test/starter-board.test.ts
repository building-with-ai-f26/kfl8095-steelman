import { expect, test } from "vitest";
import { hasProfile } from "../src/links.ts";

test("M-09, L-03: an example person's name on the starter steelman isn't a link, because they have no profile", () => {
  for (const name of ["example.ketchup", "example.mustard"]) expect(hasProfile(name), name).toBe(false);
  expect(hasProfile("example_person")).toBe(true);
});
