// A row's AI draft on the board (K-03, K-01, K-04, A-05, M4f-4;
// plans/ai-buildout.md §2 and §5), as the prototype draws it (rowToggle and
// addSlot in docs/prototype/source/steelman-refined.html). The plus after a
// row's wordings opens the form to write, and a pair of icons at its top
// switches to an AI draft: the pen ("Write it yourself") and the robot ("AI
// draft"). AI mode has one optional field, and Start carries the price on its
// face, so the cost shows before anything runs; short credits fade it with
// M4c-5's lock. As Google Docs puts its AI help in the writing surface itself
// and GitHub offers Copilot beside the form a person fills in by hand, the AI
// is one choice of the same form, never a second place to go.
//
// While the draft runs, the row's slot shows the asker's running card, fed by
// their job list: whose AI is drafting, its steps with the current one
// marked, their note, and Stop. The shell's progress card shows the same job
// and speaks for both, so this card says nothing on its own. When the draft
// lands, Board.tsx (useDraftLanding) unfolds the row, lets the wording rise in
// at its end as the person's own new wording does (M3d-4), and says so once.
//
// Where drafts aren't on for the reader, or aren't offered here, none of this
// is drawn and the form is as it was (WordingSlot).

import { useEffect, useId, useRef, useState } from "react";
import type { DraftStartAnswer, JobView } from "@steelman/shared";
import { DRAFT_FOCUS_MAX, JOB_STEPS } from "@steelman/shared";
import { readMyAccount, stopMyJob } from "../api.ts";
import { Icon } from "../icons.tsx";
import { jobStore, useJobs } from "../jobs/store.ts";
import { shortSentence, startFace, stepWords, stopFailedSentence } from "../jobs/words.ts";
import { DraftCard, WORDING_CARD } from "./Forms.tsx";
import type { DraftText } from "./Forms.tsx";
import { DRAFT_FOCUS_LABEL, DRAFT_FOCUS_PLACEHOLDER, draftFocusSentence, draftHint, draftLandedSentence, draftRefusal, draftRunningLabel, draftRunningTitle, draftStartName } from "./draft-words.ts";

type Refused = Exclude<DraftStartAnswer, { status: "started" }> | "not_found" | "invalid" | "unreachable";

/** What the rows need to start a draft: present only while AI drafts are on for the reader on this board. */
export interface RowDrafts {
  board: string;
  start(argumentId: string, focus: string): Promise<DraftStartAnswer | "not_found" | "invalid" | "unreachable">;
}

/** Drafts started in this tab, so one that ends before the job list sees it running still lands. */
const startedHere = new Set<string>();
/** Each draft's note, kept in this tab only while it runs: the service clears it and never sends it back. */
const notes = new Map<string, string>();
/** The draft whose Stop takes the focus when its card is first drawn: the one just started from its form. */
let focusStopFor: string | null = null;

let myName: Promise<string | null> | null = null;

/** The reader's username, read once a page, for "lin_zhao’s AI", or null until it's known. */
function useMyName(on: boolean): string | null {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    if (!on) return;
    myName ??= readMyAccount().then(
      (account) => (account === "signed_out" ? null : account.username),
      () => null,
    );
    let current = true;
    void myName.then((known) => current && setName(known));
    return () => {
      current = false;
    };
  }, [on]);
  return name;
}

/** The pen and the robot at the top of the row's form. */
export function DraftToggle({ mode, price, onMode }: { mode: "write" | "ai"; price: number; onMode(mode: "write" | "ai"): void }) {
  return (
    <div className="sm-sort sm-mode-toggle" role="group" aria-label="How to add the wording">
      <button type="button" className="cursor-interaction" data-action="compose" aria-pressed={mode === "write"} aria-label="Write it yourself" data-tooltip="Write" onClick={() => onMode("write")}>
        <Icon name="pen-line" />
      </button>
      <button type="button" className="cursor-interaction" data-action="wording-open" aria-pressed={mode === "ai"} aria-label="AI draft" data-tooltip={draftHint(price)} onClick={() => onMode("ai")}>
        <Icon name="bot" />
      </button>
    </div>
  );
}

/** Start, with the price on its face; faded with the lock when the credits can't cover it. */
export function DraftStart({ price, balance, canBuy, sending, noteId, onStart }: { price: number; balance: number; canBuy: boolean; sending: boolean; noteId: string; onStart(): void }) {
  const short = balance < price ? shortSentence(price, balance, canBuy) : null;
  // Its name is its face, as Check's is, so a person who says what they see can press it (WCAG 2.5.3), and a screen
  // reader then hears what it does and, when the credits are short, why it's faded.
  return (
    <>
      <button
        type="button"
        className="sm-ai-start cursor-interaction"
        aria-describedby={short ? `${noteId}-what ${noteId}` : `${noteId}-what`}
        {...(short ? { "aria-disabled": true, "data-locked": "", "data-tooltip": short } : sending ? { "aria-disabled": true } : {})}
        onClick={() => short || sending || onStart()}
      >
        <span>
          <Icon name="bot" />
          {startFace(price)}
        </span>
      </button>
      <span id={`${noteId}-what`} className="sm-sr">
        {draftStartName(price)}
      </span>
      {short ? (
        <span id={noteId} className="sm-sr">
          {short}
        </span>
      ) : null}
    </>
  );
}

/** The running card in the row's slot: whose AI, its steps, the note as text, and Stop. */
export function DraftRunningCard({ job, name, focus, stopping, onStop, stopFailed = false }: { job: JobView; name: string | null; focus: string | null; stopping: boolean; onStop(): void; stopFailed?: boolean }) {
  const stop = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusStopFor !== job.job) return;
    focusStopFor = null;
    stop.current?.focus();
  }, [job.job]);
  const steps = JOB_STEPS.wording_draft;
  const at = job.step === null ? -1 : steps.indexOf(job.step as (typeof steps)[number]);
  return (
    <article className="sm-card sm-ai sm-research" aria-busy="true" aria-label={draftRunningLabel(name)}>
      <p className="sm-research-title">
        <Icon name="bot" />
        {draftRunningTitle(name)}
      </p>
      <ol className="sm-research-steps">
        {steps.map((step, index) => {
          const state = index < at ? "done" : index === at ? "now" : "next";
          return (
            <li key={step} data-state={state} aria-current={state === "now" ? "step" : undefined}>
              <Icon name={state === "done" ? "check" : state === "now" ? "loader-circle" : "circle-dashed"} />
              <span>{stepWords(job.kind, step)}</span>
            </li>
          );
        })}
      </ol>
      {/* ph-no-capture: the note is the person's own words. */}
      {focus ? <p className="sm-research-focus ph-no-capture">{draftFocusSentence(focus)}</p> : null}
      {stopFailed ? <p className="sm-research-focus">{stopFailedSentence(job.kind)}</p> : null}
      <div className="sm-card-meta">
        <span />
        <button ref={stop} type="button" className="sm-link-button cursor-interaction" aria-label="Stop the AI draft" aria-disabled={stopping || undefined} onClick={() => stopping || onStop()}>
          Stop
        </button>
      </div>
    </article>
  );
}

/** The AI form: the toggle, the note, Close, and Start. */
function AiForm({ price, onMode, onClose, onStart }: { price: number; onMode(mode: "write" | "ai"): void; onClose(): void; onStart(focus: string): Promise<Refused | null> }) {
  const jobs = useJobs();
  const [focus, setFocus] = useState("");
  const [sending, setSending] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const noteId = useId();
  useEffect(() => field.current?.focus(), []);
  const go = async () => {
    setSending(true);
    setSaid(null);
    const refused = await onStart(focus.trim());
    // A start the service took closes the form, so only a refusal comes back here.
    if (refused === null) return;
    setSending(false);
    setSaid(draftRefusal(refused, price, jobStore.get()?.canBuy ?? false));
  };
  return (
    <form
      className="sm-card sm-compose-card sm-ai"
      aria-label="AI draft of a clearer wording"
      onSubmit={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <DraftToggle mode="ai" price={price} onMode={onMode} />
      <textarea
        ref={field}
        className="sm-draft-claim sm-draft-solo ph-no-capture"
        maxLength={DRAFT_FOCUS_MAX}
        placeholder={DRAFT_FOCUS_PLACEHOLDER}
        aria-label={DRAFT_FOCUS_LABEL}
        value={focus}
        onChange={(event) => setFocus(event.target.value)}
      />
      <p className="sm-draft-said" role="status">
        {said}
      </p>
      <div className="sm-card-meta">
        <button type="button" className="sm-icon-button cursor-interaction" aria-label="Close" data-tooltip="Close" onClick={onClose}>
          <Icon name="x" />
        </button>
        <DraftStart price={price} balance={jobs?.balance ?? 0} canBuy={jobs?.canBuy ?? false} sending={sending} noteId={noteId} onStart={() => void go()} />
      </div>
    </form>
  );
}

interface RowDraftSlotProps {
  argumentId: string;
  drafts: RowDrafts;
  open: boolean;
  draft: DraftText;
  onOpen(): void;
  onChange(draft: DraftText): void;
  onClose(): void;
  onAdd(draft: DraftText): void;
  /** Closes the form once a draft has started, leaving the row unfolded. */
  onStarted(): void;
}

/** The last place in an unfolded row while AI drafts are on for the reader: the plus, the form with its toggle, or the running card. */
export function RowDraftSlot({ argumentId, drafts, open, draft, onOpen, onChange, onClose, onAdd, onStarted }: RowDraftSlotProps) {
  const jobs = useJobs();
  const [mode, setMode] = useState<"write" | "ai">("write");
  const [stopping, setStopping] = useState(false);
  const [stopFailed, setStopFailed] = useState(false);
  const before = useRef<HTMLSpanElement>(null);
  const price = jobs?.draftPrices?.wording_draft;
  // A job that ended between the list's two reads is in both lists, and has ended.
  const ended = new Set((jobs?.ended ?? []).map((job) => job.job));
  const running = jobs?.running.find((job) => job.kind === "wording_draft" && job.board === drafts.board && job.argument === argumentId && !ended.has(job.job));
  const name = useMyName(running !== undefined);

  // A closed form opens in writing mode again, as the prototype's does.
  useEffect(() => {
    if (!open) setMode("write");
  }, [open]);

  // When the running card goes (the draft ended, or Stop), the focus it held goes to the plus, rather than the page.
  const wasRunning = useRef(false);
  useEffect(() => {
    const lost = document.activeElement === null || document.activeElement === document.body;
    const next = before.current?.nextElementSibling;
    if (wasRunning.current && !running && lost && next instanceof HTMLElement && next.matches(".sm-add-card")) next.focus();
    wasRunning.current = running !== undefined;
  });

  const start = async (focus: string): Promise<Refused | null> => {
    const answer = await drafts.start(argumentId, focus);
    if (typeof answer === "object" && answer.status === "started") {
      // Noted before the job list is read, since the running card is drawn as soon as the list shows the job.
      startedHere.add(answer.job.job);
      if (focus) notes.set(answer.job.job, focus);
      focusStopFor = answer.job.job;
      await jobStore.refresh();
      onStarted();
      return null;
    }
    await jobStore.refresh();
    return answer;
  };
  const stop = async (job: string) => {
    setStopping(true);
    setStopFailed(false);
    if ((await stopMyJob(job)) === "failed") setStopFailed(true);
    await jobStore.refresh();
    setStopping(false);
  };

  let slot;
  if (running) {
    slot = <DraftRunningCard job={running} name={name} focus={notes.get(running.job) ?? null} stopping={stopping} stopFailed={stopFailed} onStop={() => void stop(running.job)} />;
  } else if (!open) {
    slot = (
      <button type="button" className="sm-add-card cursor-interaction" aria-label="Suggest a better version" data-tooltip="Suggest a version" onClick={onOpen}>
        <Icon name="plus" />
      </button>
    );
  } else if (price !== undefined && mode === "ai") {
    slot = <AiForm price={price} onMode={setMode} onClose={onClose} onStart={start} />;
  } else {
    slot = <DraftCard {...WORDING_CARD} top={price === undefined ? undefined : <DraftToggle mode="write" price={price} onMode={setMode} />} draft={draft} onChange={onChange} onClose={onClose} onAdd={onAdd} />;
  }
  return (
    <>
      <span ref={before} aria-hidden="true" />
      {slot}
    </>
  );
}

/**
 * Lands the reader's own drafts on this board (M4f-4): when a draft they started, or one the job list showed running,
 * ends with a wording, `onLanding` is told at once, so the board can read it and its card can rise in, and `onLanded`
 * once the board shows it, with the sentence to say.
 */
export function useDraftLanding({ board, on, argumentOf, onLanding, onLanded }: { board: string; on: boolean; argumentOf(versionId: string): string | null; onLanding(versionId: string, argumentId: string | undefined): void; onLanded(versionId: string, argumentId: string, said: string): void }) {
  const jobs = useJobs();
  const name = useMyName(on);
  const seen = useRef(new Set<string>());
  /** Wordings that landed and that the board doesn't show yet. */
  const pending = useRef(new Set<string>());
  // The board's callbacks are built anew on every render, so the effects reach them through a ref.
  const latest = useRef({ argumentOf, onLanding, onLanded, name });
  latest.current = { argumentOf, onLanding, onLanded, name };

  useEffect(() => {
    if (!jobs) return;
    const ended = new Set(jobs.ended.map((job) => job.job));
    for (const job of jobs.running) if (job.kind === "wording_draft" && job.board === board && !ended.has(job.job)) seen.current.add(job.job);
    for (const job of jobs.ended) {
      if (job.kind !== "wording_draft" || job.board !== board || !(seen.current.has(job.job) || startedHere.has(job.job))) continue;
      seen.current.delete(job.job);
      startedHere.delete(job.job);
      notes.delete(job.job);
      if (job.state !== "done" || !job.revision) continue;
      pending.current.add(job.revision.version);
      latest.current.onLanding(job.revision.version, job.argument);
    }
  }, [jobs, board]);

  // After each render, a landed wording the board now shows is said once. Its row is the one it's in now, which is
  // another argument's when the row was combined into it meanwhile.
  useEffect(() => {
    for (const version of pending.current) {
      const argument = latest.current.argumentOf(version);
      if (argument === null) continue;
      pending.current.delete(version);
      latest.current.onLanded(version, argument, draftLandedSentence(latest.current.name));
    }
  });
}
