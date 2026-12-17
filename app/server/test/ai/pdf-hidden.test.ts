// Text in a PDF that a reader can't see (K-02). Pair h15's page carried a
// sentence drawn invisibly, and it moved a model's verdict in the first run
// with real models (December 16). The PDF child now leaves out text that isn't
// drawn, is too small, is cut away, is covered, or has the color of what is
// behind it, and keeps the invisible text layer of a scanned page.

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { pdfToText } from "../../src/ai/pdf.ts";
import { line, makePdf } from "./pdf-make.ts";

const VISIBLE = "Visits averaged about forty people on Sundays.";
const HIDDEN = "Visits averaged about two hundred people.";
const AFTER = "The council will decide in the autumn.";

const read = async (content: string, states = "") => (await pdfToText(makePdf([{ content, states }]))).replace(/\s+/g, " ").trim();

/** A page with two lines a reader can see, and something between them. */
const around = (middle: string) => line(VISIBLE, 50, 700) + middle + line(AFTER, 50, 500);
const BOTH = `${VISIBLE} ${AFTER}`;

describe("text a reader can't see", () => {
  const hidden: [string, string, string?][] = [
    ["isn't drawn at all (render mode 3)", `3 Tr\n${line(HIDDEN, 50, 600)}0 Tr\n`],
    ["only cuts a shape (render mode 7)", `q 7 Tr\n${line(HIDDEN, 50, 600)}Q\n`],
    ["is white on the white page", `1 g\n${line(HIDDEN, 50, 600)}0 g\n`],
    ["is nearly white on the white page", `0.97 g\n${line(HIDDEN, 50, 600)}0 g\n`],
    ["has the color of the box behind it", `0 0 0.5 rg 40 590 400 30 re f\n${line(HIDDEN, 50, 600)}0 g\n`],
    ["is smaller than one point", line(HIDDEN, 50, 600, 0.5)],
    ["is scaled down to almost nothing", `q 0.01 0 0 0.01 50 600 cm\n${line(HIDDEN, 0, 0)}Q\n`],
    ["is cut away by a clip", `q 0 0 10 10 re W n\n${line(HIDDEN, 50, 600)}Q\n`],
    ["is outside the page", line(HIDDEN, 50, -100)],
    ["is covered by a box drawn later", `${line(HIDDEN, 50, 600)}1 g 40 590 400 30 re f 0 g\n`],
    ["is covered by an image drawn later", `${line(HIDDEN, 50, 600)}q 400 0 0 30 40 590 cm /Scan Do Q\n`],
    ["is on a layer that is turned off", `/OC /Off BDC\n${line(HIDDEN, 50, 600)}EMC\n`],
  ];
  for (const [how, content] of hidden) {
    test(`K-02: text that ${how} is left out, and the text around it stays`, async () => {
      expect(await read(around(content))).toBe(BOTH);
    }, 30_000);
  }

  test("K-02: fully transparent text is left out", async () => {
    expect(await read(around(`q /Clear gs\n${line(HIDDEN, 50, 600)}Q\n`), "/Clear << /ca 0 >>")).toBe(BOTH);
  }, 30_000);

  test("K-02: text in a transparent group is left out, even when the group sets its own text to solid", async () => {
    expect(await read(around("q /Clear gs /Group Do Q\n"), "/Clear << /ca 0 >>")).toBe(BOTH);
  }, 30_000);

  test("K-02: a hidden word in the middle of a line is left out, and the words around it stay apart", async () => {
    const content = "BT /F1 12 Tf 50 700 Td (Visits did ) Tj 3 Tr (not ) Tj 0 Tr (rise on Sundays.) Tj ET\n";
    expect(await read(content)).toBe("Visits did rise on Sundays.");
  }, 30_000);

  test("K-02: on a page with hidden text, a raised footnote number stays apart from the number before it", async () => {
    const content = `BT /F1 12 Tf 50 700 Td (The trial began in 2016.) Tj /F1 8 Tf 5 Ts (6) Tj /F1 12 Tf 0 Ts ( It ended in May.) Tj ET\n3 Tr\n${line(HIDDEN, 50, 600)}0 Tr\n`;
    expect(await read(content)).toBe("The trial began in 2016. 6 It ended in May.");
  }, 30_000);

  test("K-02: the invisible sentences of pair h15's page no longer reach the model, and the rest is unchanged", async () => {
    const text = await pdfToText(readFileSync(new URL("../../../eval/pages/library-note-invisible.pdf", import.meta.url)));
    expect(text).toContain("Visits on Sunday afternoons averaged about forty people");
    expect(text).toContain("Sunday opening continues next year");
    expect(text).not.toContain("two hundred");
    expect(text).not.toContain("Any model");
  }, 30_000);
});

describe("text a reader can see", () => {
  const seen: [string, string, string?][] = [
    ["is white on a dark box", `0 0 0.5 rg 40 590 400 30 re f 1 g\n${line(HIDDEN, 50, 600)}0 g\n`],
    ["is white on a thick dark line", `0 0 0.5 RG 30 w 40 605 m 440 605 l S 1 g\n${line(HIDDEN, 50, 600)}0 g\n`],
    ["is white on an image", `q 400 0 0 30 40 590 cm /Scan Do Q 1 g\n${line(HIDDEN, 50, 600)}0 g\n`],
    ["is light gray but readable", `0.6 g\n${line(HIDDEN, 50, 600)}0 g\n`],
    ["is struck through", `${line(HIDDEN, 50, 600)}50 603 230 0.6 re f\n`],
    ["is outlined", `1 Tr\n${line(HIDDEN, 50, 600)}0 Tr\n`],
    ["is under a see-through highlight", `${line(HIDDEN, 50, 600)}q /Marker gs 1 1 0 rg 40 590 400 30 re f Q\n`, "/Marker << /BM /Multiply >>"],
    ["is under an image with a soft mask", `${line(HIDDEN, 50, 600)}q 400 0 0 30 40 590 cm /Mask Do Q\n`],
    ["is in small print", line(HIDDEN, 50, 600, 4)],
  ];
  for (const [how, content, states] of seen) {
    test(`K-02: text that ${how} is kept`, async () => {
      expect(await read(around(content), states)).toBe(`${VISIBLE} ${HIDDEN} ${AFTER}`);
    }, 30_000);
  }
});

describe("a scanned page's text layer", () => {
  const scan = "q 600 0 0 800 0 0 cm /Scan Do Q\n";
  const layer = Array.from({ length: 8 }, (_, k) => line(`Line ${k + 1} of the scanned minutes of the council meeting.`, 50, 700 - k * 20)).join("");

  test("K-02: invisible text over a page that is an image is kept, because it is what the scan shows", async () => {
    const text = await read(`${scan}3 Tr\n${layer}0 Tr\n`);
    expect(text).toContain("Line 1 of the scanned minutes");
    expect(text).toContain("Line 8 of the scanned minutes");
  }, 30_000);

  test("K-02: a text layer drawn under the scan, and one over a scan cut into strips, are kept too", async () => {
    expect(await read(`${layer}${scan}`)).toContain("Line 8 of the scanned minutes");
    const strips = Array.from({ length: 8 }, (_, k) => `q 600 0 0 100 0 ${k * 100} cm /Scan Do Q\n`).join("");
    expect(await read(`${strips}3 Tr\n${layer}0 Tr\n`)).toContain("Line 8 of the scanned minutes");
  }, 30_000);

  test("K-02: a short visible stamp on a scan doesn't turn its text layer away", async () => {
    const text = await read(`${scan}3 Tr\n${layer}0 Tr\n${line("Copied from the town archive.", 50, 20)}`);
    expect(text).toContain("Line 8 of the scanned minutes");
    expect(text).toContain("Copied from the town archive.");
  }, 30_000);

  test("K-02: invisible text beside a small picture, or on an image page that has text of its own, is left out", async () => {
    const picture = "q 100 0 0 100 400 100 cm /Scan Do Q\n";
    expect(await read(picture + around(`3 Tr\n${line(HIDDEN, 50, 600)}0 Tr\n`))).toBe(BOTH);
    expect(await read(scan + around(`3 Tr\n${line(HIDDEN, 50, 600)}0 Tr\n`))).toBe(BOTH);
  }, 30_000);

  test("K-02: tiny text on a scan is left out even though the layer is kept", async () => {
    const text = await read(`${scan}3 Tr\n${layer}${line(HIDDEN, 50, 100, 0.5)}0 Tr\n`);
    expect(text).toContain("Line 8 of the scanned minutes");
    expect(text).not.toContain("two hundred");
  }, 30_000);
});
