import { expect, test } from "vitest";
import { checkRefusal } from "../src/board/check-words.ts";
import { draftRefusal } from "../src/board/draft-words.ts";
import { closeAllNotesLabel, refundNote } from "../src/jobs/words.ts";

// The second reader's findings in the browser's words (K-04, K-02, M4j-5,
// M4j-8, M-15). A start refused because the price moved says the price now
// and that nothing was spent; a researched argument draft's refund says the
// side's sentence, not the check's; and the phone's grouped notes say "both"
// for two.

test("M4j-5, K-04: a start refused because the price moved says the price now, and that nothing was spent", () => {
  expect(draftRefusal({ status: "refused", reason: "price_changed", price: 12 }, 10)).toBe("The price is now 12 credits, so Steelman spent nothing.");
  expect(draftRefusal({ status: "refused", reason: "price_changed", price: 1 }, 2)).toBe("The price is now 1 credit, so Steelman spent nothing.");
  expect(checkRefusal({ status: "refused", reason: "price_changed", price: 2 })).toBe("The price is now 2 credits, so Steelman spent nothing.");
});

test("M4j-8, K-04: a researched argument draft's refund says the side's sentence, not the check's", () => {
  expect(refundNote("ai_turned_off", "argument_draft")).toBe("AI was turned off, so AI’s argument wasn’t posted.");
  expect(refundNote("not_new", "argument_draft")).toBe("AI’s argument matched one already on this side, so it wasn’t posted.");
  expect(refundNote("option_gone", "argument_draft")).toBe("The option was deleted, so AI’s argument wasn’t posted.");
  expect(refundNote("error", "argument_draft")).toBe("AI couldn’t write an argument.");
  expect(refundNote("stopped_by_person", "argument_draft")).toBe("You stopped the AI draft.");
});

test("K-02, M-15: two grouped notes close with Close both notes, and three or more with Close all", () => {
  expect(closeAllNotesLabel(2)).toBe("Close both notes");
  expect(closeAllNotesLabel(3)).toBe("Close all 3 notes");
});
