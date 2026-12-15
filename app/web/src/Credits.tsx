// The usage list on the account page (K-04, M4b-4; plans/ai-buildout.md §5,
// "Afterwards"), inside the AI card's folded History since M4d-10. Each entry
// is one line: the date, an icon, a label of one to three words, and the
// signed amount, newest first, as a bank statement and Anthropic's Console
// billing page lay one out; GitHub's usage table puts the date first and the
// amount last, and so does this. The label is for the eye: a screen reader
// hears the entry's whole sentence (AGENTS.md rule 13), which is also its hover
// title. With more than 50 rows, Show more reads the next 50.

import { useEffect, useRef } from "react";
import type { CreditRow } from "@steelman/shared";
import { NO_CREDITS_YET, creditLabel, creditNote, creditSentence, signedAmount, spokenAmount } from "./credits.ts";
import { Icon } from "./icons.tsx";
import { busyButton } from "./busy.ts";
import { refundNote } from "./jobs/words.ts";
import { fullDate, shortDate } from "./when.ts";

interface CreditListProps {
  rows: CreditRow[];
  more: boolean;
  /** Set while the next page is on its way. */
  busy: boolean;
  onMore(): void;
  /** The row that the keyboard moves to once Show more has added it. */
  focusId?: string | null;
}

export function CreditList({ rows, more, busy, onMore, focusId = null }: CreditListProps) {
  const list = useRef<HTMLUListElement>(null);
  // Show more is disabled while it waits, and may then be gone, so the keyboard moves to the first row it added.
  useEffect(() => {
    if (focusId !== null) list.current?.querySelector<HTMLElement>('[tabindex="-1"]')?.focus();
  }, [focusId]);
  if (rows.length === 0) return <p className="sm-credit-empty">{NO_CREDITS_YET}</p>;
  return (
    <>
      <ul ref={list} className="sm-credit-list" aria-label="Credit usage">
        {rows.map((row) => {
          const note = row.note ? refundNote(row.note, row.kind) : creditNote(row);
          const said = note ? `${creditSentence(row)} ${note}` : creditSentence(row);
          const { label, icon } = creditLabel(row);
          return (
            // The sentence is heard once, from the hidden span; its hover title sits on the visible label, which the
            // tree leaves out. The date keeps its own title, the full date, as before.
            <li key={row.id} className="sm-credit" tabIndex={row.id === focusId ? -1 : undefined}>
              <time dateTime={row.at} title={fullDate(row.at)}>
                {shortDate(row.at)}
              </time>
              <span className="sm-credit-what">
                <Icon name={icon} />
                <span className="sm-credit-label">
                  <span aria-hidden="true" title={said}>
                    {label}
                  </span>
                  <span className="sm-sr">{said}</span>
                </span>
              </span>
              <span className="sm-credit-amount" data-sign={row.amount > 0 ? "up" : "down"}>
                <span aria-hidden="true">{signedAmount(row.amount)}</span>
                <span className="sm-sr">{spokenAmount(row.amount)}</span>
              </span>
            </li>
          );
        })}
      </ul>
      {more ? (
        <div className="sm-credit-more">
          <button type="button" className="sm-button cursor-interaction" {...busyButton(busy)} onClick={onMore}>
            Show more
          </button>
        </div>
      ) : null}
    </>
  );
}
