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

import { useState } from "react";
import { JOB_STEPS } from "@steelman/shared";
import type { JobView } from "@steelman/shared";
import { stopMyJob } from "../api.ts";
import { Icon } from "../icons.tsx";
import { jobStore, useJobs } from "./store.ts";
import { WAITING, cardLabel, jobName, outcomeSentence, stepWords } from "./words.ts";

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

export function JobCard() {
  const jobs = useJobs();
  const [closed, setClosed] = useState<string[]>(readClosed);
  const [stopping, setStopping] = useState<string | null>(null);
  const now = jobs ? Date.parse(jobs.now) : 0;
  const ended = (jobs?.ended ?? []).filter(
    (job) => job.endedAt !== null && now - Date.parse(job.endedAt) <= ENDED_SHOWN_MS && !closed.includes(job.job) && job.endedReason !== "account_deleted",
  );
  const shown = [...(jobs?.running ?? []), ...ended];
  const said = shown.map((job) => (job.state === "queued" || job.state === "running" ? cardLabel(job) : outcomeSentence(job))).join(" ");

  const stop = async (job: string) => {
    setStopping(job);
    await stopMyJob(job);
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
        <JobRow key={job.job} job={job} stopping={stopping === job.job} onStop={() => void stop(job.job)} onClose={() => close(job.job)} />
      ))}
    </div>
  );
}

function JobRow({ job, stopping, onStop, onClose }: { job: JobView; stopping: boolean; onStop(): void; onClose(): void }) {
  const going = job.state === "queued" || job.state === "running";
  const name = jobName(job.kind);
  const steps = stepsOf(job.kind);
  const at = job.step === null ? 0 : steps.indexOf(job.step);
  return (
    <section className="sm-card sm-ai sm-research sm-job" aria-label={name} aria-busy={going} data-state={job.state}>
      <p className="sm-research-title">
        <Icon name="bot" />
        {name}
      </p>
      {!going ? (
        <p className="sm-job-outcome">{outcomeSentence(job)}</p>
      ) : job.state === "queued" ? (
        <p className="sm-job-outcome">{WAITING}</p>
      ) : (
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
      )}
      <div className="sm-card-meta">
        <span />
        {going ? (
          <button type="button" className="sm-link-button cursor-interaction" aria-label={`Stop the ${name.toLowerCase()}`} aria-disabled={stopping || undefined} onClick={() => stopping || onStop()}>
            Stop
          </button>
        ) : (
          <button type="button" className="sm-icon-button cursor-interaction" aria-label={`Close the note about the ${name.toLowerCase()}`} data-tooltip="Close" onClick={onClose}>
            <Icon name="x" />
          </button>
        )}
      </div>
    </section>
  );
}
