// A switch (K-04, M4d-10): a real button with the switch role, as the WAI-ARIA
// Authoring Practices' switch pattern builds one, so a click, Space, and Enter
// each turn it, and aria-checked says whether it is on. It shows no "On" or
// "Off" word: the track and its knob say it, as the switches in Google's and
// Apple's settings do. Its look is the prototype's own switch (.sm-switch in
// docs/prototype/source/steelman-refined.html), which the prototype puts on
// the same AI rows. The account page's AI card draws it on its own, and the
// On/Off row (OnOffRow.tsx) draws it for every other two-state setting (M4d-11).
//
// A switch that can't be changed now keeps the app's treatment for a control a
// role can't use (board/display.ts's blockedProps), as the On/Off row's button
// does: it fades, its tooltip says why, and it stays reachable by keyboard, so
// its own click does nothing.

interface SwitchProps {
  /** Its name, such as "AI". */
  label: string;
  /** Its id, so a visible label beside it can name it and pass on a click (the AI draft's Search, M7-1). */
  id?: string;
  on: boolean;
  /** The id of the sentence that says what the switch covers. */
  describedBy?: string;
  /** Why it can't be changed now, as a sentence, or null when it can. */
  blocked?: string | null;
  /** Asks for the change. The caller sends one change at a time, as with the On/Off row. */
  onChange(next: boolean): void;
}

export function Switch({ label, id, on, describedBy, blocked = null, onChange }: SwitchProps) {
  return (
    <button
      type="button"
      id={id}
      role="switch"
      className="sm-switch cursor-interaction"
      aria-checked={on}
      aria-label={label}
      {...(describedBy ? { "aria-describedby": describedBy } : {})}
      {...(blocked ? { "aria-disabled": true, "data-blocked": "", "data-tooltip": blocked } : {})}
      onClick={() => blocked || onChange(!on)}
    />
  );
}
