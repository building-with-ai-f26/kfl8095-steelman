// The first page's small pictures (M6-3, L-10): its hexagons, its icons, and the evidence meter. Each is drawn as
// markup, because the story's stage is built once and then only moved (scene.ts).

/** A pointed hexagon's corners, at radius 1. */
export const CORNERS: readonly (readonly [number, number])[] = Array.from({ length: 6 }, (_, k) => [Math.cos(Math.PI / 6 + (k * Math.PI) / 3), Math.sin(Math.PI / 6 + (k * Math.PI) / 3)] as const);

/** The corners of a hexagon at a point, as an SVG polygon lists them. */
export const hexagonAt = (x: number, y: number, r: number) => CORNERS.map((corner) => `${(x + corner[0] * r).toFixed(2)},${(y + corner[1] * r).toFixed(2)}`).join(" ");

/** The solid hexagon behind the story's arrow. */
export const badge = `<svg class="hexagon" viewBox="-1 -1.12 2 2.24" aria-hidden="true"><polygon points="${hexagonAt(0, 0, 1.1)}" fill="#242424"/></svg>`;

// Lucide's shapes, as the app's own icons (icons.tsx) draw them.
const PATHS = {
  up: ["m18 15-6-6-6 6"],
  down: ["m6 9 6 6 6-6"],
  "arrow-up": ["m5 12 7-7 7 7", "M12 19V5"],
  "arrow-left": ["m12 19-7-7 7-7", "M19 12H5"],
  "arrow-down-left": ["M17 7 7 17", "M17 17H7V7"],
  file: ["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z", "M14 2v4a2 2 0 0 0 2 2h4", "M10 9H8", "M16 13H8", "M16 17H8"],
  check: ["M20 6 9 17l-5-5"],
  cross: ["M18 6 6 18", "m6 6 12 12"],
} as const;
export const icon = (name: keyof typeof PATHS) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${PATHS[name].map((d) => `<path d="${d}"/>`).join("")}</svg>`;

/** The evidence meter, as a card's Meter draws it (board/Card.tsx): four segments, here at any size. */
export function meter({ width, height, gap, radius, stroke }: { width: number; height: number; gap: number; radius: number; stroke: number }): string {
  const segments = [0, 1, 2, 3].map((i) => `<rect x="${stroke / 2 + i * (width + gap)}" y="${stroke / 2}" width="${width}" height="${height}" rx="${radius}" fill="none" vector-effect="non-scaling-stroke"/>`);
  return `<svg class="meter" viewBox="0 0 ${4 * width + 3 * gap + stroke} ${height + stroke}" aria-hidden="true">${segments.join("")}</svg>`;
}

/** Fills a meter for some votes, from red through gray to green, dashed under five votes. Answers the share of Yes, or null before any vote. */
export function fillMeter(svg: SVGSVGElement, yes: number, no: number): number | null {
  const votes = yes + no;
  const share = votes ? Math.round((100 * yes) / votes) : null;
  const key = `${share}/${votes < 5}`;
  if (svg.dataset.drawn === key) return share;
  svg.dataset.drawn = key;
  const lit = share === null ? 0 : Math.round(share / 25);
  const color =
    share === null ? "#8a8a8a" : share <= 50 ? `color-mix(in srgb, var(--sm-cred-weak), var(--sm-cred-mid) ${share * 2}%)` : `color-mix(in srgb, var(--sm-cred-mid), var(--sm-cred-strong) ${(share - 50) * 2}%)`;
  [...svg.querySelectorAll("rect")].forEach((segment, i) => {
    segment.style.stroke = color;
    segment.style.fill = i < lit ? color : "none";
    segment.style.strokeDasharray = votes < 5 && i >= lit ? "2.5 2.5" : "none";
  });
  return share;
}

/** The column's honeycomb, as a repeating background. */
export function honeycomb(): { image: string; size: string } {
  const r = 18;
  const w = Math.sqrt(3) * r;
  const h = 3 * r;
  const cells = [[0, 0], [w, 0], [w / 2, h / 2], [0, h], [w, h]].map(([x, y]) => `<polygon points="${hexagonAt(x!, y!, r * 0.92)}"/>`).join("");
  const tile = `<svg xmlns="http://www.w3.org/2000/svg" width="${w.toFixed(3)}" height="${h}"><g fill="#242424" fill-opacity=".04">${cells}</g></svg>`;
  return { image: `url("data:image/svg+xml,${encodeURIComponent(tile)}")`, size: `${w.toFixed(3)}px ${h}px` };
}

/**
 * The ending's drawing: the logo, large, inside the three axes. They start beside its dashed cell, the weakest, and
 * lead to its solid one, the strongest.
 */
export function ending(): string {
  const tip = (x: number, y: number, turn: number, scale = 1) => `<path d="M0 0 7 12 0 9.6 -7 12Z" fill="#242424" transform="translate(${x} ${y}) rotate(${turn}) scale(${scale})"/>`;
  return `<svg width="300" height="340" viewBox="0 0 300 340" style="left:-164.5px;top:0">
    <g fill="none" stroke="#242424" stroke-width="8.5">
      <polygon class="cell" points="${hexagonAt(54.8, 62.5, 57.5)}" fill="#242424" stroke="none"/>
      <polygon class="cell" points="${hexagonAt(168.2, 62.5, 53.2)}"/><polygon class="cell" points="${hexagonAt(111.5, 160.8, 53.2)}"/>
      <polygon class="cell" points="${hexagonAt(225, 160.8, 53.2)}" pathLength="18" stroke-dasharray=".5 .5" stroke-dashoffset=".25"/></g>
    <g class="leads">${tip(300, 2, 0)}<path d="M300 244V10" stroke="#242424" stroke-width="2"/><text transform="translate(322 120) rotate(-90)" text-anchor="middle">Most important</text></g>
    <g class="leads">${tip(2, 244, -90)}<path d="M300 244H10" stroke="#242424" stroke-width="2"/><text x="5" y="268">Best articulated</text></g>
    <g class="leads">${tip(208, 336, -135, 1.7)}<path d="M300.7 244.7l-82 80.6 -2.8 -2.8 83.4 -79.2z" fill="#242424"/><text x="190" y="336" text-anchor="end">Best supported</text></g></svg>`;
}
