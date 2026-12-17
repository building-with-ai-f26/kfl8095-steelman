// The opening's land (M6-2, L-10): a honeycomb of columns whose two hills are the two sides, on a flat ground of dots.
// The hills' summits are solid ink, as the logo's strongest cell is. The camera looks across the land at first, and
// tips up until it looks straight down, while the land thins out cell by cell and leaves the board's canvas.

import { CORNERS } from "./drawing.ts";
import type { Span } from "./story.ts";
import { clamp, mix, scatter, smooth, span } from "./story.ts";

/** A camera that stands back by `distance`, tipped by `pitch`, with the horizon's place at `middle`. */
export interface Camera {
  pitch: number;
  middle: number;
  distance: number;
}
/** A box of words the dots quiet down behind, so the words stay easy to read. `on` is how much, from 0 to 1. */
export interface Words {
  y: number;
  halfWidth: number;
  halfHeight: number;
  on: number;
}
export interface Land {
  width: number;
  height: number;
  phone: boolean;
  /** A short screen sees the same land, smaller. */
  scale: number;
  camera: Camera;
  words: readonly Words[];
  /** How far the reader has scrolled, in screens, and how long the page has been open, in seconds. */
  p: number;
  t: number;
  /** From 0 to 1 as the land first rises. */
  grow: number;
  /** When the land flattens. */
  flat: Span;
}

type Colour = readonly [number, number, number];
const STONE: Colour = [222, 218, 209];
const CREST: Colour = [250, 249, 246];
const INK: Colour = [38, 38, 38];

/** Perlin noise, seeded as the app's contour map is (docs/design/explorations/color-and-axes.html). */
const noise = (() => {
  let seed = 11;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const order = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  const P = new Uint8Array(512).map((_, i) => order[i & 255]!);
  const GX = [1, -1, 1, -1, 1, -1, 0, 0];
  const GY = [1, 1, -1, -1, 0, 0, 1, -1];
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  return (x: number, y: number) => {
    const [X, Y] = [Math.floor(x), Math.floor(y)];
    const [a, b] = [x - X, y - Y];
    const corner = (m: number, n: number) => {
      const k = P[P[(X & 255) + m]! + (Y & 255) + n]! & 7;
      return GX[k]! * (a - m) + GY[k]! * (b - n);
    };
    const [u, v] = [fade(a), fade(b)];
    return mix(mix(corner(0, 0), corner(1, 0), u), mix(corner(0, 1), corner(1, 1), u), v);
  };
})();

/** How much of the opening's own ground is left. */
export const groundLeft = (p: number, flat: Span) => 1 - smooth(span(p, [flat[0] + 0.05, flat[0] + 0.45]));
/** How far the land has thinned out: at 1, none is left. */
export const landGone = (p: number, flat: Span) => span(p, [flat[0] + 0.15, flat[1] - 0.1]);

interface Hill {
  x: number;
  z: number;
  width: number;
  depth: number;
  height: number;
}

/** The two hills. They start side by side, and part to make room for the sentence. */
function hillsAt(split: number, unit: number, phone: boolean): [Hill, Hill] {
  const hill = (x: number, z: number, width: number, depth: number, height: number): Hill => ({ x: x * unit, z: z * unit, width: width * unit, depth: depth * unit, height });
  return phone
    ? [hill(mix(-0.5, -1.06, split), 1.5, 0.95, 1.35, mix(0.68, 0.96, split)), hill(mix(0.42, 1.1, split), 1.7, 0.9, 1.4, mix(0.86, 1, split))]
    : [hill(mix(-1.05, -2.15, split), 1.75, 1.15, 1.2, mix(0.82, 0.98, split)), hill(mix(0.75, 2.15, split), 1.9, 1.1, 1.25, 1)];
}

export function drawLand(ctx: CanvasRenderingContext2D, land: Land): void {
  const { width, height, phone, scale, camera, p, t, grow, flat } = land;
  ctx.clearRect(0, 0, width, height);
  const radius = (phone ? 25 : 40) * scale;
  const [dx, dz] = [radius * Math.sqrt(3), radius * 1.5];
  const unit = (phone ? 150 : 250) * scale;
  const sunk = smooth(span(p, [flat[0], flat[1] - 0.2]));
  const tall = (phone ? 215 : 300) * scale * grow * (1 - sunk);
  // Heights move in steps, and no summit reaches the words.
  const STEPS = 9;
  const most = phone ? 10.4 : 9;
  const hills = hillsAt(smooth(span(p, [0.15, 1.05])), unit, phone);
  const thin = landGone(p, flat);

  const [sin, cos] = [Math.sin(camera.pitch), Math.cos(camera.pitch)];
  const F = camera.distance;
  const screenX = (x: number, z: number, h: number) => (F * x) / (F - h * sin + z * cos) + width / 2;
  const screenY = (z: number, h: number) => camera.middle - (F * (h * cos + z * sin)) / (F - h * sin + z * cos);

  drawDots(
    ctx,
    land,
    hills.map((hill) => [screenX(hill.x, hill.z, hill.height * tall * 0.5), screenY(hill.z, hill.height * tall * 0.5)] as const),
  );

  // Each of a column's six sides, and the way it faces.
  const sides = CORNERS.map((_, k) => ({ a: k, b: (k + 1) % 6, x: Math.cos(Math.PI / 3 + (k * Math.PI) / 3), z: -Math.sin(Math.PI / 3 + (k * Math.PI) / 3) }));
  const topX = new Float64Array(6);
  const topY = new Float64Array(6);
  const footX = new Float64Array(6);
  const footY = new Float64Array(6);
  ctx.lineJoin = "round";

  const column = (i: number, j: number) => {
    const x = i * dx + (j & 1 ? dx / 2 : 0);
    const z = j * dz;
    let hill = 0;
    let near = 0;
    for (const each of hills) {
      const a = (x - each.x) / each.width;
      const b = (z - each.z) / each.depth;
      hill += Math.exp(-(a * a + b * b)) * each.height;
      near = Math.max(near, Math.exp(-(a * a + b * b * (b < 0 ? 0.25 : 1)) / 2.6));
    }
    // The honeycomb thins out around the hills, cell by cell, until only the canvas is left.
    const there = smooth(clamp((near - 0.2 + (scatter(i, j) - 0.5) * 0.16 - thin * 1.15) / 0.2));
    if (there <= 0.02) return;
    const rough = noise(x / 190 + 3 + t * 0.035, z / 190 + t * 0.025) * 0.34 + (scatter(j, i) - 0.5) * 0.13;
    const raw = Math.max(0, hill * (1 + rough) - 0.13) * STEPS;
    const level = Math.min(most, raw > 7.6 && !phone ? 7.6 + (raw - 7.6) * 0.6 : raw);
    const step = Math.floor(level);
    const share = (step + smooth(clamp((level - step - 0.5) / 0.3 + 0.5))) / STEPS;
    const h = Math.max(0, share * tall * there);
    const summit = smooth(clamp((share - 0.83) / 0.005)) * clamp(grow * 1.5 - 0.5);
    const tone = clamp(share * 1.15);
    const r = radius * (0.05 + 0.95 * there); // a column starts as a dot
    CORNERS.forEach((corner, k) => {
      const [cx, cz] = [x + corner[0] * r, z - corner[1] * r];
      topX[k] = screenX(cx, cz, h);
      topY[k] = screenY(cz, h);
      footX[k] = screenX(cx, cz, 0);
      footY[k] = screenY(cz, 0);
    });
    if (Math.max(...topX) < -40 || Math.min(...topX) > width + 40 || Math.min(...topY) > height + 10) return;
    const base = STONE.map((stone, k) => mix(mix(stone, CREST[k]!, tone), INK[k]!, summit));
    const shade = (light: number) => `rgb(${base.map((each) => Math.min(255, each * light) | 0).join(",")})`;
    ctx.globalAlpha = clamp(there * 3);
    // A side shows when it faces the camera, which stands in the middle. So a column off to one side also shows the
    // side turned toward the middle.
    if (h > 1)
      for (const side of sides) {
        const [ex, ez] = [x + side.x * r * 0.87, z + side.z * r * 0.87];
        if (side.x * -ex + side.z * (-F * cos - ez) <= 0) continue;
        const lit = 0.5 - 0.5 * (side.x * 0.78 + side.z * 0.3);
        ctx.fillStyle = ctx.strokeStyle = shade(summit > 0.5 ? mix(0.55, 1.75, lit) : mix(0.71, 0.965, lit));
        ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.moveTo(topX[side.a]!, topY[side.a]!);
        ctx.lineTo(topX[side.b]!, topY[side.b]!);
        ctx.lineTo(footX[side.b]!, footY[side.b]!);
        ctx.lineTo(footX[side.a]!, footY[side.a]!);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    ctx.fillStyle = shade(1);
    ctx.strokeStyle = summit > 0.5 ? "rgba(255,255,255,.34)" : "#fff";
    ctx.lineWidth = Math.max(0.7, (1.25 * F) / (F + z * cos));
    ctx.beginPath();
    for (let k = 0; k < 6; k++) ctx[k ? "lineTo" : "moveTo"](topX[k]!, topY[k]!);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  };

  // Far rows first, and in each row from the outside in, so whatever is nearer the camera is drawn over what's behind it.
  const widest = Math.ceil(((phone ? 3.4 : 5.2) * unit) / dx);
  for (let j = Math.ceil((5 * unit) / dz); j >= -Math.ceil((2.2 * unit) / dz); j--)
    for (let i = widest; i >= 0; i--) {
      column(-i - (j & 1 ? 1 : 0), j);
      if (i || j & 1) column(i, j);
    }
  ctx.globalAlpha = 1;
}

/** The ground: dots on a honeycomb grid, flat like the page. Rings spread slowly from each of the two sides, and the dots swell as one passes. */
function drawDots(ctx: CanvasRenderingContext2D, land: Land, from: readonly (readonly [number, number])[]): void {
  const { width, height, phone, scale, words, p, t, grow, flat } = land;
  const show = groundLeft(p, flat) * clamp(grow * 1.6);
  const ring = (phone ? 120 : 190) * scale;
  const swell = (x: number, y: number) => {
    let wave = 0;
    let near = 0;
    for (const [hx, hy] of from) {
      const d = Math.hypot(x - hx, (y - hy) * 1.15) / ring;
      const reach = Math.exp((-d * d) / 12);
      wave += reach * Math.sin(d * 4.8 - t * 0.7);
      near = Math.max(near, reach);
    }
    let hush = 0;
    for (const box of words)
      hush = Math.max(hush, box.on * smooth(clamp(1.5 - Math.max(0, Math.abs(x - width / 2) - box.halfWidth) / 60)) * smooth(clamp(1.5 - Math.max(0, Math.abs(y - box.y) - box.halfHeight) / 40)));
    return clamp((0.5 + 0.5 * wave) * (0.12 + 0.88 * near) + noise(x / 170 + 9, y / 170 - t * 0.05) * 0.22 * near) * (1 - 0.62 * hush);
  };

  const dx = phone ? 13 : 16;
  const dy = (dx * Math.sqrt(3)) / 2;
  const across = Math.ceil(width / 2 / dx) + 1;
  // Dots of one strength are drawn together, which is far quicker than one at a time.
  const strengths = Array.from({ length: 12 }, (): [number, number, number][] => []);
  for (let row = 0, y = height - dy / 2; y > -4; row++, y -= dy)
    for (let i = -across; i <= across; i++) {
      const x = width / 2 + (i + (row & 1) / 2) * dx;
      const strength = swell(x, y);
      strengths[Math.min(11, (strength * 12) | 0)]!.push([x, y, 0.75 + 1.75 * strength * strength]);
    }
  ctx.fillStyle = "#242424";
  strengths.forEach((dots, i) => {
    ctx.globalAlpha = (0.2 + ((i + 0.5) / 12) * 0.42) * show;
    ctx.beginPath();
    for (const [x, y, r] of dots) {
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, 7);
    }
    ctx.fill();
  });
  ctx.globalAlpha = 1;
}
