// Plays the first page's story (M6-2 and M6-3, L-10). The browser's own scrolling stays in charge: one stage is
// pinned while the page scrolls past it, and it's drawn again for wherever the reader is. Under reduced motion
// nothing is pinned, and the same stage is drawn still at each step, one below the other.

import { drift } from "./drift.ts";
import { Scene } from "./scene.ts";
import { clamp, ease, mix, pace, stills, times } from "./story.ts";

/** The address's #example, where "How it works" leads: the moment the example appears. */
export const EXAMPLE = "example";
/** The story in words, for screen readers. */
export const STORY = "story";

/** The least height, in pixels, that the story is squeezed into to make room for the analytics notice. */
const ENOUGH = 480;

export interface Parts {
  /** The header, whose look follows the page: `named`, `big`, `solid`, and `done` (firstPage.css). */
  top: HTMLElement;
  /** The tall part the stage is pinned in. */
  track: HTMLElement;
  /** Where the still pictures go. */
  stills: HTMLElement;
  /** What comes after the story. The end of the page has its own Sign in. */
  after: HTMLElement;
  signIn: HTMLElement;
}

/** "How it works" moves the keyboard's place here too, where a screen reader hears the story in words (FirstPage.tsx). */
function nameExample(element: HTMLElement): void {
  element.id = EXAMPLE;
  element.tabIndex = -1;
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", "Example");
  element.setAttribute("aria-describedby", STORY);
}

/** Starts the story, and answers how to stop it. */
export function play({ top, track, stills: frames, after, signIn }: Parts): () => void {
  const root = top.closest<HTMLElement>("#steelman-study") ?? document.documentElement;
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  const narrow = window.matchMedia("(max-width: 859px)");

  // One screen of scrolling is the small viewport's height, which stays put while a phone's address bar hides.
  const screen = document.createElement("div");
  screen.style.cssText = "position:absolute;top:0;left:0;visibility:hidden;width:0;height:100vh;height:100svh;pointer-events:none";
  root.append(screen);
  /** The height of the analytics notice, while it shows (AnalyticsNotice.tsx). */
  const notice = () => parseFloat(getComputedStyle(root).getPropertyValue("--sm-notice-space")) || 0;
  const room = () => {
    const whole = screen.offsetHeight;
    // Where there isn't room for both, the notice covers the sentence under the picture until it's answered, because
    // a board any smaller couldn't be read.
    const clear = whole - notice();
    return { whole, clear: clear < ENOUGH ? whole : clear };
  };

  let t = times(narrow.matches);
  let scene: Scene | null = null;
  let pictures: { scene: Scene; at: number }[] = [];
  /** The moment on screen now, which follows the page. Null until the first frame. */
  let shown: number | null = null;
  let born = 0;
  let last = 0;
  let frame = 0;
  let size = "";
  /** The height of a screen when the picture was last fitted to one. */
  let tall = 0;
  /** Stops the page from moving by itself. */
  let rest = () => {};

  function build(): void {
    cancelAnimationFrame(frame);
    if (still.matches) rest();
    t = times(narrow.matches);
    track.replaceChildren();
    frames.replaceChildren();
    scene = null;
    pictures = [];
    if (still.matches) {
      track.style.height = "";
      pictures = stills(narrow.matches).map((at, i) => {
        const host = document.createElement("div");
        host.className = "fp-still";
        if (i === 2) nameExample(host);
        frames.append(host);
        const picture = new Scene(host, narrow.matches, false, room);
        picture.render(at);
        return { scene: picture, at };
      });
    } else {
      track.style.height = `calc(${t.last * 100}svh + 100lvh)`;
      scene = new Scene(track, narrow.matches, true, room);
      const example = document.createElement("div");
      nameExample(example);
      example.className = "example";
      example.style.top = `${t.board[1] * 100}svh`;
      track.append(example);
      shown = null;
      born = 0;
      frame = requestAnimationFrame(tick);
    }
    follow();
  }

  /** The header shows the name once the title has gone, and one Sign in at a time. */
  function follow(): void {
    const height = screen.offsetHeight;
    const edge = after.getBoundingClientRect().top;
    const button = signIn.getBoundingClientRect();
    top.classList.toggle("solid", edge < 64);
    top.classList.toggle("done", button.top < window.innerHeight && button.bottom > 0);
    top.classList.toggle("named", window.scrollY > height * 0.5);
    top.classList.toggle("big", !still.matches && window.scrollY > (t.end[0] + 0.35) * height && edge > height * 0.45);
  }

  function tick(now: number): void {
    frame = requestAnimationFrame(tick);
    if (!scene) return;
    if (!born) born = now;
    const since = Math.min(100, now - last);
    last = now;
    const goal = clamp(window.scrollY / screen.offsetHeight, 0, t.last + 1);
    const was = shown;
    // The picture glides to where the page has scrolled, so a mouse wheel's steps look smooth. The page's own scroll is untouched.
    shown = shown === null || Math.abs(goal - shown) < 0.0005 ? goal : mix(shown, goal, 1 - Math.exp(-since / 70));
    // The land keeps drifting while it's on screen. Otherwise a page that stands still draws nothing.
    if (was === shown && shown >= t.flat[1]) return;
    scene.render(shown, (now - born) / 1000, ease(clamp((now - born - 150) / 1900)));
    // Where the picture is, for the browser tests, which wait for it to catch up with the page.
    track.dataset.shown = shown.toFixed(3);
  }

  function refit(): void {
    const key = `${window.innerWidth}x${screen.offsetHeight}-${notice()}`;
    if (key === size) return;
    size = key;
    if (scene) {
      scene.layout();
      // A turned phone, or a window of another height, keeps the reader's place in the story.
      const height = screen.offsetHeight;
      if (shown !== null && shown < t.last && height !== tall) window.scrollTo(0, shown * height);
      tall = height;
      shown = null;
    }
    for (const picture of pictures) {
      picture.scene.layout();
      picture.scene.render(picture.at);
    }
    follow();
  }
  const fontsArrived = () => {
    size = "";
    refit();
  };

  // The notice comes and goes by a property on the root's own style.
  const watching = new MutationObserver(refit);
  watching.observe(root, { attributes: true, attributeFilter: ["style"] });
  window.addEventListener("scroll", follow, { passive: true });
  window.addEventListener("resize", refit);
  still.addEventListener("change", build);
  narrow.addEventListener("change", build);
  document.fonts.addEventListener("loadingdone", fontsArrived);
  build();
  tall = screen.offsetHeight;
  // The browser looked for the address's #example or #about before this page was there.
  if (window.location.hash && window.scrollY === 0) document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
  // It ends with the example questions in the middle of the screen, where they roll by themselves.
  const questions = () => {
    const { top: edge, height } = after.getBoundingClientRect();
    return window.scrollY + edge + Math.min(0, (height - screen.offsetHeight) / 2);
  };
  if (!still.matches) rest = drift({ screen: () => screen.offsetHeight, end: questions, pace: (at) => pace(t, at) });

  return () => {
    rest();
    cancelAnimationFrame(frame);
    watching.disconnect();
    window.removeEventListener("scroll", follow);
    window.removeEventListener("resize", refit);
    still.removeEventListener("change", build);
    narrow.removeEventListener("change", build);
    document.fonts.removeEventListener("loadingdone", fontsArrived);
    screen.remove();
    track.replaceChildren();
    frames.replaceChildren();
    delete track.dataset.shown;
  };
}
