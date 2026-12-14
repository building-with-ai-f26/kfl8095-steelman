// The usage list under Credits on the account page (K-04, M4b-4;
// plans/ai-buildout.md §5, "Afterwards"). Each row gives the date, what
// happened in a sentence, and the signed amount, newest first, as a bank
// statement and Anthropic's Console billing page (balance first, the history
// under it) lay one out. GitHub's usage table puts the date first and the
// amount last, and so does this. With more than 50 rows, Show more reads the
// next 50. The amount's sign is drawn for the eye and spoken as a sentence.

import { useEffect, useRef } from "react";
import type { CreditRow } from "@steelman/shared";
import { NO_CREDITS_YET, creditNote, creditSentence, signedAmount, spokenAmount } from "./credits.ts";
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
        {rows.map((row) => (
          <li
            key={row.id}
            className="sm-credit"
            tabIndex={row.id === focusId ? -1 : undefined}
          >
            <time dateTime={row.at} title={fullDate(row.at)}>
              {shortDate(row.at)}
            </time>
            <span className="sm-credit-what">
              {creditSentence(row)}
              {row.note ? <small>{refundNote(row.note, row.kind)}</small> : creditNote(row) ? <small>{creditNote(row)}</small> : null}
            </span>
            <span className="sm-credit-amount" data-sign={row.amount > 0 ? "up" : "down"}>
              <span aria-hidden="true">{signedAmount(row.amount)}</span>
              <span className="sm-sr">{spokenAmount(row.amount)}</span>
            </span>
          </li>
        ))}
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
