// Turns the list of example questions behind the black box on the first page (M6-5, L-10). The list is drawn twice,
// in ink on the page and in white inside the box, and both move together, so a question changes color as it passes the
// box's edge. The browser's own transitions do the moving, so nothing runs between turns.

import { COPIES, home } from "./questions.ts";

/** How long each question stands in the box, and how long the next one takes to get there, in milliseconds. */
const EVERY = 1700;
const TURN = 480;
/** The first time it comes into sight, it runs past this many questions and slows to a stop. */
const RUN = { rows: 8, takes: 1700 };
/** The space between a question and the edge of its box, in pixels. */
const PAD = { x: 26, y: 15 };

export interface Wheel {
  play(on: boolean): void;
  stop(): void;
}

export function wheel(host: HTMLElement, count: number): Wheel {
  const rows = [...host.querySelectorAll<HTMLElement>(".lens li")];
  let at = count;
  let on = true;
  let inSight = false;
  let started = false;
  let timer = 0;

  /** Cuts the box to the question in it. */
  function fit(): void {
    // The lines of words themselves: the parts they're in are as wide as the page.
    const lines = [...rows[at]!.children].flatMap((part) => {
      const words = document.createRange();
      words.selectNodeContents(part);
      return [...words.getClientRects()];
    });
    if (lines.length === 0) return;
    const wide = Math.max(...lines.map((line) => line.right)) - Math.min(...lines.map((line) => line.left));
    const tall = Math.max(...lines.map((line) => line.bottom)) - Math.min(...lines.map((line) => line.top));
    host.style.setProperty("--box-x", `${Math.max(0, (host.offsetWidth - wide) / 2 - PAD.x).toFixed(1)}px`);
    host.style.setProperty("--box-y", `${((host.offsetHeight - tall) / 2 - PAD.y).toFixed(1)}px`);
  }
  function show(row: number, takes: number): void {
    at = row;
    host.dataset.row = String(row);
    host.style.setProperty("--takes", `${takes}ms`);
    host.style.setProperty("--up", `${(-((row + 0.5) / (count * COPIES)) * 100).toFixed(4)}%`);
    fit();
  }
  function turn(): void {
    if (home(at, count) !== at) {
      show(home(at, count), 0);
      // The browser has to draw the move there before the next one, or it would join them into one long turn.
      void host.offsetHeight;
    }
    const { rows: past, takes } = started ? { rows: 1, takes: TURN } : RUN;
    started = true;
    show(at + past, takes);
    timer = window.setTimeout(turn, takes - TURN + EVERY);
  }
  function follow(): void {
    window.clearTimeout(timer);
    if (on && inSight && !document.hidden) timer = window.setTimeout(turn, started ? EVERY - TURN : 250);
  }

  const watching = new IntersectionObserver(([entry]) => {
    inSight = entry!.isIntersecting;
    follow();
  }, { threshold: 0.6 });
  const refit = () => show(at, 0);
  const sizes = new ResizeObserver(refit);
  show(at, 0);
  watching.observe(host);
  sizes.observe(host);
  document.addEventListener("visibilitychange", follow);
  document.fonts.addEventListener("loadingdone", refit);
  return {
    play(next) {
      on = next;
      follow();
    },
    stop() {
      window.clearTimeout(timer);
      watching.disconnect();
      sizes.disconnect();
      document.removeEventListener("visibilitychange", follow);
      document.fonts.removeEventListener("loadingdone", refit);
    },
  };
}
