// Buying credits, purchases, and Refund on the account page (K-04, M4d-7;
// plans/ai-buildout.md §5 and §7). Compared before the tests were written
// (tests/build-1-manual.md, December 11): Anthropic's Console and OpenAI's
// platform both name the button "Buy credits" and keep the balance above it
// on the same page, so this does; Stripe's own Checkout button says "Buy".
// Steelman sells three packs rather than a typed amount. Since M4d-10 they
// are rows in a dialog that Buy credits opens, each with its price as the
// button that starts the purchase, as Stripe's pricing table gives each option
// its own button. The browser goes to Stripe's page by `window.location`,
// not a form post (record 008), so the security headers need no Stripe entry.
//
// Stripe's docs say the page a buyer comes back to can't be trusted to mean a
// payment is done: the webhook adds the credits. So the success address says
// Stripe is confirming the payment, and the page asks for the purchases every
// 3 seconds for up to 2 minutes until the purchase is paid (OpenAI says the
// balance can take a few minutes). Stripe's cancel address is the account page
// itself, so the page remembers in this tab which purchase it sent to Stripe,
// and on coming back without the success address it says nothing was charged.
//
// Purchases are listed as GitHub's payment history and GOV.UK's table order
// them: the date first, what was bought, and the amount at the right, with the
// action last. Refund sits on the row, as OpenRouter refunds from the purchase
// itself, for the unused credits within 14 days, as Steam refunds wallet
// funds. It asks first in Primer's confirmation dialog: a question as the
// title, one sentence, Cancel, and a button with the specific verb.

import { useEffect, useId, useRef, useState } from "react";
import type { AccountPurchases, PackView, PurchaseView } from "@steelman/shared";
import { buyPack, readMyPurchases, refundMyPurchase } from "./api.ts";
import { busyButton } from "./busy.ts";
import { Icon } from "./icons.tsx";
import { useModalKeys } from "./modal.ts";
import { SENT_TO_STRIPE, bonusName, buyRefusal, dollars, forgetSentToStripe, packBonus, packBuyName, purchaseDetail, purchaseState, refundCentsOf, refundOutcome, refundQuestion, refundWhat, returnSentence, stripeReturn } from "./purchases.ts";
import type { Return } from "./purchases.ts";
import { fullDate, shortDate } from "./when.ts";

/** How often the page asks whether a purchase is paid, and for how long, after Stripe's page sends the person back. */
export const CONFIRM_POLL_MS = 3_000;
export const CONFIRM_FOR_MS = 2 * 60_000;

/**
 * Buy credits, at the right of the Credits row, and its dialog (M4d-10): the title with Close, one sentence, and one
 * row a pack, its credits at the left, a badge when it gives more credits for each dollar than the cheapest, and its
 * price as the button, which starts the purchase in one press, as Stripe's pricing table and an app store's in-app
 * purchase rows do. A refusal is said inside the dialog. Escape and Close put the keyboard back on Buy credits.
 */
export function BuyCredits({ packs }: { packs: PackView[] }) {
  const [open, setOpen] = useState(false);
  /** The pack whose purchase is on its way. */
  const [sending, setSending] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  /** Set at once on a press, so a second press before the button is drawn disabled sends nothing. */
  const pressed = useRef(false);
  const opener = useRef<HTMLButtonElement>(null);
  // Back from Stripe's page by the browser's Back button, the page can come from the browser's cache, still waiting,
  // with the purchase it sent still remembered. Nothing was paid on the way back, so it says nothing and forgets it.
  useEffect(() => {
    const shown = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      pressed.current = false;
      setSending(null);
      setOpen(false);
      forgetSentToStripe();
      unmark(true);
    };
    window.addEventListener("pageshow", shown);
    return () => window.removeEventListener("pageshow", shown);
  }, []);
  const buy = async (pack: string) => {
    if (pressed.current) return;
    pressed.current = true;
    setSending(pack);
    setSaid("");
    const answer = await buyPack(pack);
    if (typeof answer === "object" && answer.status === "started") {
      sessionStorage.setItem(SENT_TO_STRIPE, answer.purchase);
      window.history.replaceState({ ...(typeof window.history.state === "object" && window.history.state !== null ? window.history.state : {}), [SENT_TO_STRIPE]: answer.purchase }, "");
      window.location.assign(answer.url);
      return;
    }
    pressed.current = false;
    setSending(null);
    setSaid(buyRefusal(answer));
  };
  // While a purchase is starting the dialog stays open, so the page can't go to Stripe's page after it closed.
  const close = () => {
    if (pressed.current) return;
    setOpen(false);
    setSaid("");
    opener.current?.focus();
  };
  return (
    <>
      <button
        ref={opener}
        type="button"
        className="sm-button sm-solid sm-buy-button cursor-interaction"
        aria-haspopup="dialog"
        onClick={() => {
          setSaid("");
          setOpen(true);
        }}
      >
        Buy credits
      </button>
      {open ? <BuyDialog packs={packs} sending={sending} said={said} onBuy={(pack) => void buy(pack)} onClose={close} /> : null}
    </>
  );
}

function BuyDialog({ packs, sending, said, onBuy, onClose }: { packs: PackView[]; sending: string | null; said: string; onBuy(pack: string): void; onClose(): void }) {
  const box = useRef<HTMLElement>(null);
  const titleId = useId();
  const whatId = useId();
  useModalKeys(box, "[data-close]", onClose);
  return (
    <>
      <div className="sm-preview-scrim" onClick={onClose} />
      <section ref={box} className="sm-preview sm-buy-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={whatId}>
        <div className="sm-buy-dialog-head">
          <h2 id={titleId}>Buy credits</h2>
          <button type="button" className="sm-icon-button cursor-interaction" data-close="" aria-label="Close" data-tooltip="Close" {...(sending ? { "aria-disabled": true } : {})} onClick={onClose}>
            <Icon name="x" />
          </button>
        </div>
        <p id={whatId}>AI drafts arguments and checks whether sources back them.</p>
        <ul className="sm-pack-list">
          {packs.map((pack) => {
            const bonus = packBonus(pack, packs);
            return (
              <li key={pack.id} className="sm-pack">
                <span className="sm-pack-credits">{credits(pack.credits)}</span>
                {bonus > 0 ? (
                  <span className="sm-pack-badge" role="img" aria-label={bonusName(bonus)} data-tooltip={bonusName(bonus)}>
                    {`+${bonus}%`}
                  </span>
                ) : null}
                <button type="button" className="sm-button sm-solid sm-pack-buy cursor-interaction" aria-label={packBuyName(pack)} {...busyButton(sending === pack.id)} onClick={() => onBuy(pack.id)}>
                  {dollars(pack.cents)}
                </button>
              </li>
            );
          })}
        </ul>
        <p className="sm-buy-said" role="status">
          {said}
        </p>
      </section>
    </>
  );
}

/**
 * The history entry Buy credits was pressed on is marked with the purchase before the browser goes to Stripe's page, so
 * the browser's Back, which returns to that same entry, can be told from Stripe's cancel address, which is a new one.
 */
function markedEntry(): boolean {
  const state: unknown = window.history.state;
  return typeof state === "object" && state !== null && SENT_TO_STRIPE in state;
}

/** Takes the mark off the history entry, and the query off the address unless `keepQuery`. */
function unmark(keepQuery: boolean): void {
  const state: unknown = window.history.state;
  const rest = typeof state === "object" && state !== null ? { ...(state as Record<string, unknown>) } : state;
  if (typeof rest === "object" && rest !== null) delete (rest as Record<string, unknown>)[SENT_TO_STRIPE];
  window.history.replaceState(rest, "", keepQuery ? window.location.href : `${window.location.pathname}${window.location.hash}`);
}

/**
 * Where a person stands after Stripe's page: on the success address (`?purchase=`), Stripe is confirming the payment
 * until the purchase is paid; back in the tab that went to Stripe without it, nothing was charged. Either acts only on
 * one of the person's own purchases (stripeReturn). Either way the address loses its query and the tab forgets, so a
 * reload says nothing. `onPaid` reads the balance again. Signed out while it asks, it stops and says so.
 */
export function useStripeReturn(list: AccountPurchases | null, onRead: (list: AccountPurchases) => void, onPaid: () => void): Return | null {
  const [back, setBack] = useState<Return | null>(null);
  const looked = useRef(false);
  /** Stops the asking when the page closes. */
  const stop = useRef(() => {});
  useEffect(() => () => stop.current(), []);
  const read = useRef(onRead);
  read.current = onRead;
  const paid = useRef(onPaid);
  paid.current = onPaid;
  useEffect(() => {
    if (list === null || looked.current) return;
    looked.current = true;
    const query = new URLSearchParams(window.location.search);
    const returned = query.get("purchase");
    const sent = sessionStorage.getItem(SENT_TO_STRIPE);
    const backForward = markedEntry();
    forgetSentToStripe();
    if (returned || backForward) unmark(!returned);
    const first = stripeReturn({ list, returned, sent, backForward });
    setBack(first);
    if (first?.kind !== "confirming") return;
    const watched = returned;
    const isPaid = (from: AccountPurchases) => from.purchases.find((purchase) => purchase.purchase === watched && purchase.state === "paid");
    // Asked every 3 seconds, until the purchase is paid, the person is signed out, or 2 minutes have gone by. Reading
    // the list changes `list`, so the asking stops only then or when the page closes (the effect above), not when this
    // effect runs again.
    let finished = false;
    let timer = 0;
    const end = () => {
      finished = true;
      window.clearTimeout(timer);
      window.clearTimeout(deadline);
    };
    const ask = async () => {
      const fresh = await readMyPurchases();
      if (finished) return;
      if (fresh === "signed_out") {
        end();
        setBack({ kind: "signed_out" });
        return;
      }
      if (fresh) read.current(fresh);
      const done = fresh && isPaid(fresh);
      if (done) {
        end();
        setBack({ kind: "added", credits: done.credits });
        paid.current();
        return;
      }
      timer = window.setTimeout(() => void ask(), CONFIRM_POLL_MS);
    };
    timer = window.setTimeout(() => void ask(), CONFIRM_POLL_MS);
    const deadline = window.setTimeout(() => {
      end();
      setBack({ kind: "later" });
    }, CONFIRM_FOR_MS);
    stop.current = end;
  }, [list]);
  return back;
}

/** The sentence for where a person stands after Stripe's page, or nothing. */
export function returnSaid(back: Return | null): string {
  return back ? returnSentence(back) : "";
}

const credits = (n: number) => `${n} ${n === 1 ? "credit" : "credits"}`;

/**
 * Purchases, under the usage list: each one's date, credits, state, what is unused and when it expires, and the
 * amount, with Refund on a purchase that can still be refunded. Where buying is off, only past purchases show, with
 * nothing to press. `onChanged` reads the purchases and the balance again, before the refund question opens (so its
 * dollars are fresh) and after a refund, and answers the purchases, or null when they couldn't be read.
 */
export function PurchaseList({ list, onChanged }: { list: AccountPurchases; onChanged(): Promise<AccountPurchases | null> }) {
  const [asking, setAsking] = useState<PurchaseView | null>(null);
  const [said, setSaid] = useState("");
  const [sending, setSending] = useState(false);
  /** The purchase whose Refund button, or whose row once the button is gone, takes the keyboard's place back. */
  const [focusOn, setFocusOn] = useState<{ purchase: string } | null>(null);
  /** The purchase whose question is being opened, while its numbers are read again. */
  const [opening, setOpening] = useState<string | null>(null);
  const items = useRef<HTMLUListElement>(null);
  // Once: the place is cleared as soon as it is taken, so a later read of the list doesn't move the keyboard again.
  useEffect(() => {
    if (focusOn === null) return;
    const row = items.current?.querySelector<HTMLElement>(`[data-purchase="${CSS.escape(focusOn.purchase)}"]`);
    (row?.querySelector<HTMLElement>(".sm-refund") ?? row)?.focus();
    setFocusOn(null);
  }, [focusOn]);
  if (!list.canBuy && list.purchases.length === 0) return null;

  const refund = async (purchase: PurchaseView) => {
    if (sending) return;
    setSending(true);
    const answer = await refundMyPurchase(purchase.purchase);
    await onChanged();
    setSending(false);
    setAsking(null);
    setSaid(refundOutcome(answer));
    setFocusOn({ purchase: purchase.purchase });
  };
  /** Opens the question with the purchase as it stands now, since credits may have been spent since the list was read. */
  const ask = async (purchase: PurchaseView) => {
    if (opening !== null) return;
    setSaid("");
    setOpening(purchase.purchase);
    const fresh = await onChanged();
    setOpening(null);
    const now = fresh ? fresh.purchases.find((each) => each.purchase === purchase.purchase) : purchase;
    if (now?.refundable) return setAsking(now);
    setSaid("This purchase can’t be refunded now.");
    setFocusOn({ purchase: purchase.purchase });
  };
  return (
    <div className="sm-purchases">
      <h3 id="sm-purchases-title">Purchases</h3>
      {list.purchases.length === 0 ? (
        <p className="sm-credit-empty">You haven’t bought any credits yet.</p>
      ) : (
        <ul ref={items} className="sm-credit-list" aria-labelledby="sm-purchases-title">
          {list.purchases.map((purchase) => (
            <li key={purchase.purchase} className="sm-credit sm-purchase" data-purchase={purchase.purchase} tabIndex={-1}>
              <time dateTime={purchase.createdAt} title={fullDate(purchase.createdAt)}>
                {shortDate(purchase.createdAt)}
              </time>
              <span className="sm-credit-what">
                <span className="sm-purchase-head">
                  {credits(purchase.credits)}
                  <span className="sm-purchase-state">{purchaseState(purchase)}</span>
                </span>
                {purchaseDetail(purchase).map((line) => (
                  <small key={line}>{line}</small>
                ))}
              </span>
              <span className="sm-purchase-end">
                <span className="sm-credit-amount">{dollars(purchase.cents)}</span>
                {list.canBuy && purchase.refundable ? (
                  <button
                    type="button"
                    className="sm-button sm-refund cursor-interaction"
                    aria-label={`Refund ${credits(purchase.unused ?? 0)} from ${shortDate(purchase.createdAt)}`}
                    {...busyButton(opening === purchase.purchase)}
                    onClick={() => void ask(purchase)}
                  >
                    Refund
                  </button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="sm-buy-said" role="status">
        {said}
      </p>
      {asking ? (
        <RefundQuestion
          purchase={asking}
          sending={sending}
          onCancel={() => {
            setAsking(null);
            setFocusOn({ purchase: asking.purchase });
          }}
          onConfirm={() => void refund(asking)}
        />
      ) : null}
    </div>
  );
}

/**
 * The question before a refund, as Primer's confirmation dialog asks one: the question as the title, one sentence,
 * Cancel, and the button with its verb and amount. The keyboard starts on Cancel, since the other button moves money;
 * Tab stays inside, and Escape or a click outside changes nothing (WAI-ARIA's dialog pattern, as RestructureDialog).
 */
function RefundQuestion({ purchase, sending, onCancel, onConfirm }: { purchase: PurchaseView; sending: boolean; onCancel(): void; onConfirm(): void }) {
  const box = useRef<HTMLElement>(null);
  const titleId = useId();
  const whatId = useId();
  useModalKeys(box, "[data-cancel]", onCancel);
  return (
    <>
      <div className="sm-preview-scrim" onClick={onCancel} />
      <section ref={box} className="sm-preview sm-refund-question" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={whatId}>
        <h2 id={titleId}>{refundQuestion(purchase)}</h2>
        <p id={whatId}>{refundWhat(purchase)}</p>
        <div className="sm-preview-actions">
          <button type="button" className="sm-button cursor-interaction" data-cancel="" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="sm-button sm-danger cursor-interaction" {...busyButton(sending)} onClick={onConfirm}>
            {`Refund ${dollars(refundCentsOf(purchase))}`}
          </button>
        </div>
      </section>
    </>
  );
}
