// The Share dialog's QR code (M3d-47, H-02): the link Copy link copies, as a QR code a room can scan from their
// phones. qrcode-generator (2.0.4, approved by the builder on Nov 29) makes the matrix in the browser, so the link
// goes to no other service. Error correction level M lets a phone read the code with about 15% of it lost, and the
// four light modules around it are the quiet zone the QR code standard asks for, so a phone finds its edges.

import qrcode from "qrcode-generator";

/** The light modules on every side of the code: the standard's quiet zone. */
export const QR_QUIET = 4;
/** How wide the code is drawn on screen, about: each module gets a whole number of pixels near this. */
const SCREEN_PX = 160;
/** How many pixels each module gets in the PNG that Download saves, so it stays sharp on a projected slide. */
export const PNG_MODULE_PX = 10;

/** The link Copy link copies, and the QR code says: the page's address, without its query or fragment. */
export function shareLink(origin: string, pathname: string): string {
  return `${origin}${pathname}`;
}

/** The code's modules, row by row, true where a module is dark, without the quiet zone. */
export function qrModules(text: string): boolean[][] {
  // Version 0 lets the encoder pick the smallest version that holds the text at level M.
  const code = qrcode(0, "M");
  code.addData(text, "Byte");
  code.make();
  const count = code.getModuleCount();
  return Array.from({ length: count }, (_, row) => Array.from({ length: count }, (_, col) => code.isDark(row, col)));
}

/** The modules across, quiet zone included. */
export const qrSpan = (modules: boolean[][]) => modules.length + 2 * QR_QUIET;

/** The pixels a module gets on screen: a whole number, so the edges stay sharp, near 160 px for the whole code. */
export const qrModulePx = (modules: boolean[][]) => Math.max(1, Math.round(SCREEN_PX / qrSpan(modules)));

/**
 * The dark modules as one SVG path, one unit a module, placed inside the quiet zone. Each run of dark modules along a
 * row is one rectangle, "M x y h n v1 h -n z", which keeps the path short. It has no ids, so the copy of the panel
 * that fades out as it closes (drawer.ts) draws the same.
 */
export function qrPath(modules: boolean[][]): string {
  let path = "";
  for (const [row, cells] of modules.entries()) {
    for (let col = 0; col < cells.length; col++) {
      if (!cells[col]) continue;
      let run = 1;
      while (cells[col + run]) run++;
      path += `M${col + QR_QUIET} ${row + QR_QUIET}h${run}v1h-${run}z`;
      col += run - 1;
    }
  }
  return path;
}
