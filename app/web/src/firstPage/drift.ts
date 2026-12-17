// Moves the first page down by itself when nobody does anything for 5 seconds (M6-6, L-10). It scrolls the page as a
// reader would, so the story plays, slows where there's something to read, and stops at the example questions.
// The reader's own scroll, press, or key takes over at once, and the page doesn't move by itself again on that visit.

import { clamp } from "./story.ts";

const IDLE = 5000;
/** The speed comes and goes over about this long, in milliseconds. */
const SOFTEN = 450;
/** How close to its end it begins to slow, in screens. */
const NEAR = 0.3;

export interface Journey {
  /** The height of one screen, in pixels. */
  screen(): number;
  /** Where it ends, in pixels scrolled. */
  end(): number;
  /** Its speed at a place in the story, in screens a second. Both are in screens. */
  pace(at: number): number;
}

/** What a reader does with a page: before it moves, each makes it wait again, and afterwards each stops it. */
const TOUCHES = ["pointerdown", "touchstart", "wheel", "keydown"] as const;

export function drift({ screen, end, pace }: Journey): () => void {
  let timer = 0;
  let frame = 0;
  /** When the last frame was drawn, or 0 before the first. */
  let last = 0;
  let speed = 0;
  /** Where it has brought the page, to a fraction of a pixel. */
  let at = 0;
  let moving = false;

  function wait(): void {
    window.clearTimeout(timer);
    timer = window.setTimeout(start, IDLE);
  }
  function start(): void {
    // Someone who has scrolled is reading.
    if (window.scrollY > 0) return stop();
    // Someone going through the page by keyboard is in the middle of something.
    if (document.hidden || document.querySelector(":focus-visible")) return wait();
    moving = true;
    at = window.scrollY;
    last = 0;
    frame = requestAnimationFrame(move);
  }
  function move(now: number): void {
    const since = last === 0 ? 0 : clamp(now - last, 0, 50);
    last = now;
    const height = screen();
    const left = end() - at;
    if (left < 1) return stop();
    const wanted = pace(at / height) * clamp(left / height / NEAR, 0.05, 1);
    speed += (wanted - speed) * (1 - Math.exp(-since / SOFTEN));
    at = Math.min(end(), at + (speed * height * since) / 1000);
    window.scrollTo({ top: at, behavior: "instant" });
    frame = requestAnimationFrame(move);
  }
  function touched(): void {
    if (moving) stop();
    else wait();
  }
  /** A scroll that it didn't make is the reader's: the scroll bar, a link, or a restored place. */
  function scrolled(): void {
    if (Math.abs(window.scrollY - at) > 2) stop();
  }
  function moved(): void {
    if (!moving) wait();
  }
  function stop(): void {
    window.clearTimeout(timer);
    cancelAnimationFrame(frame);
    for (const touch of TOUCHES) window.removeEventListener(touch, touched, true);
    window.removeEventListener("pointermove", moved);
    window.removeEventListener("scroll", scrolled);
  }

  for (const touch of TOUCHES) window.addEventListener(touch, touched, { capture: true, passive: true });
  window.addEventListener("pointermove", moved, { passive: true });
  window.addEventListener("scroll", scrolled, { passive: true });
  if (window.scrollY > 0) stop();
  else wait();
  return stop;
}
