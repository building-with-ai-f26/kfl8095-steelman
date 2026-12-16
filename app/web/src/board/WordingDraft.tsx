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
// marked, their note, and Stop. A row combined into another meanwhile shows it
// on the row it went into. The shell's progress card shows the same job short,
// with its own Stop, and speaks for both, so this card says nothing on its
// own. When the draft lands, Board.tsx (useDraftLanding) unfolds its row if no
// row is unfolded and no form is open, lets the wording rise in at its end as
// the person's own new wording does (M3d-4), and adds what the progress card
// doesn't say.
//
// Where drafts aren't on for the reader, or aren't offered here, none of this
// is drawn and the form is as it was (WordingSlot).

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { DraftStartAnswer, JobView } from "@steelman/shared";
import { DRAFT_FOCUS_MAX } from "@steelman/shared";
import { readMyAccount, stopMyJob } from "../api.ts";
import { Icon } from "../icons.tsx";
import { JobSteps } from "../jobs/JobCard.tsx";
import { jobStore, runningJobs, showStepsInRow, useJobs } from "../jobs/store.ts";
import { shortSentence, stopFailedSentence } from "../jobs/words.ts";
import { DraftCard, WORDING_CARD } from "./Forms.tsx";
import type { DraftText } from "./Forms.tsx";
import { DRAFT_FOCUS_LABEL, DRAFT_LANDED, YOUR_NOTE, draftAbout, draftRefusal, draftRunningLabel, draftRunningTitle } from "./draft-words.ts";

type Refused = Exclude<DraftStartAnswer, { status: "started" }> | "not_found" | "invalid" | "unreachable";

/** What the rows need to start a draft: present only while AI drafts are on for the reader on this board. */
export interface RowDrafts {
  board: string;
  start(argumentId: string, focus: string): Promise<DraftStartAnswer | "not_found" | "invalid" | "unreachable">;
  /** The row an argument's wordings are in now: itself, or the one it was combined into (display.ts finalArgument). */
  rowOf(argumentId: string): string;
}

const credits = (n: number) => `${n} ${n === 1 ? "credit" : "credits"}`;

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

/**
 * The pen and the robot at the top of the row's form. The robot's hint is drawn only for the eye (Hints.tsx), so a
 * screen reader hears what an AI draft does from its description. Start's face says the price (M4f-9), and the toggle
 * is drawn only once the price is known, so it still takes one.
 */
export function DraftToggle({ mode, onMode }: { mode: "write" | "ai"; price: number; onMode(mode: "write" | "ai"): void }) {
  const aboutId = useId();
  return (
    <>
      <div className="sm-sort sm-mode-toggle" role="group" aria-label="How to add the wording">
        <button type="button" className="cursor-interaction" data-action="compose" aria-pressed={mode === "write"} aria-label="Write it yourself" data-tooltip="Write" onClick={() => onMode("write")}>
          <Icon name="pen-line" />
        </button>
        <button type="button" className="cursor-interaction" data-action="wording-open" aria-pressed={mode === "ai"} aria-label="AI draft" aria-describedby={aboutId} data-tooltip={draftAbout()} onClick={() => onMode("ai")}>
          <Icon name="bot" />
        </button>
      </div>
      <span id={aboutId} className="sm-sr">
        {draftAbout()}
      </span>
    </>
  );
}

/** Start, with the price on its face; faded with the lock when the credits can't cover it. */
export function DraftStart({ price, balance, canBuy, sending, noteId, onStart }: { price: number; balance: number; canBuy: boolean; sending: boolean; noteId: string; onStart(): void }) {
  const short = balance < price ? shortSentence(price, balance, canBuy) : null;
  // Its name is its face, as Check's is, so a person who says what they see can press it (WCAG 2.5.3). Its form is named
  // "AI draft of a clearer wording", so it needs no sentence of its own (the builder's decision of Dec 12); a screen
  // reader hears why it's faded when the credits are short. The face's middle dot is only for the eye, so the name is
  // "Start 3 credits".
  return (
    <>
      <button
        type="button"
        className="sm-ai-start cursor-interaction"
        aria-describedby={short ? noteId : undefined}
        {...(short ? { "aria-disabled": true, "data-locked": "", "data-tooltip": short } : sending ? { "aria-disabled": true } : {})}
        onClick={() => short || sending || onStart()}
      >
        <span>
          <Icon name="bot" />
          Start <span aria-hidden="true">·</span> {credits(price)}
        </span>
      </button>
      {short ? (
        <span id={noteId} className="sm-sr">
          {short}
        </span>
      ) : null}
    </>
  );
}

interface RunningCardProps {
  job: JobView;
  name: string | null;
  focus: string | null;
  stopping: boolean;
  onStop(): void;
  stopFailed?: boolean;
  /** Told as the card leaves the page, before it's taken out, whether the focus was in it. */
  onGone?(heldFocus: boolean): void;
}

/** The running card in the row's slot: whose AI, its steps, the note as text, and Stop. */
export function DraftRunningCard({ job, name, focus, stopping, onStop, stopFailed = false, onGone }: RunningCardProps) {
  const card = useRef<HTMLElement>(null);
  const stop = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusStopFor !== job.job) return;
    focusStopFor = null;
    stop.current?.focus();
  }, [job.job]);
  // While this card shows the steps, the progress card shows the job short (JobCard.tsx).
  useEffect(() => showStepsInRow(job.job), [job.job]);
  // A layout effect's cleanup runs before React takes the card out, so the focus can still be seen inside it.
  const gone = useRef(onGone);
  gone.current = onGone;
  useLayoutEffect(() => {
    const element = card.current;
    return () => gone.current?.(element !== null && element.contains(document.activeElement));
  }, []);
  return (
    <article ref={card} className="sm-card sm-ai sm-research" aria-busy="true" aria-label={draftRunningLabel(name)}>
      <p className="sm-research-title">
        <Icon name="bot" />
        {draftRunningTitle(name)}
      </p>
      <JobSteps job={job} />
      {/* ph-no-capture: the note is the person's own words, in quotes after an icon that says what they are, as Check's
          busy robot says its state (Check.tsx). */}
      {focus ? (
        <p className="sm-research-focus ph-no-capture">
          <span className="sm-research-note" role="img" tabIndex={0} aria-label={YOUR_NOTE} data-tooltip={YOUR_NOTE}>
            <Icon name="message-square" />
          </span>
          {`“${focus}”`}
        </p>
      ) : null}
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

interface AiFormProps {
  price: number;
  /** The note, which the row keeps while its form is open, so switching to the pen and back keeps it. */
  note: string;
  onNote(note: string): void;
  onMode(mode: "write" | "ai"): void;
  onClose(): void;
  onStart(focus: string): Promise<Refused | null>;
}

/** The AI form: the toggle, the note under its label, Close, and Start. */
export function DraftAiForm({ price, note, onNote, onMode, onClose, onStart }: AiFormProps) {
  const jobs = useJobs();
  const [sending, setSending] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const noteId = useId();
  const fieldId = useId();
  useEffect(() => field.current?.focus(), []);
  const go = async () => {
    setSending(true);
    setSaid(null);
    const refused = await onStart(note.trim());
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
      {/* Labelled above the field, as GOV.UK's text inputs are, so the label stays once the note is typed. GOV.UK's guidance
          is to use no placeholder, so the label isn't said twice. */}
      <label htmlFor={fieldId} className="sm-draft-label">{DRAFT_FOCUS_LABEL}</label>
      <textarea
        ref={field}
        id={fieldId}
        className="sm-draft-claim sm-draft-solo ph-no-capture"
        maxLength={DRAFT_FOCUS_MAX}
        value={note}
        onChange={(event) => onNote(event.target.value)}
      />
      {/* Always drawn, though empty, so a screen reader announces a refusal when it's written here. */}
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
  const [note, setNote] = useState("");
  const [stopping, setStopping] = useState(false);
  /** The job whose last Stop the service didn't take, as the progress card keeps it. */
  const [stopFailed, setStopFailed] = useState<string | null>(null);
  const plus = useRef<HTMLButtonElement>(null);
  const price = jobs?.draftPrices?.wording_draft;
  // The draft's argument may have been combined into this row since it started.
  const running = runningJobs(jobs).find((job) => job.kind === "wording_draft" && job.board === drafts.board && job.argument !== undefined && drafts.rowOf(job.argument) === argumentId);
  const name = useMyName(running !== undefined);

  // A closed form opens in writing mode again, as the prototype's does, and its note starts empty.
  useEffect(() => {
    if (open) return;
    setMode("write");
    setNote("");
  }, [open]);

  // When the running card goes (the draft ended, or Stop) while the focus was in it, the focus goes to the plus in its
  // place, without moving the page. Focus anywhere else stays where it is.
  const cardHadFocus = useRef(false);
  useEffect(() => {
    if (running || !cardHadFocus.current) return;
    cardHadFocus.current = false;
    plus.current?.focus({ preventScroll: true });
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
    setStopFailed(null);
    if ((await stopMyJob(job)) === "failed") setStopFailed(job);
    await jobStore.refresh();
    setStopping(false);
  };

  let slot;
  if (running) {
    slot = (
      <DraftRunningCard
        job={running}
        name={name}
        focus={notes.get(running.job) ?? null}
        stopping={stopping}
        stopFailed={stopFailed === running.job}
        onStop={() => void stop(running.job)}
        onGone={(heldFocus) => (cardHadFocus.current = heldFocus)}
      />
    );
  } else if (!open) {
    slot = (
      <button ref={plus} type="button" className="sm-add-card cursor-interaction" aria-label="Suggest a better version" data-tooltip="Suggest a version" onClick={onOpen}>
        <Icon name="plus" />
      </button>
    );
  } else if (price !== undefined && mode === "ai") {
    slot = <DraftAiForm price={price} note={note} onNote={setNote} onMode={setMode} onClose={onClose} onStart={start} />;
  } else {
    slot = <DraftCard {...WORDING_CARD} top={price === undefined ? undefined : <DraftToggle mode="write" price={price} onMode={setMode} />} draft={draft} onChange={onChange} onClose={onClose} onAdd={onAdd} />;
  }
  return (
    <>
      <span aria-hidden="true" />
      {slot}
    </>
  );
}

/**
 * Lands the reader's own drafts on this board (M4f-4): when a draft they started, or one the job list showed running,
 * ends with a wording, `onLanding` is told at once, so the board can read it and its card can rise in, and `onLanded`
 * once the board shows it, with the sentence to say.
 */
export function useDraftLanding({ board, argumentOf, onLanding, onLanded }: { board: string; argumentOf(versionId: string): string | null; onLanding(versionId: string, argumentId: string | undefined): void; onLanded(versionId: string, argumentId: string, said: string): void }) {
  const jobs = useJobs();
  const seen = useRef(new Set<string>());
  /** Wordings that landed and that the board doesn't show yet. */
  const pending = useRef(new Set<string>());
  // The board's callbacks are built anew on every render, so the effects reach them through a ref.
  const latest = useRef({ argumentOf, onLanding, onLanded });
  latest.current = { argumentOf, onLanding, onLanded };

  useEffect(() => {
    if (!jobs) return;
    for (const job of runningJobs(jobs)) if (job.kind === "wording_draft" && job.board === board) seen.current.add(job.job);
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
      latest.current.onLanded(version, argument, DRAFT_LANDED);
    }
  });
}
