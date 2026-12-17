// What a group could take up (M6-5, L-10): questions roll through the board's black question box, each with who might
// be asking. Screen readers get the same questions as a plain list, which is also what reduced motion shows.

import { useEffect, useRef, useState, type RefObject } from "react";
import { Icon } from "../icons.tsx";
import { COPIES, EXAMPLES } from "./questions.ts";
import { wheel, type Wheel } from "./wheel.ts";

const TITLE = "asks-title";
/** The labels take turns with this many tints (firstPage.css). */
const TINTS = 4;

const rows = (copies: number) =>
  Array.from({ length: copies }, (_, copy) =>
    EXAMPLES.map(({ who, question }, i) => (
      <li key={`${copy} ${who}`}>
        <span className="who" data-tint={i % TINTS}>
          {who}
        </span>
        <span className="serif">{question}</span>
      </li>
    )),
  );

export function Questions({ section }: { section: RefObject<HTMLElement | null> }) {
  const host = useRef<HTMLDivElement>(null);
  const turning = useRef<Wheel>(null);
  const [playing, setPlaying] = useState(true);
  useEffect(() => {
    if (!host.current) return;
    turning.current = wheel(host.current, EXAMPLES.length);
    return () => turning.current?.stop();
  }, []);
  return (
    <section className="asks" id="questions" aria-labelledby={TITLE} ref={section}>
      <h2 className="sr" id={TITLE}>
        What would you steelman?
      </h2>
      {/* Before the questions, so that the way to stop them is met first (W3C's carousel pattern). */}
      <button
        type="button"
        className="btn quiet"
        aria-label={playing ? "Pause the questions" : "Play the questions"}
        onClick={() => {
          setPlaying(!playing);
          turning.current?.play(!playing);
        }}
      >
        <Icon name={playing ? "pause" : "play"} size={18} />
      </button>
      <ul className="every">{rows(1)}</ul>
      <div className="wheel" ref={host} aria-hidden="true">
        <div className="around">
          <ul>{rows(COPIES)}</ul>
        </div>
        <div className="lens">
          <ul>{rows(COPIES)}</ul>
        </div>
      </div>
    </section>
  );
}
