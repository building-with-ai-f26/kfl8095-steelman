import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { QR_QUIET, qrModules, shareLink } from "../src/board/qr.ts";
import { ShareQr } from "../src/board/ShareQr.tsx";
import { ShareLink } from "../src/board/Sharing.tsx";
import { modulesFromPath, readQr, reedSolomon } from "./support/qr-decode.ts";

// The Share dialog's QR code (M3d-47, H-02): the same link Copy link copies, drawn as an SVG that a phone can read
// from across a room. Each code here is read back by a reader written from the QR code standard (support/qr-decode.ts).

/** Links the app makes: the browser tests' own address, staging's and production's, and a version's deeper one. */
const LINKS = [
  { origin: "http://127.0.0.1:54321", pathname: "/b/demo-board-1" },
  { origin: "https://steelman-argument.com", pathname: "/b/Xy3_k9Qp-2Lm" },
  { origin: "https://staging.steelman-argument.com", pathname: "/b/Xy3_k9Qp-2Lm" },
  { origin: "https://staging.steelman-argument.com", pathname: "/b/Xy3_k9Qp-2Lm/v/AbC_-0123456789xyzQW" },
];

/** The QR code's SVG as the dialog draws it, and the parts of it that a phone reads. */
function drawn(link: string) {
  const html = renderToString(<ShareQr link={link} announce={() => {}} />);
  const svg = html.match(/<svg[^>]*>/)?.[0] ?? "";
  const attribute = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1] ?? null;
  const path = html.match(/<path[^>]*>/)?.[0] ?? "";
  const rect = html.match(/<rect[^>]*>/)?.[0] ?? "";
  return { html, svg, path, rect, attribute };
}

test("H-02: the shared link is the page's address without its query or fragment", () => {
  for (const { origin, pathname } of LINKS) expect(shareLink(origin, pathname)).toBe(`${origin}${pathname}`);
});

test("H-02: the Share panel's QR code reads back as the value in the link box that Copy link copies", () => {
  for (const { origin, pathname } of LINKS) {
    const html = renderToString(
      <ShareLink link={shareLink(origin, pathname)} copied={false} onCopy={() => {}} qr announce={() => {}} />,
    );
    const input = html.match(/<input[^>]*aria-label="Link to this steelman"[^>]*>/)?.[0] ?? "";
    const value = input.match(/\svalue="([^"]*)"/)?.[1];
    expect(value).toBe(`${origin}${pathname}`);
    // The code's own SVG, after the Copy link button's icon, which is an SVG too.
    const code = html.slice(html.indexOf('<div class="sm-share-qr">'));
    const svg = code.match(/<svg[^>]*>/)?.[0] ?? "";
    const d = code.match(/<path[^>]*\sd="([^"]*)"/)?.[1] ?? "";
    const viewBox = svg.match(/\sviewBox="([^"]*)"/)?.[1] ?? "";
    expect(svg).toContain('role="img"');
    expect(readQr(modulesFromPath(d, viewBox, QR_QUIET)).text).toBe(value);
  }
});

test("H-02: the Share panel's foot has no QR code when the link doesn't let people in", () => {
  const html = renderToString(
    <ShareLink link={shareLink(LINKS[1]!.origin, LINKS[1]!.pathname)} copied={false} onCopy={() => {}} qr={false} announce={() => {}} />,
  );
  expect(html).toContain('aria-label="Link to this steelman"');
  expect(html).not.toContain("sm-share-qr");
  expect(html).not.toContain('role="img"');
});

test("H-02: the QR code the Share dialog draws reads back as the link Copy link copies", () => {
  for (const { origin, pathname } of LINKS) {
    const link = shareLink(origin, pathname);
    const { svg, path, attribute } = drawn(link);
    const modules = modulesFromPath(attribute(path, "d")!, attribute(svg, "viewBox")!, QR_QUIET);
    expect(readQr(modules).text, link).toBe(link);
  }
});

test("H-02: the matrix itself reads back as the link, at error correction level M", () => {
  for (const { origin, pathname } of LINKS) {
    const link = shareLink(origin, pathname);
    const read = readQr(qrModules(link));
    expect(read.text).toBe(link);
    expect(read.level).toBe("M");
  }
});

test("H-02: the code is black on white, with a four-module quiet zone, about 160 px square, and named for screen readers", () => {
  for (const { origin, pathname } of LINKS) {
    const link = shareLink(origin, pathname);
    const { svg, path, rect, attribute } = drawn(link);
    const count = qrModules(link).length;
    // The viewBox counts modules: the code's own, and four light ones on every side.
    expect(attribute(svg, "viewBox")).toBe(`0 0 ${count + 2 * QR_QUIET} ${count + 2 * QR_QUIET}`);
    expect(attribute(rect, "width")).toBe(`${count + 2 * QR_QUIET}`);
    expect(attribute(rect, "height")).toBe(`${count + 2 * QR_QUIET}`);
    expect(attribute(rect, "fill")).toBe("#fff");
    expect(attribute(path, "fill")).toBe("#000");
    // Each module is a whole number of pixels, so its edges stay sharp, and the code is close to 160 px.
    const width = Number(attribute(svg, "width"));
    expect(attribute(svg, "height")).toBe(`${width}`);
    expect(width % (count + 2 * QR_QUIET)).toBe(0);
    expect(width).toBeGreaterThanOrEqual(140);
    expect(width).toBeLessThanOrEqual(180);
    expect(attribute(svg, "role")).toBe("img");
    expect(attribute(svg, "aria-label")).toBe("QR code for this steelman’s link");
  }
});

test("H-02: a Download button comes after the code", () => {
  const { html } = drawn(shareLink(LINKS[0]!.origin, LINKS[0]!.pathname));
  expect(html.indexOf("<svg")).toBeLessThan(html.indexOf("<button"));
  expect(html).toMatch(/<button[^>]*type="button"[^>]*>.*Download<\/button>/);
});

test("H-02: the reader refuses a code with a damaged module, so a code it reads is one a phone can read", () => {
  const modules = qrModules(shareLink(LINKS[1]!.origin, LINKS[1]!.pathname)).map((row) => [...row]);
  // A data module near the bottom-right corner, where the zigzag starts.
  modules[modules.length - 1]![modules.length - 1] = !modules[modules.length - 1]![modules.length - 1];
  expect(() => readQr(modules)).toThrow();
  // And its Reed-Solomon code matches the standard's worked example (ISO/IEC 18004 annex I: "01234567", version 1-M).
  expect(reedSolomon([16, 32, 12, 86, 97, 128, 236, 17, 236, 17, 236, 17, 236, 17, 236, 17], 10)).toEqual([165, 36, 212, 193, 237, 54, 199, 135, 44, 85]);
});
