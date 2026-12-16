import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import type { CreditRow } from "@steelman/shared";
import { CreditList } from "../src/Credits.tsx";
import { creditLabel, creditNote } from "../src/credits.ts";
import { refundNote } from "../src/jobs/words.ts";

// The credits History names what each draft's spend was for (K-04, M4g-8).
// Found on staging after pull request 224: a 1-credit draft's spend showed as
// "Spent −1" with "You spent 1 credit." and nothing more. A draft without
// sources now has its researched kind's label and icon, and each of the four
// draft kinds says what it was for in one plain sentence, as the privacy page
// says "When you ask AI for a new argument".

const AT = "2026-12-16T12:00:00.000Z";
const list = (rows: CreditRow[]) => renderToString(<CreditList rows={rows} more={false} busy={false} onMore={() => {}} />);

test("M4g-8, K-04: a draft without sources has its researched kind's label and icon, for a spend and for credits returned", () => {
  expect(creditLabel({ reason: "spend", amount: -1, kind: "wording_sketch" })).toEqual(creditLabel({ reason: "spend", amount: -10, kind: "wording_draft" }));
  expect(creditLabel({ reason: "spend", amount: -1, kind: "wording_sketch" })).toEqual({ label: "Wording", icon: "arrow-left-right" });
  expect(creditLabel({ reason: "spend", amount: -1, kind: "argument_sketch" })).toEqual({ label: "Argument", icon: "arrow-up-down" });
  expect(creditLabel({ reason: "refund", amount: 1, kind: "wording_sketch" })).toEqual({ label: "Returned", icon: "arrow-left-right" });
  expect(creditLabel({ reason: "refund", amount: 1, kind: "argument_sketch" })).toEqual({ label: "Returned", icon: "arrow-up-down" });
});

test("M4g-8, K-04: each of the four draft kinds' spends says what it was for, in one sentence", () => {
  expect(creditNote({ reason: "spend", kind: "wording_draft" })).toBe("You asked AI for a clearer wording.");
  expect(creditNote({ reason: "spend", kind: "wording_sketch" })).toBe("You asked AI for a clearer wording.");
  expect(creditNote({ reason: "spend", kind: "argument_draft" })).toBe("You asked AI for a new argument.");
  expect(creditNote({ reason: "spend", kind: "argument_sketch" })).toBe("You asked AI for a new argument.");
  expect(creditNote({ reason: "refund", kind: "argument_sketch" })).toBeNull();
  expect(creditNote({ reason: "spend", kind: "check" })).toBeNull();
});

test("M4g-8, K-04: in History, a 1-credit argument draft reads as an argument and not as a bare spend", () => {
  const html = list([{ id: "2", reason: "spend", amount: -1, at: AT, kind: "argument_sketch" }]);
  expect(html).toContain("Argument");
  expect(html).not.toContain(">Spent<");
  expect(html).toContain("You spent 1 credit. You asked AI for a new argument.");
});

test("M4g-8, K-04: a draft without sources that gives its credit back says why in the draft's own words", () => {
  expect(refundNote("stopped_by_person", "wording_sketch")).toBe("You stopped the AI draft.");
  expect(refundNote("ai_turned_off", "wording_sketch")).toBe("AI was turned off, so AI’s wording wasn’t posted.");
  expect(refundNote("draft_unusable", "wording_sketch")).toBe("AI couldn’t write a wording.");
  expect(refundNote("stopped_by_person", "argument_sketch")).toBe("You stopped the AI draft.");
  expect(refundNote("ai_turned_off", "argument_sketch")).toBe("AI was turned off, so AI’s argument wasn’t posted.");
  expect(refundNote("not_new", "argument_sketch")).toBe("AI’s argument matched one already on this side, so it wasn’t posted.");
  expect(refundNote("option_gone", "argument_sketch")).toBe("The option was deleted, so AI’s argument wasn’t posted.");
  for (const reason of ["draft_unusable", "refused", "failed", "over_cap", "error"]) expect(refundNote(reason, "argument_sketch")).toBe("AI couldn’t write an argument.");
  expect(refundNote("no_longer_allowed", "argument_sketch")).toBe("You could no longer add to this steelman, so AI’s argument wasn’t posted.");
});
