// A person's AI jobs in the browser (K-02, M4c-5; plans/ai-buildout.md §4,
// "Progress has its own endpoint"). One small store holds the last answer of
// GET /api/account/jobs. It asks when a page loads, asks again every 3 seconds
// while any job is queued or running, and stops asking when none is. A start
// or a Stop tells it to ask at once. Signed out, it forgets the list and asks
// no more; when the service can't be reached, it keeps the list and asks again
// while a job was going. Most links load the page, so the progress card is rebuilt
// from this list on every load.

import { useEffect, useSyncExternalStore } from "react";
import type { AccountJobs, JobView } from "@steelman/shared";
import { useAiHere } from "../ai-here.ts";
import { readMyJobs } from "../api.ts";

/** How often the store asks while a job is going, as the board asks for changes. */
export const JOBS_POLL_MS = 3_000;

export interface JobStore {
  /** The last answer, or null before the first and after the service says nobody is signed in. */
  get(): AccountJobs | null;
  subscribe(listener: () => void): () => void;
  /** Asks now, and again in 3 seconds if a job is still going. */
  refresh(): Promise<void>;
  /** The service's time, counted on from the last answer, whatever the browser's clock says, or null before the first. */
  now(): Date | null;
}

/**
 * A store over `read`, which `schedule` runs again after a wait; schedule answers a way to cancel. `read` answers the
 * list, "signed_out", or null when the service can't be reached. `clock` is the browser's.
 */
export function createJobStore({ read, schedule, clock = Date.now }: { read: () => Promise<AccountJobs | "signed_out" | null>; schedule: (run: () => void, ms: number) => () => void; clock?: () => number }): JobStore {
  let current: AccountJobs | null = null;
  let cancel: (() => void) | null = null;
  /** How far the service's clock was ahead of the browser's at the last answer, in milliseconds. */
  let ahead: number | null = null;
  /** Each read's number, so an older answer that arrives late is dropped. */
  let asked = 0;
  const listeners = new Set<() => void>();
  const going = (jobs: AccountJobs | null) => (jobs?.running.length ?? 0) > 0;

  async function refresh(): Promise<void> {
    cancel?.();
    cancel = null;
    const mine = ++asked;
    const answer = await read();
    if (mine !== asked) return;
    // Signed out: the list is forgotten and nothing asks again until a refresh.
    if (answer === "signed_out") {
      if (current !== null) {
        current = null;
        for (const listener of listeners) listener();
      }
      return;
    }
    // A list that couldn't be read keeps the last one, and asks again only if a job was going.
    if (answer !== null) {
      current = answer;
      ahead = Date.parse(answer.now) - clock();
      for (const listener of listeners) listener();
    }
    if (going(answer ?? current) && cancel === null) cancel = schedule(() => void refresh(), JOBS_POLL_MS);
  }

  return {
    get: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh,
    now: () => (ahead === null ? null : new Date(clock() + ahead)),
  };
}

/** The app's one store, on the service and the window's timers. */
export const jobStore = createJobStore({
  read: readMyJobs,
  schedule(run, ms) {
    const timer = window.setTimeout(run, ms);
    return () => window.clearTimeout(timer);
  },
});

let started = false;

/**
 * The person's jobs, asked for once when the first component that needs them is drawn. Where no AI can be started
 * (ai-here.ts) they are never asked for, so nothing that takes its price or its steps from them is drawn: Check, the
 * drafts' robot and Search, the test job, the progress card, and the notices of a price rise.
 */
export function useJobs(): AccountJobs | null {
  const { any } = useAiHere();
  useEffect(() => {
    if (started || !any) return;
    started = true;
    void jobStore.refresh();
  }, [any]);
  // Drawn outside a browser (a test's renderToString), the list is whatever the store last read.
  return useSyncExternalStore(jobStore.subscribe, jobStore.get, jobStore.get);
}

/**
 * The jobs still queued or running. The list reads running jobs and ended ones one after the other, so a job that ends
 * between the two reads is in both: its end is the newer news (M4e-8).
 */
export function runningJobs(jobs: AccountJobs | null): JobView[] {
  const ended = new Set((jobs?.ended ?? []).map((job) => job.job));
  return (jobs?.running ?? []).filter((job) => !ended.has(job.job));
}

/** The jobs whose steps a row's own running card shows now (M4f-4), so the progress card shows each of them short. */
let inRows: ReadonlySet<string> = new Set();
const inRowsListeners = new Set<() => void>();

/** A row's running card shows `job`'s steps until the answer is called. */
export function showStepsInRow(job: string): () => void {
  const change = (next: Set<string>) => {
    inRows = next;
    for (const listener of inRowsListeners) listener();
  };
  change(new Set([...inRows, job]));
  return () => change(new Set([...inRows].filter((each) => each !== job)));
}

/** The jobs a row's running card shows the steps of. */
export function useStepsInRows(): ReadonlySet<string> {
  return useSyncExternalStore(
    (listener) => {
      inRowsListeners.add(listener);
      return () => inRowsListeners.delete(listener);
    },
    () => inRows,
    () => inRows,
  );
}
