// Your account (M-07, M1-12, L-04): who you are, changing your username
// (M3d-15, in ChangeUsername.tsx) and your email (M2-8c, in ChangeEmail.tsx),
// how you sign in, the
// usage-analytics switch, Download your data, Sign out, and Delete account, in
// the prototype's Account card (profileMarkup, privacyGroup, deleteForm, and
// deletedMarkup in docs/prototype/source/steelman-refined.html), laid out as
// Google Account's settings are (the builder, Nov 22: "too cramped / too many
// lines"): the title with its back arrow on the page, then each group a card
// of its own, with a short title and rows of label and value, ruled only
// between rows (pages.css). Typing your
// username to confirm a deletion is GitHub's way too (checked on
// docs.github.com). Sign out sits at the foot of the card, above Delete
// account, as in the prototype; GitHub and Google keep it last in the account
// menu too (from memory). Your statistics (L-09, M3d-14) is the last group
// (M7-6): counts of what you wrote, as numbers with short labels, hexagons,
// and bars, with zeros shown quieter, as the prototype's profile Points do. With
// bought credits left, Delete account says how many are lost and offers
// Refund first (M4d-6), as OpenRouter warns that unused credits are forfeited
// and Google asks you to spend a Play balance before closing an account (both
// from memory).

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { CHOSEN, analyticsStatus, chooseAnalytics, turnOnAnalytics } from "./analytics.ts";
import type { AnalyticsStatus } from "./analytics.ts";
import type { AccountCredits, AccountPurchases, AccountStatistics, EmailNotifications } from "@steelman/shared";
import { deleteMyAccount, downloadMyData, listBoards, readEmailNotifications, readMyAccount, readMyAi, readMyCredits, readMyPurchases, readMyStatistics, setEmailNotifications, setMyAi } from "./api.ts";
import { CreditList } from "./Credits.tsx";
import { priceChangeSentence } from "./priceNotice.ts";
import { BuyCredits, returnSaid, useStripeReturn } from "./Purchases.tsx";
import { boughtLeft, deletionLoss, forgetSentToStripe, historyOpens } from "./purchases.ts";
import { HISTORY_FIRST, historyEntries } from "./credits.ts";
import { useJobs } from "./jobs/store.ts";
import { OnOffRow } from "./OnOffRow.tsx";
import { AiHeading } from "./AiHeading.tsx";
import { useAiHere } from "./ai-here.ts";
import { Icon } from "./icons.tsx";
import { signOut } from "./signIn/account.ts";
import { ChangeEmail } from "./signIn/ChangeEmail.tsx";
import { ChangeUsername } from "./signIn/ChangeUsername.tsx";
import type { MyAccount } from "./api.ts";
import { boardPath } from "./links.ts";
import { forgetTestUser } from "./testUser.ts";
import { TitleBar, usePlaceBefore } from "./BackLink.tsx";
import { forgetPlaces, rememberPlace } from "./places.ts";
import { busyButton } from "./busy.ts";
import { useRowEntrance, useStatisticEntrance } from "./rows.ts";
import { MOST_HEXAGONS, NOTHING_YET, barPercent, statisticTiles } from "./statistics.ts";
import type { Share, StatisticTile } from "./statistics.ts";
import type { IconName } from "./icons.tsx";

const DELETED = "deleted_account";

export function Account() {
  const [account, setAccount] = useState<MyAccount | "signed_out" | null>(null);
  /** Read with the account, so the page is drawn once, at its full height. */
  const [statistics, setStatistics] = useState<AccountStatistics | "failed">("failed");
  const [status, setStatus] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [downloading, setDownloading] = useState(false);
  /** Where Start opens the tour (L-02): the most recently changed board with arguments to point at, as the prototype's opens the last board. */
  const [tourBoard, setTourBoard] = useState<string | null>(null);
  const deleteLink = useRef<HTMLButtonElement>(null);
  const signOutButton = useRef<HTMLButtonElement>(null);
  const wasDeleting = useRef(false);
  /** Set by Refund first, so the cursor goes to the first Refund button instead of back to Delete account. */
  const toRefund = useRef(false);
  /** Counts Refund first's presses, each of which opens History, since History stays shut by itself (Dec 16). */
  const [refundFirst, setRefundFirst] = useState(0);
  /** Set when signing out failed, so the cursor goes back to Sign out once it can be pressed again. */
  const backToSignOut = useRef(false);
  const end = useRef<HTMLDivElement>(null);
  useRowEntrance(end);
  useEffect(() => {
    void Promise.all([readMyAccount(), readMyStatistics()]).then(([mine, counts]) => {
      setStatistics(counts === "signed_out" ? "failed" : counts);
      setAccount(mine);
    });
    void listBoards().then((list) => {
      if (typeof list === "string") return;
      setTourBoard(list.boards.find((board) => board.options.some((option) => option.arguments > 0))?.id ?? null);
    });
  }, []);
  // Your own profile links to Your statistics (L-03, M3d-16). The page draws only once it has read the account, so the
  // browser can't scroll to it by itself.
  useEffect(() => {
    if (account !== null && window.location.hash === "#statistics") document.getElementById("statistics")?.scrollIntoView();
  }, [account]);
  // Read before this screen notes itself below (M3a-1).
  const cameFrom = usePlaceBefore("/account");
  // Privacy, opened from here, leads back here (M3a-1).
  useEffect(() => rememberPlace(() => ({ path: "/account", name: "Your account" })), []);
  useEffect(() => {
    if (signingOut || !backToSignOut.current) return;
    backToSignOut.current = false;
    signOutButton.current?.focus();
  }, [signingOut]);
  // Cancel puts the cursor back on Delete account, and Refund first puts it on the first Refund button.
  useEffect(() => {
    if (wasDeleting.current && !deleting) {
      const refund = toRefund.current ? document.querySelector<HTMLElement>(".sm-history-fold .sm-refund") : null;
      toRefund.current = false;
      if (refund) {
        refund.scrollIntoView({ block: "center" });
        refund.focus();
      } else deleteLink.current?.focus();
    }
    wasDeleting.current = deleting;
  }, [deleting]);

  if (deleted) return <Deleted />;
  if (account === null) return null;
  if (account === "signed_out") return <p className="sm-meta">You’ve been signed out. Reload the page to sign in.</p>;

  const download = async () => {
    setDownloading(true);
    const saved = await downloadMyData();
    setDownloading(false);
    setStatus(saved ? "Your browser saved steelman-data.json." : "Steelman couldn’t download your data. Try again.");
  };
  const leave = async () => {
    setSigningOut(true);
    const ended = await signOut();
    if (!ended) {
      setStatus("Steelman couldn’t sign you out. Try again.");
      // Once it's drawn pressable again, the keyboard's place is back on it (the effect above). A timer here could run
      // before that, while the button was still disabled.
      backToSignOut.current = true;
      setSigningOut(false);
      return;
    }
    setSigningOut(false);
    forgetTestUser();
    forgetPlaces();
    forgetSentToStripe();
    // A fresh page, so nothing of the account stays in memory; signed out, it shows the first page (M6-2).
    window.location.assign("/");
  };
  return (
    <main className="sm-landing" data-canvas="cool">
      <div className="sm-landing-inner">
        <section className="sm-account" aria-labelledby="sm-account-title">
          <TitleBar here="/account" place={cameFrom}>
            <h1 id="sm-account-title">Your account</h1>
          </TitleBar>
          <div className="sm-rgroup">
            <ChangeUsername username={account.username ?? ""} onChanged={(username) => setAccount({ ...account, username })} onStatus={setStatus} />
            {account.email && <ChangeEmail email={account.email} onChanged={(email) => setAccount({ ...account, email })} onStatus={setStatus} />}
          </div>
          {/* As Notion: Google signs in to the account with the same email, so there's nothing to connect or
              disconnect (M2-8b). Accounts without an email are the demo's test people, who can't sign in. */}
          {account.email && (
            <div className="sm-rgroup">
              <h2>Sign in with</h2>
              <Row label="Email code" hint="We email you a code each time you sign in." />
              <Row label="Google" hint="You can sign in with Google if your Google account uses this email." />
            </div>
          )}
          {/* Email notifications (L-07, M3e-5), after Sign in with, as GitHub's settings put them under the account's email: only for an account with one. */}
          {account.email && <EmailGroup onChange={setStatus} />}
          {/* Only once there's a board with something to point at: before then, the tour hasn't shown either. */}
          {tourBoard && (
            <div className="sm-rgroup">
              <Row label="Tour" hint="Learn how voting works on a board.">
                <span className="sm-rrow-control">
                  <a className="sm-button cursor-interaction" href={`${boardPath(tourBoard)}?tour`}>
                    Start
                  </a>
                </span>
              </Row>
            </div>
          )}
          <AiGroup onChange={setStatus} openHistory={refundFirst} />
          <div className="sm-rgroup">
            <h2>Privacy</h2>
            <AnalyticsRow onChange={setStatus} />
            <Row label="Your data" hint="Download a copy of everything you wrote, voted on, and assessed.">
              <span className="sm-rrow-control">
                <button type="button" className="sm-button cursor-interaction" {...busyButton(downloading)} onClick={() => void download()}>
                  Download
                </button>
              </span>
            </Row>
            <Row label="Privacy notice">
              <span className="sm-rrow-control">
                <a className="sm-button cursor-interaction" href="/privacy">
                  Read
                </a>
              </span>
            </Row>
          </div>
          {/* The last group (the builder, Dec 16). ph-no-capture: what you wrote is counted for you alone, so analytics
              and screen replays don't see it (L-09). */}
          <div id="statistics" className="sm-rgroup sm-stats ph-no-capture">
            <div className="sm-stats-head">
              <h2>Your statistics</h2>
              <span className="sm-stats-lock" role="img" tabIndex={0} aria-label={ONLY_YOU} data-tooltip={ONLY_YOU}>
                <Icon name="lock" size={14} />
              </span>
            </div>
            {statistics === "failed" ? <p className="sm-stats-failed">Steelman couldn’t count what you wrote. Reload the page to try again.</p> : <Statistics counts={statistics} />}
          </div>
          <div ref={end} className="sm-account-end">
            <button ref={signOutButton} type="button" className="sm-button sm-signout cursor-interaction" {...busyButton(signingOut)} onClick={() => void leave()}>
              <Icon name="log-out" size={16} />
              Sign out
            </button>
            {deleting ? (
              <DeleteForm
                username={account.username ?? ""}
                onCancel={() => setDeleting(false)}
                onRefundFirst={() => {
                  toRefund.current = true;
                  setRefundFirst((n) => n + 1);
                  setDeleting(false);
                }}
                onDeleted={() => {
                  forgetTestUser();
                  forgetPlaces();
                  setDeleted(true);
                }}
              />
            ) : (
              <button ref={deleteLink} type="button" className="sm-link-button sm-delete-link cursor-interaction" onClick={() => setDeleting(true)}>
                Delete account
              </button>
            )}
          </div>
        </section>
      </div>
      {/* ph-no-capture: it can announce your new email, which screen replays leave out (M-08). */}
      <div id="sm-status" className="sm-live ph-no-capture" role="status" aria-live="polite">
        {status}
      </div>
    </main>
  );
}

/** What each email choice is called, what it covers, and what the status line says once it changes (M3e-5). */
const EMAIL_ROWS = [
  { kind: "replies", label: "Replies", hint: "Steelman emails you once a day when someone replies to your comment.", on: "Reply emails are on.", off: "Reply emails are off." },
  { kind: "closing", label: "Closing soon", hint: "Steelman emails you the day before a steelman you took part in closes.", on: "Closing-soon emails are on.", off: "Closing-soon emails are off." },
] as const;

/**
 * Email notifications (L-07, M3e-5): two on and off rows, as Usage analytics has, copied from GitHub's notification
 * settings, which subscribe you to what you take part in. Invitations and sign-in codes have no switch. Each change is
 * sent at once, one at a time, and a change that isn't saved puts the switch back.
 */
function EmailGroup({ onChange }: { onChange(status: string): void }) {
  const [choice, setChoice] = useState<EmailNotifications | null>(null);
  const sending = useRef(false);
  useEffect(() => {
    void readEmailNotifications().then(setChoice);
  }, []);
  if (choice === null) return null;
  const change = async (kind: "replies" | "closing", next: boolean, said: string) => {
    if (sending.current) return;
    sending.current = true;
    setChoice({ ...choice, [kind]: next });
    const saved = await setEmailNotifications({ [kind]: next });
    sending.current = false;
    setChoice(saved ?? choice);
    onChange(saved ? said : "Steelman couldn’t save that. Try again.");
  };
  return (
    <div className="sm-rgroup">
      <h2>Email notifications</h2>
      {EMAIL_ROWS.map((row) => (
        <OnOffRow key={row.kind} label={row.label} hint={row.hint} hintAsIcon on={choice[row.kind]} onChange={(next) => void change(row.kind, next, next ? row.on : row.off)} />
      ))}
    </div>
  );
}

/** Usage analytics, as the prototype's privacyGroup has it: the same choice as the first-visit notice and the privacy page, kept in this browser. No row when analytics aren't running here. */
function AnalyticsRow({ onChange }: { onChange(status: string): void }) {
  const [status, setStatus] = useState<AnalyticsStatus | null>(null);
  useEffect(() => {
    const read = () => void analyticsStatus().then(setStatus);
    read();
    // The first-visit notice changes the same choice; the row follows it.
    window.addEventListener(CHOSEN, read);
    return () => window.removeEventListener(CHOSEN, read);
  }, []);
  if (status === null || status === "none") return null;
  if (status === "signal")
    return (
      <Row label="Usage analytics" hint="Your browser asks sites not to track you.">
        <span className="sm-rrow-value">Off</span>
      </Row>
    );
  const change = async () => {
    if (status === "off") await turnOnAnalytics();
    else chooseAnalytics(false);
    const now = await analyticsStatus();
    setStatus(now);
    onChange(now === "on" ? "Usage analytics are on." : "Usage analytics are off. Nothing more is sent from this browser.");
  };
  // The switch (M4d-11) keeps the keyboard's place itself, since it stays on the page as it changes.
  return <OnOffRow label="Usage analytics" hint="Steelman sends PostHog the pages you visit, what you click, and replays of your screen. Anything you type is hidden." hintAsIcon on={status === "on"} onChange={() => void change()} />;
}

const AI_HINT = "While AI is off, Steelman shows you no AI tools or checks, and you can’t spend credits.";

/**
 * The AI card (K-04, K-01, M-07; M4b-2, M4b-4, M4d-7, M4d-10), as the builder approved it on December 15: one "AI"
 * heading with the robot, an info icon whose hint is the switch's description, and a switch at the heading's right end,
 * as Google's and Apple's settings put one (WAI-ARIA's switch pattern). Then Credits, the balance, and, where buying is
 * on, one "Buy credits" button that opens the packs in a dialog, as OpenAI's, Anthropic Console's, and OpenRouter's
 * billing pages have one button by the balance. History is under it, its chevron working as GOV.UK's details component
 * does: the credit history, one line an entry, each purchase on its own line (M4d-13). Since Dec 16 it lists
 * purchases, refunds, and gifts, and no AI use, as OpenAI's and Anthropic Console's billing pages list only payments by
 * the balance. It shows its five newest lines first, as GitHub's lists and Google's account pages show a few items
 * first, and its chevron expands the rest (Dec 16). It expands by itself only while Stripe hasn't answered a refund on a
 * line that isn't shown, Refund first expands it, and so does a refund whose purchase's line isn't shown. No card until
 * the switch, the credits, and the purchases have been read, so it's drawn once, at its full height, as the
 * analytics row waits for its status.
 *
 * Where the service can start no AI (ai-here.ts, Dec 17) there is no card, except for someone who has a purchase: they
 * get the balance and History under "Purchases", so they can still see what they paid for and refund it, with no switch
 * and nothing to buy.
 */
function AiGroup({ onChange, openHistory }: { onChange(status: string): void; openHistory: number }) {
  const aiHere = useAiHere().any;
  const [ai, setAi] = useState<{ on: boolean } | null>(null);
  const [credits, setCredits] = useState<AccountCredits | "failed" | null>(null);
  /** Null when they couldn't be read: then nothing about buying shows. */
  const [purchases, setPurchases] = useState<AccountPurchases | null>(null);
  /** Whether the last read of the purchases failed, which where AI is off is said in the card, with Try again. */
  const [purchasesFailed, setPurchasesFailed] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  /** The first row Show more added, which takes the keyboard's place once Show more has gone. */
  const [firstAdded, setFirstAdded] = useState<string | null>(null);
  const sending = useRef(false);
  const historyId = useId();
  const expandHistory = useCallback(() => setHistoryOpen(true), []);
  // Refund first opens History in the same render that closes the delete form, so its first Refund button can take the
  // cursor (React's pattern for adjusting state when a prop changes).
  const [openedFor, setOpenedFor] = useState(openHistory);
  if (openedFor !== openHistory) {
    setOpenedFor(openHistory);
    setHistoryOpen(true);
  }
  const load = useCallback(
    () =>
      Promise.all([readMyAi(), readMyCredits(), readMyPurchases()]).then(([mine, read, bought]) => {
        setCredits(read ?? "failed");
        setPurchases(bought === "signed_out" ? null : bought);
        setPurchasesFailed(bought === null);
        setAi(mine);
      }),
    [],
  );
  useEffect(() => void load(), [load]);
  // History's lines, and the purchases on the five shown while it is collapsed.
  const entries = credits !== null && credits !== "failed" ? historyEntries(credits.rows, purchases) : [];
  const canExpand = entries.length > HISTORY_FIRST || (credits !== null && credits !== "failed" && credits.more);
  const shown = new Set(entries.slice(0, HISTORY_FIRST).flatMap((entry) => (entry.purchase ? [entry.purchase.purchase] : [])));
  // History expands by itself while Stripe hasn't answered a refund on a line not shown, and stays as the person leaves
  // it otherwise.
  const needsHistory = historyOpens(purchases, shown);
  useEffect(() => {
    if (needsHistory) setHistoryOpen(true);
  }, [needsHistory]);
  const rereadCredits = () => readMyCredits().then((read) => void (read && setCredits(read)));
  // Back from Stripe's page (M4d-7): what the page says until the purchase is paid, then the balance read again.
  const back = useStripeReturn(purchases, setPurchases, () => void rereadCredits());
  // A job that ends while the page is open may give its credit back, so the balance is read again (M4c-5). History lists
  // no AI use (Dec 16), so its rows don't change.
  const jobs = useJobs();
  const endedJobs = jobs?.ended.map((job) => job.job).join(" ") ?? null;
  const seenEnded = useRef<string | null>(null);
  useEffect(() => {
    if (endedJobs === null) return;
    const first = seenEnded.current === null;
    seenEnded.current = endedJobs;
    if (!first) void readMyCredits().then((read) => read && setCredits(read));
  }, [endedJobs]);
  // Where AI is off, the card is for someone with a purchase: in their list, or, when the list couldn't be read, in
  // their credit history.
  const boughtSome = purchases !== null ? purchases.purchases.length > 0 : purchasesFailed && credits !== null && credits !== "failed" && credits.rows.some((row) => row.purchase !== undefined || row.reason === "purchase");
  if (aiHere ? ai === null : !boughtSome) return null;
  const showMore = async () => {
    if (credits === null || credits === "failed" || loadingMore) return;
    setLoadingMore(true);
    const next = await readMyCredits(credits.rows.at(-1)?.id ?? null);
    setLoadingMore(false);
    if (!next) return onChange("Steelman couldn’t read more of your credits. Try again.");
    setFirstAdded(next.rows[0]?.id ?? null);
    setCredits({ balance: next.balance, rows: [...credits.rows, ...next.rows], more: next.more });
  };
  const change = async (on: boolean) => {
    if (sending.current) return;
    sending.current = true;
    const taken = await setMyAi(on);
    sending.current = false;
    if (!taken) return onChange("Steelman couldn’t change your AI setting. Try again.");
    setAi({ on });
    onChange(on ? "AI is on for your account." : "AI is off for your account.");
  };
  return (
    <section className="sm-rgroup sm-ai-card" aria-labelledby="sm-account-ai-title">
      {ai !== null && aiHere ? <AiHeading level={2} titleId="sm-account-ai-title" hint={AI_HINT} on={ai.on} onChange={(on) => void change(on)} /> : <h2 id="sm-account-ai-title">Purchases</h2>}
      {!aiHere && purchasesFailed ? (
        <div className="sm-rrow">
          <span className="sm-rrow-label">Steelman couldn’t read your purchases.</span>
          <span className="sm-rrow-control">
            <button type="button" className="sm-button cursor-interaction" onClick={() => void load()}>
              Try again
            </button>
          </span>
        </div>
      ) : null}
      {/* ph-no-capture: what you spent is yours alone, so screen replays leave it out, as Your statistics. */}
      {credits === "failed" ? (
        <p className="sm-credit-empty">Steelman couldn’t read your credits. Reload the page to try again.</p>
      ) : credits !== null ? (
        <div className="sm-credits ph-no-capture">
          <div className="sm-rrow">
            <span className="sm-rrow-label">Credits</span>
            <span className="sm-rrow-control">
              <span className="sm-rrow-value">{credits.balance}</span>
              {aiHere && purchases?.canBuy ? <BuyCredits packs={purchases.packs} /> : null}
            </span>
          </div>
          {/* Each rise waiting to take effect (M4j-7), one sentence with a calendar, as the button's hint says it. */}
          {(jobs?.priceChanges ?? []).map((change) => (
            <p key={change.kind} className="sm-price-notice">
              <Icon name="calendar" />
              <span>{priceChangeSentence(change)}</span>
            </p>
          ))}
          {purchases?.canBuy ? (
            <p className="sm-buy-said" role="status">
              {returnSaid(back)}
            </p>
          ) : null}
          {canExpand ? (
            <button type="button" className="sm-history-toggle cursor-interaction" aria-expanded={historyOpen} aria-controls={historyId} onClick={() => setHistoryOpen(!historyOpen)}>
              <Icon name="history" />
              <span>History</span>
              <Icon name="chevron-down" className="sm-history-chevron" />
            </button>
          ) : (
            // Five lines or fewer: nothing to expand, so no button and no chevron.
            <div className="sm-history-toggle sm-history-still">
              <Icon name="history" />
              <span>History</span>
            </div>
          )}
          <div id={historyId} className="sm-history-fold">
            <CreditList
              collapsed={!historyOpen}
              onExpand={expandHistory}
              rows={credits.rows}
              more={credits.more}
              busy={loadingMore}
              focusId={firstAdded}
              onMore={() => void showMore()}
              purchases={purchases}
              onChanged={async () => {
                const [bought] = await Promise.all([readMyPurchases(), rereadCredits()]);
                if (bought === "signed_out" || bought === null) return null;
                setPurchases(bought);
                return bought;
              }}
            />
          </div>
        </div>
      ) : null}
    </section>
  );
}

const ONLY_YOU = "Only you can see these numbers.";

const STATISTIC_ICONS: Record<StatisticTile["name"], IconName> = {
  arguments: "arrow-up-down",
  wordings: "arrow-left-right",
  sources: "paperclip",
  comments: "message-square",
  boards: "layout-grid",
};

/**
 * Your statistics as a grid of tiles (M7-6): an icon, a big number, a short label, and for arguments and wordings
 * the share in their option's top three or leading their row. The number over its short noun is how GitHub's profile
 * counts followers; the grid of tiles is Duolingo's and Stack Overflow's; and the filled share is Apple Fitness's ring,
 * drawn with Steelman's hexagon (GitHub checked Dec 16, the others from memory).
 */
function Statistics({ counts }: { counts: AccountStatistics }) {
  const tiles = statisticTiles(counts);
  if (!tiles.length) return <NothingYet />;
  return (
    <ul className="sm-stats-grid">
      {tiles.map((tile) => (
        <Statistic key={tile.name} tile={tile} />
      ))}
    </ul>
  );
}

/** One count. Its full sentence is its hint, on hover and focus, and its name for a screen reader. */
function Statistic({ tile }: { tile: StatisticTile }) {
  const item = useRef<HTMLLIElement>(null);
  useStatisticEntrance(item);
  return (
    <li ref={item} data-statistic={tile.name}>
      <div className="sm-stat" role="img" tabIndex={0} aria-label={tile.text} data-tooltip={tile.text} data-zero={tile.zero ? "" : undefined}>
        <Icon name={STATISTIC_ICONS[tile.name]} size={16} />
        <span className="sm-stat-value">{tile.value}</span>
        <span className="sm-stat-label">{tile.label}</span>
        {tile.share && <ShareMark share={tile.share} />}
      </div>
    </li>
  );
}

/** A new account's statistics: hexagons waiting to be filled. */
function NothingYet() {
  return (
    <div className="sm-stats-nothing" role="img" tabIndex={0} aria-label={NOTHING_YET} data-tooltip={NOTHING_YET}>
      <Hexagons share={{ some: 0, of: 5 }} />
      <span>Nothing yet</span>
    </div>
  );
}

/** A hexagon for each, filled for the ones that count; past one line of them, a bar filled by their share. */
function ShareMark({ share }: { share: Share }) {
  if (share.of <= MOST_HEXAGONS) return <Hexagons share={share} />;
  return (
    <span className="sm-stat-bar">
      <span style={{ width: `${barPercent(share)}%` }} />
    </span>
  );
}

const HEX_WIDE = 14;
/** One point-up hexagon, as the logo and the hexagon on a side's header are, 5.5 units from its centre to each corner. */
const HEX_CORNERS = Array.from({ length: 6 }, (_, k) => [5.5 * Math.cos(Math.PI / 6 + (k * Math.PI) / 3), 5.5 * Math.sin(Math.PI / 6 + (k * Math.PI) / 3)] as const);

function Hexagons({ share }: { share: Share }) {
  const width = share.of * HEX_WIDE;
  return (
    <svg className="sm-stat-hexes" width={width} height={14} viewBox={`0 0 ${width} 14`} aria-hidden="true">
      {Array.from({ length: share.of }, (_, at) => (
        <polygon key={at} data-on={at < share.some ? "" : undefined} points={HEX_CORNERS.map(([x, y]) => `${(x + 5.5 + at * HEX_WIDE).toFixed(2)},${(y + 7).toFixed(2)}`).join(" ")} />
      ))}
    </svg>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children?: React.ReactNode }) {
  const row = useRef<HTMLDivElement>(null);
  useRowEntrance(row);
  return (
    <div ref={row} className="sm-rrow">
      <span className="sm-rrow-label">
        {label}
        {hint && <small>{hint}</small>}
      </span>
      {children}
    </div>
  );
}

function DeleteForm({ username, onCancel, onRefundFirst, onDeleted }: { username: string; onCancel(): void; onRefundFirst(): void; onDeleted(): void }) {
  const [typed, setTyped] = useState("");
  /** The bought credits this deletion loses (M4d-6), read when the form opens; none until then, or when they can't be read. */
  const [lost, setLost] = useState({ credits: 0, canRefund: false });
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const errorId = useId();
  useEffect(() => field.current?.focus(), []);
  useEffect(() => {
    let open = true;
    void readMyPurchases().then((list) => {
      if (open && list !== null && list !== "signed_out") setLost(boughtLeft(list));
    });
    return () => {
      open = false;
    };
  }, []);

  const confirm = async () => {
    // As the service does, capitals don't matter.
    if (typed.trim().toLowerCase() !== username.toLowerCase()) {
      setError(`Type ${username} exactly.`);
      field.current?.focus();
      return;
    }
    setSending(true);
    const outcome = await deleteMyAccount(typed.trim());
    setSending(false);
    if (outcome === "done") return onDeleted();
    setError(outcome === "failed" ? "Steelman couldn’t delete your account, so nothing was deleted. Try again." : `Type ${username} exactly.`);
    field.current?.focus();
  };
  return (
    <div className="sm-pw-form sm-delete-form" role="group" aria-labelledby="sm-delete-title">
      <h3 id="sm-delete-title">Delete your account?</h3>
      <p>
        Your email, votes, and assessments are removed. Arguments, wordings, and sources you wrote stay on their boards, credited to <b>{DELETED}</b>.
      </p>
      <p>A board you own passes to its longest-standing contributor. A board with no other contributor is deleted.</p>
      <p>Your comments are deleted.</p>
      {lost.credits > 0 ? (
        <p className="sm-delete-credits">
          {deletionLoss(lost.credits)}
          {lost.canRefund ? (
            <button type="button" className="sm-link-button cursor-interaction" onClick={onRefundFirst}>
              Refund first
            </button>
          ) : null}
        </p>
      ) : null}
      <label>
        {`Type ${username} to confirm`}
        <input
          ref={field}
          type="text"
          autoComplete="off"
          spellCheck={false}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void confirm();
            if (event.key === "Escape") onCancel();
          }}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
        />
      </label>
      {error && (
        <p className="sm-field-error" id={errorId}>
          {error}
        </p>
      )}
      <div>
        <button type="button" className="sm-button cursor-interaction" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="sm-button sm-danger cursor-interaction" {...busyButton(sending)} onClick={() => void confirm()}>
          Delete account
        </button>
      </div>
    </div>
  );
}

function Deleted() {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <main className="sm-landing" data-canvas="cool" aria-label="Account deleted">
      <div className="sm-landing-inner">
        <section className="sm-rail-card sm-landing-auth">
          <h1 ref={heading} tabIndex={-1} className="sm-auth-title">
            Your account is deleted
          </h1>
          <p className="sm-auth-text">{`Your email, votes, and assessments are gone. What you wrote stays on its boards, credited to ${DELETED}.`}</p>
          <p className="sm-auth-text">Your comments are gone too.</p>
          <a className="sm-button sm-solid cursor-interaction" href="/">
            Back to Steelman
          </a>
        </section>
      </div>
    </main>
  );
}
