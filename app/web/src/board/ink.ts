// Black or white ink on a gradient canvas (G-02, A-01; the builder, Dec 3). A gradient canvas runs from dark to light
// (or back) down the board, so what the board draws straight on it, the importance key and its caption and the wires,
// would disappear into it somewhere. paintInk() chooses black or white for each part by the canvas's colour behind it,
// whichever stands out more, as a map marks its labels in black over land and in white over deep water. Pure black or
// white always reaches at least 4.5:1 against an opaque colour.
//
// The canvas's colours are its --sm-canvas-stops (scripts/make-canvas-gradients.py); a pale canvas has none, and keeps
// its usual inks. The canvas drifts as the page scrolls (startDrift in motion.ts), so paintInk() runs again each time
// it moves, and each time the wires and keys are drawn (Wires.tsx).
//
// Each part may cross from dark to light, so it changes ink partway. Each SVG (the wires and the key's hexagons) gets a
// gradient of hard bands, in its own units, from the canvas's top to its bottom, and its strokes are painted with it
// (--sm-ink-paint). The caption's letters are painted with hard bands of their own (--sm-ink-text).

export type Ink = "dark" | "light";
export type Rgb = readonly [number, number, number];
export interface Band {
  /** Where the band starts and ends, as fractions of the canvas's height from its top. */
  from: number;
  to: number;
  ink: Ink;
}

const INK_COLOURS: Record<Ink, string> = { dark: "#000000", light: "#ffffff" };
/** What the board draws on a gradient canvas. */
const CAPTIONS = ".sm-hex-vkey .sm-hex-caption";
const INKED_SVGS = ".sm-links, .sm-hex-vkey svg";

/** A canvas's colours from its --sm-canvas-stops, or null for a pale canvas, which has none. */
export function parseStops(value: string): Rgb[] | null {
  const stops = value
    .split(",")
    .map((each) => each.trim())
    .filter(Boolean);
  if (!stops.length) return null;
  return stops.map((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as unknown as Rgb);
}

/** The colour at a fraction of the way down, with the stops spread evenly, as CSS spreads a linear gradient's. */
export function colourAt(stops: readonly Rgb[], at: number): number[] {
  const t = Math.min(1, Math.max(0, at)) * (stops.length - 1);
  const k = Math.min(stops.length - 2, Math.floor(t));
  const a = stops[k]!;
  const b = stops[k + 1]!;
  const f = t - k;
  return [0, 1, 2].map((c) => a[c]! + (b[c]! - a[c]!) * f);
}

function luminance(colour: readonly number[]): number {
  const [r, g, b] = colour.map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** Black ink on a colour where black stands out more than white, and white ink elsewhere. */
export function inkFor(colour: readonly number[]): Ink {
  const l = luminance(colour);
  // Black's contrast is (l + .05) / .05, and white's is 1.05 / (l + .05).
  return (l + 0.05) / 0.05 >= 1.05 / (l + 0.05) ? "dark" : "light";
}

/** The canvas from top to bottom in bands of one ink, sampled finely enough that a band edge is within half a percent. */
export function inkBands(stops: readonly Rgb[], samples = 200): Band[] {
  const bands: Band[] = [];
  for (let k = 0; k < samples; k++) {
    const ink = inkFor(colourAt(stops, (k + 0.5) / samples));
    const last = bands.at(-1);
    if (last?.ink === ink) last.to = (k + 1) / samples;
    else bands.push({ from: k / samples, to: (k + 1) / samples, ink });
  }
  return bands;
}

/**
 * The bands that cross a span of the canvas, from `from` to `to` (fractions of the canvas's height), as fractions of
 * the span itself, so a caption can change ink partway along it, as the wires do.
 */
export function inkAlong(bands: readonly Band[], from: number, to: number): Band[] {
  const span = to - from;
  if (!(span > 0)) return [{ from: 0, to: 1, ink: bands.find((band) => from < band.to)?.ink ?? bands.at(-1)!.ink }];
  const crossing = bands.filter((band) => band.to > from && band.from < to);
  // Beyond the canvas's ends, the end bands hold.
  if (!crossing.length) crossing.push(from >= 1 ? bands.at(-1)! : bands[0]!);
  return crossing.map((band, k) => ({
    from: k === 0 ? 0 : (band.from - from) / span,
    to: k === crossing.length - 1 ? 1 : (band.to - from) / span,
    ink: band.ink,
  }));
}

const SVG = "http://www.w3.org/2000/svg";
/** Bands by the stops they came from, so a redraw doesn't work them out again. */
const banded = new Map<string, Band[]>();
/** Each inked SVG's gradient ID, unique on the page, so two boards (one leaving, one arriving) never share one. */
const ids = new WeakMap<SVGSVGElement, string>();
let made = 0;

/**
 * Inks what the board draws on its canvas, from where the canvas is now. On a pale canvas it takes away any ink a
 * gradient left, so the parts keep their usual colours.
 */
export function paintInk(surface: Element): void {
  const layer = surface.querySelector<HTMLElement>(".sm-canvas-layer");
  const value = layer ? getComputedStyle(layer).getPropertyValue("--sm-canvas-stops") : "";
  const stops = parseStops(value);
  if (!layer || !stops) {
    for (const caption of surface.querySelectorAll<HTMLElement>(`${CAPTIONS}[data-ink]`)) {
      caption.removeAttribute("data-ink");
      caption.style.removeProperty("--sm-ink-text");
    }
    for (const svg of surface.querySelectorAll<SVGSVGElement>(INKED_SVGS)) {
      svg.querySelector(":scope > defs.sm-ink")?.remove();
      svg.style.removeProperty("--sm-ink-paint");
      svg.removeAttribute("data-inked");
    }
    return;
  }
  const bands = banded.get(value) ?? inkBands(stops);
  banded.set(value, bands);
  const canvas = layer.getBoundingClientRect();
  if (!canvas.height) return;
  const at = (y: number) => (y - canvas.top) / canvas.height;

  // A caption is painted with its own hard bands through its letters (background-clip:text), from its top on screen
  // to its bottom, so a caption that crosses from dark to light changes ink partway, as the wires do. It's turned
  // half round (app.css), so "to top" in its own frame runs down the screen. data-ink is the ink at its middle.
  for (const caption of surface.querySelectorAll<HTMLElement>(CAPTIONS)) {
    const box = caption.getBoundingClientRect();
    const parts = inkAlong(bands, at(box.top), at(box.bottom));
    const middle = parts.find((part) => part.to >= 0.5)!.ink;
    if (caption.dataset.ink !== middle) caption.dataset.ink = middle;
    const stops = parts.map((part) => `${INK_COLOURS[part.ink]} ${(part.from * 100).toFixed(2)}% ${(part.to * 100).toFixed(2)}%`);
    caption.style.setProperty("--sm-ink-text", `linear-gradient(to top, ${stops.join(", ")})`);
  }

  for (const svg of surface.querySelectorAll<SVGSVGElement>(INKED_SVGS)) {
    const box = svg.getBoundingClientRect();
    if (!box.height) continue;
    // The SVG's own units per screen pixel: the wires' viewBox is the board's size, and a key has none.
    const viewBox = svg.viewBox.baseVal;
    const scale = viewBox && viewBox.height ? viewBox.height / box.height : 1;
    const id = ids.get(svg) ?? `sm-ink-${++made}`;
    ids.set(svg, id);
    let defs = svg.querySelector<SVGDefsElement>(":scope > defs.sm-ink");
    if (!defs) {
      defs = document.createElementNS(SVG, "defs");
      defs.classList.add("sm-ink");
      svg.prepend(defs);
    }
    let gradient = defs.querySelector("linearGradient");
    if (!gradient) {
      gradient = document.createElementNS(SVG, "linearGradient");
      gradient.setAttribute("gradientUnits", "userSpaceOnUse");
      gradient.setAttribute("x1", "0");
      gradient.setAttribute("x2", "0");
      defs.append(gradient);
    }
    gradient.id = id;
    gradient.setAttribute("y1", ((canvas.top - box.top) * scale).toFixed(1));
    gradient.setAttribute("y2", ((canvas.bottom - box.top) * scale).toFixed(1));
    const key = JSON.stringify(bands);
    if (gradient.dataset.bands !== key) {
      gradient.dataset.bands = key;
      gradient.replaceChildren(
        ...bands.flatMap((band) =>
          [band.from, band.to].map((offset) => {
            const stop = document.createElementNS(SVG, "stop");
            stop.setAttribute("offset", offset.toFixed(4));
            stop.setAttribute("stop-color", INK_COLOURS[band.ink]);
            return stop;
          }),
        ),
      );
    }
    svg.style.setProperty("--sm-ink-paint", `url(#${id})`);
    svg.dataset.inked = "";
  }
}
