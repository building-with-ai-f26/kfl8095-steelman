// A wording's AI evidence check on its card (K-02, K-04, C-02, M4e-8;
// plans/ai-buildout.md §5, "A check, when it's ready"), in the prototype's
// shapes (aiDot, aiCheckMark, and aiEvidenceControls in
// docs/prototype/source/steelman-refined.html): the ochre robot says who, and
// the dot beside it says what, in the evidence meter's colors and in a shape
// that carries the same meaning without color: full supports, half partly,
// empty doesn't, and dashed when AI read nothing or the check is out of date.
//
// On the card's face the robot sits beside the meter and opens the card, as
// GitHub's status dot beside a commit opens its checks. In the opened card it
// sits beside "Does the evidence back this wording?" with Check, whose face
// carries the price. The robot there opens the check's panel as "edited"
// opens its panel: on the pointer, or a press that keeps it open. The panel
// lists each source with its outcome, quote, basis, and limits, as GitHub's
// checks panel lists each check with its own result, then who asked, when,
// and with which model, as Google's "About this result" says where a result
// comes from. As Wikipedia tags a source as a dead link or as failing
// verification, each source keeps its own outcome; only a dead link offers
// "Can’t open it?". Everything the model wrote is shown as plain text.
//
// Where AI checks are off for the reader, none of this is drawn, even when the
// browser still holds a check from before the switch (a poll doesn't resend
// unchanged wordings).

import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { can, checkMayBeAsked, hasReadableSource } from "@steelman/shared";
import type { CheckDetails, CheckOutcome, CheckSummary, VersionRow } from "@steelman/shared";
import { Icon } from "../icons.tsx";
import { jobStore, useJobs } from "../jobs/store.ts";
import { useReader } from "../reader.ts";
import { WHY } from "./display.ts";
import type { EvidenceBoard } from "./Evidence.tsx";
import { CHECKING, CHECK_NOT_ALLOWED, HIDDEN_TEXT, JUDGES_ONLY, askerSentence, checkFace, checkRefusal, checkShown, firstFiveSentence, sourceSentence, verdictSentence } from "./check-words.ts";
import type { CheckShown } from "./check-words.ts";
import { shortSentence } from "../jobs/words.ts";

/** The verdict's dot, as the prototype's aiDot draws it: 9 px, filled by how far the sources support the wording. */
export function CheckDot({ verdict }: { verdict: CheckShown }) {
  const circle = { cx: 5, cy: 5, r: 3.9 };
  return (
    <svg className="sm-ai-dot" viewBox="0 0 10 10" aria-hidden="true" strokeWidth={1.3}>
      {verdict === "supports" ? (
        <circle {...circle} fill="currentColor" stroke="currentColor" />
      ) : verdict === "partly" ? (
        <>
          <circle {...circle} fill="none" stroke="currentColor" />
          <path d="M5 1.1a3.9 3.9 0 0 0 0 7.8z" fill="currentColor" />
        </>
      ) : verdict === "doesnt" ? (
        <circle {...circle} fill="none" stroke="currentColor" />
      ) : (
        <circle {...circle} fill="none" stroke="currentColor" strokeDasharray="1.6 1.4" />
      )}
    </svg>
  );
}

/** A source's dot: its verdict, or dashed for a source with none. */
const sourceDot = (outcome: CheckOutcome): CheckShown => (outcome === "supports" || outcome === "partly" || outcome === "doesnt" ? outcome : "unread");

/** The busy robot while the reader's own check runs. */
function Busy() {
  return (
    <span className="sm-ai-glyph sm-ai-busy" role="img" tabIndex={0} aria-label={CHECKING} data-tooltip={CHECKING}>
      <Icon name="bot" />
    </span>
  );
}

/** The robot on the card's face, beside the meter: a button that opens the card, named by the verdict. Nothing without a check. */
export function CheckMark({ check, busy, expanded, controls, onOpen }: { check: CheckSummary | undefined; busy: boolean; expanded: boolean; controls: string; onOpen(): void }) {
  if (busy) return <Busy />;
  if (!check) return null;
  const said = verdictSentence(check);
  return (
    <button type="button" className="sm-ai-glyph cursor-interaction" data-verdict={checkShown(check)} aria-label={said} data-tooltip={said} aria-expanded={expanded} aria-controls={controls} onClick={onOpen}>
      <Icon name="bot" />
      <CheckDot verdict={checkShown(check)} />
    </button>
  );
}

/** Whether the reader's own check of this wording is queued or running, by their job list. */
export function useChecking(versionId: string): boolean {
  const jobs = useJobs();
  // A job that ended between the list's two reads is in both lists, and has ended.
  const ended = new Set((jobs?.ended ?? []).map((job) => job.job));
  return jobs?.running.some((job) => job.kind === "check" && job.revision?.version === versionId && !ended.has(job.job)) ?? false;
}

/** The robot on the card's face, with the reader's own running check making it busy. Nothing while AI checks are off for the reader. */
export function FaceCheck({ version, checks, expanded, controls, onOpen }: { version: VersionRow; checks: boolean; expanded: boolean; controls: string; onOpen(): void }) {
  const busy = useChecking(version.id);
  if (!checks) return null;
  return <CheckMark check={version.check} busy={busy} expanded={expanded} controls={controls} onOpen={onOpen} />;
}

/**
 * The check in the opened card: the heading it sits beside, the robot that opens the panel, Check, and the panel. With
 * AI checks off for the reader, only the heading.
 */
export function CheckControls({ version, board, heading }: { version: VersionRow; board: EvidenceBoard; heading: ReactNode }) {
  const reader = useReader();
  const jobs = useJobs();
  const running = useChecking(version.id);
  const [sending, setSending] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const panelId = useId();
  const noteId = useId();
  const check = board.checks ? version.check : undefined;
  const open = (pinned || hovered) && check !== undefined;
  const wasRunning = useRef(running);

  // When the reader's own check ends, the board is asked at once, so its result shows without waiting for the next poll.
  useEffect(() => {
    if (wasRunning.current && !running) board.checkEnded();
    wasRunning.current = running;
  }, [running, board]);

  // Escape closes the panel without moving the pointer (WCAG 1.4.13), as "edited" does.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setHovered(false);
      setPinned(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  if (!board.checks) return <>{heading}</>;

  const busy = running || sending;
  const cited = version.sourceIds.map((id) => board.sources[id]).filter((source) => source !== undefined);
  const offered = jobs !== null && !busy && hasReadableSource(cited) && checkMayBeAsked(version.check);
  const price = jobs?.checkPrice ?? 1;
  const refusal = can(reader, board.role, "check", { closed: board.closed });
  const blocked = refusal === "not_allowed" ? CHECK_NOT_ALLOWED : refusal === "board_closed" ? WHY.closed.why : null;
  const short = !blocked && jobs !== null && jobs.balance < price ? shortSentence(price, jobs.balance, jobs.canBuy ?? false) : null;

  const start = async () => {
    if (blocked || short || sending) return;
    setSending(true);
    setSaid(null);
    const answer = await board.startCheck(version);
    await jobStore.refresh();
    setSending(false);
    if (typeof answer === "object" && answer.status === "started") return;
    setSaid(checkRefusal(answer, jobStore.get()?.canBuy ?? false));
  };

  return (
    // The pointer can move from the robot onto the panel without it going (WCAG 1.4.13).
    <div className="sm-evcheck" onPointerLeave={(event) => event.pointerType === "mouse" && setHovered(false)}>
      <div className="sm-evcheck-head">
        {heading}
        {busy ? (
          <Busy />
        ) : check ? (
          <button
            type="button"
            className="sm-ai-glyph cursor-interaction"
            data-verdict={checkShown(check)}
            aria-label={verdictSentence(check)}
            aria-expanded={open}
            aria-controls={panelId}
            // A press keeps open what hovering showed (or opens it, on a phone), and a second press closes it.
            onClick={() => {
              setPinned(!pinned);
              setHovered(false);
            }}
            onPointerEnter={(event) => event.pointerType === "mouse" && setHovered(true)}
          >
            <Icon name="bot" />
            <CheckDot verdict={checkShown(check)} />
          </button>
        ) : null}
        {offered ? (
          <>
            <button
              type="button"
              className="sm-button sm-ai-check cursor-interaction"
              {...(blocked
                ? { "aria-disabled": true, "data-blocked": "", "data-tooltip": blocked, "aria-describedby": noteId }
                : short
                  ? { "aria-disabled": true, "data-locked": "", "data-tooltip": short, "aria-describedby": noteId }
                  : {})}
              onClick={() => void start()}
            >
              <span>
                <Icon name="bot" />
                {checkFace(price, version.check !== undefined)}
              </span>
            </button>
            {blocked || short ? (
              <span id={noteId} className="sm-sr">
                {blocked ?? short}
              </span>
            ) : null}
          </>
        ) : null}
      </div>
      <p className="sm-evcheck-said" role="status">
        {said}
      </p>
      {open && check ? <CheckPanel id={panelId} version={version} check={check} board={board} /> : null}
    </div>
  );
}

/** The check in full, read when the panel first opens and again when the check changes. */
function CheckPanel({ id, version, check, board }: { id: string; version: VersionRow; check: CheckSummary; board: EvidenceBoard }) {
  const reader = useReader();
  const [details, setDetails] = useState<CheckDetails | null | "loading">("loading");
  const { readCheck } = board;
  const key = `${check.at}|${check.outOfDate}`;
  useEffect(() => {
    let current = true;
    setDetails("loading");
    void readCheck(version.id).then((read) => current && setDetails(read));
    return () => {
      current = false;
    };
  }, [readCheck, version.id, key]);
  const mayReport = can(reader, board.role, "report", { closed: board.closed }) === null;

  return (
    <div className="sm-prev sm-evcheck-panel" id={id}>
      <p className="sm-prev-label">AI check</p>
      {details === "loading" ? (
        <p>Steelman is loading the check.</p>
      ) : details === null ? (
        <p>Steelman couldn’t load the check. Close it and try again.</p>
      ) : (
        <>
          {/* Only while the check is current: an old check's count may not be the wording's now. */}
          {!check.outOfDate && firstFiveSentence(details.sources.length, version.sourceIds.length) ? <p>{firstFiveSentence(details.sources.length, version.sourceIds.length)}</p> : null}
          <ul className="sm-evcheck-sources">
            {details.sources.map((source) => {
              const now = board.sources[source.source];
              return (
                // ph-no-capture: a source's title and the model's quote, basis, and limits are not ours to send.
                <li key={source.source} className="ph-no-capture">
                  <p className="sm-evcheck-source">
                    <span className="sm-ai-glyph" data-verdict={sourceDot(source.outcome)}>
                      <CheckDot verdict={sourceDot(source.outcome)} />
                    </span>
                    <b>{source.name}</b>
                  </p>
                  <p>{sourceSentence(source.outcome, source.reason)}</p>
                  {source.quote ? <blockquote className="sm-evcheck-quote">{`“${source.quote}”`}</blockquote> : null}
                  {source.basis || source.limits ? (
                    <dl className="sm-evcheck-notes">
                      {source.basis ? (
                        <>
                          <dt>Basis</dt>
                          <dd>{source.basis}</dd>
                        </>
                      ) : null}
                      {source.limits ? (
                        <>
                          <dt>Limits</dt>
                          <dd>{source.limits}</dd>
                        </>
                      ) : null}
                    </dl>
                  ) : null}
                  {source.outcome === "dead_link" && mayReport && now !== undefined && !now.unavailable ? (
                    <button type="button" className="sm-link-button cursor-interaction" onClick={() => void board.reportSource(source.source)}>
                      <Icon name="link-2-off" size={13} />
                      Can’t open it?
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <p className="ph-no-capture">{askerSentence(details.askedByName, details.at, details.model)}</p>
          <p>{JUDGES_ONLY}</p>
          <p>{HIDDEN_TEXT}</p>
        </>
      )}
    </div>
  );
}
