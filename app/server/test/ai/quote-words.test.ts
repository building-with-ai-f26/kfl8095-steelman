// The quote rule's word edges (M4a-1, K-02). A quote must start and end on a
// whole word of the saved text, so dropping a prefix such as "un" or "in",
// which turns the meaning around, doesn't leave a quote that is still found.

import { describe, expect, test } from "vitest";
import { checkQuote, findQuote } from "../../src/ai/quote.ts";

describe("the quote rule at word edges", () => {
  test("M4a-1, K-02: a quote that drops a negating prefix from its first word is not found", () => {
    const saved = "The invented trial found the new drug is unsafe for children and adults over the age of five in every group.";
    expect(findQuote("safe for children and adults over the age of five", saved)).toBe(false);
    expect(checkQuote("safe for children and adults over the age of five", saved)).toBe("quote_not_found");
    expect(checkQuote("unsafe for children and adults over the age of five", saved)).toBe("found");
  });

  test("M4a-1, K-02: a quote that drops a prefix inside the text is not found", () => {
    const saved = "An invented review found the policy ineffective at cutting injuries in every district it studied.";
    expect(checkQuote("effective at cutting injuries in every district it studied", saved)).toBe("quote_not_found");
    expect(checkQuote("ineffective at cutting injuries in every district it studied", saved)).toBe("found");
  });

  test("M4a-1, K-02: a quote that stops partway through a word is not found", () => {
    const saved = "Road injuries fell by a third in one district last year after the change.";
    expect(checkQuote("Road injuries fell by a third in one district last ye", saved)).toBe("quote_not_found");
    expect(checkQuote("oad injuries fell by a third in one district last year", saved)).toBe("quote_not_found");
  });

  test("M4a-1, K-02: a word spread out as single letters counts the saved text's words, so it is too short", () => {
    const saved = "Researchers reported the treatment was effective.";
    expect(checkQuote("t h e t r e a t m e n t w a s", saved)).toBe("quote_too_short");
  });

  test("M4a-1, K-02: a quote is found where its words stand whole, even when an earlier match sits inside a word", () => {
    const saved = "The report called it unsafe for children and adults over the age of five. Later it said safe for children and adults over the age of five.";
    expect(checkQuote("safe for children and adults over the age of five", saved)).toBe("found");
  });

  test("M4a-1, K-02: a quote that starts or ends with punctuation needs no word edge there", () => {
    const saved = "He said, “Road injuries fell by a third in one district last year.”";
    expect(checkQuote("“Road injuries fell by a third in one district last year.”", saved)).toBe("found");
  });
});
