// The AI heading (K-01, M-07; M4d-10, M4d-12): one "AI" heading with the
// robot, an info icon that carries the hint, and the switch at the right end
// of the heading's line. The account card, a steelman's Settings, and a
// space's settings share it, as the builder asked on December 15: "limit
// dialogue as much as possible and focus on icons and intuitive design that
// doesn't need an explanation". The hint is the icon's name and the switch's
// description, and the app's tooltip (Hints.tsx) shows it on hover, keyboard
// focus, and tap. A switch that can't be changed now leads the hint with why.

import { useId } from "react";
import { Icon } from "./icons.tsx";
import { Switch } from "./Switch.tsx";

/** An info icon whose sentence is its name and its tooltip, reachable by keyboard and by a tap. */
export function InfoHint({ id, text }: { id: string; text: string }) {
  return (
    <span id={id} className="sm-info" role="img" tabIndex={0} aria-label={text} data-tooltip={text}>
      <Icon name="info" />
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
      <InfoHint id={infoId} text={blocked ? `${blocked} ${hint}` : hint} />
      <Switch label="AI" on={on} blocked={blocked} describedBy={infoId} onChange={onChange} />
    </div>
  );
}
