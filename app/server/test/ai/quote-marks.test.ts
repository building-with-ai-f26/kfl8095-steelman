// The quote rule and typographic marks (K-02, K-03). A model often types a
// straight quotation mark, apostrophe, or hyphen where the page has a curly
// one or a dash, so a correct quote was dropped, as the live run of December 17
// showed (record 007). The rule now compares those marks one
// to one, whichever side has which. Nothing that carries meaning is ignored:
// every word, digit, order, and negation still has to match. All texts here
// are invented.

import { describe, expect, test } from "vitest";
import { checkQuote, quoteSpans } from "../../src/ai/quote.ts";
import { quoteOnPage } from "../../src/runner/check.ts";

const SPOKEN = "The panel met in May. “Right now, a kilometre of new tramway costs more than almost any other kind,” says Ortega. “More than bus lanes, more than bike paths.” Others on the panel weren’t so sure.";
const REPORT = "About six in ten residents – including those who don’t drive – worry more that the council’s rules won’t go far enough than that they’ll go too far in 2025–2030.";
const LIST = "The invented trial compared forty pools. After a year, it has found no\ndifference in outcomes for:\n▪ Swimming skill, confidence and\nsafety\n▪ Attendance and punctuality\n• One reason may be that lessons were short.";

describe("marks that are only typed differently", () => {
  test("K-02: straight quotation marks match curly ones, on either side, and the page's own characters are kept", () => {
    const typed = '"Right now, a kilometre of new tramway costs more than almost any other kind," says Ortega. "More than bus lanes, more than bike paths."';
    expect(checkQuote(typed, SPOKEN)).toBe("found");
    expect(quoteOnPage(typed, SPOKEN)).toBe("“Right now, a kilometre of new tramway costs more than almost any other kind,” says Ortega. “More than bus lanes, more than bike paths.”");
    const straight = SPOKEN.replace(/[“”]/gu, '"').replace(/’/gu, "'");
    expect(checkQuote("“Right now, a kilometre of new tramway costs more than almost any other kind,” says Ortega.", straight)).toBe("found");
  });

  test("K-02: straight apostrophes, hyphens, and other spaces match the page's curly apostrophes and dashes", () => {
    expect(checkQuote("About six in ten residents - including those who don't drive - worry more that the council's rules won't go far enough than that they'll go too far in 2025-2030.", REPORT)).toBe("found");
    for (const dash of ["‐", "‑", "‒", "–", "—", "―", "−"]) {
      expect(checkQuote("The well-known scheme ran for five long years in the town", `The well${dash}known scheme ran for five long years in the town.`), dash).toBe("found");
      expect(checkQuote(`The well${dash}known scheme ran for five long years in the town`, "The well-known scheme ran for five long years in the town."), dash).toBe("found");
    }
    for (const space of [" ", " ", " ", "　"]) expect(checkQuote("The scheme ran for five long years in the town", `The scheme ran for${space}five long years in the town.`), space).toBe("found");
  });

  test("K-02: a bullet right after a colon may be left out, because the item finishes the line that introduces it", () => {
    const typed = "it has found no difference in outcomes for: Swimming skill, confidence and safety";
    expect(checkQuote(typed, LIST)).toBe("found");
    expect(quoteOnPage(typed, LIST)).toBe("it has found no\ndifference in outcomes for:\n▪ Swimming skill, confidence and\nsafety");
    // A quote that keeps the bullet is still found, from the colon or from the bullet.
    expect(checkQuote("it has found no difference in outcomes for: ▪ Swimming skill, confidence and safety", LIST)).toBe("found");
    expect(checkQuote("▪ Swimming skill, confidence and safety ▪ Attendance and punctuality", LIST)).toBe("found");
  });
});

describe("what must still fail", () => {
  test.each([
    ["a word left out", "About six in ten residents - including those who drive - worry more that the council's rules won't go far enough"],
    ["a negation left out", "worry more that the council's rules will go far enough than that they'll go too far"],
    ["a negation's apostrophe left out", "worry more that the council's rules wont go far enough than that they'll go too far"],
    ["a word added", "worry much more that the council's rules won't go far enough than that they'll go too far"],
    ["two words swapped", "worry more that the rules council's won't go far enough than that they'll go too far"],
    ["a changed digit", "won't go far enough than that they'll go too far in 2025-2031."],
    ["a dash left out between two years", "won't go far enough than that they'll go too far in 2025 2030."],
    ["a dash left out between two words", "About six in ten residents including those who don't drive worry more that the council's"],
    ["a capital letter changed", "about six in ten residents - including those who don't drive - worry more"],
    ["a double mark for an apostrophe", 'worry more that the council"s rules won"t go far enough than that'],
  ])("K-02: %s is not found", (_name, quote) => {
    expect(checkQuote(quote, REPORT)).toBe("quote_not_found");
  });

  test("K-02: quotation marks that are left out or added are not found", () => {
    expect(checkQuote("costs more than almost any other kind, says Ortega. More than bus lanes", SPOKEN)).toBe("quote_not_found");
    expect(checkQuote('Others on the panel weren\'t "so" sure. The panel met', `Others on the panel weren’t so sure. The panel met again.`)).toBe("quote_not_found");
  });

  test("K-02: a hyphen isn't skipped, so a word that means something else isn't found", () => {
    expect(checkQuote("The town will resign the lease on the old pool next year", "The town will re‑sign the lease on the old pool next year.")).toBe("quote_not_found");
  });

  test("K-02: a minus sign isn't skipped, and stays a minus sign however it's typed", () => {
    const page = "The budget for the pool changed by −5 percent in the year after it opened.";
    expect(checkQuote("The budget for the pool changed by 5 percent in the year", page)).toBe("quote_not_found");
    expect(checkQuote("The budget for the pool changed by -5 percent in the year", page)).toBe("found");
  });

  test("K-02: a bullet anywhere else isn't skipped, so separate items are never joined into one sentence", () => {
    expect(checkQuote("Swimming skill, confidence and safety Attendance and punctuality", LIST)).toBe("quote_not_found");
    expect(checkQuote("The invented trial found that longer lessons helped every group", "The invented trial found that • longer lessons helped every group.")).toBe("quote_not_found");
    expect(checkQuote("The pool opened for 25 percent more hours than it did", "The pool opened for 2 • 5 percent more hours than it did.")).toBe("quote_not_found");
  });

  test("K-02: after a colon, an item can't be passed over, and a hyphen there isn't a bullet", () => {
    expect(checkQuote("it has found no difference in outcomes for: Attendance and punctuality", LIST)).toBe("quote_not_found");
    expect(checkQuote("The yearly change in visits to the pool was: 5 percent", "The yearly change in visits to the pool was: - 5 percent.")).toBe("quote_not_found");
  });

  test("K-02: a quote still starts and ends on whole words, with any kind of mark beside them", () => {
    expect(quoteSpans("weren't so su", SPOKEN)).toEqual([]);
    expect(quoteSpans("weren't so sure", SPOKEN)).toHaveLength(1);
  });
});
