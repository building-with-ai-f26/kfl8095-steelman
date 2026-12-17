import { expect, test } from "vitest";
import type { CreditRow } from "@steelman/shared";
import { creditLabel, creditSentence, historyEntries } from "../src/credits.ts";

// What History says of the credits every account starts with (K-04, the
// builder's decision of December 17): where they came from, in one plain
// sentence that is as true of an account made years ago as of a new one.

const start: CreditRow = { id: "1", reason: "grant", amount: 25, at: "2026-12-17T16:00:00.000Z", start: true };
const gift: CreditRow = { id: "2", reason: "grant", amount: 5, at: "2026-12-18T16:00:00.000Z" };

test("K-04: starting credits say that Steelman gave them, and the builder's own grants still name the builder", () => {
  expect(creditSentence(start)).toBe("Steelman gave you 25 free credits to start with.");
  expect(creditSentence(gift)).toBe("The builder gave you 5 credits.");
});

test("K-04: History lists them as a gift, with the sentence as its text", () => {
  expect(creditLabel(start)).toEqual({ label: "Gift", icon: "gift" });
  expect(historyEntries([gift, start], null).map((entry) => entry.said)).toEqual(["The builder gave you 5 credits.", "Steelman gave you 25 free credits to start with."]);
});
