// The AI heading (K-01, M-07; M4d-10, M4d-12): one "AI" heading with the
// robot, an info icon that carries the hint, and the switch at the right end
// of the heading's line. The account card, a steelman's Settings, and a
// space's settings share it, as the builder asked on December 15: "limit
// dialogue as much as possible and focus on icons and intuitive design that
// doesn't need an explanation". The icon is a button named "About AI" and
// described by the hint; its bubble shows the hint on hover, keyboard focus,
// and a press or tap, and is a status region, so a press announces it; Escape,
// leaving, and blur close it. The switch is described by the same hidden
// copy, so at rest the hint is in the accessibility tree once. A switch that can't be changed now leads
// the hint with why.

import { useEffect, useId, useState } from "react";
import { Icon } from "./icons.tsx";
import type { IconName } from "./icons.tsx";
import { Switch } from "./Switch.tsx";

/**
 * An info button, "About" what it explains, and its bubble. `id` names the hidden sentence that describes both the
 * button and the control the hint is about; the bubble sits under the nearest positioned row (pages.css).
 *
 * A screen reader hears the hint once each way: on focus as the button's description, while the bubble's copy is for
 * the eye only; on a press the hint goes into the bubble's status region, which is in the tree before it fills, so
 * it is announced. The pointer can move from the button onto the bubble without it closing (WCAG 1.4.13), as the
 * cards' "edited" and robot hints do; Escape, leaving both, and moving focus away close it.
 *
 * `icon` is the info icon by default; a draft's footer draws a question mark for its note on sources (M7-1, A-03).
 */
export function InfoHint({ id, about, text, icon = "info" }: { id: string; about: string; text: string; icon?: IconName }) {
  /** How the bubble was opened, or null while it is shut: only a press announces it. */
  const [open, setOpen] = useState<"look" | "press" | null>(null);
  const look = () => setOpen((now) => now ?? "look");
  // While it shows, Escape closes it wherever the keyboard is, without moving the pointer (WCAG 1.4.13), before a
  // drawer or dialog around it hears the key.
  const shown = open !== null;
  useEffect(() => {
    if (!shown) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(null);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [shown]);
  return (
    // The wrapper takes no box of its own (pages.css), so the row lays out as before, and its pointer events cover the
    // button and the bubble together.
    <span className="sm-info-wrap" onPointerLeave={(event) => event.pointerType !== "touch" && setOpen(null)}>
      <button
        type="button"
        className="sm-info cursor-interaction"
        aria-label={`About ${about}`}
        aria-describedby={id}
        aria-expanded={open !== null}
        onPointerEnter={look}
        onFocus={look}
        onBlur={() => setOpen(null)}
        onClick={() => setOpen("press")}
      >
        <Icon name={icon} />
      </button>
      <span className="sm-info-bubble" role="status">
        {open === "press" ? text : open === "look" ? <span aria-hidden="true">{text}</span> : ""}
      </span>
      <span id={id} hidden>
        {text}
      </span>
    </span>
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
