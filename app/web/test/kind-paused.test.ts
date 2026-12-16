import { expect, test } from "vitest";
import { checkRefusal } from "../src/board/check-words.ts";
import { draftRefusal } from "../src/board/draft-words.ts";
import { draftOfferFor } from "../src/board/WordingDraft.tsx";
import { isPaused } from "../src/priceNotice.ts";

// A kind switched off because it loses money (K-04, M4j-8). The job list
// names it, so its button isn't drawn, and a person whose form was already
// open when it switched off hears one plain sentence that their credits are
// untouched.

test("M4j-8, K-04: a paused kind is named by the job list, and only that kind", () => {
  expect(isPaused({ paused: ["check"] }, "check")).toBe(true);
  expect(isPaused({ paused: ["check"] }, "wording_draft")).toBe(false);
  expect(isPaused({}, "check")).toBe(false);
  expect(isPaused(null, "check")).toBe(false);
});

test("M4j-8, K-04: a paused draft kind isn't offered, and the other kind still is", () => {
  expect(draftOfferFor({ sketchPrices: { wording_sketch: 1, argument_sketch: 1 }, draftPrices: { wording_draft: 10, argument_draft: 10 } }, "wording_sketch", "wording_draft")).toEqual({ price: 1, searchPrice: 10 });
  expect(draftOfferFor({ sketchPrices: { wording_sketch: 1, argument_sketch: 1 }, draftPrices: { wording_draft: 10, argument_draft: 10 }, paused: ["wording_draft"] }, "wording_sketch", "wording_draft")).toEqual({ price: 1, sources: false });
  expect(draftOfferFor({ sketchPrices: { wording_sketch: 1, argument_sketch: 1 }, draftPrices: { wording_draft: 10, argument_draft: 10 }, paused: ["wording_sketch"] }, "wording_sketch", "wording_draft")).toEqual({ price: 10 });
  expect(draftOfferFor({ sketchPrices: { wording_sketch: 1, argument_sketch: 1 }, draftPrices: { wording_draft: 10, argument_draft: 10 }, paused: ["wording_sketch", "wording_draft"] }, "wording_sketch", "wording_draft")).toBeUndefined();
});

test("M4j-8, K-04: a start refused because the kind is off says so in one sentence, and that no credit was spent", () => {
  expect(draftRefusal({ status: "refused", reason: "kind_paused" }, 10)).toBe("Steelman has turned this AI draft off for now, and your credits are untouched.");
  expect(checkRefusal({ status: "refused", reason: "kind_paused" })).toBe("Steelman has turned the evidence check off for now, and your credits are untouched.");
});
