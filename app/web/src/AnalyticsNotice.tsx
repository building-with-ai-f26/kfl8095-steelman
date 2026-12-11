// The first-visit notice (M-08), as on the Product Page: bottom left, until
// the person chooses OK or Turn off. Shown only when analytics are running and
// no choice has been made (analytics.ts). While it shows, it keeps its height
// and a gap in --sm-notice-space, so the progress card on a phone sits above
// it (app.css).

import { useEffect, useRef, useState } from "react";
import { CHOSEN, chooseAnalytics, startAnalytics } from "./analytics.ts";

export function AnalyticsNotice() {
  const [asking, setAsking] = useState(false);
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    void startAnalytics().then((decision) => live && setAsking(decision === "ask"));
    // Chosen on the privacy page: nothing left to ask.
    const chosen = () => setAsking(false);
    window.addEventListener(CHOSEN, chosen);
    return () => {
      live = false;
      window.removeEventListener(CHOSEN, chosen);
    };
  }, []);
  useEffect(() => {
    const element = notice.current;
    const root = element?.closest<HTMLElement>("#steelman-study");
    if (!element || !root) return;
    const measure = () => root.style.setProperty("--sm-notice-space", `${element.offsetHeight + 8}px`);
    measure();
    const watching = new ResizeObserver(measure);
    watching.observe(element);
    return () => {
      watching.disconnect();
      root.style.removeProperty("--sm-notice-space");
    };
  }, [asking]);
  if (!asking) return null;

  const choose = (on: boolean) => {
    chooseAnalytics(on);
    setAsking(false);
  };
  return (
    <div ref={notice} className="sm-analytics-notice" role="region" aria-label="Analytics">
      <p>
        Steelman records anonymous usage and screen replays to improve it. Typed text is hidden. <a href="/privacy">Privacy</a>
      </p>
      <div className="sm-analytics-choices">
        <button type="button" className="sm-analytics-off cursor-interaction" onClick={() => choose(false)}>
          Turn off
        </button>
        <button type="button" className="sm-analytics-ok cursor-interaction" onClick={() => choose(true)}>
          OK
        </button>
      </div>
    </div>
  );
}
