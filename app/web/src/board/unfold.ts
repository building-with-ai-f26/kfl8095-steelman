// Rows unfold and fold, and card details open and close (M3d-5; A-04, A-02,
// M-15), ported from the prototype's render() kinds 'unfold', 'fold' and
// 'detail', and its foldOut and collapseOut
// (docs/prototype/source/steelman-refined.html).
//
// Compare and Fold draw the new layout at once, and glide() (glide.ts) plays
// the board from where it was to there: the columns and cards change width
// and the rows make room with transforms, so the browser lays the board out
// once and not on every frame (the builder, Dec 16: "It feels choppy"). As
// the row opens, each other version, its vote with it, slides out from the
// lead card's x, 45 ms after the one before it. The fan copies macOS stacks,
// which fan out from where they sit (from memory): a version shows only to
// the right of the lead card, as if it came out from under it. Fold closes the
// row at once, so that every control and the screen reader see the folded row;
// an inert copy of the versions, drawn where they were, goes with the lead
// card, slides back under it, and fades, and then leaves the page. All of a
// fold's parts start together and end together, so it reads as one motion.
// Opening takes --sm-slow, and closing takes --sm-fast less, as Material
// Design makes a collapse quicker than an expand (from memory).
//
// A card's details ease their height open; closing hides the real reveal at
// once, as today, and an inert copy beside it eases shut. The disclosure
// copies GOV.UK's Details component (checked live): the control keeps the
// focus and says whether it's open, and nothing else is announced, so focus
// and the spoken sentence stay what they are today.
//
// Unlike the prototype, nothing that a screen reader or an accessibility check
// reads fades: a half-faded wording would fail a contrast check. Only the
// copies, which are hidden from both, fade. Every animation goes through
// motion.ts's play(), so nothing plays and nothing is copied under reduced
// motion, and none holds its end, so each ends in exactly the layout the app
// draws without motion. Only the reader's own Compare, Fold, and a card's
// wording or chevron animate: the tour, a link, History, and Strongest case
// open rows and cards at once, as today.
//
// Hiding a column (M3d-6, A-08, M-15) glides the same way, on --sm-slow and
// --sm-settle: the reader's own Hide this column, Show only this column, and a
// strip's click move the columns from where they were to where boardColumns()
// puts them, each new strip fades in, and a column that comes back is
// uncovered from its strip. No card crosses a column. The same stop cancels it.

import { captureDrawn, glide } from "./glide.ts";
import type { Drawn, Glided } from "./glide.ts";
import { curve, duration, play, reducedMotion } from "./motion.ts";
import type { Rect } from "./motion.ts";

/** How long each version waits after the one before it, as the prototype's unfold does. */
export const UNFOLD_STAGGER_MS = 45;
/** The most turns the stagger takes after the first version, so that the last version on a long row starts within 270 ms. */
const MOST_TURNS = 6;
/** How far past each version the clip reaches, so that its shadow is never cut. */
const SHADOW_PX = 24;
const NO_CLIP = `inset(-${SHADOW_PX}px)`;

/** What a row toggle needs from the screen as it was, before React draws the new one. */
export interface RowToggle {
  /** The row that unfolds, if any. */
  unfolding: string | null;
  /** The row that folds, if any: the one open until now. */
  folding: string | null;
  /** Where every part of the board is drawn now, mid-motion included. */
  drawn: Drawn;
  /** The unfolding row's lead card as it's drawn now, which the row's axis grows from. */
  lead: Rect | null;
  /** The folding row's versions, copied where they're drawn now, with how far each slides to reach the lead card, and the lead card's place. */
  copy: { box: HTMLElement; slides: { element: HTMLElement; dx: number }[]; lead: Rect } | null;
}

/** What a column hiding or showing needs from the screen as it was. */
export interface ColumnsWere {
  drawn: Drawn;
  /** Each strip that's on the board now, by its option. */
  strips: Map<string, Rect>;
}

/** The animations the last toggle started, which the next toggle, or Update, stops first. */
let running: Animation[] = [];

/** Stops a row's unfold or fold still running, and takes away any copy still folding. Update calls it before it measures. */
export function stopRowMotion(scene: ParentNode | null): void {
  for (const animation of running) animation.cancel();
  running = [];
  scene?.querySelector(":scope > .sm-folding-layer")?.replaceChildren();
}

/** Adds the wires' part of a toggle (Wires.tsx), so that what stops the rows stops the wires. */
export function trackRowMotion(animations: readonly Animation[]): void {
  running.push(...animations);
}

/**
 * Records the screen as it's drawn before a row unfolds or folds: every part of the board, and a copy of the folding
 * row's versions. Answers null under reduced motion, when nothing moves.
 */
export function beforeToggle(scene: HTMLElement, open: string | null, id: string): RowToggle | null {
  if (reducedMotion()) return null;
  const board = scene.querySelector<HTMLElement>(".sm-board");
  if (!board) return null;
  const unfolding = open === id ? null : id;
  const opening = unfolding ? rowOf(scene, unfolding) : null;
  const closing = open ? rowOf(scene, open) : null;
  return { unfolding, folding: open, drawn: captureDrawn(board), lead: (opening && leadOf(opening)?.getBoundingClientRect()) ?? null, copy: closing ? copyTrack(scene, closing) : null };
}

/**
 * Plays the toggle once React has drawn it, and answers the glide, for Wires' glideWires(). The new layout is measured
 * before anything plays, and every first frame is the screen as it was drawn before.
 */
export function playToggle(scene: HTMLElement, toggle: RowToggle): Glided {
  stopRowMotion(null);
  // A row unfolding again takes its folding copy away at once.
  const layer = scene.querySelector<HTMLElement>(":scope > .sm-folding-layer");
  layer?.replaceChildren();
  const board = scene.querySelector<HTMLElement>(".sm-board");
  if (!board) return { animations: [], timing: {} };
  const slow = duration("slow", board);
  const timing = { duration: toggle.unfolding ? slow : slow - duration("fast", board), easing: curve("ease", board) };

  // What slides out of the lead card, and where from, measured in the new layout.
  const opened = toggle.unfolding ? rowOf(scene, toggle.unfolding) : null;
  const track = opened?.querySelector<HTMLElement>(":scope > .sm-card-wrap > .sm-track");
  const lead = track?.querySelector<HTMLElement>(":scope > .sm-version-face");
  const fan = track && lead ? [...track.children].slice(2).map((element) => ({ element, now: element.getBoundingClientRect() })) : [];
  const box = lead?.getBoundingClientRect();
  const votes = [...(track?.querySelectorAll<HTMLElement>(":scope > .sm-version-vote > .sm-vote") ?? [])].map((element) => ({ element, top: element.getBoundingClientRect().top }));
  const home = toggle.copy && toggle.folding ? rowOf(scene, toggle.folding) : null;
  const leadNow = home ? leadOf(home)?.getBoundingClientRect() : null;

  // The parts below are in a row that moves as one piece, so each plays only what its row doesn't (glide.ts).
  const shift = (row: HTMLElement | null) => {
    const was = row && toggle.drawn.rects.get(row);
    const now = row?.getBoundingClientRect();
    return was && now ? { x: was.left - now.left, y: was.top - now.top } : { x: 0, y: 0 };
  };
  const openedBy = shift(opened);
  const homeBy = shift(home);
  // The unfolding row's axis is uncovered from the lead card's old width as the column widens. It has no transform of
  // its own, which would change where Fold back is placed, so the badge on Fold back glides by itself, from the stack's. It
  // has a clip too, which cuts nothing: the browser plays a clip a frame behind a lone transform, and the axis's own clip
  // must not cut the badge.
  const axis = opened?.querySelector<HTMLElement>(":scope > .sm-track-axis");
  const badge = axis?.querySelector<HTMLElement>(".sm-fold-count");
  const axisNow = axis?.getBoundingClientRect();
  const badgeNow = badge?.getBoundingClientRect();
  const stack = toggle.drawn.names.get(`badge:${toggle.unfolding}`);
  // The sheets of a folding row's stack, which weren't drawn, stay behind the lead card's right edge as it widens.
  const sheets = home ? [...home.querySelectorAll(":scope > .sm-card-wrap > .sm-stack-button > span")] : [];
  const apart = new Set<Element | null | undefined>([axis, ...sheets, ...fan.map(({ element }) => element)]);

  const glided = glide(toggle.drawn, board, timing, (element) => apart.has(element));
  const started: (Animation | null)[] = [...glided.animations];
  if (axis && axisNow?.width && toggle.lead) {
    const clip = (right: number) => `inset(-${SHADOW_PX}px ${round(right - SHADOW_PX)}px -100vh -${SHADOW_PX}px)`;
    started.push(play(axis, [{ clipPath: clip(Math.max(0, axisNow.width - toggle.lead.width)) }, { clipPath: clip(0) }], timing));
  }
  if (badge && badgeNow && stack) started.push(play(badge, [{ transform: `translate(${round(stack.left - badgeNow.left - openedBy.x)}px, ${round(stack.top - badgeNow.top - openedBy.y)}px)`, clipPath: NO_CLIP }, { transform: "none", clipPath: NO_CLIP }], timing));

  if (toggle.copy && leadNow) {
    const { left, top, width } = toggle.copy.lead;
    for (const sheet of sheets) started.push(play(sheet, [{ transform: `translate(${round(left + width - leadNow.left - leadNow.width - homeBy.x)}px, ${round(top - leadNow.top - homeBy.y)}px)` }, { transform: "none" }], timing));
  }

  // The versions slide out from the lead card's x, each clipped to the right of the lead card, as if it came out from
  // under it. The lead card, above the others (their z-index is 2), lies over them until they're out.
  if (lead && box) {
    fan.forEach(({ element, now }, index) => {
      const turn = Math.min(Math.floor(index / 2), MOST_TURNS);
      const each: KeyframeAnimationOptions = { duration: slow, easing: timing.easing, delay: turn * UNFOLD_STAGGER_MS, fill: "backwards" };
      started.push(play(element, [{ transform: `translateX(${round(box.left - now.left)}px)` }, { transform: "none" }], each));
      // A version taller than the lead card was is cut at the lead card's foot, so that it doesn't show below it.
      const below = now.height - (toggle.lead?.height ?? now.height);
      started.push(play(element, [{ clipPath: `inset(-${SHADOW_PX}px -${SHADOW_PX}px ${round(below > 0 ? below : -SHADOW_PX)}px ${round(box.width)}px)` }, { clipPath: NO_CLIP }], each));
    });
    // The votes over the versions come up from under the cards' top edge.
    for (const { element, top } of votes) started.push(play(element, [{ transform: `translateY(${round(box.top - top)}px)` }, { transform: "none" }], timing));
    if (fan.length) started.push(play(lead, [{ zIndex: 3 }, { zIndex: 3 }], timing));
  }

  // The folding row's copy goes with the lead card while each version slides back under it and fades.
  if (toggle.copy && layer) started.push(...foldCopy(layer, toggle.copy, leadNow ? { x: leadNow.left - toggle.copy.lead.left, y: leadNow.top - toggle.copy.lead.top } : { x: 0, y: 0 }, timing));

  running = started.filter((animation): animation is Animation => animation !== null);
  return { ...glided, animations: running };
}

/**
 * Records the board as it's drawn now, mid-motion included, before the reader hides or shows a column (M3d-6). Answers
 * null under reduced motion, when nothing moves.
 */
export function beforeColumns(scene: HTMLElement): ColumnsWere | null {
  if (reducedMotion()) return null;
  const board = scene.querySelector<HTMLElement>(".sm-board");
  if (!board) return null;
  return { drawn: captureDrawn(board), strips: new Map([...board.querySelectorAll<HTMLElement>(":scope > .sm-col-hidden")].map((strip) => [strip.dataset.option!, strip.getBoundingClientRect()])) };
}

/**
 * Plays a column hiding or showing once React has drawn it: the board glides from the columns drawn before to the ones
 * drawn now, on --sm-slow and --sm-settle. Each strip just drawn fades in, and a column that comes back is uncovered
 * from its strip. Answers the glide, for Wires' glideWires().
 */
export function playColumns(scene: HTMLElement, were: ColumnsWere, strips: readonly string[]): Glided {
  stopRowMotion(null);
  const board = scene.querySelector<HTMLElement>(".sm-board");
  if (!board) return { animations: [], timing: {} };
  const timing = { duration: duration("slow", board), easing: curve("settle", board) };
  const back = [...board.querySelectorAll<HTMLElement>(":scope > .sm-column")].flatMap((column) => {
    const strip = were.strips.get(column.dataset.option ?? "");
    return strip ? [{ column, strip, now: column.getBoundingClientRect() }] : [];
  });
  const glided = glide(were.drawn, board, timing, (element) => back.some(({ column }) => column === element));
  const started: (Animation | null)[] = [...glided.animations];
  for (const { column, strip, now } of back) {
    const edge = `-${SHADOW_PX}px`;
    started.push(play(column, [{ transform: `translateX(${round(strip.left - now.left)}px)` }, { transform: "none" }], timing));
    started.push(play(column, [{ clipPath: `inset(${edge} ${round(now.width - strip.width)}px ${edge} ${edge})` }, { clipPath: `inset(${edge} 0px ${edge} ${edge})` }], timing));
  }
  for (const option of strips) {
    const hidden = board.querySelector<HTMLElement>(`:scope > .sm-col-hidden[data-option="${CSS.escape(option)}"]`);
    if (hidden) started.push(play(hidden, [{ opacity: 0 }, { opacity: 1 }], { duration: duration("medium", board) }));
  }
  running = started.filter((animation): animation is Animation => animation !== null);
  return { ...glided, animations: running };
}

/**
 * Copies the folding row's versions after its lead, as drawn now, into a box where its track was, which clips them as
 * the track did. The copy keeps their look and drops every id, data and ARIA attribute, so no lookup by row, card, or
 * name finds it, and the layer it goes in is hidden from screen readers and the cursor.
 */
function copyTrack(scene: HTMLElement, node: HTMLElement): RowToggle["copy"] {
  const track = node.querySelector<HTMLElement>(":scope > .sm-card-wrap > .sm-track");
  const layer = scene.querySelector<HTMLElement>(":scope > .sm-folding-layer");
  const lead = track?.querySelector<HTMLElement>(":scope > .sm-version-face");
  if (!track || !layer || !lead) return null;
  const origin = layer.getBoundingClientRect();
  const clip = track.getBoundingClientRect();
  const { left: x, top, width, height } = lead.getBoundingClientRect();
  const box = document.createElement("div");
  box.className = "sm-folding-track";
  place(box, { left: clip.left - origin.left, top: clip.top - origin.top, width: clip.width, height: clip.height });
  const slides: { element: HTMLElement; dx: number }[] = [];
  for (const child of [...track.children].slice(2)) {
    const rect = child.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    const element = strip(child.cloneNode(true) as HTMLElement);
    place(element, { left: rect.left - clip.left, top: rect.top - clip.top, width: rect.width, height: rect.height });
    box.append(element);
    slides.push({ element, dx: round(x - rect.left) });
  }
  return slides.length ? { box, slides, lead: { left: x, top, width, height } } : null;
}

/** Plays the fold on the copy: it goes as far as the lead card does, while each version slides to the lead card's x and fades. It leaves the page once all have. */
function foldCopy(layer: HTMLElement, copy: NonNullable<RowToggle["copy"]>, by: { x: number; y: number }, timing: { duration: number; easing: string }): Animation[] {
  layer.append(copy.box);
  const animations = [play(copy.box, [{ transform: "none" }, { transform: `translate(${round(by.x)}px, ${round(by.y)}px)` }], timing)];
  for (const { element, dx } of copy.slides) {
    // At rest it's already gone, so that nothing flashes between its end and its removal.
    element.style.opacity = "0";
    animations.push(play(element, [{ transform: "none", opacity: 1 }, { transform: `translateX(${dx}px)`, opacity: 0 }], timing));
  }
  const started = animations.filter((animation): animation is Animation => animation !== null);
  removeAfter(copy.box, started, timing.duration);
  return started;
}

/**
 * Copies a card's open details, before they close, for the copy that eases shut beside the real ones. Answers null
 * under reduced motion, or when the card's details aren't open on screen.
 */
export function holdReveal(scene: HTMLElement, versionId: string): { versionId: string; copy: HTMLElement; height: number } | null {
  if (reducedMotion()) return null;
  const reveal = document.getElementById(`sm-reveal-${versionId}`);
  if (!reveal || reveal.hidden || !scene.contains(reveal)) return null;
  const height = reveal.getBoundingClientRect().height;
  if (!height) return null;
  const copy = strip(reveal.cloneNode(true) as HTMLElement);
  copy.classList.add("sm-folding-reveal", "ph-no-capture");
  copy.setAttribute("aria-hidden", "true");
  copy.setAttribute("inert", "");
  return { versionId, copy, height };
}

/**
 * Plays a card's details opening, its reveal's height from nothing to its own, and the copy of the ones closing,
 * beside its real reveal, which is already hidden, from their height to nothing. Answers the animations.
 */
export function playReveal(scene: HTMLElement, opened: string | null, closing: ReturnType<typeof holdReveal>): Animation[] {
  const started: Animation[] = [];
  const medium = duration("medium", scene);
  // The browser can draw a frame a fraction of a millisecond before an animation starts. Without a backwards fill,
  // the details were drawn at full height in that frame and cut short in the next, so a control in them could vanish
  // between a press and its release, and the click was lost (seen in CI on Dec 14). The fill holds the first height.
  const timing = { duration: medium, fill: "backwards" } as const;
  if (closing) {
    const real = document.getElementById(`sm-reveal-${closing.versionId}`);
    if (real && real.hidden && scene.contains(real)) {
      real.after(closing.copy);
      closing.copy.style.height = "0px";
      const shut = play(closing.copy, [{ height: `${closing.height}px` }, { height: "0px" }], timing);
      if (shut) started.push(shut);
      removeAfter(closing.copy, shut ? [shut] : [], medium);
    }
  }
  const reveal = opened ? document.getElementById(`sm-reveal-${opened}`) : null;
  if (reveal && !reveal.hidden && scene.contains(reveal)) {
    const height = reveal.getBoundingClientRect().height;
    const grow = play(reveal, [{ height: "0px" }, { height: `${height}px` }], timing);
    if (grow) started.push(grow);
  }
  return started;
}

/** Takes a copy off the page once its animations end, or a second after they would have, as in a tab in the background. */
function removeAfter(element: HTMLElement, animations: Animation[], ms: number): void {
  let done = false;
  const end = () => {
    if (done) return;
    done = true;
    window.clearTimeout(timer);
    element.remove();
  };
  const timer = window.setTimeout(end, ms + 1000);
  void Promise.all(animations.map((animation) => animation.finished)).then(end, end);
}

/** Drops every attribute that names an element or takes the cursor, from the copy and everything in it (settle.ts uses it too). */
export function strip(copy: HTMLElement): HTMLElement {
  for (const element of [copy, ...copy.querySelectorAll("*")]) {
    for (const { name } of [...element.attributes]) {
      if (name === "id" || name === "for" || name === "name" || name === "tabindex" || name.startsWith("data-") || name.startsWith("aria-")) element.removeAttribute(name);
    }
  }
  copy.classList.remove("sm-arrived", "sm-commenting");
  return copy;
}

/** Draws a copy at a rect in its layer's own pixels. */
export function place(element: HTMLElement, rect: Rect): void {
  Object.assign(element.style, { position: "absolute", boxSizing: "border-box", margin: "0", left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
}

function rowOf(scene: ParentNode, argument: string): HTMLElement | null {
  return scene.querySelector<HTMLElement>(`.sm-idea[data-node="${CSS.escape(argument)}"]`);
}

/** A row's lead card: the first version in its track when it's unfolded, or its own card when it's folded. */
function leadOf(node: HTMLElement): HTMLElement | null {
  return node.querySelector<HTMLElement>(":scope > .sm-card-wrap > .sm-track > .sm-version-face") ?? node.querySelector<HTMLElement>(":scope > .sm-card-wrap > .sm-card[data-card]");
}

function round(px: number): number {
  return Math.round(px * 100) / 100;
}
