// The first page's picture (M6-2 and M6-3, L-10). One stage holds everything the story shows: the title, the land, a
// small board drawn as the app draws one, two claims with their evidence, and the ending. render(p) puts each part
// where it belongs after p screens of scrolling. Nothing remembers where it was, so scrolling back up plays the story
// backward, and under reduced motion the same stage is drawn still at a few values of p (play.ts).
//
// Parts are moved with transform and opacity only, apart from a few widths and heights that a scaled box would blur.

import { badge, ending, fillMeter, honeycomb, icon, meter } from "./drawing.ts";
import type { Camera, Words } from "./land.ts";
import { drawLand, groundLeft, landGone } from "./land.ts";
import type { Span, Times, Voted } from "./story.ts";
import { CAPTIONS, CLAIMS, PURPOSE, QUESTION, SIDES, SOURCE, WORDINGS, ahead, clamp, crossings, ease, inout, lift, mix, place, scatter, score, smooth, span, times } from "./story.ts";

/** A card on the board: an argument, or a wording. */
interface Card {
  el: HTMLElement;
  face: HTMLElement;
  count: HTMLElement;
  votes: HTMLElement;
  meter: HTMLElement | null;
  lifted: HTMLElement;
  shown: number;
  x: number;
  y: number;
  w: number;
  h: number;
  opacity: number;
}
/** A claim standing on the canvas with its source. */
interface Standing {
  el: HTMLElement;
  yes: Voted;
  no: Voted;
  answers: [HTMLElement, HTMLElement];
  meter: SVGSVGElement;
  share: HTMLElement;
  sheet: HTMLElement;
  /** Its source and its votes, which open under the wording. */
  more: [HTMLElement, HTMLElement];
  shadow: HTMLElement;
  w: number;
  h: number;
  moreHeight: number;
  scale: number;
  left: number;
  base: number;
}
interface Fit {
  scale: number;
  y: number;
}

/** However short the screen, nothing is drawn smaller than this share of its size. */
const SMALLEST = 0.15;

const WHEN = SIDES.map((side) => crossings(side.args));
const WHEN_WORDED = crossings(WORDINGS);
/** A card's markup. `deck` draws the edges of more wordings behind it, and `axis` says which way its votes go. */
const card = (key: string, text: string, { deck = false, axis = "v", support = 0, row = false } = {}) =>
  `<div class="card${row ? " row" : ""}" data-card="${key}">${deck ? '<i class="peek"></i><i class="peek"></i>' : ""}<i class="lifted"></i><div class="face">${text}</div><span class="bead ${axis}">${icon("up")}<b>0</b>${icon("down")}</span>${
    support ? `<span class="bead m">${meter({ width: 6.5, height: 8, gap: 2.33, radius: 1.5, stroke: 1 })}<span>${support}%</span></span>` : ""
  }</div>`;

const MARKUP = `
  <div class="fill tint" data-part="tint0" style="background:var(--sm-canvas-slate)"></div>
  <div class="fill tint" data-part="tint1" style="background:var(--sm-canvas-sage)"></div>
  <div class="fill tint" data-part="tint2" style="background:var(--sm-canvas-lilac)"></div>
  <div class="map" data-part="map"></div><div class="fill grain"></div><div class="fill light"></div>
  <div class="mark serif" data-part="mark">${[..."steelman."].map((letter, i) => `<span style="--i:${i}">${letter}</span>`).join("")}</div>
  <canvas data-part="land"></canvas>
  <div class="purpose serif" data-part="purpose">${PURPOSE.split(" ").map((word) => `<span>${word} </span>`).join("")}</div>
  <div class="together serif" data-part="together">Together.</div>
  <div class="cue" data-part="cue">${badge}<span class="nod">${icon("down")}</span></div>
  <div class="world" data-part="world">
    <div class="panel" data-part="panel0"></div><div class="panel" data-part="panel1"></div>
    <canvas class="votes" data-part="votes"></canvas>
    <svg class="wires"><path pathLength="1"/><path pathLength="1"/><path pathLength="1"/></svg>
    <div class="q" data-part="question">${QUESTION}</div>
    <div class="tabs" data-part="tabs">${["", "on"].map((layer) => `<div class="${layer}">${SIDES.map((side) => `<span>${side.name}<small>${side.args.length}</small></span>`).join("")}</div>`).join("")}</div>
    ${SIDES.map((side, i) => `<div class="head" data-part="head${i}">${side.name}</div><div class="axis" data-part="axis${i}"></div><svg class="tip" data-part="tip${i}" viewBox="0 0 14 12"><path d="M7 0 14 12 7 9.6 0 12Z"/></svg><div class="pill" data-part="important${i}">${icon("arrow-up")}Most important</div>`).join("")}
    <div class="pill" data-part="articulated">${icon("arrow-left")}Best articulated</div>
    ${SIDES.flatMap((side) => side.args)
      .map((each) => card(each.id, each.text, { deck: Boolean(each.best), support: each.best ? 0 : each.support }) + (each.best ? card(`${each.id}+`, each.best, { deck: true, support: each.support }) : ""))
      .join("")}
    ${WORDINGS.map((wording) => card(wording.id, wording.text, { axis: "h", row: true })).join("")}
  </div>
  <div class="fill" data-part="depth">
    <svg class="rail"><path data-part="rail"/></svg><canvas data-part="answersCast"></canvas>
    <div class="pill supported" data-part="supported">${icon("arrow-down-left")}Best supported</div>
    ${[CLAIMS[1], CLAIMS[0]]
      .map(
        (claim) => `<div class="claim" data-claim="${claim.id}"><i class="shadow"></i><div class="body"><i class="sheet"></i><p>${claim.text}</p>
      <span class="src">${icon("file")}${SOURCE.name}</span>
      <div class="poll"><span class="yn">${icon("check")}Yes <b>0</b></span><span class="yn">${icon("cross")}No <b>0</b></span>${meter({ width: 19.5, height: 15.5, gap: 4.25, radius: 3.5, stroke: 1.25 })}<span class="pct"></span></div></div></div>`,
      )
      .join("")}
  </div>
  <div class="say" data-part="say"><div class="arrow" data-part="arrow">${badge}<span data-part="done">${icon("check")}</span><span data-part="points">${icon("arrow-up")}</span></div>
    ${CAPTIONS.map((line, i) => `<p class="serif" data-part="caption${i}">${line}</p>`).join("")}</div>
  <div class="end" data-part="end">${ending()}</div>
  <div class="name serif" data-part="name">steelman.</div>`;

type Side01 = 0 | 1;
type Part =
  | `tint${0 | 1 | 2}`
  | `${"panel" | "head" | "axis" | "tip" | "important"}${Side01}`
  | `caption${0 | 1 | 2 | 3}`
  | "map" | "mark" | "land" | "purpose" | "together" | "cue" | "world" | "votes" | "question" | "tabs" | "articulated"
  | "depth" | "rail" | "answersCast" | "supported" | "say" | "arrow" | "done" | "points" | "end" | "name";

/** Everything the board's layout works out once for each size of the screen. */
interface Layout {
  gutter: number;
  column: number;
  questionWidth: number;
  questionHeight: number;
  headHeight: number;
  headY: number;
  pillY: number;
  rowsY: number;
  rowGap: number;
  wire: number;
  tabsHeight: number;
  x: [number, number];
  heights: [number, number];
}
/** The row of wordings. `edge` is the screen's right edge in the board's own measure, which a phone's row runs past. */
interface Row {
  x: number;
  w: number;
  line: number;
  y: number;
  h: number;
  panelX: number;
  panelWidth: number;
  edge: number;
}

/** The screen's height, and how much of it the analytics notice leaves clear, from the top. */
export interface Room {
  whole: number;
  clear: number;
}

export class Scene {
  readonly el: HTMLElement;
  private readonly part: Record<Part, HTMLElement>;
  private readonly cards: Map<string, Card>;
  private readonly claims: [Standing, Standing];
  private readonly wires: SVGPathElement[];
  private readonly words: HTMLElement[];
  private readonly cells: SVGElement[];
  private readonly axes: SVGElement[];

  private readonly t: Times;
  private W = 0;
  /** The part of the screen the story uses. The land and the canvas fill the whole of it, `full`. */
  private H = 0;
  private full = 0;
  /** The height the opening is composed for. On a wide screen the notice stands beside it, so it keeps the whole screen. */
  private opens = 0;
  /** The shortest phones leave out the side's own header, because the switch above it names the side. */
  private slim = false;
  private ratio = 1;
  private cardWidth = 0;
  private wordingWidth = 0;
  private wordingGap = 0;
  private g!: Layout;
  private row!: Row;
  private result!: { y: Map<string, number>; heights: [number, number] };
  private fits!: { columns: Fit; row: Fit; result: Fit };
  private depth!: { slope: number; horizon: number; pitch: number; middle: number; width: number; x: [number, number]; front: [number, number]; rear: [number, number] };
  private scale = 1;
  private distance = 900;
  private mapUp = 0;
  private sizes = { mark: 0, markWidth: 0, purpose: 0, purposeWidth: 0, word: 0, wordWidth: 0, captions: 0, arrow: 0 };
  private final = { scale: 1, y: 0, gap: 0 };
  private from = { cardX: 0, cardY: 0, cardScale: 1, lineX: 0, lineY: 0, lineWidth: 0 };
  private view = { scale: 1, x: 0, y: 0 };
  /** Whether each canvas of votes has been wiped, so an empty one isn't wiped again on every frame. */
  private wiped = { votes: true, answersCast: true };

  /** Draws into `host`. A still scene, for reduced motion, shows no votes in flight. */
  constructor(
    host: HTMLElement,
    private readonly phone: boolean,
    private readonly moving: boolean,
    private readonly room: () => Room,
  ) {
    this.t = times(phone);
    this.el = document.createElement("div");
    this.el.className = "stage";
    // A picture of what the page says in words (FirstPage.tsx).
    this.el.setAttribute("aria-hidden", "true");
    this.el.innerHTML = MARKUP;
    const { image, size } = honeycomb();
    this.el.style.setProperty("--hex", image);
    this.el.style.setProperty("--hex-size", size);
    host.append(this.el);
    this.part = Object.fromEntries([...this.el.querySelectorAll<HTMLElement>("[data-part]")].map((each) => [each.dataset.part, each])) as Record<Part, HTMLElement>;
    const one = <E extends Element = HTMLElement>(within: Element, selector: string) => within.querySelector<E>(selector)!;
    this.cards = new Map(
      [...this.el.querySelectorAll<HTMLElement>("[data-card]")].map((el) => [
        el.dataset.card!,
        { el, face: one(el, ".face"), count: one(el, "b"), votes: one(el, ".bead"), meter: el.querySelector<HTMLElement>(".bead.m"), lifted: one(el, ".lifted"), shown: -1, x: 0, y: 0, w: 0, h: 0, opacity: 0 },
      ]),
    );
    for (const { id, best, support } of SIDES.flatMap((side) => side.args)) fillMeter(one<SVGSVGElement>(this.card(best ? `${id}+` : id).el, ".meter"), support, 100 - support);
    this.claims = CLAIMS.map(({ id, yes, no }) => {
      const el = one(this.el, `[data-claim="${id}"]`);
      const answers = [...el.querySelectorAll<HTMLElement>(".yn")] as [HTMLElement, HTMLElement];
      return { el, yes, no, answers, meter: one<SVGSVGElement>(el, ".meter"), share: one(el, ".pct"), sheet: one(el, ".sheet"), more: [one(el, ".src"), one(el, ".poll")], shadow: one(el, ".shadow"), w: 0, h: 0, moreHeight: 0, scale: 1, left: 0, base: 0 } satisfies Standing;
    }) as [Standing, Standing];
    this.wires = [...this.el.querySelectorAll<SVGPathElement>(".wires path")];
    this.words = [...this.part.purpose.children] as HTMLElement[];
    this.cells = [...this.part.end.querySelectorAll<SVGElement>(".cell")];
    this.axes = [...this.part.end.querySelectorAll<SVGElement>(".leads")];
    this.layout();
  }

  private card(key: string): Card {
    return this.cards.get(key)!;
  }

  // ---------- Measuring ----------

  /** Measures every part once for a size of the screen, then works out the arrangements: both sides, one row, and the result. */
  layout(): void {
    const W = (this.W = this.el.clientWidth);
    this.full = this.el.clientHeight;
    if (!W) return;
    const { phone } = this;
    const { whole, clear } = this.room();
    this.el.style.setProperty("--lift", `${whole - clear}px`); // the sentence under the picture stands above the notice
    const H = (this.H = Math.min(this.full, clear));
    this.opens = phone ? H : Math.min(this.full, whole);
    const brief = phone && H < 720;
    this.slim = phone && H < 620;
    const { part } = this;
    const captions = part.say.offsetHeight;
    this.scale = Math.min(1, this.opens / (phone ? 740 : 780));
    this.distance = (phone ? 700 : 900) * this.scale;

    const gutter = 44;
    const pad = phone ? 12 : 16;
    const cardWidth = (this.cardWidth = phone ? Math.min(420, W - 32 - gutter - pad) : Math.min(400, (W - 220) / 2));
    const between = phone ? 0 : 56;
    const wordingWidth = (this.wordingWidth = phone ? (Math.min(W, 560) - 16 - pad - 10 - 10 - 22) / 2 : Math.min(370, (W - 120) / 3));
    const wordingGap = (this.wordingGap = phone ? 10 : 28);
    const column = cardWidth + gutter + pad;
    for (const [key, each] of this.cards) each.el.style.width = `${(each.w = WORDINGS.some((wording) => wording.id === key) ? wordingWidth : cardWidth)}px`;
    part.question.style.width = phone ? `${column}px` : "max-content";
    part.tabs.style.width = part.head0.style.width = part.head1.style.width = `${column}px`;
    for (const each of this.cards.values()) each.h = each.face.offsetHeight;

    const questionHeight = part.question.offsetHeight;
    const headHeight = this.slim ? 0 : part.head0.offsetHeight;
    const tabsHeight = part.tabs.offsetHeight;
    const rowGap = phone ? 14 : 16;
    const wire = phone ? (brief ? 14 : 18) : 34;
    const x: [number, number] = phone ? [(W - column) / 2, (W - column) / 2] : [W / 2 - column - between / 2, W / 2 + between / 2];
    const headY = questionHeight + wire + (phone ? tabsHeight + (this.slim ? 0 : wire) : 0);
    const pillY = headY + headHeight + (brief ? 10 : 14);
    const rowsY = pillY + 28 + (brief ? 13 : 18);
    const heights = SIDES.map((side) => side.args.reduce((sum, each) => sum + this.card(each.id).h, rowGap * (side.args.length - 1))) as [number, number];
    this.g = { gutter, column, questionWidth: part.question.offsetWidth, questionHeight, headHeight, headY, pillY, rowsY, rowGap, wire, tabsHeight, x, heights };

    // On a wide screen the question fits between the logo and Sign in, so the board starts near the top.
    const roof = phone ? (brief ? 62 : 70) : 24;
    const room = H - roof - captions - 14;
    const fit = (height: number): Fit => {
      const scale = clamp(room / height, SMALLEST);
      return { scale, y: roof + Math.max(0, (room - height * scale) * 0.5) };
    };

    // One row: the column widens, its line lies down above the cards, and the votes sit on the line.
    const rowWidth = phone ? Math.min(W, 560) - 16 - pad : wordingWidth * 3 + wordingGap * 2;
    const rowX = phone ? (W - Math.min(W, 560)) / 2 + 16 + pad : (W - rowWidth) / 2;
    const rowHeight = Math.max(...WORDINGS.map((wording) => this.card(wording.id).h));
    const rowY = pillY + 28 + 30 + 32;
    const rowFit = fit(rowY + rowHeight + 18);
    const panelX = rowX - (phone ? pad : 18);
    const edge = (W + W * rowFit.scale) / 2 / rowFit.scale + 8;
    this.row = { x: rowX, w: rowWidth, line: rowY - 32, y: rowY, h: rowHeight, panelX, panelWidth: phone ? edge - panelX : rowWidth + 36, edge };

    // The result: the best wording of each argument, in order. On a phone, both sides stand in one place and the switch picks one.
    const y = new Map<string, number>();
    const resultHeights = SIDES.map((side) => {
      let at = rowsY;
      for (const each of [...side.args].sort((a, b) => b.votes - a.votes)) {
        const key = each.best ? `${each.id}+` : each.id;
        y.set(key, at);
        at += this.card(key).h + rowGap + 10;
      }
      return at - rowsY - rowGap + 4;
    }) as [number, number];
    this.result = { y, heights: resultHeights };
    this.fits = { columns: fit(rowsY + Math.max(heights[0], phone ? 0 : heights[1]) + 18), row: rowFit, result: fit(rowsY + Math.max(...resultHeights) + 18) };

    const bend = questionHeight + wire / 2;
    this.wires.forEach((path, i) => {
      if (i === 2) path.setAttribute("d", phone ? "" : `M${W / 2} ${questionHeight}V${headY}`);
      else path.setAttribute("d", `M${W / 2} ${questionHeight}V${bend}H${phone ? x[0] + column * (0.25 + i / 2) : x[i]! + column / 2}V${phone ? questionHeight + wire : headY}`);
    });

    this.layoutDepth(H - captions);
    this.layoutMap();
    const bx = (W - W * rowFit.scale) / 2;
    this.from = {
      cardX: bx + rowX * rowFit.scale,
      cardY: rowFit.y + rowY * rowFit.scale,
      cardScale: (wordingWidth * rowFit.scale) / this.depth.width,
      lineX: bx + rowX * rowFit.scale,
      lineY: rowFit.y + this.row.line * rowFit.scale,
      lineWidth: (phone ? edge - rowX : rowWidth) * rowFit.scale,
    };

    const inkWidth = (element: HTMLElement) => {
      const parts = [...element.children] as HTMLElement[];
      return Math.max(...parts.map((each) => each.offsetLeft + each.offsetWidth)) - Math.min(...parts.map((each) => each.offsetLeft));
    };
    this.sizes = { mark: part.mark.offsetHeight, markWidth: inkWidth(part.mark), purpose: part.purpose.offsetHeight, purposeWidth: inkWidth(part.purpose), word: part.together.offsetHeight, wordWidth: part.together.offsetWidth, captions, arrow: part.arrow.offsetHeight };
    this.layoutEnding();

    this.ratio = Math.min(devicePixelRatio || 1, 2);
    for (const key of ["land", "votes", "answersCast"] as const) {
      const canvas = part[key] as HTMLCanvasElement;
      canvas.width = Math.round(W * this.ratio);
      canvas.height = Math.round(this.full * this.ratio);
      canvas.style.width = `${W}px`;
      canvas.style.height = `${this.full}px`;
    }
    this.wiped = { votes: true, answersCast: true };
  }

  /**
   * The evidence stands on a tilted floor, where a thing's size gives its place: y = horizon + slope × size. Each claim
   * has a middle x, and a size before and after the votes.
   */
  private layoutDepth(floor: number): void {
    const { W, phone } = this;
    const width = phone ? Math.min(318, W - 44) : Math.min(470, W * 0.37);
    for (const claim of this.claims) {
      claim.el.style.setProperty("--f", phone ? "18px" : `${((width * 21) / this.wordingWidth).toFixed(2)}px`);
      claim.sheet.style.bottom = "0";
      claim.el.style.width = `${(claim.w = width)}px`;
      claim.h = claim.el.offsetHeight;
      claim.moreHeight = claim.more[0].offsetHeight + claim.more[1].offsetHeight;
    }
    const tall = this.claims[0].h;
    const most = clamp(phone ? (floor - 84) / (tall * 1.72 + 18) : (floor - 40) / (tall * 1.62), SMALLEST);
    const front: [number, number] = [(phone ? 0.97 : 0.92) * most, (phone ? 1 : 1.12) * most];
    const rear: [number, number] = [(phone ? 0.8 : 0.92) * most, 0.8 * most];
    const low = floor - (phone ? 48 : 36);
    const far = this.claims[1].h * rear[1];
    const high = phone ? Math.max(74 + far, low - 470) : Math.max(70 + far, low - 300);
    const slope = (low - high) / (front[1] - rear[1]);
    if (phone) rear[0] = Math.max(rear[1], front[0] - (tall * front[0] + 50) / slope); // at first the two claims just clear each other
    const horizon = low - slope * front[1];
    this.depth = { slope, horizon, pitch: Math.atan(slope / this.distance), middle: horizon + slope, width, x: phone ? [W / 2 - 6, W / 2 + 22] : [W / 2 - width * 0.56, W / 2 + width * 0.62], front, rear };
  }

  /** The canvas is big enough to fill the screen at every tilt, and it fades out with distance. */
  private layoutMap(): void {
    const { style } = this.part.map;
    const width = Math.round(this.W * (this.phone ? 3 : 2.3));
    const up = (this.mapUp = Math.max(1500, this.H * 1.5));
    const down = 620;
    style.width = `${width}px`;
    style.marginLeft = `${-width / 2}px`;
    style.height = `${up + down}px`;
    style.maskImage = `linear-gradient(to top, #000 ${down + this.H * 1.08 + 60}px, transparent)`;
    style.transformOrigin = `50% ${up}px`;
  }

  /** The ending: the name is exactly as wide as the drawing above it. */
  private layoutEnding(): void {
    const { name, end } = this.part;
    name.style.fontSize = "100px";
    const range = document.createRange();
    range.selectNodeContents(name);
    const ratio = range.getBoundingClientRect().width / 100 - 0.026;
    const [width, height] = [329, 340];
    const scale = clamp(Math.min((this.W - 72) / width, (this.H - 150) / (height + 40 + width / ratio)), SMALLEST, 1.2);
    name.style.fontSize = `${((width * scale) / ratio).toFixed(1)}px`;
    this.final = { scale, y: Math.max(this.phone ? 84 : 76, (this.H - height * scale - 36 - name.offsetHeight) / 2), gap: height * scale + 36 };
    end.style.setProperty("--label", `${(14 / scale).toFixed(1)}px`);
  }

  // ---------- Drawing ----------

  private put(element: HTMLElement, x: number, y: number, opacity = 1, extra = ""): void {
    const on = opacity > 0.004;
    element.style.visibility = on ? "" : "hidden"; // never "visible", which would show inside a hidden parent
    if (!on) return;
    element.style.opacity = opacity >= 0.996 ? "" : opacity.toFixed(3);
    element.style.transform = `translate3d(${x.toFixed(2)}px,${y.toFixed(2)}px,0)${extra}`;
  }

  private pose(each: Card, x: number, y: number, opacity: number, up: number, above = 0): void {
    this.put(each.el, x, y, opacity, up > 0.01 ? ` scale(${(1 + up * 0.035).toFixed(4)})` : "");
    each.lifted.style.opacity = up.toFixed(2);
    each.el.style.zIndex = String(5 + above + (up > 0.01 ? 5 : 0));
    each.opacity = opacity;
  }

  private count(each: Card, votes: number): void {
    const whole = Math.floor(votes + 1e-6);
    if (each.shown === whole) return;
    each.shown = whole;
    each.count.textContent = String(whole);
  }

  /** Draws the story after p screens. `seconds` and `grow` move only the land: how long it has drifted, and how far it has risen. */
  render(p: number, seconds = 0, grow = 1): void {
    if (!this.W) return;
    const { W, H, part, phone, t } = this;
    const turn = inout(span(p, t.turn));
    const tilt = inout(span(p, t.tilt));
    const back = inout(span(p, t.back));
    const end = smooth(span(p, t.end));
    const home = p >= t.back[0]; // the board comes back already in its final order
    const row = home ? 0 : turn;

    // One camera for the canvas and for what stands on it. It looks across the land, tips up until it looks straight
    // down at the board, tilts again so that the evidence has a near and a far, and comes back flat for the result.
    const low = tilt * (1 - back);
    const pitch = low > 0 ? mix(Math.PI / 2, this.depth.pitch, low) : mix(((phone ? 38 : 34) * Math.PI) / 180, Math.PI / 2, inout(span(p, t.flat)));
    const camera: Camera = { pitch, middle: mix(this.opens * 1.04, this.depth.middle, low), distance: this.distance };
    part.map.style.top = `${camera.middle - this.mapUp}px`;
    part.map.style.transform = `perspective(${camera.distance}px) rotateX(${(90 - (pitch * 180) / Math.PI).toFixed(3)}deg) translateY(${(clamp(p / t.last) * 110).toFixed(1)}px)`;
    const canvasIn = smooth(span(p, [t.flat[0] + 0.3, t.flat[1]])); // the opening has its own ground
    part.map.style.opacity = canvasIn.toFixed(3);
    part.map.style.visibility = canvasIn ? "" : "hidden";
    const tints = [smooth(span(p, t.board)) * (1 - smooth(span(p, t.turn))), smooth(span(p, t.turn)) * (1 - tilt), low];
    tints.forEach((opacity, i) => (part[`tint${i as 0 | 1 | 2}`].style.opacity = opacity.toFixed(3)));

    this.opening(p, seconds, grow, camera);

    // The board is scaled to fit the screen in each arrangement.
    const [a, b] = [home ? this.fits.result : this.fits.columns, this.fits.row];
    const rising = home ? 1 - back : 0;
    const scale = mix(a.scale, b.scale, row) * (1 - end * 0.12) * (1 - rising * 0.06);
    this.view = { scale, x: (W - W * scale) / 2, y: mix(a.y, b.y, row) + end * H * 0.05 + rising * 30 };
    const boardShows = p <= t.board[0] ? 0 : home ? smooth(clamp(back * 1.7 - 0.7)) * (1 - smooth(clamp(end * 1.7))) : 1 - smooth(clamp(tilt * 2.2));
    this.put(part.world, this.view.x, this.view.y, boardShows, ` scale(${scale.toFixed(4)})`);
    if (boardShows > 0) this.board(p, turn, home ? back : 0, home, row, tilt > 0);
    this.castVotes(p, boardShows > 0);
    this.evidence(p, tilt, back);
    this.captions(p, turn, tilt, back);
    this.ending(p);
  }

  /** The title, then the sentence, then the one word after it, over the land. */
  private opening(p: number, seconds: number, grow: number, camera: Camera): void {
    const { W, opens: H, part, phone, t, sizes } = this;
    const out = smooth(span(p, t.markOut));
    const leaves = smooth(span(p, t.purposeOut));
    const markY = H * (phone ? 0.24 : 0.2) - out * H * 0.16;
    this.put(part.mark, 0, markY, 1 - smooth(span(p, [t.markOut[0] + 0.1, t.markOut[1]])));
    this.put(part.cue, 0, 0, 1 - span(p, [0.04, 0.22]));

    // After a pause the sentence makes room, and one more word arrives under it, in italics.
    const together = span(p, t.together);
    const rest = H * (phone ? 0.36 : 0.37);
    const sentence = rest - inout(clamp(together * 1.4)) * sizes.word * 0.5 - leaves * H * 0.1;
    const said = ease(clamp(together * 1.8 - 0.8));
    this.put(part.together, -sizes.wordWidth / 2, rest - sizes.word * 0.44 + sizes.purpose / 2 + (1 - said) * sizes.word * 0.34 - leaves * H * 0.1, said * (1 - leaves));
    const arrives = span(p, t.purposeIn);
    this.put(part.purpose, 0, sentence - sizes.purpose / 2, arrives > 0 ? 1 - leaves : 0);
    this.words.forEach((word, i) => {
      const e = ease(clamp(arrives * 1.9 - (i / this.words.length) * 0.9));
      word.style.opacity = e.toFixed(3);
      word.style.transform = `translateY(${((1 - e) * 0.34).toFixed(3)}em)`;
    });

    const canvas = part.land as HTMLCanvasElement;
    const shows = landGone(p, t.flat) < 1 || groundLeft(p, t.flat) > 0;
    canvas.style.visibility = shows ? "" : "hidden";
    if (!shows) return;
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    const words: Words[] = [
      { y: markY + sizes.mark * 0.55, halfWidth: sizes.markWidth / 2, halfHeight: sizes.mark * 0.42, on: 1 - out },
      { y: sentence, halfWidth: sizes.purposeWidth / 2, halfHeight: sizes.purpose / 2, on: smooth(arrives) * (1 - leaves) },
      { y: sentence + sizes.purpose / 2 + sizes.word * 0.56, halfWidth: sizes.wordWidth / 2, halfHeight: sizes.word * 0.5, on: smooth(together) * (1 - leaves) },
    ];
    drawLand(ctx, { width: W, height: this.full, phone, scale: this.scale, camera, words, p, t: seconds, grow, flat: t.flat });
  }

  /**
   * The board: the question, its sides, and their arguments. `row` is how far the first column has turned into a row
   * of wordings, and `back` how far the board has come back with the result.
   */
  private board(p: number, turn: number, back: number, home: boolean, row: number, leaving: boolean): void {
    const { W, part, g, phone, t, row: r, result } = this;
    const gone = smooth(clamp(row * 2.6)); // what isn't part of the row leaves in the first part of the turn
    const arrive = (i: number) => ease(clamp(span(p, t.board) * 2.1 - i * 0.16)); // the parts arrive in turn, as a board draws itself
    const ranked = span(p, t.rank);
    /** Which side a phone shows: 0 the first, 1 the second. */
    const other = phone ? inout(span(p, t.swap)) : 0;

    const q = arrive(0);
    this.put(part.question, (W - g.questionWidth) / 2, (1 - q) * 26, q);
    if (phone) this.switchSides(other, arrive(1.4));
    this.wires.forEach((wire, i) => {
      wire.style.strokeDashoffset = (1 - arrive(phone && i === 2 ? 2 : 1)).toFixed(3);
      wire.style.opacity = (phone ? 1 : i === 2 ? smooth(clamp(row * 3 - 2)) : 1 - gone).toFixed(3);
    });

    for (const i of [0, 1] as const) {
      const here = phone ? (i ? smooth(clamp(other * 2)) : other < 1 ? 1 : 0) : i ? 1 - gone : 1;
      const arrived = arrive(2 + i * 0.6);
      const aside = i && !phone ? row * 90 : 0;
      const opens = i ? 0 : smooth(clamp((row - 0.25) / 0.75)); // the first column opens sideways into the row
      const width = `${mix(g.column, r.panelWidth, opens).toFixed(1)}px`;
      const x = i ? g.x[1] + aside : mix(g.x[0], r.panelX, row);
      const head = part[`head${i}`];
      this.put(head, x, g.headY + (1 - arrived) * 22, this.slim ? 0 : arrived * here);
      head.style.width = width;
      if (phone) head.style.color = `rgba(255,255,255,${smooth(clamp((i ? other : 1 - other) * 2 - 1)).toFixed(3)})`; // one name leaves before the other comes
      const top = g.headY + g.headHeight / 2;
      const rows = phone && home ? mix(result.heights[0], result.heights[1], other) : mix(g.heights[i], result.heights[i], back);
      const panel = part[`panel${i}`];
      panel.style.width = width;
      panel.style.height = `${mix(g.rowsY + rows + 18 - top, r.y + r.h + 20 - top, opens).toFixed(1)}px`;
      this.put(panel, x, top, arrived * here);

      // The line the votes sit on. The first one lies down, a quarter turn, and stands up again.
      const lies = i ? 0 : smooth(clamp((row - 0.3) / 0.7));
      const grown = arrive(4 + i * 0.4);
      const shows = leaving && !home ? 0 : grown * here;
      const length = mix((g.heights[i] + 18) * grown, phone ? r.edge - r.x : r.w, lies ** 3) * (1 - 0.5 * Math.sin(Math.PI * lies));
      const lineX = mix(g.x[i] + aside + 22, r.x, lies);
      const lineY = mix(g.pillY + 34, r.line, lies);
      const turned = ` rotate(${(-90 * lies).toFixed(2)}deg)`;
      this.put(part[`axis${i}`], lineX - 1, lineY, shows, `${turned} scaleY(${(length / 100).toFixed(4)})`);
      this.put(part[`tip${i}`], lineX - 7, lineY - 1, shows, turned);
      this.put(part[`important${i}`], mix(g.x[i] + aside + 5.5, r.x, lies), g.pillY, arrive(4.4 + i * 0.4) * here * (i ? 1 : 1 - gone));
    }
    this.put(part.articulated, mix(g.x[0], r.panelX, row) + r.x - r.panelX, g.pillY, smooth(clamp(row * 3 - 2)));

    this.columns(ranked, turn, back, home, row, gone, other, arrive);
    this.wordings(span(p, t.word), turn, back, leaving);
  }

  /** The phone's switch, as the board has one under the question: the chosen side is cut out in white, and a wire leads from it. */
  private switchSides(other: number, arrived: number): void {
    const { g, part } = this;
    const top = g.questionHeight + g.wire;
    const half = g.column / 2 - 4;
    this.put(part.tabs, g.x[0], top + (1 - arrived) * 24, arrived);
    (part.tabs.lastElementChild as HTMLElement).style.clipPath = `inset(4px ${(4 + half * (1 - other)).toFixed(1)}px 4px ${(4 + half * other).toFixed(1)}px round 5px)`;
    this.wires[2]!.setAttribute("d", this.slim ? "" : `M${(g.x[0] + g.column * (0.25 + other / 2)).toFixed(1)} ${top + g.tabsHeight}V${g.headY}`);
  }

  /** Each side's arguments, ordered by importance, and in the result each with its best wording. */
  private columns(ranked: number, turn: number, back: number, home: boolean, row: number, gone: number, other: number, arrive: (i: number) => number): void {
    const { g, phone, row: r, result } = this;
    SIDES.forEach((side, i) => {
      // On a phone, one side's arguments leave toward their own tab as the other's arrive.
      const here = phone ? smooth(clamp((i ? other : 1 - other) * 1.45 - 0.45)) : 1;
      const slide = phone ? (i ? 1 - other : -other) * 56 : 0;
      const x = g.x[i]! + g.gutter;
      side.args.forEach((each, k) => {
        const one = this.card(each.id);
        const above = side.args.reduce((sum, another, j) => (j === k ? sum : sum + ahead(WHEN[i]!, k, j, ranked) * (this.card(another.id).h + g.rowGap)), 0);
        const y = g.rowsY + above;
        const up = lift(WHEN[i]!, k, ranked);
        const e = arrive(5 + k * 0.7 + i * 0.35);
        const drop = (1 - e) * 26;
        one.x = x;
        one.y = y;
        this.count(one, score(each, ranked));
        if (one.meter) one.meter.style.visibility = home ? "" : "hidden"; // the meters fill in with the evidence, so the board shows them in the result
        if (!each.best) {
          // These step aside for the row, and return in the result.
          this.pose(one, x + slide + (i && !phone ? row * 90 : 0), mix(y, result.y.get(each.id)!, back) + drop + (i ? 0 : row * 60), e * (1 - gone) * here, up);
          return;
        }
        // The leading argument gives way to its wordings, and comes back as the best of them.
        const gives = home ? 1 : phone ? smooth(clamp(turn * 2.2)) : gone;
        if (i) this.pose(one, x + row * 90, y + drop, phone || home ? 0 : e * (1 - gone), up);
        else this.pose(one, mix(x, r.x, turn), mix(y, r.y, turn) + drop, e * (1 - gives), up);
        const best = this.card(`${each.id}+`);
        this.count(best, each.votes);
        const returns = i ? (home ? 1 - gone : 0) : smooth(clamp(phone ? back * 2 - 1 : back * 5 - 4));
        this.pose(best, x + slide + (i && !phone ? (1 - back) * 90 : 0), result.y.get(`${each.id}+`)!, returns * here, 0);
      });
    });
  }

  /** One argument's wordings, ordered by articulation. They fan out from the stack the argument was, and gather again with the best in front. */
  private wordings(worded: number, turn: number, back: number, leaving: boolean): void {
    const { g, phone, row: r, wordingWidth, wordingGap } = this;
    // A phone shows two and the edge of the third, so its best wording starts second, already ahead of the third.
    const starts = phone ? [0, 2, 1] : [0, 1, 2];
    const stackX = g.x[0] + g.gutter;
    const gathers = phone ? 0 : back;
    WORDINGS.forEach((wording, k) => {
      const one = this.card(wording.id);
      let slot = place(WHEN_WORDED, WORDINGS.length, k, worded);
      if (phone && k > 0) slot += (k === 1 ? 1 : 0) - ahead(WHEN_WORDED, k, 3 - k, worded);
      const start = starts[k]!;
      const fans = smooth(clamp(turn * 1.5 - 0.5 - start * 0.04));
      const fromX = phone ? r.x + start * (wordingWidth + wordingGap) + 24 : mix(stackX, r.x, turn) + start * 5;
      const fromY = phone ? r.y : mix(g.rowsY, r.y, turn);
      one.x = mix(mix(fromX, r.x + slot * (wordingWidth + wordingGap), fans), stackX + slot * 5, gathers);
      one.y = mix(mix(fromY, r.y, fans), this.result.y.get("test+")!, gathers);
      this.count(one, score(wording, worded));
      if (wording.id === "w2" && !phone && leaving) {
        one.el.style.visibility = "hidden"; // it has become the first claim
        return;
      }
      const inFan = slot < 0.5 ? 1 : Math.min(smooth(clamp(fans * 5)), 1 - smooth(clamp(back * 5 - 4)));
      const opacity = phone ? smooth(clamp(turn * 2.6 - 1.3)) * (1 - smooth(clamp(back * 2.4))) : turn > 0 && back < 1 ? inFan : 0;
      this.pose(one, one.x, one.y, opacity, lift(WHEN_WORDED, k, worded), Math.round((1 - slot) * 2));
      one.votes.style.opacity = (fans * (1 - smooth(clamp(back * 2.5)))).toFixed(3);
    });
  }

  /** The third vote. Two claims stand on the floor with the same source. Support brings a claim nearer, and the lack of it sends it back. */
  private evidence(p: number, tilt: number, back: number): void {
    const { part, depth, phone, t, from } = this;
    const on = tilt > 0 && back < 1;
    part.depth.style.visibility = on ? "" : "hidden";
    if (!on) return this.castAnswers(p, false);
    const stays = 1 - smooth(clamp(back * 2.4));
    const shown = smooth(clamp(tilt * 2.6 - 1.5)) * stays;
    const weighed = span(p, t.weigh);
    const moved = smooth(clamp(weighed * 1.1 - 0.05));
    const [front, rear] = this.claims.map((claim, i) => {
      const scale = mix(...(i ? depth.rear : depth.front), moved);
      const x = depth.x[i]!;
      const y = depth.horizon + depth.slope * scale;
      const [yes, no] = [claim.yes, claim.no].map((answer) => Math.floor(score(answer, weighed) + 1e-6)) as [number, number];
      claim.answers[0].lastElementChild!.textContent = String(yes);
      claim.answers[1].lastElementChild!.textContent = String(no);
      const share = fillMeter(claim.meter, yes, no);
      claim.share.textContent = share === null ? "–" : `${share}%`;
      const left = x - (claim.w * scale) / 2;
      if (i) {
        claim.scale = scale;
        claim.left = left;
        claim.base = y + (back > 0 ? 0 : (1 - shown) * 46);
      } else {
        // The winning wording leaves the row, and its card opens to show the source and the votes.
        const opens = smooth(clamp(tilt * 2 - 0.7));
        const more = smooth(clamp(tilt * 2.6 - 1.3)).toFixed(3);
        claim.scale = mix(from.cardScale, scale, tilt);
        claim.left = mix(from.cardX, left, tilt);
        claim.base = mix(from.cardY, y - claim.h * scale, tilt) + claim.h * claim.scale;
        claim.sheet.style.bottom = `${((1 - opens) * claim.moreHeight).toFixed(1)}px`;
        for (const each of [...claim.more, claim.shadow]) each.style.opacity = more;
      }
      this.put(claim.el, claim.left, claim.base - claim.h, i ? shown : (phone ? smooth(clamp(tilt * 3 - 0.5)) : 1) * stays, ` scale(${claim.scale.toFixed(4)})`);
      return { x, y, scale };
    }) as [{ x: number; y: number; scale: number }, { x: number; y: number; scale: number }];

    // The line the wordings sat on swings round to run from far to near, under both claims. It widens as it comes closer.
    const [dx, dy] = [front.x - rear.x, front.y - rear.y];
    const near = [front.x + dx * (phone ? 0.07 : 0.2) - (phone ? front.scale * depth.width * 0.36 : depth.width * 0.34), front.y + (phone ? 38 : 24)] as const;
    const far = [rear.x - dx * (phone ? 0.1 : 0.34) + (phone ? 60 : 90), rear.y - Math.abs(dy) * (phone ? 0.1 : 0.34) - 26] as const;
    const swung = smooth(clamp((tilt - 0.25) / 0.5));
    const a = [mix(from.lineX, near[0], swung), mix(from.lineY, near[1], swung)] as const;
    const b = [mix(from.lineX + from.lineWidth, far[0], swung), mix(from.lineY, far[1], swung)] as const;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const [ux, uy] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    const at = (along: number, across: number) => `${(a[0] + ux * along - uy * across).toFixed(1)} ${(a[1] + uy * along + ux * across).toFixed(1)}`;
    const [tip, tipWide, wide, narrow] = [mix(12, 24, swung), mix(7, 12, swung), mix(1, 2.6, swung), mix(1, 0.7, swung)];
    part.rail.setAttribute("d", `M${at(0, 0)}L${at(tip, tipWide)}L${at(tip * 0.8, wide)}L${at(length, narrow)}L${at(length, -narrow)}L${at(tip * 0.8, -wide)}L${at(tip, -tipWide)}Z`);
    part.rail.style.opacity = stays.toFixed(3);
    this.put(part.supported, this.claims[0].left, front.y - this.claims[0].h * front.scale - 40, smooth(clamp(tilt * 3 - 2)) * stays);
    this.castAnswers(p, shown > 0.5);
  }

  /** The sentence under the picture, and the one arrow that turns up, then left, then toward the reader. A check mark closes the example. */
  private captions(p: number, turn: number, tilt: number, back: number): void {
    const { part, t } = this;
    const arrives = smooth(span(p, [t.rank[0] - 0.25, t.rank[0] + 0.05]));
    this.put(part.say, 0, (1 - arrives) * 30, arrives * (1 - smooth(span(p, [t.end[0], t.end[0] + 0.3]))));
    const done = smooth(clamp(back * 2 - 0.5));
    part.points.style.transform = `rotate(${(-90 * turn - 45 * tilt).toFixed(2)}deg) scale(${(1 + 0.18 * tilt - done).toFixed(3)})`;
    part.points.style.opacity = (1 - done).toFixed(3);
    part.done.style.transform = `scale(${(0.4 + 0.6 * done).toFixed(3)})`;
    part.done.style.opacity = done.toFixed(3);
    const first = (step: Span): Span => [step[0], step[0] + 0.22];
    const last = (step: Span): Span => [step[1] - 0.28, step[1]];
    const between = (from: Span, to: Span) => smooth(span(p, last(from))) * (1 - smooth(span(p, first(to))));
    const shown = [1 - smooth(span(p, first(t.turn))), between(t.turn, t.tilt), between(t.tilt, t.back), smooth(span(p, last(t.back)))] as const;
    this.put(part.caption0, 0, -(1 - shown[0]) * 22, shown[0]);
    this.put(part.caption1, (p < t.word[1] ? 1 : -1) * (1 - shown[1]) * 60, 0, shown[1]);
    this.put(part.caption2, 0, 0, shown[2], ` scale(${(p < t.weigh[1] ? 0.86 + 0.14 * shown[2] : 2 - shown[2]).toFixed(3)})`);
    this.put(part.caption3, 0, (1 - shown[3]) * 22, shown[3]);
  }

  private ending(p: number): void {
    const { part, t, final } = this;
    const e = span(p, [t.end[0] + 0.1, t.end[1] + 0.1]);
    this.put(part.end, 0, final.y, e > 0 ? 1 : 0, ` scale(${final.scale})`);
    this.cells.forEach((cell, i) => {
      const q = ease(clamp(e * 2 - i * 0.18));
      cell.style.opacity = q.toFixed(3);
      cell.style.transform = `translate(${((i % 2 ? 1 : -1) * (1 - q) * 70).toFixed(1)}px,${((i > 1 ? 1 : -1) * (1 - q) * 60).toFixed(1)}px) scale(${(0.4 + 0.6 * q).toFixed(3)})`;
    });
    this.axes.forEach((axis, i) => {
      const l = ease(clamp(e * 2.6 - 1 - i * 0.25));
      const k = (1 - l) * 44;
      axis.style.opacity = l.toFixed(3);
      axis.style.transform = `translate(${[0, k, k * 0.7][i]!.toFixed(1)}px,${[k, 0, -k * 0.7][i]!.toFixed(1)}px)`;
    });
    const named = smooth(clamp(e * 2 - 1));
    this.put(part.name, 0, final.y + final.gap + (1 - named) * 24, named);
  }

  // ---------- Votes in flight ----------

  /** A canvas of votes, cleared for this frame, or null when nothing is in flight. */
  private flight(key: "votes" | "answersCast", on: boolean): CanvasRenderingContext2D | null {
    if (!on && this.wiped[key]) return null;
    const canvas = this.part[key] as HTMLCanvasElement;
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    this.wiped[key] = !on;
    if (!on) return null;
    ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    ctx.fillStyle = "#242424";
    return ctx;
  }

  /** One vote: a small hexagon, a quarter as dark as the ink. */
  private vote(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, turn: number, opacity: number): void {
    ctx.globalAlpha = opacity * 0.26;
    ctx.beginPath();
    for (let k = 0; k < 6; k++) {
      const a = Math.PI / 6 + (k * Math.PI) / 3 + turn;
      ctx[k ? "lineTo" : "moveTo"](x + r * Math.cos(a), y + r * Math.sin(a));
    }
    ctx.closePath();
    ctx.fill();
  }

  /** Where votes come from: the arrow under the picture. */
  private get source(): readonly [number, number] {
    return [this.W / 2, this.H - this.sizes.captions + this.sizes.arrow / 2];
  }

  /** Votes on importance rise to their argument. Votes on wording come in from the right and move left. */
  private castVotes(p: number, on: boolean): void {
    const { W, view, phone, t } = this;
    const importance = p > t.rank[0] - 0.5 && p < t.rank[1];
    const wording = p > t.word[0] - 0.4 && p < t.word[1];
    const ctx = this.flight("votes", this.moving && on && (importance || wording));
    if (!ctx) return;
    // The canvas sits in the board, under its cards, and undoes the board's scale, so a vote passes behind the words.
    this.part.votes.style.transform = `scale(${(1 / view.scale).toFixed(5)}) translate(${(-view.x).toFixed(2)}px,${(-view.y).toFixed(2)}px)`;
    const [startX, startY] = this.source;
    const send = (item: Voted, one: Card, seed: number, u: number, air: number, up: boolean) => {
      if (!one.opacity) return;
      const x = view.x + (up ? one.x - 22 : one.x + one.w / 2) * view.scale;
      const y = view.y + (up ? one.y + 40 : one.y - 32) * view.scale;
      for (let k = 1; k <= item.votes; k++) {
        const q = (u - (k / item.votes) ** (1 / item.pace) + air) / air;
        if (q <= 0 || q >= 1) continue;
        const [r1, r2] = [scatter(k, seed), scatter(seed, k + 77)];
        const e = smooth(q);
        const bow = Math.sin(q * Math.PI);
        const atX = up ? mix(startX, x, 1 - (1 - e) ** 2.2) + bow * (r1 - 0.5) * 46 : mix(W + 30 + r1 * 120, x, e);
        const atY = up ? mix(startY, y, e ** 1.7) + (r2 - 0.5) * 34 * bow : mix(y - 14 - r2 * (phone ? 70 : 130), y, e ** 2.4);
        this.vote(ctx, atX, atY, mix(phone ? 7 : 9, 4.5, e) * (0.75 + r2 * 0.5), (1 - q) * (r1 - 0.5) * 3, Math.min(1, q * 5, (1 - q) * 7));
      }
    };
    const through = (step: Span) => (p - step[0]) / (step[1] - step[0]);
    if (importance) SIDES.forEach((side, i) => phone && i ? undefined : side.args.forEach((each, k) => send(each, this.card(each.id), i * 7 + k + 1, through(t.rank), 0.2, true)));
    else WORDINGS.forEach((each, k) => send(each, this.card(each.id), k + 31, through(t.word), 0.26, false));
    ctx.globalAlpha = 1;
  }

  /** Votes on the evidence go under a claim's card, to its Yes or its No. */
  private castAnswers(p: number, on: boolean): void {
    const { t, phone } = this;
    const ctx = this.flight("answersCast", this.moving && on && p < t.weigh[1]);
    if (!ctx) return;
    const u = (p - t.weigh[0]) / (t.weigh[1] - t.weigh[0]);
    const air = 0.22;
    const [startX, startY] = this.source;
    this.claims.forEach((claim, i) =>
      [claim.yes, claim.no].forEach((item, j) => {
        const answer = claim.answers[j]!;
        const x = claim.left + (answer.offsetLeft + 16) * claim.scale;
        const y = claim.base - (claim.h - answer.offsetTop - answer.offsetHeight / 2) * claim.scale;
        for (let k = 1; k <= item.votes; k++) {
          const q = (u - (k / item.votes) ** (1 / item.pace) + air) / air;
          if (q <= 0 || q >= 1) continue;
          const r = scatter(k, 50 + i * 2 + j);
          const e = smooth(q);
          const bow = Math.sin(q * Math.PI) * (r - 0.5);
          this.vote(ctx, mix(startX, x, e) + bow * 70, mix(startY, y, e) + bow * 30, mix(phone ? 7 : 9, 4 * claim.scale, e), (1 - q) * (r - 0.5) * 3, Math.min(1, q * 5, (1 - q) * 6));
        }
      }),
    );
    ctx.globalAlpha = 1;
  }
}
