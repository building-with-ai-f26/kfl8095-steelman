// The wires and the hexagon texture on the board (A-01, B-07), as the
// prototype draws them (docs/prototype/source/steelman-refined.html, drawLinks
// and drawTexture): the prototype's `<svg class="sm-links">`, first in the
// scene, under everything else, with its own CSS. Both are decoration, hidden
// from screen readers and from the pointer, and neither moves the layout.
//
// They're drawn from what's on screen, so they're redrawn whenever it changes:
// after the board's own changes (new votes, rows unfolded, Update), when the
// scene changes size (a resize, a card opening, the phone layout), when
// anything inside it changes (a draft or an evidence form opening, History
// opening), and when an unfolded row is scrolled sideways. Each burst of
// changes is drawn once, once the browser has applied it, and a redraw of the
// same layout writes nothing.
//
// A move played with Web Animations (web/src/board/motion.ts, M-15) changes
// no attribute and no size, so none of the above sees it. While cards move,
// redrawWhile() redraws the wires on every animation frame until the moves
// finish, as the prototype's animateWires() does, so each wire stays on its
// card. When a row opens or closes, glideWires() knows where the wires start
// and end, so it draws them at their end and plays each from its start with a
// transform (glide.ts), as the cards do. The browser then moves the wires and
// the cards together, and draws and measures nothing on the way. The textures
// stay static, as the brief asks: they're painted once, at the final layout,
// when the last move ends, or before a glide starts. Under reduced motion
// there are no moves, so there's nothing to follow.

import { useLayoutEffect, useMemo, useRef } from "react";
import type { QueuedAction, ReaderView } from "@steelman/shared";
import { articulationShown, importanceShown } from "./display.ts";
import { paintInk } from "./ink.ts";
import { paintTextures } from "./Texture.tsx";
import type { TextureVotes } from "./Texture.tsx";
import { play, reducedMotion } from "./motion.ts";
import { isNarrow } from "./narrow.ts";
import type { Glided } from "./glide.ts";
import { stopRowMotion, trackRowMotion } from "./unfold.ts";
import { between, wireLayout, wireMoves, withPorts } from "./wires.ts";
import type { Box, WireColumn, WireLayout } from "./wires.ts";

const SVG = "http://www.w3.org/2000/svg";
/** The decoration itself, whose own redraws aren't changes to redraw for. */
const DECORATION = ".sm-links, canvas.sm-texture, .sm-hex-key";

/** Every Wires on the page: a redraw of its wires alone, for each frame of a move, and its usual full redraw. */
const mounted = new Set<{ scene: Element; textures(): void; follow(): void; redraw(): void }>();
/** The glide the wires are on, if any: its two ends, and one of its animations, which says how far along it is. A move that has to be measured ends it. */
let way: { svg: SVGSVGElement; from: WireLayout; to: WireLayout; clock: Animation } | null = null;
/** How many moves are still running. */
let moves = 0;
let frame = 0;

/**
 * Redraws the wires on every animation frame until the given animations finish or are cancelled, then redraws the
 * wires and the textures once more at the final layout. Nulls, which play() returns under reduced motion, are skipped.
 */
export function redrawWhile(animations: readonly (Animation | null)[]): void {
  const running = animations.filter((animation): animation is Animation => animation !== null);
  if (!running.length) return;
  way = null;
  moves += running.length;
  const ended = () => {
    moves -= 1;
    if (moves) return;
    window.cancelAnimationFrame(frame);
    frame = 0;
    way = null;
    for (const wires of mounted) wires.redraw();
  };
  for (const animation of running) void animation.finished.then(ended, ended);
  if (!frame) frame = window.requestAnimationFrame(tick);
}

/**
 * Plays a glide on the scene and takes its wires along. It runs once React has drawn the new layout. A row or a column
 * still moving stops first, so that the wires' end is measured with the layout the glide measures too; their start is
 * where they're drawn.
 */
export function glideWires(scene: HTMLElement, play: () => Glided): void {
  const svg = scene.querySelector<SVGSVGElement>(":scope > .sm-links");
  const last = svg && drawn.get(svg)?.wires;
  const from = last && way?.svg === svg ? between(way.from, way.to, way.clock.effect?.getComputedTiming().progress ?? 1) : last;
  stopRowMotion(null);
  const to = measureWires(scene);
  // The textures are painted for where everything is going, and glide there with their columns, so that nothing is
  // left to paint when the move ends. Under reduced motion the redraw after React's does it, as ever.
  if (!reducedMotion()) for (const wires of mounted) if (wires.scene === scene) wires.textures();
  const { animations, timing } = play();
  if (!svg || !from || !animations.length) return redrawWhile(animations);
  paintWires(svg, to);
  const moves = playWires(svg, scene, from, to.wires, timing);
  redrawWhile([...animations, ...moves]);
  trackRowMotion(moves);
  if (moves[0]) way = { svg, from, to: to.wires, clock: moves[0] };
}

/** Plays each wire and ring near the window from where it was drawn. One that wasn't there, or has no way there, fades in as the move ends. */
function playWires(svg: SVGSVGElement, scene: Element, from: WireLayout, to: WireLayout, timing: KeyframeAnimationOptions): Animation[] {
  const top = scene.getBoundingClientRect().top;
  const near = (y: number) => y + top > -window.innerHeight && y + top < 2 * window.innerHeight;
  const moves = wireMoves(from, to);
  const starts = withPorts(from);
  const lines = [...svg.querySelectorAll(":scope > path")];
  const rings = [...svg.querySelectorAll(":scope > circle")];
  const played: (Animation | null)[] = [];
  for (const [name, end] of withPorts(to)) {
    const line = end.d ? lines.shift() : undefined;
    const ring = end.port ? rings.shift() : undefined;
    if (end.port && !near(end.port.y) && !near(starts.get(name)?.port?.y ?? end.port.y)) continue;
    const move = moves.get(name)!;
    for (const [element, transform] of [[line, move.wire], [ring, move.ring]] as const) {
      if (element) played.push(play(element, transform ? [{ transform }, { transform: "none" }] : [{ opacity: 0 }, { opacity: 0, offset: 0.4 }, { opacity: 1 }], timing));
    }
  }
  return played.filter((animation): animation is Animation => animation !== null);
}

function tick(): void {
  frame = moves ? window.requestAnimationFrame(tick) : 0;
  for (const wires of mounted) wires.follow();
}

export function Wires({ view, mine }: { view: ReaderView; mine: readonly QueuedAction[] }) {
  const links = useRef<SVGSVGElement>(null);
  const votes = useMemo(() => votesOf(view, mine), [view, mine]);
  const latest = useRef(votes);
  latest.current = votes;
  const redraw = useRef(() => {});

  useLayoutEffect(() => {
    const svg = links.current!;
    const scene = svg.parentElement!;
    let pending = false;
    const draw = () => {
      pending = false;
      if (!svg.isConnected) return;
      // While the wires glide, they're drawn where they're going.
      if (way) return;
      paintWires(svg, measureWires(scene));
      // While cards move, the textures wait for the final layout (redrawWhile).
      if (!moves) paintTextures(scene, latest.current);
      inkOn(scene);
    };
    const schedule = () => {
      if (pending) return;
      pending = true;
      queueMicrotask(draw);
    };
    redraw.current = schedule;
    const wires = {
      scene,
      textures: () => paintTextures(scene, latest.current),
      follow: () => {
        if (!svg.isConnected) return;
        if (way) return;
        paintWires(svg, measureWires(scene));
        inkOn(scene);
      },
      redraw: schedule,
    };
    mounted.add(wires);
    const resized = new ResizeObserver(schedule);
    resized.observe(scene);
    const changed = new MutationObserver((records) => {
      if (records.some((record) => !decoration(record.target) && !pinning(record))) schedule();
    });
    changed.observe(scene, { subtree: true, childList: true, attributes: true, characterData: true });
    // An unfolded row's wordings scroll sideways: the wire stops at the row's edge, and the tone follows the wordings.
    const scrolled = (event: Event) => (event.target as Element).classList?.contains("sm-track") && schedule();
    scene.addEventListener("scroll", scrolled, { capture: true, passive: true });
    // The serif's arrival rewraps the wordings.
    void document.fonts?.ready.then(schedule);
    draw();
    return () => {
      mounted.delete(wires);
      redraw.current = () => {};
      resized.disconnect();
      changed.disconnect();
      scene.removeEventListener("scroll", scrolled, { capture: true });
    };
  }, []);
  // New votes change the texture even where nothing on screen moves.
  useLayoutEffect(() => redraw.current(), [votes]);

  return <svg ref={links} className="sm-links" aria-hidden="true" focusable="false" />;
}

/** Black or white ink, on a gradient canvas, for the wires and keys just drawn (G-02, ink.ts). */
function inkOn(scene: Element): void {
  const surface = scene.closest(".sm-surface");
  if (surface) paintInk(surface);
}

/**
 * The side tabs moving with the scroll (useSidesPin writes their transform and `.sm-pinned` each frame), which the
 * wires already measure past, so it isn't a change to redraw for.
 */
function pinning(record: MutationRecord): boolean {
  return (
    record.type === "attributes" &&
    (record.attributeName === "style" || record.attributeName === "class") &&
    record.target instanceof Element &&
    record.target.matches(".sm-board > .sm-sides")
  );
}

function decoration(node: Node): boolean {
  const element = node instanceof Element ? node : node.parentElement;
  return element?.closest(DECORATION) != null;
}

/** The votes the texture shows: what the board holds, with the reader's own not yet back. */
function votesOf(view: ReaderView, mine: readonly QueuedAction[]): TextureVotes {
  const importance = new Map<string, number>();
  for (const ids of Object.values(view.shown.arguments))
    for (const id of ids) {
      const argument = view.rows.arguments[id];
      if (argument) importance.set(id, importanceShown(argument, mine).score);
    }
  return {
    scores: [...importance.values()],
    importance: (argumentId) => importance.get(argumentId),
    articulation(versionId) {
      const version = view.rows.versions[versionId];
      return version ? articulationShown(version, mine).score : 0;
    },
  };
}

/** The wires as they're drawn, and the box they're drawn in. */
interface Drawing {
  viewBox: string;
  wires: WireLayout;
}

/** What the wires last drew, so a redraw of the same layout writes nothing, and a glide starts from it. */
const drawn = new WeakMap<SVGSVGElement, Drawing>();

/** Measures the question, the columns on screen, and their rows, and answers the wires between them. */
function measureWires(scene: HTMLElement): Drawing {
  const origin = scene.getBoundingClientRect();
  const rect = (element: Element): Box => {
    const b = element.getBoundingClientRect();
    return { x: b.left - origin.left, y: b.top - origin.top, w: b.width, h: b.height };
  };
  const question = scene.querySelector(".sm-head");
  // A column that isn't shown (the other side, on a phone) has no wire. A hidden column's strip (M3d-6) has one to its
  // head, as the prototype's drawLinks draws it.
  const columns: WireColumn[] = [...scene.querySelectorAll<HTMLElement>(".sm-board .sm-column, .sm-board .sm-col-hidden")]
    .filter((column) => column.offsetParent !== null)
    .flatMap((column) => {
      const head = column.querySelector(".sm-column-head");
      if (!head) return [];
      const rows = [...column.querySelectorAll<HTMLElement>("[data-node]")].flatMap((node) => {
        const card = node.querySelector(".sm-card");
        const wrap = node.querySelector(".sm-card-wrap");
        return card ? [{ id: node.dataset.node!, card: rect(card), ...(wrap ? { edge: rect(wrap).x } : {}) }] : [];
      });
      // The option being named has no ID yet.
      return [{ id: column.dataset.option ?? "new", head: rect(head), rows }];
    });
  const narrow = isNarrow();
  // The side tabs, when they show (M3d-48): measured where the bar rests, without the shift that pins it to the top
  // of the window (useSidesPin), so the branches stay still while the board scrolls under it.
  const bar = narrow ? scene.querySelector<HTMLElement>(".sm-board > .sm-sides") : null;
  const sides =
    bar && bar.offsetParent !== null
      ? {
          top: rect(bar).y - new DOMMatrix(getComputedStyle(bar).transform).m42,
          tabs: [...bar.querySelectorAll<HTMLElement>('[role="tab"]')].map((tab) => {
            const t = rect(tab);
            return { id: (tab.getAttribute("aria-controls") ?? "").replace(/^sm-col-/, ""), x: t.x + t.w / 2, chosen: tab.getAttribute("aria-selected") === "true" };
          }),
        }
      : undefined;
  return { viewBox: `0 0 ${origin.width} ${origin.height}`, wires: question ? wireLayout(rect(question), columns, narrow, sides) : { paths: [], ports: [] } };
}

/** Draws the wires, or writes nothing when they're the ones it drew last. */
function paintWires(svg: SVGSVGElement, drawing: Drawing): void {
  const { viewBox, wires } = drawing;
  const { paths, ports } = wires;
  const was = drawn.get(svg);
  drawn.set(svg, drawing);
  if (was && JSON.stringify(was) === JSON.stringify(drawing)) return;
  svg.setAttribute("viewBox", viewBox);
  const element = (name: string, attributes: Record<string, string | number>) => {
    const made = document.createElementNS(SVG, name);
    for (const [attribute, value] of Object.entries(attributes)) made.setAttribute(attribute, String(value));
    return made;
  };
  // In the prototype's order, which decides what's drawn over what: the question's circle, then each wire with the
  // circle at its far end (a spine has none). A tab's branch has its ring at the tab's top.
  const circle = (k: number) => element("circle", { cx: ports[k]!.x, cy: ports[k]!.y, r: 3 });
  let next = 1;
  const parts = ports.length ? [circle(0)] : [];
  for (const path of paths) {
    parts.push(element("path", { d: path.d, "data-to": path.to }));
    if (!path.to.startsWith("spine:")) parts.push(circle(next++));
  }
  svg.replaceChildren(...parts);
}
