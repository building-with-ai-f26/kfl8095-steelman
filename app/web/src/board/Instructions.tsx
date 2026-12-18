// A steelman's instructions (I-09, M7-2) inside the question's card, under the question. Folded for everyone on every
// load (the builder, December 17: "fully collapsed by default and expandable with a chevron"): one quiet row with a
// chevron before the word Instructions, as GitHub's collapsed sections and GOV.UK's Details put the marker before the
// label (checked live, December 17). The chevron points down while closed and up while open, as the builder asked.
// Pressing the row opens the whole text in place. Nothing shows when there are none. Strongest case shows it through
// the same question card.

import { useState } from "react";
import { Icon } from "../icons.tsx";
import { instructionParts } from "./instructions.ts";

export function Instructions({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  if (text === "") return null;
  return (
    <div className="sm-instructions">
      <button type="button" className="sm-instructions-toggle cursor-interaction" aria-expanded={open} aria-controls="sm-instructions-text" onClick={() => setOpen(!open)}>
        <Icon name={open ? "chevron-up" : "chevron-down"} size={14} />
        Instructions
      </button>
      {/* ph-no-capture: the Owner wrote this, so PostHog's autocapture must not send it, nor a link's text (M-08). */}
      <p id="sm-instructions-text" className="sm-instructions-text ph-no-capture" hidden={!open}>
        {instructionParts(text).map((part, i) =>
          part.href ? (
            <a key={i} href={part.href} target="_blank" rel="noopener noreferrer nofollow ugc">
              {part.text}
            </a>
          ) : (
            part.text
          ),
        )}
      </p>
    </div>
  );
}
