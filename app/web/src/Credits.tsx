// History's list on the account page (K-04, M4b-4; plans/ai-buildout.md §5,
// "Afterwards"), in the AI card since M4d-10; since Dec 16 it holds
// purchases, refunds, and gifts, no AI use, and shows five lines until
// expanded. Each entry
// is one line: the date, an icon, a label of one to three words, and the
// signed amount, newest first, as a bank statement and Anthropic's Console
// billing page lay one out; GitHub's usage table puts the date first and the
// amount last, and so does this. The label is for the eye: a screen reader
// hears the entry's whole sentence (AGENTS.md rule 13), which is also the
// label's tooltip. Since M4d-13 History is one list: each purchase lives on its
// "Bought" line, with its price, a tag for a state no other entry shows, and
// Refund at the line's right while it can be refunded; a purchase with no
// credit entry yet has its own line at its date. With more than 50 rows, Show
// more reads the next 50, while History is expanded.

import { useEffect, useMemo, useRef } from "react";
import type { AccountPurchases, CreditRow } from "@steelman/shared";
import { HISTORY_FIRST, NO_CREDITS_YET, historyEntries, signedAmount, spokenAmount } from "./credits.ts";
import { RefundButton, useRefunds } from "./Purchases.tsx";
import { Icon } from "./icons.tsx";
import { busyButton } from "./busy.ts";
import { fullDate, historyDate } from "./when.ts";

interface CreditListProps {
  rows: CreditRow[];
  more: boolean;
  /** Set while the next page is on its way. */
  busy: boolean;
  onMore(): void;
  /** The row that the keyboard moves to once Show more has added it. */
  focusId?: string | null;
  /** The person's purchases, each joined to its "Bought" line (M4d-13), or null when they couldn't be read. */
  purchases?: AccountPurchases | null;
  /** Reads the purchases and the balance again, for Refund; answers the purchases, or null. */
  onChanged?: () => Promise<AccountPurchases | null>;
  /** Today, for whether a date shows its year; the browser's clock unless a test gives one. */
  now?: Date;
  /** Collapsed, the list shows its newest lines only, and no Show more (Dec 16). */
  collapsed?: boolean;
  /** Expands the list, for a refund whose purchase's line isn't among those shown. */
  onExpand?: () => void;
}

const NOTHING_NEW = async () => null;
const NO_EXPAND = () => {};

export function CreditList({ rows, more, busy, onMore, focusId = null, purchases = null, onChanged = NOTHING_NEW, now, collapsed = false, onExpand = NO_EXPAND }: CreditListProps) {
  const list = useRef<HTMLUListElement>(null);
  const history = useMemo(() => ({ collapsed, expand: onExpand }), [collapsed, onExpand]);
  const refunds = useRefunds(list, onChanged, history);
  // Show more is disabled while it waits, and may then be gone, so the keyboard moves to the first row it added.
  useEffect(() => {
    if (focusId !== null) list.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(focusId)}"]`)?.focus();
  }, [focusId]);
  const all = historyEntries(rows, purchases);
  const entries = collapsed ? all.slice(0, HISTORY_FIRST) : all;
  if (entries.length === 0) return <p className="sm-credit-empty">{NO_CREDITS_YET}</p>;
  return (
    <>
      <ul ref={list} className="sm-credit-list" aria-label="Credit history">
        {entries.map((entry) => (
          // The sentence is heard once, from the hidden span; the visible label, which the tree leaves out, shows it
          // in the app's tooltip on hover and tap. The date keeps its own title, the full date, as before.
          <li
            key={entry.key}
            className="sm-credit"
            data-row={entry.row ?? undefined}
            data-purchase={entry.purchase?.purchase}
            tabIndex={entry.purchase !== null || (entry.row !== null && entry.row === focusId) ? -1 : undefined}
          >
            <time dateTime={entry.at} title={fullDate(entry.at)}>
              {historyDate(entry.at, now)}
            </time>
            <span className="sm-credit-what">
              <Icon name={entry.icon} />
              <span className="sm-credit-label">
                <span aria-hidden="true" data-tooltip={entry.said}>
                  {entry.label}
                </span>
                <span className="sm-sr">{entry.said}</span>
              </span>
              {entry.tag ? (
                // On a narrow phone a long tag can shorten; its tooltip, and the entry's sentence, keep its words.
                <span className="sm-credit-tag" aria-hidden="true" data-tooltip={entry.tag}>
                  {entry.tag}
                </span>
              ) : null}
            </span>
            <span className="sm-credit-end">
              {entry.amount !== null ? (
                <span className="sm-credit-amount" data-sign={entry.amount > 0 ? "up" : "down"}>
                  <span aria-hidden="true">{signedAmount(entry.amount)}</span>
                  <span className="sm-sr">{spokenAmount(entry.amount)}</span>
                </span>
              ) : null}
              {entry.purchase && purchases?.canBuy && entry.purchase.refundable ? (
                <RefundButton purchase={entry.purchase} busy={refunds.opening === entry.purchase.purchase} onPress={() => void refunds.ask(entry.purchase!)} />
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      <p className="sm-buy-said" role="status">
        {refunds.said}
      </p>
      {refunds.question}
      {more && !collapsed ? (
        <div className="sm-credit-more">
          <button type="button" className="sm-button cursor-interaction" {...busyButton(busy)} onClick={onMore}>
            Show more
          </button>
        </div>
      ) : null}
    </>
  );
}
