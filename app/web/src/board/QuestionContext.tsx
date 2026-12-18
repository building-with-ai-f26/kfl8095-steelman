// A steelman's context (I-09, M7-2) inside the question's card, under the question. Folded for everyone on every
// load, with no word drawn (the builder, December 17: "fully collapsed by default and expandable with a chevron", and
// "text has to be at a minimum. The expand indication is enough."): a chevron alone, sized and lit as the card's other
// icon buttons are, with "Context" as its name and hover hint. It sits on a line of its own right under the question,
// where the question's text starts, so it reads as more of the question, as GitHub's collapsed sections and GOV.UK's
// Details put their marker at the start of the line (checked live, December 17). It points down while closed and up
// while open, as the builder asked. Pressing it opens the whole text in place. Nothing shows when there is none.
// Strongest case shows it through the same question card.

import { useState } from "react";
import { Icon } from "../icons.tsx";
import { contextParts } from "./question-context.ts";

export function QuestionContext({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  if (text === "") return null;
  return (
    <div className="sm-question-context">
      <button
        type="button"
        className="sm-head-button sm-question-context-toggle cursor-interaction"
        aria-label="Context"
        data-tooltip="Context"
        aria-expanded={open}
        aria-controls="sm-question-context-text"
        onClick={() => setOpen(!open)}
      >
        <Icon name={open ? "chevron-up" : "chevron-down"} />
      </button>
      {/* ph-no-capture: the Owner wrote this, so PostHog's autocapture must not send it, nor a link's text (M-08). */}
      <p id="sm-question-context-text" className="sm-question-context-text ph-no-capture" hidden={!open}>
        {contextParts(text).map((part, i) =>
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
