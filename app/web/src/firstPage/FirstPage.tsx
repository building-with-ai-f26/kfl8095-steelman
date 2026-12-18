// The first page (M6-2 and M6-3, L-10): what someone sees at the address before they sign in, as designed with the
// builder on Dec 16 (docs/design/explorations/first-page.html). The title opens into one sentence and an example that
// plays as the page scrolls, and then into a normal page with Sign in. App.tsx loads it only for someone signed out.
//
// The picture is hidden from screen readers, which get the same story in words. It's kept out of session replays,
// because it changes on every frame.

import { useEffect, useRef } from "react";
import { Logo } from "../icons.tsx";
import { SIGN_IN_PATH } from "../links.ts";
import { plainClick } from "../opening.ts";
import { Questions } from "./Questions.tsx";
import { EXAMPLE, STORY, play } from "./play.ts";
import { SOURCE } from "./story.ts";
import "./firstPage.css";

/**
 * The serif with its optical sizes, so that the page's largest words get the display cut, and its italic. The rest of
 * the app uses the text cut. The weights are named one by one, as the app names them, because a browser then takes
 * these over the app's; it wouldn't for a range of weights.
 */
const DISPLAY_SERIF = "https://fonts.googleapis.com/css2?family=Source+Serif+4:ital,opsz,wght@0,8..60,600;0,8..60,700;1,8..60,600&display=swap";

export function FirstPage() {
  const top = useRef<HTMLElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const stills = useRef<HTMLDivElement>(null);
  const questions = useRef<HTMLElement>(null);
  const signIn = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (!top.current || !track.current || !stills.current || !questions.current || !signIn.current) return;
    return play({ top: top.current, track: track.current, stills: stills.current, after: questions.current, signIn: signIn.current });
  }, []);
  useEffect(() => {
    // The browser tests build without web fonts, so that they need no network (vite.config.ts).
    if (import.meta.env.MODE === "test") return;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = DISPLAY_SERIF;
    document.head.append(link);
    return () => link.remove();
  }, []);

  return (
    <div className="first-page">
      <a className="btn ink skip" href="#about">
        Skip the introduction
      </a>
      <header className="top" ref={top}>
        <a
          className="home"
          href="/"
          aria-label="Steelman home"
          onClick={(event) => {
            if (!plainClick(event)) return;
            event.preventDefault();
            window.scrollTo(0, 0);
          }}
        >
          <Logo />
          <span aria-hidden="true">steelman.</span>
        </a>
        <a className="btn quiet" href={SIGN_IN_PATH}>
          Sign in
        </a>
      </header>
      <main>
        <section className="sr" aria-label="Introduction">
          <h1>Steelman</h1>
          <p>Build the strongest case for every side, together.</p>
          <div id={STORY}>
            <p>Here is an example. The question is whether we should slow down AI, and each side has its own column of arguments.</p>
            <p>People vote up and down on how much an argument matters. The most important arguments rise to the top.</p>
            <p>People vote left and right on how well an argument is worded. The best wording moves to the front.</p>
            <p>
              People link sources to a claim and vote on whether those sources support it. The{" "}
              <a href={SOURCE.url} target="_blank" rel="noopener">
                {SOURCE.name}
              </a>{" "}
              backs the claim that some models can tell when they are being tested. It does not back the claim that they are plotting to escape our control. The evidence shows which claims hold up.
            </p>
            <p>This leaves the strongest case for each side. The votes in this example are made up.</p>
          </div>
        </section>
        <div className="fp-track ph-no-capture" ref={track} />
        <div className="stills ph-no-capture" ref={stills} />
        <Questions section={questions} />
        <section className="about" id="about" tabIndex={-1} aria-label="About">
          <p className="serif">A steelman is the strongest version of an argument.</p>
          <a className="btn ink" href={SIGN_IN_PATH} ref={signIn}>
            Sign in
          </a>
        </section>
      </main>
      <footer className="foot">
        <div>
          <span>The votes in the example are made up.</span>
          <a href={`#${EXAMPLE}`}>How it works</a>
          <a href="/privacy">Privacy</a>
          <a href="/terms">Terms</a>
        </div>
      </footer>
    </div>
  );
}
