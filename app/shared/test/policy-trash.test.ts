import { expect, test } from "vitest";
import { ROLES, can } from "../src/index.ts";

// The row that deleting a steelman adds to the policy table (I-08): `trash`,
// the Owner's, on an open steelman and on a closed one. It also covers
// restoring one and deleting one forever.

test("I-08: only the Owner may delete a steelman, whether it is open or closed", () => {
  for (const board of [{ closed: false }, { closed: true }]) {
    for (const role of ROLES) expect(can("someone", role, "trash", board), `${role}, closed: ${board.closed}`).toBe(role === "owner" ? null : "not_allowed");
    expect(can(null, null, "trash", board)).toBe("signed_out");
    expect(can("someone", null, "trash", board)).toBe("no_access");
  }
});
