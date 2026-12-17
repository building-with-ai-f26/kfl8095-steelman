// What just happened, and Undo, for ten seconds. The board uses it for a
// deleted wording or option and a combined argument, and Your steelmen for a
// deleted steelman (I-08).

import { useEffect, useRef } from "react";

/**
 * The status line announces what happened. "Version deleted." sits where the deletion was, and "You combined the
 * arguments." under the row the wording joined (M3a-7). `above`: over the whole board, as "You deleted the option." is
 * (M3a-2). `focused`: the keyboard starts on Undo, when the button that was pressed has gone with the thing deleted.
 */
export function UndoBar({ label, onUndo, above = false, focused = false }: { label: string; onUndo(): void; above?: boolean; focused?: boolean }) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focused) button.current?.focus({ preventScroll: true });
  }, [focused]);
  const bar = (
    <div className="sm-undo">
      <span>{label}</span>
      <button ref={button} type="button" className="sm-link-button cursor-interaction" onClick={onUndo}>
        Undo
      </button>
    </div>
  );
  return above ? <div className="sm-board-undo sm-option-undo">{bar}</div> : bar;
}
