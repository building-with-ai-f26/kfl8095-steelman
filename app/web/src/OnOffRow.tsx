// The on and off row (K-04, K-01, M4b-2, M4d-11; plans/ai-buildout.md §13,
// answer 17): a label with its hint under it, and at the row's right end the
// switch (Switch.tsx), named by the label, as the builder asked on December 15
// ("Add the toggle to other yes / no toggles elsewhere in the app too"). It
// draws the AI switches on a steelman's Settings and a space's settings, and
// the account page's usage analytics row.
//
// A row that can't be changed now, such as a steelman's while its space has
// AI off, keeps the app's treatment for a control a role can't use
// (board/display.ts's blockedProps): its switch fades, says why in its hint
// and its tooltip, and stays reachable by keyboard, so its own press does
// nothing. The hint then says why in place of what the switch covers.

import { useId } from "react";
import { InfoHint } from "./AiHeading.tsx";
import { Switch } from "./Switch.tsx";

interface OnOffRowProps {
  /** The row's label, which also names its switch. */
  label: string;
  /** What the switch covers, in a sentence under the label. */
  hint?: string;
  on: boolean;
  /** Why it can't be changed now, as a sentence, or null when it can. */
  blocked?: string | null;
  /** Puts the hint behind an info icon beside the label (M4d-12) instead of printing it under the label. */
  hintAsIcon?: boolean;
  /**
   * Asks for the change. The switch stays pressable and keeps the keyboard's place while it's on its way, so the
   * caller sends one change at a time.
   */
  onChange(next: boolean): void;
}

export function OnOffRow({ label, hint, on, blocked = null, hintAsIcon = false, onChange }: OnOffRowProps) {
  const hintId = useId();
  const said = blocked ?? hint;
  return (
    <div className="sm-rrow sm-onoff">
      {hintAsIcon && said ? (
        <span className="sm-rrow-label sm-rrow-label-info">
          {label}
          <InfoHint id={hintId} about={label.toLowerCase()} text={said} />
        </span>
      ) : (
        <span className="sm-rrow-label">
          {label}
          {said ? <small id={hintId}>{said}</small> : null}
        </span>
      )}
      <span className="sm-rrow-control">
        <Switch label={label} on={on} blocked={blocked} {...(said ? { describedBy: hintId } : {})} onChange={onChange} />
      </span>
    </div>
  );
}
