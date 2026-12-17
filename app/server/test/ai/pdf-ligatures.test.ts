// Ligatures in PDFs with bitmap fonts (K-02). TeX's bitmap fonts name a glyph
// only by its number, so nothing in the file says that code 28 is "fi". pdf.js
// then gave the number itself, a control character, and "find" was saved as a
// control character and "nd". A correct quote could never match it.

import { describe, expect, test } from "vitest";
import { pdfToText } from "../../src/ai/pdf.ts";
import { checkQuote } from "../../src/ai/quote.ts";
import { line, makePdf } from "./pdf-make.ts";

const read = async (...contents: string[]) => (await pdfToText(makePdf(contents.map((content) => ({ content }))))).replace(/ +/g, " ").trim();

/** Enough ordinary words that the font is plainly a text font. */
const FILLER = line("The quick brown fox jumps over the lazy dog, as before.", 50, 750, 10, "T1");
const FILLER_OLD = FILLER.replace("/T1", "/O1");

describe("ligatures in TeX's bitmap fonts", () => {
  test("K-02: the newer encoding's five ligatures, quotation marks, and dash become their letters and marks", async () => {
    const text = await read(FILLER + line("We \\034nd \\020di\\033erent\\021 \\035oors, e\\036cient ba\\037es \\025 all of them.", 50, 700, 10, "T1"));
    expect(text).toContain("We find “different” floors, efficient baffles – all of them.");
  }, 30_000);

  test("K-02: the older encoding's five ligatures become their letters, though their codes are line breaks and tabs", async () => {
    const text = await read(FILLER_OLD + line("We \\014nd di\\013erent \\015oors, e\\016cient ba\\017es.", 50, 700, 10, "O1"));
    expect(text).toContain("We find different floors, efficient baffles.");
  }, 30_000);

  test("K-02: a correct quote with a ligature in it is found, and a quote with a wrong word still isn't", async () => {
    const text = await read(FILLER + line("We \\034nd that rent control cut the supply by six percent.", 50, 700, 10, "T1"));
    expect(checkQuote("We find that rent control cut the supply by six percent.", text)).toBe("found");
    expect(checkQuote("We fund that rent control cut the supply by six percent.", text)).toBe("quote_not_found");
    expect(checkQuote("We nd that rent control cut the supply by six percent.", text)).toBe("quote_not_found");
  }, 30_000);

  test("K-02: words, lines, and the text of other pages keep their spacing", async () => {
    const kerned = "BT /T1 10 Tf 50 700 Td [(Supply)-350(fell)-350(in)-350(the)-350(\\034rst)-350(y)20(ear)] TJ 0 -14 Td (and then rose.) Tj ET\n";
    expect(await read(FILLER + kerned, line("The second page.", 50, 700))).toBe(
      "The quick brown fox jumps over the lazy dog, as before.\nSupply fell in the first year\nand then rose.\n\nThe second page.",
    );
  }, 30_000);

  test("K-02: a font that shows no sign of being a text font keeps its codes, so a symbol is never read as letters", async () => {
    const text = await read(line("x\\034y", 50, 700, 10, "T1"));
    expect(text).not.toContain("fi");
  }, 30_000);
});
