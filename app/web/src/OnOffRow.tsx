// The on and off row (K-04, M4b-2; plans/ai-buildout.md §13, answer 17): a
// label with its hint under it, "On" or "Off", and a "Turn off" or "Turn on"
// button whose name says what it turns on or off. It is the account page's
// usage analytics row (Account.tsx's AnalyticsRow), which stays as it is, and
// it draws the AI switches on a steelman's Settings, a space's settings, and
// the account page.
//
// A row that can't be changed now, such as a steelman's while its space has
// AI off, keeps the app's treatment for a control a role can't use
// (board/display.ts's blockedProps): its button fades, says why in its hint
// and its tooltip, and stays reachable by keyboard, so its own click does
// nothing. The hint then says why in place of what the switch covers.

import { useId } from "react";

interface OnOffRowProps {
  label: string;
  /** What the switch covers, in a sentence under the label. */
  hint?: string;
  on: boolean;
  /** What the button turns on or off, for its name: "AI for this steelman" gives "Turn on AI for this steelman". */
  what: string;
  /** Why it can't be changed now, as a sentence, or null when it can. */
  blocked?: string | null;
  /**
   * Asks for the change. The button stays pressable and keeps the keyboard's place while it's on its way, so the
   * caller sends one change at a time.
   */
  onChange(next: boolean): void;
}

export function OnOffRow({ label, hint, on, what, blocked = null, onChange }: OnOffRowProps) {
  const hintId = useId();
  const said = blocked ?? hint;
  const action = on ? "Turn off" : "Turn on";
  return (
    <div className="sm-rrow sm-onoff">
      <span className="sm-rrow-label">
        {label}
        {said ? <small id={hintId}>{said}</small> : null}
      </span>
      <span className="sm-rrow-control">
        <span className="sm-rrow-value">{on ? "On" : "Off"}</span>
        <button
          type="button"
          className="sm-button cursor-interaction"
          aria-label={`${action} ${what}`}
          {...(said ? { "aria-describedby": hintId } : {})}
          {...(blocked ? { "aria-disabled": true, "data-blocked": "", "data-tooltip": blocked } : {})}
          onClick={() => blocked || onChange(!on)}
        >
          {action}
        </button>
      </span>
    </div>
  );
}
