// The width at which the board shows one side at a time under the side tabs
// (M-03, M3d-48): 860 px and narrower, the same width as the prototype's
// stylesheet, which the app reads (docs/prototype/source/steelman-refined.html).
// The tabs, the hidden columns, the wires, the tour, and the Settings button
// all switch here, so they always agree with what the stylesheet draws.

import { useEffect } from "react";
import type { RefObject } from "react";

/** The media query for the narrow board. */
export const NARROW_QUERY = "(max-width: 860px)";

/** Whether the window is narrow enough for one side at a time. */
export function isNarrow(): boolean {
  return window.matchMedia(NARROW_QUERY).matches;
}

/**
 * Pins the side tabs to the top of the window while their side scrolls under them, as the prototype's placeSides does
 * (M3d-48): the bar moves down by a transform, never past the board's foot, and carries `.sm-pinned` (the prototype's
 * deeper shadow) while it's moved. A transform, not `position: sticky`, so the wires can still measure where the bar
 * rests and keep its branches still. `app.css` keeps the bar's height, which this measures into --sm-sides-h, clear in
 * the page's scroll padding, so what the browser scrolls to stops below the pinned bar.
 */
export function useSidesPin(scene: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    let frame = 0;
    const place = () => {
      frame = 0;
      const bar = scene.current?.querySelector<HTMLElement>(".sm-board > .sm-sides");
      const board = bar?.parentElement;
      if (!bar || !board) return;
      // The bar's height, for the page's scroll padding (app.css): a long side name makes it taller (the class
      // simulation, Dec 17).
      const height = `${bar.offsetHeight}px`;
      if (bar.offsetParent !== null && document.documentElement.style.getPropertyValue("--sm-sides-h") !== height) document.documentElement.style.setProperty("--sm-sides-h", height);
      const was = new DOMMatrix(getComputedStyle(bar).transform).m42;
      let shift = 0;
      if (bar.offsetParent !== null) {
        const r = bar.getBoundingClientRect();
        const top = r.top - was;
        shift = Math.max(0, Math.min(-top, board.getBoundingClientRect().bottom - (r.bottom - was) - 8));
      }
      if (Math.abs(shift - was) < 0.5 && bar.classList.contains("sm-pinned") === shift > 0) return;
      bar.style.transform = shift ? `translateY(${shift}px)` : "";
      bar.classList.toggle("sm-pinned", shift > 0);
    };
    const later = () => {
      if (!frame) frame = window.requestAnimationFrame(place);
    };
    place();
    window.addEventListener("scroll", later, { passive: true });
    window.addEventListener("resize", later);
    const resized = new ResizeObserver(later);
    if (scene.current) resized.observe(scene.current);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", later);
      window.removeEventListener("resize", later);
      resized.disconnect();
    };
  }, [scene]);
}
