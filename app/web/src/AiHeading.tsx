// The AI heading (K-01, M-07; M4d-10, M4d-12): one "AI" heading with the
// robot, an info icon that carries the hint, and the switch at the right end
// of the heading's line. The account card, a steelman's Settings, and a
// space's settings share it, as the builder asked on December 15: "limit
// dialogue as much as possible and focus on icons and intuitive design that
// doesn't need an explanation". The icon is a button named "About AI"; its
// bubble shows the hint on hover, keyboard focus, and a press or tap, and is a
// status region, so a press announces it; Escape and leaving close it. The
// switch is described by the hint from a hidden element, so at rest the hint
// is in the accessibility tree once. A switch that can't be changed now leads
// the hint with why.

import { useId, useState } from "react";
import { Icon } from "./icons.tsx";
import { Switch } from "./Switch.tsx";

/**
 * An info button, "About" what it explains, and its bubble. `id` names the hidden sentence that describes the control
 * the hint is about; the bubble sits under the nearest positioned row (pages.css).
 */
export function InfoHint({ id, about, text }: { id: string; about: string; text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="sm-info cursor-interaction"
        aria-label={`About ${about}`}
        aria-expanded={open}
        onPointerEnter={() => setOpen(true)}
        // A finger leaves as soon as it lifts, so only a mouse leaving closes it.
        onPointerLeave={(event) => event.pointerType !== "touch" && setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={() => setOpen(true)}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !open) return;
          event.stopPropagation();
          setOpen(false);
        }}
      >
        <Icon name="info" />
      </button>
      <span className="sm-info-bubble" role="status">
        {open ? text : ""}
      </span>
      <span id={id} hidden>
        {text}
      </span>
    </>
  );
}

interface AiHeadingProps {
  /** The heading's level, as the screen's other group headings have it. */
  level: 2 | 3;
  /** The heading's id, which names the group around it. */
  titleId: string;
  /** What the switch covers, in a sentence. */
  hint: string;
  on: boolean;
  /** Why it can't be changed now, as a sentence, or null when it can. */
  blocked?: string | null;
  onChange(next: boolean): void;
}

export function AiHeading({ level, titleId, hint, on, blocked = null, onChange }: AiHeadingProps) {
  const infoId = useId();
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <div className="sm-ai-head">
      <Heading id={titleId}>
        <Icon name="bot" />
        AI
      </Heading>
      <InfoHint id={infoId} about="AI" text={blocked ? `${blocked} ${hint}` : hint} />
      <Switch label="AI" on={on} blocked={blocked} describedBy={infoId} onChange={onChange} />
    </div>
  );
}
