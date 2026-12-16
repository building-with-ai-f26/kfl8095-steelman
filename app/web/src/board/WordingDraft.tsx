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
import type { DraftStartAnswer, JobView, SideDraftStartAnswer } from "@steelman/shared";
import { DRAFT_FOCUS_MAX } from "@steelman/shared";
import { readMyAccount, stopMyJob } from "../api.ts";
import { Icon } from "../icons.tsx";
import { JobSteps } from "../jobs/JobCard.tsx";
import { jobStore, runningJobs, showStepsInRow, useJobs } from "../jobs/store.ts";
import { shortSentence, stopFailedSentence } from "../jobs/words.ts";
import { isPaused, noticeFor } from "../priceNotice.ts";
import { ArgumentSlot, DraftCard, WORDING_CARD } from "./Forms.tsx";
import type { DraftText } from "./Forms.tsx";
import { DRAFT_LANDED, ROW_DRAFT_WORDS, SEARCH_ABOUT, SIDE_DRAFT_WORDS, SIDE_LANDED, YOUR_NOTE, draftChoice, draftRunningTitle } from "./draft-words.ts";
import type { DraftRefused as Refused, DraftWords } from "./draft-words.ts";
import type { Blocked } from "./display.ts";

/** What the rows need to start a draft: present only while AI drafts are on for the reader on this board. */
export interface RowDrafts {
  board: string;
  start(argumentId: string, focus: string, research?: boolean, credits?: number): Promise<DraftStartAnswer | "not_found" | "invalid" | "unreachable">;
  /** The row an argument's wordings are in now: itself, or the one it was combined into (display.ts finalArgument). */
  rowOf(argumentId: string): string;
  /** Starting a side's argument draft (M4g-5); without it, the sides offer no AI draft. */
  startSide?(optionId: string, focus: string, research?: boolean, credits?: number): Promise<SideDraftStartAnswer | "not_found" | "invalid" | "unreachable">;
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
export function DraftToggle({ mode, onMode, words = ROW_DRAFT_WORDS }: { mode: "write" | "ai"; price: number; onMode(mode: "write" | "ai"): void; words?: DraftWords }) {
  const aboutId = useId();
  return (
    <>
      <div className="sm-sort sm-mode-toggle" role="group" aria-label={words.groupLabel}>
        <button type="button" className="cursor-interaction" data-action="compose" aria-pressed={mode === "write"} aria-label="Write it yourself" data-tooltip="Write" onClick={() => onMode("write")}>
          <Icon name="pen-line" />
        </button>
        <button type="button" className="cursor-interaction" data-action="wording-open" aria-pressed={mode === "ai"} aria-label="AI draft" aria-describedby={aboutId} data-tooltip={words.about} onClick={() => onMode("ai")}>
          <Icon name="bot" />
        </button>
      </div>
      <span id={aboutId} className="sm-sr">
        {words.about}
      </span>
    </>
  );
}

/**
 * The globe beside the note (M4g-8): one pressed-or-not button named "Search", as the message boxes of ChatGPT and
 * Perplexity offer web search beside what is typed. Not pressed at first, so the cheaper draft is the default. Its
 * hover says what Search adds, and a screen reader hears it as its description.
 */
export function SearchToggle({ pressed, onToggle, about = SEARCH_ABOUT }: { pressed: boolean; onToggle(): void; about?: string }) {
  const aboutId = useId();
  return (
    <>
      <button type="button" className="sm-ai-search cursor-interaction" data-action="search" aria-pressed={pressed} aria-describedby={aboutId} data-tooltip={about} onClick={onToggle}>
        <Icon name="globe" />
        Search
      </button>
      <span id={aboutId} className="sm-sr">
        {about}
      </span>
    </>
  );
}

/**
 * Start, with the price on its face; faded with the lock when the credits can't cover it. In the 30 days before a rise
 * of its price, its hint and its description add the rise's sentence (M4j-7), after the lock's, and the face keeps the
 * old price until the date.
 */
export function DraftStart({
  price,
  balance,
  canBuy,
  sending,
  noteId,
  notice = null,
  onStart,
}: {
  price: number;
  balance: number;
  canBuy: boolean;
  sending: boolean;
  noteId: string;
  notice?: string | null;
  onStart(): void;
}) {
  const short = balance < price ? shortSentence(price, balance, canBuy) : null;
  const hint = [short, notice].filter((said) => said !== null).join(" ") || null;
  // Its name is its face, as Check's is, so a person who says what they see can press it (WCAG 2.5.3). Its form is named
  // "AI draft of a clearer wording", so it needs no sentence of its own (the builder's decision of Dec 12); a screen
  // reader hears why it's faded when the credits are short. The face's middle dot is only for the eye, so the name is
  // "Start 3 credits".
  return (
    <>
      <button
        type="button"
        className="sm-ai-start cursor-interaction"
        aria-describedby={hint ? noteId : undefined}
        {...(short ? { "aria-disabled": true, "data-locked": "" } : sending ? { "aria-disabled": true } : {})}
        {...(hint ? { "data-tooltip": hint } : {})}
        onClick={() => short || sending || onStart()}
      >
        <span>
          <Icon name="bot" />
          Start <span aria-hidden="true">·</span> {credits(price)}
        </span>
      </button>
      {hint ? (
        <span id={noteId} className="sm-sr">
          {hint}
        </span>
      ) : null}
    </>
  );
}

interface RunningCardProps {
  words?: DraftWords;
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
export function DraftRunningCard({ words = ROW_DRAFT_WORDS, job, name, focus, stopping, onStop, stopFailed = false, onGone }: RunningCardProps) {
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
    <article ref={card} className="sm-card sm-ai sm-research" aria-busy="true" aria-label={words.runningLabel(name)}>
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
  words?: DraftWords;
  /** The draft without sources' price where the globe is drawn or `sources` is false, else the researched draft's. */
  price: number;
  /** The researched draft's price, where the service offers both kinds: the globe is drawn (M4g-8). */
  searchPrice?: number;
  /** False where the service offers only the draft without sources. */
  sources?: boolean;
  /** The note, which the row keeps while its form is open, so switching to the pen and back keeps it. */
  note: string;
  onNote(note: string): void;
  onMode(mode: "write" | "ai"): void;
  onClose(): void;
  /** Starts the draft, naming the price Start showed (M4j-5). */
  onStart(focus: string, research: boolean, credits: number): Promise<Refused | null>;
}

/** The AI form: the toggle, the note under its label, Close, and Start. */
export function DraftAiForm({ words = ROW_DRAFT_WORDS, price: basePrice, searchPrice, sources, note, onNote, onMode, onClose, onStart }: AiFormProps) {
  const jobs = useJobs();
  const [search, setSearch] = useState(false);
  const { price, research } = draftChoice({ search, price: basePrice, searchPrice, sources });
  // The rise waiting for the kind Start would start, said in its hint (M4j-7).
  const notice = words.kinds ? noticeFor(jobs?.priceChanges, research ? words.kinds.researched : words.kinds.plain) : null;
  const [sending, setSending] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const noteId = useId();
  const fieldId = useId();
  useEffect(() => field.current?.focus(), []);
  const go = async () => {
    setSending(true);
    setSaid(null);
    const refused = await onStart(note.trim(), research, price);
    // A start the service took closes the form, so only a refusal comes back here.
    if (refused === null) return;
    setSending(false);
    setSaid(words.refusal(refused, price, jobStore.get()?.canBuy ?? false));
  };
  return (
    <form
      className="sm-card sm-compose-card sm-ai"
      aria-label={words.formLabel}
      onSubmit={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
      }}
    >
      {/* The globe sits at the right of the form's top line, across from the pen and the robot, so the buttons below keep
          to one line in a row's narrow card. */}
      <div className="sm-ai-top">
        <DraftToggle mode="ai" price={price} onMode={onMode} words={words} />
        {searchPrice !== undefined ? <SearchToggle pressed={search} onToggle={() => setSearch((on) => !on)} about={words.searchAbout} /> : null}
      </div>
      {/* Labelled above the field, as GOV.UK's text inputs are, so the label stays once the note is typed. GOV.UK's guidance
          is to use no placeholder, so the label isn't said twice. */}
      <label htmlFor={fieldId} className="sm-draft-label">{words.fieldLabel}</label>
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
        <DraftStart price={price} balance={jobs?.balance ?? 0} canBuy={jobs?.canBuy ?? false} sending={sending} noteId={noteId} notice={notice} onStart={() => void go()} />
      </div>
    </form>
  );
}

/**
 * What a slot's AI form offers from the service's prices (M4g-8): both kinds, with the draft without sources first and
 * the globe for the researched one; only one of them; or nothing, and then no robot.
 */
export function draftOfferFor(
  jobs: { draftPrices?: Partial<Record<string, number>>; sketchPrices?: Partial<Record<string, number>>; paused?: readonly string[] } | null | undefined,
  sketchKind: "wording_sketch" | "argument_sketch",
  researchedKind: "wording_draft" | "argument_draft",
): { price: number; searchPrice?: number; sources?: boolean } | undefined {
  // A kind switched off because it loses money is offered as if the service didn't offer it (M4j-8).
  const sketch = isPaused(jobs, sketchKind) ? undefined : jobs?.sketchPrices?.[sketchKind];
  const researched = isPaused(jobs, researchedKind) ? undefined : jobs?.draftPrices?.[researchedKind];
  return draftOffer(sketch, researched);
}

function draftOffer(sketch: number | undefined, researched: number | undefined): { price: number; searchPrice?: number; sources?: boolean } | undefined {
  if (sketch !== undefined) return researched !== undefined ? { price: sketch, searchPrice: researched } : { price: sketch, sources: false };
  return researched !== undefined ? { price: researched } : undefined;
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
  const offer = draftOfferFor(jobs, "wording_sketch", "wording_draft");
  const price = offer?.price;
  // The draft's argument may have been combined into this row since it started.
  const running = runningJobs(jobs).find((job) => (job.kind === "wording_draft" || job.kind === "wording_sketch") && job.board === drafts.board && job.argument !== undefined && drafts.rowOf(job.argument) === argumentId);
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

  const start = async (focus: string, research: boolean, credits: number): Promise<Refused | null> => {
    const answer = await drafts.start(argumentId, focus, research, credits);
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
    slot = <DraftAiForm {...offer} price={price} note={note} onNote={setNote} onMode={setMode} onClose={onClose} onStart={start} />;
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
export function useDraftLanding({ board, argumentOf, onLanding, onLanded }: { board: string; argumentOf(versionId: string): string | null; onLanding(versionId: string, where: { argument?: string; option?: string }): void; onLanded(versionId: string, argumentId: string, said: string, side: boolean): void }) {
  const jobs = useJobs();
  const seen = useRef(new Set<string>());
  /** Wordings that landed and that the board doesn't show yet, and whether each is a side's new argument (M4g-5). */
  const pending = useRef(new Map<string, boolean>());
  // The board's callbacks are built anew on every render, so the effects reach them through a ref.
  const latest = useRef({ argumentOf, onLanding, onLanded });
  latest.current = { argumentOf, onLanding, onLanded };

  useEffect(() => {
    if (!jobs) return;
    const drafts = (kind: string) => kind === "wording_draft" || kind === "argument_draft" || kind === "wording_sketch" || kind === "argument_sketch";
    for (const job of runningJobs(jobs)) if (drafts(job.kind) && job.board === board) seen.current.add(job.job);
    for (const job of jobs.ended) {
      if (!drafts(job.kind) || job.board !== board || !(seen.current.has(job.job) || startedHere.has(job.job))) continue;
      seen.current.delete(job.job);
      startedHere.delete(job.job);
      notes.delete(job.job);
      if (job.state !== "done" || !job.revision) continue;
      const side = job.kind === "argument_draft" || job.kind === "argument_sketch";
      pending.current.set(job.revision.version, side);
      latest.current.onLanding(job.revision.version, side ? { option: job.option } : { argument: job.argument });
    }
  }, [jobs, board]);

  // After each render, a landed wording the board now shows is said once. Its row is the one it's in now, which is
  // another argument's when the row was combined into it meanwhile.
  useEffect(() => {
    for (const [version, side] of pending.current) {
      const argument = latest.current.argumentOf(version);
      if (argument === null) continue;
      pending.current.delete(version);
      latest.current.onLanded(version, argument, side ? SIDE_LANDED : DRAFT_LANDED, side);
    }
  });
}

interface SideDraftSlotProps {
  optionId: string;
  optionName: string;
  drafts: RowDrafts;
  open: boolean;
  draft: DraftText;
  onOpen(): void;
  onChange(draft: DraftText): void;
  onClose(): void;
  onAdd(draft: DraftText): void;
  /** Closes the form once a draft has started. */
  onStarted(): void;
  blocked: Blocked | null;
  dropLabel?: string;
}

/**
 * The bottom of a side while AI drafts are on for the reader (M4g-5): the side's running card, above the plus, and the
 * plus's form with the pen and the robot, as the row's slot has (M4f-4). Someone who may not add sees the plus as before.
 */
export function SideDraftSlot({ optionId, optionName, drafts, open, draft, onOpen, onChange, onClose, onAdd, onStarted, blocked, dropLabel }: SideDraftSlotProps) {
  const jobs = useJobs();
  const [mode, setMode] = useState<"write" | "ai">("write");
  const [note, setNote] = useState("");
  const [stopping, setStopping] = useState(false);
  const [stopFailed, setStopFailed] = useState<string | null>(null);
  const offer = blocked ? undefined : draftOfferFor(jobs, "argument_sketch", "argument_draft");
  const price = offer?.price;
  const running = runningJobs(jobs).find((job) => (job.kind === "argument_draft" || job.kind === "argument_sketch") && job.board === drafts.board && job.option === optionId);
  const name = useMyName(running !== undefined);

  useEffect(() => {
    if (open) return;
    setMode("write");
    setNote("");
  }, [open]);

  // When the running card goes while the focus was in it, the focus goes to the side's plus, without moving the page.
  const cardHadFocus = useRef(false);
  useEffect(() => {
    if (running || !cardHadFocus.current) return;
    cardHadFocus.current = false;
    document.querySelector<HTMLElement>(`#sm-col-${CSS.escape(optionId)} .sm-add-idea`)?.focus({ preventScroll: true });
  });

  const start = async (focus: string, research: boolean, credits: number): Promise<Refused | null> => {
    const answer = drafts.startSide ? await drafts.startSide(optionId, focus, research, credits) : "not_found";
    if (typeof answer === "object" && answer.status === "started") {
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

  return (
    <>
      {running ? (
        <div className="sm-new-idea">
          <span aria-hidden="true" />
          <DraftRunningCard
            words={SIDE_DRAFT_WORDS}
            job={running}
            name={name}
            focus={notes.get(running.job) ?? null}
            stopping={stopping}
            stopFailed={stopFailed === running.job}
            onStop={() => void stop(running.job)}
            onGone={(heldFocus) => (cardHadFocus.current = heldFocus)}
          />
        </div>
      ) : null}
      {open && price !== undefined && mode === "ai" ? (
        <div className="sm-new-idea">
          <span aria-hidden="true" />
          <DraftAiForm words={SIDE_DRAFT_WORDS} {...offer} price={price} note={note} onNote={setNote} onMode={setMode} onClose={onClose} onStart={start} />
        </div>
      ) : (
        <ArgumentSlot
          optionName={optionName}
          open={open}
          draft={draft}
          onOpen={onOpen}
          onChange={onChange}
          onClose={onClose}
          onAdd={onAdd}
          blocked={blocked}
          dropLabel={dropLabel}
          top={price === undefined ? undefined : <DraftToggle mode="write" price={price} onMode={setMode} words={SIDE_DRAFT_WORDS} />}
        />
      )}
    </>
  );
}
