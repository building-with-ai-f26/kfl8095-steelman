// Small PDFs for the reader's tests (K-02), written as bytes by hand so that
// every way of hiding text, every scan, and every bitmap font in a test is
// visible in the test itself. All the text in them is invented.

type Page = {
  /** The page's content stream. /F1 is Helvetica, /T1 and /O1 are bitmap fonts, /Scan is an image, /Mask is an image with a soft mask, and /Group is a group that says two hundred people in solid black. */
  content: string;
  /** Extra graphics states, such as `/Clear << /ca 0 >>`. */
  states?: string;
};

/** Writes text in Helvetica at a place on the page, in points from the bottom left. */
export function line(text: string, x: number, y: number, size = 12, font = "F1"): string {
  return `BT /${font} ${size} Tf ${x} ${y} Td (${text}) Tj ET\n`;
}

/**
 * A bitmap font as pdfTeX writes one: no map to Unicode, and glyphs named only by their number ("a28"), so nothing in
 * the file says that code 28 is "fi". Each glyph is a solid box half an em wide.
 */
function bitmapFont(codes: number[]): { font: string; glyph: string } {
  const first = Math.min(...codes);
  const last = Math.max(...codes);
  const widths = Array.from({ length: last - first + 1 }, () => 50).join(" ");
  const names = codes.map((code) => `${code} /a${code}`).join(" ");
  const font = (glyph: number) =>
    `<< /Type /Font /Subtype /Type3 /FontMatrix [0.01 0 0 0.01 0 0] /FontBBox [0 -20 50 80] /Resources << >> /FirstChar ${first} /LastChar ${last} ` +
    `/Widths [${widths}] /Encoding << /Type /Encoding /Differences [${names}] >> /CharProcs << ${codes.map((code) => `/a${code} ${glyph} 0 R`).join(" ")} >> >>`;
  return { font: font(8), glyph: "50 0 0 0 50 70 d1 0 0 45 65 re f" };
}

const stream = (dictionary: string, data: string) => `<< ${dictionary} /Length ${data.length} >>\nstream\n${data}\nendstream`;
const LETTERS = Array.from({ length: 95 }, (_, k) => k + 32);

/** The codes of TeX's newer text encoding (T1): quotes at 16 and 17, a dash at 21, and the ligatures ff fi fl ffi ffl at 27 to 31. */
const T1_CODES = [16, 17, 21, 27, 28, 29, 30, 31, ...LETTERS];
/** The codes of TeX's older text encoding (OT1): the same ligatures at 11 to 15. */
const OT1_CODES = [11, 12, 13, 14, 15, ...LETTERS];

export function makePdf(pages: Page[]): Uint8Array {
  const t1 = bitmapFont(T1_CODES);
  const ot1 = bitmapFont(OT1_CODES);
  const pageAt = (index: number) => 11 + index * 2;
  const objects: string[] = [
    "<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [9 0 R] /D << /OFF [9 0 R] >> >> >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, index) => `${pageAt(index)} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    stream("/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8", "\xc8"),
    stream("/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /SMask 4 0 R", "\xc8"),
    t1.font,
    ot1.font,
    stream("", t1.glyph),
    "<< /Type /OCG /Name (Off) >>",
    stream(
      "/Type /XObject /Subtype /Form /BBox [0 0 600 800] /Group << /S /Transparency >> /Resources << /Font << /F1 3 0 R >> /ExtGState << /Solid << /ca 1 >> >> >>",
      "/Solid gs BT /F1 12 Tf 50 600 Td (Visits averaged about two hundred people.) Tj ET",
    ),
  ];
  for (const [index, page] of pages.entries()) {
    const at = pageAt(index);
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents ${at + 1} 0 R /Resources << /Font << /F1 3 0 R /T1 6 0 R /O1 7 0 R >> ` +
        `/XObject << /Scan 4 0 R /Mask 5 0 R /Group 10 0 R >> /Properties << /Off 9 0 R >> /ExtGState << ${page.states ?? ""} >> >> >>`,
      stream("", page.content),
    );
  }
  let file = "%PDF-1.5\n";
  const offsets: number[] = [];
  for (const [index, body] of objects.entries()) {
    offsets.push(file.length);
    file += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const xref = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
  file += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(file, "latin1"));
}
