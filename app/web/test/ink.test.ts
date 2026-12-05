import { describe, expect, test } from "vitest";
import { colourAt, inkAlong, inkBands, inkFor, parseStops } from "../src/board/ink.ts";

// Black or white ink on a gradient canvas (G-02, A-01, the builder, Dec 3). What the board draws straight on the
// canvas, the importance key's caption and the wires, turns black where the canvas is light and white where it's dark,
// whichever stands out more. Pure black or white always reaches at least 4.5:1 against an opaque colour.

const luminance = ([r, g, b]: readonly number[]) => {
  const [lr, lg, lb] = [r!, g!, b!].map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lr! + 0.7152 * lg! + 0.0722 * lb!;
};
const contrast = (a: readonly number[], b: readonly number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

const INDIGO_HOUR = "#23284F,#403D6E,#826897,#DBA29E,#F4C99E";
const MOON_HAZE = "#3A404E, #A19D98, #E2D8C7, #747883, #232836";

describe("ink on a gradient canvas", () => {
  test("G-02: a canvas's five colours are read from its --sm-canvas-stops, and a pale canvas has none", () => {
    expect(parseStops(INDIGO_HOUR)).toEqual([
      [0x23, 0x28, 0x4f],
      [0x40, 0x3d, 0x6e],
      [0x82, 0x68, 0x97],
      [0xdb, 0xa2, 0x9e],
      [0xf4, 0xc9, 0x9e],
    ]);
    expect(parseStops(MOON_HAZE)).toHaveLength(5);
    expect(parseStops("")).toBeNull();
    expect(parseStops("  ")).toBeNull();
  });

  test("G-02: the colour at a point runs evenly between the stops, as CSS draws a linear gradient", () => {
    const stops = parseStops("#000000,#ffffff")!;
    expect(colourAt(stops, 0)).toEqual([0, 0, 0]);
    expect(colourAt(stops, 1)).toEqual([255, 255, 255]);
    expect(colourAt(stops, 0.5)).toEqual([127.5, 127.5, 127.5]);
    // Beyond the canvas's ends, the end colours hold.
    expect(colourAt(stops, -0.2)).toEqual([0, 0, 0]);
    expect(colourAt(stops, 1.4)).toEqual([255, 255, 255]);
    const five = parseStops(INDIGO_HOUR)!;
    expect(colourAt(five, 0.5)).toEqual([0x82, 0x68, 0x97]);
  });

  test("A-01: dark colours take white ink and light colours take black ink, at 4.5:1 or more everywhere", () => {
    expect(inkFor([0x23, 0x28, 0x4f])).toBe("light");
    expect(inkFor([0xf4, 0xc9, 0x9e])).toBe("dark");
    for (let v = 0; v <= 255; v += 5) {
      for (const colour of [[v, v, v], [v, 0, 0], [0, v, 0], [0, 0, v], [255, v, 0]]) {
        const ink = inkFor(colour) === "dark" ? [0, 0, 0] : [255, 255, 255];
        expect(contrast(colour, ink), `${colour}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  test("A-01: the bands cover the canvas from top to bottom, and change ink where the canvas does", () => {
    const indigo = inkBands(parseStops(INDIGO_HOUR)!);
    expect(indigo[0]!.from).toBe(0);
    expect(indigo.at(-1)!.to).toBe(1);
    expect(indigo.map((band) => band.ink)).toEqual(["light", "dark"]);
    for (let k = 1; k < indigo.length; k++) expect(indigo[k]!.from).toBe(indigo[k - 1]!.to);
    // Moon haze is dark, then light in the middle, then dark again.
    expect(inkBands(parseStops(MOON_HAZE)!).map((band) => band.ink)).toEqual(["light", "dark", "light"]);
  });

  test("A-01: a caption that crosses a band edge changes ink partway along it, and one inside a band keeps one ink", () => {
    const bands = [
      { from: 0, to: 0.4, ink: "light" as const },
      { from: 0.4, to: 1, ink: "dark" as const },
    ];
    // From 0.3 to 0.5 of the canvas, the edge at 0.4 is halfway along the caption.
    const crossing = inkAlong(bands, 0.3, 0.5);
    expect(crossing.map((part) => part.ink)).toEqual(["light", "dark"]);
    expect(crossing.map((part) => [part.from, part.to].map((x) => Number(x.toFixed(9))))).toEqual([[0, 0.5], [0.5, 1]]);
    expect(inkAlong(bands, 0.1, 0.2)).toEqual([{ from: 0, to: 1, ink: "light" }]);
    // Beyond the canvas's ends, the end bands hold.
    expect(inkAlong(bands, -0.3, -0.1)).toEqual([{ from: 0, to: 1, ink: "light" }]);
    expect(inkAlong(bands, 1.1, 1.2)).toEqual([{ from: 0, to: 1, ink: "dark" }]);
  });
});
