// The progress card (K-02, M4c-5; plans/ai-buildout.md §5, "During"), mounted
// once at the shell beside the analytics notice, so it shows on every page a
// signed-in person opens. For each job that is queued or running it shows the
// job's name, its steps with the current one marked, and Stop, in the
// prototype's progress styles (.sm-research, .sm-research-steps). A job that
// ended in the last 10 minutes, by the service's clock, says what happened in
// one sentence and can be closed; a closed job's ID is kept in the browser's
// storage, as the analytics notice keeps its choice, so it stays closed after
// a reload. Like Google Drive's upload card, it sits in a corner and stays
// across pages; like GitHub Actions' run page, it names each step and marks
// the one running.
//
// A screen reader hears each job's state, politely, from one status line, so
// the card's buttons sit outside the live region.
//
// While a row's own running card shows a draft's steps (M4f-4), the progress
// card shows that job short, its name and what it's doing in one line, with
// its Stop, so the same steps never show twice.
//
// Under 760 px the card spans the screen, so on a phone the notes about ended
// jobs collapse (K-02, M-15; found on staging on December 16, when two
// finished drafts' notes covered half a 375 px board). Two or more become one
// card, as Android groups notifications ("2 new messages") and Google Drive
// groups its uploads: a count, a chevron that opens the list of notes, and an
// X that closes them all. One keeps its own note, with its X beside its name.
// Jobs still going keep their own cards, above. The status line is the same.
// The page keeps the cards' height free at its foot, so nothing on it stays
// under them.

import { useEffect, useId, useRef, useState } from "react";
import { JOB_STEPS } from "@steelman/shared";
import type { JobView } from "@steelman/shared";
import { stopMyJob } from "../api.ts";
import { Icon } from "../icons.tsx";
import { jobStore, runningJobs, useJobs, useStepsInRows } from "./store.ts";
import { cardLabel, closeAllNotesLabel, hideNotesLabel, jobName, jobNamed, notesHeading, outcomeSentence, showNotesLabel, stepWords, stopFailedSentence, waitingSentence } from "./words.ts";

/** How long an ended job stays on the card, unless it's closed first. */
export const ENDED_SHOWN_MS = 10 * 60_000;
const CLOSED_STORE = "steelman-closed-jobs";
/** The most closed IDs kept: far more than ever show at once. */
const CLOSED_KEPT = 50;

function readClosed(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(CLOSED_STORE) ?? "[]");
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function keepClosed(ids: string[]): void {
  try {
    localStorage.setItem(CLOSED_STORE, JSON.stringify(ids.slice(-CLOSED_KEPT)));
  } catch {
    // Storage is blocked: the job stays closed until the page loads again.
  }
}

/** Where the card spans the screen (app.css), and ended jobs' notes collapse. */
const PHONE_QUERY = "(max-width: 759px)";
const isPhone = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(PHONE_QUERY).matches;

/** Whether the window is a phone's width, kept up to date as Board.tsx keeps its narrow board. */
function usePhone(): boolean {
  const [phone, setPhone] = useState(isPhone);
  useEffect(() => {
    const query = window.matchMedia(PHONE_QUERY);
    const changed = () => setPhone(query.matches);
    changed();
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  }, []);
  return phone;
}

const stepsOf = (kind: string): readonly string[] => (Object.hasOwn(JOB_STEPS, kind) ? JOB_STEPS[kind as keyof typeof JOB_STEPS] : []);

/** A job's steps with the one running marked, done ones ticked; a running job not yet on a step is on its first. */
export function JobSteps({ job }: { job: JobView }) {
  const steps = stepsOf(job.kind);
  const at = job.step === null ? (job.state === "running" ? 0 : -1) : steps.indexOf(job.step);
  return (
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
  );
}

export function JobCard() {
  const jobs = useJobs();
  const inRows = useStepsInRows();
  const [closed, setClosed] = useState<string[]>(readClosed);
  const [stopping, setStopping] = useState<string | null>(null);
  const phone = usePhone();
  /** Whether the collapsed card's list of notes is open. */
  const [open, setOpen] = useState(false);
  const listId = useId();
  const card = useRef<HTMLDivElement>(null);
  /** Set when a note closes with the cursor on the card, so the cursor moves somewhere sensible, not to the page. */
  const refocus = useRef(false);
  /** The job whose last Stop the service didn't take. */
  const [stopFailed, setStopFailed] = useState<string | null>(null);
  const now = jobs ? Date.parse(jobs.now) : 0;
  const ended = (jobs?.ended ?? []).filter(
    (job) => job.endedAt !== null && now - Date.parse(job.endedAt) <= ENDED_SHOWN_MS && !closed.includes(job.job) && job.endedReason !== "account_deleted",
  );
  const running = runningJobs(jobs);
  const shown = [...running, ...ended];
  const grouped = phone && ended.length >= 2;
  const going = (job: JobView) => job.state === "queued" || job.state === "running";
  const failedStop = shown.some((job) => job.job === stopFailed && going(job)) ? stopFailed : null;
  const said = [...shown.map((job) => (going(job) ? cardLabel(job) : outcomeSentence(job))), ...shown.filter((job) => job.job === failedStop).map((job) => stopFailedSentence(job.kind))].join(" ");

  const stop = async (job: string) => {
    setStopping(job);
    setStopFailed(null);
    const answer = await stopMyJob(job);
    if (answer === "failed") setStopFailed(job);
    await jobStore.refresh();
    setStopping(null);
  };
  const close = (jobs: string[]) => {
    refocus.current = phone && card.current !== null && card.current.contains(document.activeElement);
    const next = [...closed, ...jobs];
    setClosed(next);
    keepClosed(next);
  };

  // On a phone the cards span the screen, so the page keeps their height and a gap free at its foot (app.css), and
  // what's at the bottom of a board, such as Add an argument, can always be scrolled clear of them.
  useEffect(() => {
    const element = card.current;
    const root = element?.closest<HTMLElement>("#steelman-study");
    if (!phone || !element || !root) return;
    const measure = () => (element.querySelector(".sm-job") ? root.style.setProperty("--sm-jobs-space", `${element.offsetHeight + 24}px`) : root.style.removeProperty("--sm-jobs-space"));
    measure();
    const watching = new ResizeObserver(measure);
    watching.observe(element);
    return () => {
      watching.disconnect();
      root.style.removeProperty("--sm-jobs-space");
    };
  }, [phone]);
  // A list left open closes when the notes no longer collapse, so it starts closed the next time.
  useEffect(() => {
    if (!grouped) setOpen(false);
  }, [grouped]);
  // On a phone, after a note closes, the cursor goes to the next note's X, else to a running job's Stop, else to the
  // page's heading, without scrolling.
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    const next = card.current?.querySelector<HTMLElement>("[data-close-note]:not([hidden] *)") ?? card.current?.querySelector<HTMLElement>(".sm-job button") ?? document.querySelector<HTMLElement>("h1[tabindex='-1']");
    next?.focus({ preventScroll: true });
  });

  return (
    <div className="sm-jobs" ref={card}>
      <p className="sm-sr" role="status">
        {said}
      </p>
      {(grouped ? running : shown).map((job) => (
        <JobRow key={job.job} job={job} phone={phone} short={inRows.has(job.job)} stopping={stopping === job.job} stopFailed={failedStop === job.job} onStop={() => void stop(job.job)} onClose={() => close([job.job])} />
      ))}
      {grouped ? <JobNotes jobs={ended} open={open} listId={listId} onToggle={() => setOpen(!open)} onClose={(job) => close([job])} onCloseAll={() => close(ended.map((job) => job.job))} /> : null}
    </div>
  );
}

/** A note's X, which closes it. */
function CloseNote({ job, onClose }: { job: JobView; onClose(): void }) {
  return (
    <button type="button" className="sm-icon-button cursor-interaction" aria-label={`Close the note about ${jobNamed(job.kind)}`} data-tooltip="Close" data-close-note="" onClick={onClose}>
      <Icon name="x" />
    </button>
  );
}

/**
 * On a phone, two or more ended jobs' notes as one card (K-02, M-15): the count, a chevron that opens the list, and an
 * X that closes every note. The list is always there, hidden while closed, so the chevron's aria-controls names it.
 */
export function JobNotes({ jobs, open, listId, onToggle, onClose, onCloseAll }: { jobs: JobView[]; open: boolean; listId: string; onToggle(): void; onClose(job: string): void; onCloseAll(): void }) {
  const count = jobs.length;
  const heading = notesHeading(count);
  return (
    <section className="sm-card sm-ai sm-research sm-job sm-job-group" aria-label={heading}>
      <div className="sm-job-head">
        <p className="sm-research-title">
          <Icon name="bot" />
          {heading}
        </p>
        <button type="button" className="sm-icon-button cursor-interaction" aria-expanded={open} aria-controls={listId} aria-label={open ? hideNotesLabel(count) : showNotesLabel(count)} onClick={onToggle}>
          <Icon name={open ? "chevron-down" : "chevron-up"} />
        </button>
        <button type="button" className="sm-icon-button cursor-interaction" aria-label={closeAllNotesLabel(count)} data-tooltip="Close" onClick={onCloseAll}>
          <Icon name="x" />
        </button>
      </div>
      <ul id={listId} className="sm-job-list" hidden={!open}>
        {jobs.map((job) => (
          <li key={job.job}>
            <div className="sm-job-head">
              <p className="sm-job-name">{jobName(job.kind)}</p>
              <CloseNote job={job} onClose={() => onClose(job.job)} />
            </div>
            <p className="sm-job-outcome">{outcomeSentence(job)}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function JobRow({ job, phone, short, stopping, stopFailed, onStop, onClose }: { job: JobView; phone: boolean; short: boolean; stopping: boolean; stopFailed: boolean; onStop(): void; onClose(): void }) {
  const going = job.state === "queued" || job.state === "running";
  const name = jobName(job.kind);
  // On a phone, an ended job's note has no bottom row: its X sits beside its name.
  if (!going && phone)
    return (
      <section className="sm-card sm-ai sm-research sm-job sm-job-note" aria-label={name} aria-busy={false} data-state={job.state}>
        <div className="sm-job-head">
          <p className="sm-research-title">
            <Icon name="bot" />
            {name}
          </p>
          <CloseNote job={job} onClose={onClose} />
        </div>
        <p className="sm-job-outcome">{outcomeSentence(job)}</p>
      </section>
    );
  return (
    <section className="sm-card sm-ai sm-research sm-job" aria-label={name} aria-busy={going} data-state={job.state}>
      <p className="sm-research-title">
        <Icon name="bot" />
        {name}
      </p>
      {!going ? (
        <p className="sm-job-outcome">{outcomeSentence(job)}</p>
      ) : job.state === "queued" ? (
        <p className="sm-job-outcome">{waitingSentence(job.kind)}</p>
      ) : short ? (
        <p className="sm-job-outcome">{cardLabel(job)}</p>
      ) : (
        <JobSteps job={job} />
      )}
      {/* The status line above says it to a screen reader. */}
      {stopFailed ? <p className="sm-job-outcome">{stopFailedSentence(job.kind)}</p> : null}
      <div className="sm-card-meta">
        <span />
        {going ? (
          <button type="button" className="sm-link-button cursor-interaction" aria-label={`Stop ${jobNamed(job.kind)}`} aria-disabled={stopping || undefined} onClick={() => stopping || onStop()}>
            Stop
          </button>
        ) : (
          <CloseNote job={job} onClose={onClose} />
        )}
      </div>
    </section>
  );
}
