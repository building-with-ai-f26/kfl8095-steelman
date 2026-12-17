// The quote rule (M4a-1, K-02): a model's quote counts only if it is in the
// saved text word for word. Only differences in spacing are ignored.

import { describe, expect, test } from "vitest";
import { checkQuote, findQuote } from "../../src/ai/quote.ts";
import { htmlToText } from "../../src/ai/html-text.ts";

const saved =
  "Lower Speed Limits in Three Invented Districts\nRoad injuries fell by a third in one district last year after the town council lowered the speed limit on residential streets.\nThe council's transport officer said the change cost less than the signs it replaced.";

describe("the quote rule", () => {
  test("M4a-1, K-02: a quote that is in the text is found", () => {
    expect(findQuote("Road injuries fell by a third in one district last year after the", saved)).toBe(true);
    expect(checkQuote("Road injuries fell by a third in one district last year after the", saved)).toBe("found");
  });

  test("M4a-1, K-02: a quote with one changed word is not found", () => {
    expect(findQuote("Road injuries fell by a half in one district last year after the", saved)).toBe(false);
    expect(checkQuote("Road injuries fell by a half in one district last year after the", saved)).toBe("quote_not_found");
  });

  test.each([
    ["double spaces", "Road injuries  fell by a third in one   district last year"],
    ["a line break", "Road injuries fell by a third\nin one district last year"],
    ["a non-breaking space", "Road injuries fell by a third in one district last year"],
    ["a line break in the saved text", "Invented Districts Road injuries fell by a third in one"],
  ])("M4a-1, K-02: a quote that differs only in spacing (%s) is found", (_name, quote) => {
    expect(findQuote(quote, saved)).toBe(true);
  });

  test("M4a-1, K-02: a quote that spans a tag edge with no space is found", () => {
    const page = htmlToText("<p><b>Injuries fell</b>by a third in one <i>district</i>last year.</p>");
    expect(findQuote("Injuries fell by a third in one district last year", page.text)).toBe(true);
  });

  test("M4a-1, K-02: a difference in case is not ignored, and an apostrophe that is only typed differently is", () => {
    expect(findQuote("road injuries fell by a third in one district last year", saved)).toBe(false);
    expect(findQuote("The council’s transport officer said the change cost less", saved)).toBe(true);
    expect(findQuote("The council's transport officer said the change cost less", saved)).toBe(true);
  });

  test("M4a-1, K-02: an empty quote is not found", () => {
    expect(findQuote("", saved)).toBe(false);
    expect(findQuote(" \n\t", saved)).toBe(false);
  });

  test("M4a-1, K-02: a quote too short to carry a claim or long enough to be the whole page is dropped", () => {
    expect(checkQuote("Road injuries fell", saved)).toBe("quote_too_short");
    expect(checkQuote(Array.from({ length: 120 }, () => "word").join(" "), saved)).toBe("quote_too_long");
    expect(checkQuote("by a third in one district last year", saved)).toBe("found");
  });
});
