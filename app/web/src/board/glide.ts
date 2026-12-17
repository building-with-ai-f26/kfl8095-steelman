// How a row opening or closing, or a column hiding or showing, moves the board
// without laying it out on every frame (M-15, A-04, A-08; the builder, Dec 16:
// "The animation between expanding and collapsing a row needs to be smoother").
//
// The board changes width in these moves, so every wording on it wraps anew.
// Easing the widths themselves made the browser wrap, lay out, and paint the
// whole board on each frame. glide() is the other way round, as Framer
// Motion's layout animations do it (from memory): the final layout is drawn
// once, and each part then plays from where it was to where it is with a
// transform, which the browser can move without laying out or painting again.
//
// There are two kinds of part:
// - A box with its own look and no words (a card, a column's panel, the fill
//   of its header) is scaled from its old size to its new one.
// - Anything with words or an icon in it is never stretched. It keeps its size
//   and only moves, undoing the scale of the box it's in. Words that wrap to
//   more room than they had are uncovered with a clip as their box grows.
// A plain wrapper with no look of its own isn't moved; the parts in it are.
//
// Only what's on screen, or close to it, moves. A row that's just outside the
// window both times moves as one piece, and one that's far outside both times
// doesn't move at all. Nothing is held after the end, so the layout is exactly
// the one the app draws without motion.

import { play } from "./motion.ts";
import type { Rect } from "./motion.ts";

/** A row: the piece that's moved whole, or left alone, when it's outside the window. */
const ROW = "[data-node]";
/** Parts moved as one piece although they change size: the keys are drawings of where the rows are, and a field holds words. */
const WHOLE = ".sm-hex-key, svg, img, input, textarea, select";
/** The tabs on a phone are pinned by a transform of their own (useSidesPin). */
const LEFT_ALONE = ".sm-sides";
/** A change smaller than this is none. */
const STILL_PX = 0.5;
/** How many straight pieces stand for the curve where a part undoes its box's scale: two for each of --sm-settle's own twenty. */
const PIECES = 40;
/** How far past a part its clip reaches on the sides that don't move, so that no shadow or letter is cut. */
const ROOM_PX = 30;

/** Where the board's parts were drawn: each element, and by name those React may draw anew (a card, its parts, a badge). */
export interface Drawn {
  rects: Map<Element, Rect>;
  names: Map<string, Rect>;
}

export interface Glided {
  animations: Animation[];
  /** The duration and the curve they share, for the wires, which go along (Wires.tsx). */
  timing: KeyframeAnimationOptions;
}

/** A part on its way: where it lies, and at each point of the move where it's drawn and how far it's stretched. */
interface Moving {
  lies: Rect;
  left: number[];
  top: number[];
  x: number[];
  y: number[];
  stretched: boolean;
}

/** Records where each part of the board is drawn now, mid-move included. What's in a row outside the window isn't needed. */
export function captureDrawn(board: Element): Drawn {
  const drawn: Drawn = { rects: new Map(), names: new Map() };
  const record = (element: Element) => {
    if (element.matches(LEFT_ALONE)) return;
    const rect = shownRect(element);
    if (!rect.width && !rect.height) return;
    drawn.rects.set(element, rect);
    const name = nameOf(element);
    if (name) drawn.names.set(name, rect);
    if (element.matches(WHOLE) || (element.matches(ROW) && !inWindow(rect))) return;
    for (const child of element.children) record(child);
  };
  for (const child of board.children) record(child);
  return drawn;
}

/**
 * Moves the board's parts from where they were drawn to where they lie now, all at once on one curve. Parts that
 * answer true to `apart` are left for the caller, with everything in them.
 */
export function glide(before: Drawn, board: Element, timing: { duration: number; easing: string }, apart: (element: Element) => boolean = () => false): Glided {
  const points = curvePoints(timing.easing);
  /** The board itself, which doesn't move. */
  const still: Moving = { lies: { left: 0, top: 0, width: 1, height: 1 }, left: points.map(() => 0), top: points.map(() => 0), x: points.map(() => 1), y: points.map(() => 1), stretched: false };
  const plays: { element: Element; keyframes: Keyframe[]; options: KeyframeAnimationOptions }[] = [];
  const wasAt = (element: Element): Rect | undefined => before.rects.get(element) ?? before.names.get(nameOf(element) ?? "");

  /** Plans one part's move inside the nearest moving part around it, and answers how it carries what's in it. */
  const move = (element: Element, was: Rect, lies: Rect, inside: Moving, stretch: boolean, pseudoElement?: string): Moving => {
    const style = window.getComputedStyle(element, pseudoElement);
    const [originX = 0, originY = 0] = style.transformOrigin.split(" ").map(parseFloat);
    const own = style.transform === "none" ? "" : ` ${style.transform}`;
    const moved: Moving = { lies, left: [], top: [], x: [], y: [], stretched: stretch };
    const steps = points.map((at, k) => {
      const left = mix(was.left, lies.left, at);
      const top = mix(was.top, lies.top, at);
      // How far it's stretched on screen, and then how far its own transform must stretch it inside its box.
      const x = stretch && lies.width ? Math.max(0.001, mix(was.width, lies.width, at) / lies.width) : 1;
      const y = stretch && lies.height ? Math.max(0.001, mix(was.height, lies.height, at) / lies.height) : 1;
      moved.left.push(left);
      moved.top.push(top);
      moved.x.push(x);
      moved.y.push(y);
      const scaleX = x / inside.x[k]!;
      const scaleY = y / inside.y[k]!;
      const dx = (left - inside.left[k]!) / inside.x[k]! - (lies.left - inside.lies.left) - originX * (1 - scaleX);
      const dy = (top - inside.top[k]!) / inside.y[k]! - (lies.top - inside.lies.top) - originY * (1 - scaleY);
      return `translate(${round(dx)}px, ${round(dy)}px) scale(${round(scaleX)}, ${round(scaleY)})${own}`;
    });
    // Inside a stretched box the way isn't straight, so it's played in short straight pieces.
    const keyframes = inside.stretched ? steps.map((transform) => ({ transform })) : [{ transform: steps[0]! }, { transform: steps.at(-1)! }];
    plays.push({ element, keyframes, options: { ...timing, ...(inside.stretched ? { easing: "linear" } : {}), ...(pseudoElement ? { pseudoElement } : {}) } });
    return moved;
  };

  /** Uncovers a part that has more room than it had, from its old size to its own. */
  const uncover = (element: Element, was: Rect, lies: Rect) => {
    const right = lies.width - was.width;
    const bottom = lies.height - was.height;
    if (right < STILL_PX && bottom < STILL_PX) return;
    const inset = (x: number, y: number) => `inset(-${ROOM_PX}px ${round(x)}px ${round(y)}px -${ROOM_PX}px)`;
    plays.push({ element, keyframes: [{ clipPath: inset(right > 0 ? right : -ROOM_PX, bottom > 0 ? bottom : -ROOM_PX) }, { clipPath: inset(right > 0 ? 0 : -ROOM_PX, bottom > 0 ? 0 : -ROOM_PX) }], options: timing });
  };

  const visit = (element: Element, inside: Moving) => {
    if (element.matches(LEFT_ALONE) || apart(element)) return;
    const lies = plain(element.getBoundingClientRect());
    if (!lies.width && !lies.height) return;
    let was = wasAt(element);
    let wrapsOld = false;
    if (!was) {
      // What was on screen before can be in a new wrapper. An unfolded row's track, which cuts off what's outside it,
      // comes along with its lead card. Any other wrapper stands still.
      const known = element.matches(WHOLE) ? undefined : [...element.querySelectorAll("*")].find((part) => !apart(part) && wasAt(part));
      if (!known) {
        // Something new isn't coming from anywhere, so it stands at its place, or goes along with the part it's in.
        if (inside.stretched) move(element, { ...lies, left: inside.left[0]! + lies.left - inside.lies.left, top: inside.top[0]! + lies.top - inside.lies.top }, lies, inside, false);
        return;
      }
      if (window.getComputedStyle(element).overflowX !== "auto") {
        for (const child of element.children) visit(child, inside);
        return;
      }
      const old = wasAt(known)!;
      const now = known.getBoundingClientRect();
      was = { left: lies.left + old.left - now.left, top: lies.top + old.top - now.top, width: lies.width, height: lies.height };
      wrapsOld = true;
    }
    const sameSize = Math.abs(was.width - lies.width) < STILL_PX && Math.abs(was.height - lies.height) < STILL_PX;
    const unmoved = Math.abs(was.left - inside.left[0]! - (lies.left - inside.lies.left)) < STILL_PX && Math.abs(was.top - inside.top[0]! - (lies.top - inside.lies.top)) < STILL_PX;
    if (sameSize && unmoved && !inside.stretched && !wrapsOld) return;
    if (element.matches(ROW)) {
      if (!near(was) && !near(lies)) return;
      // A row goes to its place as one piece, and on screen its parts make up what's left: the rest of their own move.
      const row = unmoved ? inside : move(element, was, lies, inside, false);
      if (inWindow(was) || inWindow(lies)) for (const child of element.children) visit(child, row);
      return;
    }
    const style = window.getComputedStyle(element);
    const picture = element instanceof HTMLCanvasElement;
    const words = !picture && (element.matches(WHOLE) || holdsWords(element) || cuts(style));
    if (!sameSize && !words && !picture && !looks(style)) {
      // A wrapper with no look of its own stands still, and so does its place for what's in it. A column's panel is
      // drawn by its ::before.
      const panel = window.getComputedStyle(element, "::before");
      if (panel.content !== "none" && panel.position === "absolute" && looks(panel)) move(element, within(was, panel), within(lies, panel), inside, true, "::before");
      for (const child of element.children) visit(child, inside);
      return;
    }
    const stretch = !sameSize && !words;
    const moved = sameSize && unmoved && !inside.stretched ? inside : move(element, was, lies, inside, stretch);
    if (words && !sameSize) uncover(element, was, lies);
    if (!words && !picture) for (const child of element.children) visit(child, moved);
  };
  for (const child of board.children) visit(child, still);

  // Everything is measured by now, so the board is laid out once.
  const animations = plays.map(({ element, keyframes, options }) => play(element, keyframes, options)).filter((animation): animation is Animation => animation !== null);
  return { animations, timing };
}

/** The curve's height at even steps through the move, read from the browser, which knows every easing. */
function curvePoints(easing: string): number[] {
  const effect = new KeyframeEffect(null, null, { duration: PIECES, easing, fill: "both" });
  const clock = new Animation(effect, document.timeline);
  return Array.from({ length: PIECES + 1 }, (_, step) => {
    clock.currentTime = step;
    return effect.getComputedTiming().progress ?? 0;
  });
}

/**
 * A name for a part React may draw anew: a card by its version, a part of a card by its card and its place in it, a
 * column or its strip by its option, and a row's badge, which is the stack's when folded and Fold back's when open.
 */
function nameOf(element: Element): string | null {
  const { card, option } = (element as HTMLElement).dataset ?? {};
  if (card) return `card:${card}`;
  if (option && element.matches(".sm-column, .sm-col-hidden")) return `option:${option}`;
  if (element.matches(".sm-stack-count, .sm-fold-count")) return `badge:${element.closest<HTMLElement>(ROW)?.dataset.node ?? ""}`;
  const around = element.closest<HTMLElement>("[data-card]");
  if (!around) return null;
  const path: string[] = [];
  for (let up: Element = element; up !== around; up = up.parentElement!) {
    const kind = up.classList[0] ?? up.tagName;
    const alike = [...up.parentElement!.children].filter((other) => (other.classList[0] ?? other.tagName) === kind);
    path.push(`${kind}${alike.indexOf(up)}`);
  }
  return `card:${around.dataset.card}/${path.join("/")}`;
}

/** Where an element is drawn, and only as much of it as a move still running has uncovered. */
function shownRect(element: Element): Rect {
  const rect = plain(element.getBoundingClientRect());
  if (!element.getAnimations().some((animation) => (animation.effect as KeyframeEffect).getKeyframes().some((keyframe) => "clipPath" in keyframe))) return rect;
  const [, right = 0, bottom = 0] = (/^inset\(([^)]*)\)/.exec(window.getComputedStyle(element).clipPath)?.[1] ?? "").split(" ").map(parseFloat);
  return { ...rect, width: rect.width - Math.max(0, right || 0), height: rect.height - Math.max(0, bottom || 0) };
}

/** Whether an element holds words of its own, or only parts that run in a line of text, which can't be moved alone. */
function holdsWords(element: Element): boolean {
  if ([...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim())) return true;
  const shown = [...element.children].map((child) => window.getComputedStyle(child).display).filter((display) => display !== "none");
  return shown.length > 0 && shown.every((display) => display === "inline");
}

/** Whether a style cuts off what doesn't fit, so that what's inside can't move out of it. An unfolded row's track scrolls instead. */
function cuts(style: CSSStyleDeclaration): boolean {
  return style.overflowX === "hidden" || style.overflowX === "clip";
}

/** Whether a style draws a box: a fill, an edge, or a shadow. */
function looks(style: CSSStyleDeclaration): boolean {
  return (
    style.backgroundColor !== "rgba(0, 0, 0, 0)" ||
    style.backgroundImage !== "none" ||
    style.boxShadow !== "none" ||
    [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].some((width) => parseFloat(width) > 0)
  );
}

/** The place of an absolutely positioned ::before inside its element. */
function within(rect: Rect, style: CSSStyleDeclaration): Rect {
  const [top, right, bottom, left] = [style.top, style.right, style.bottom, style.left].map((side) => parseFloat(side) || 0) as [number, number, number, number];
  return { left: rect.left + left, top: rect.top + top, width: rect.width - left - right, height: rect.height - top - bottom };
}

/** Whether a row is in the window or less than a window's height from it, so that a scroll during the move finds it moving too. */
function near(rect: Rect): boolean {
  return rect.top < 2 * window.innerHeight && rect.top + rect.height > -window.innerHeight;
}

function inWindow(rect: Rect): boolean {
  return rect.top < window.innerHeight && rect.top + rect.height > 0;
}

function plain({ left, top, width, height }: DOMRect): Rect {
  return { left, top, width, height };
}

function mix(from: number, to: number, at: number): number {
  return from + (to - from) * at;
}

function round(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}
