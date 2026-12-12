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

import { useState } from "react";
import { JOB_STEPS } from "@steelman/shared";
import type { JobView } from "@steelman/shared";
import { stopMyJob } from "../api.ts";
import { Icon } from "../icons.tsx";
import { jobStore, runningJobs, useJobs, useStepsInRows } from "./store.ts";
import { cardLabel, jobName, jobNamed, outcomeSentence, stepWords, stopFailedSentence, waitingSentence } from "./words.ts";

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
  /** The job whose last Stop the service didn't take. */
  const [stopFailed, setStopFailed] = useState<string | null>(null);
  const now = jobs ? Date.parse(jobs.now) : 0;
  const ended = (jobs?.ended ?? []).filter(
    (job) => job.endedAt !== null && now - Date.parse(job.endedAt) <= ENDED_SHOWN_MS && !closed.includes(job.job) && job.endedReason !== "account_deleted",
  );
  const shown = [...runningJobs(jobs), ...ended];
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
  const close = (job: string) => {
    const next = [...closed, job];
    setClosed(next);
    keepClosed(next);
  };

  return (
    <div className="sm-jobs">
      <p className="sm-sr" role="status">
        {said}
      </p>
      {shown.map((job) => (
        <JobRow key={job.job} job={job} short={inRows.has(job.job)} stopping={stopping === job.job} stopFailed={failedStop === job.job} onStop={() => void stop(job.job)} onClose={() => close(job.job)} />
      ))}
    </div>
  );
}

function JobRow({ job, short, stopping, stopFailed, onStop, onClose }: { job: JobView; short: boolean; stopping: boolean; stopFailed: boolean; onStop(): void; onClose(): void }) {
  const going = job.state === "queued" || job.state === "running";
  const name = jobName(job.kind);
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
          <button type="button" className="sm-icon-button cursor-interaction" aria-label={`Close the note about ${jobNamed(job.kind)}`} data-tooltip="Close" onClick={onClose}>
            <Icon name="x" />
          </button>
        )}
      </div>
    </section>
  );
}
