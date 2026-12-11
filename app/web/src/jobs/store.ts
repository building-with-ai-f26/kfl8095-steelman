// A person's AI jobs in the browser (K-02, M4c-5; plans/ai-buildout.md §4,
// "Progress has its own endpoint"). One small store holds the last answer of
// GET /api/account/jobs. It asks when a page loads, asks again every 3 seconds
// while any job is queued or running, and stops asking when none is. A start
// or a Stop tells it to ask at once. Signed out, the answer is null and it
// asks no more. Most links load the page, so the progress card is rebuilt
// from this list on every load.

import { useEffect, useSyncExternalStore } from "react";
import type { AccountJobs } from "@steelman/shared";
import { readMyJobs } from "../api.ts";

/** How often the store asks while a job is going, as the board asks for changes. */
export const JOBS_POLL_MS = 3_000;

export interface JobStore {
  /** The last answer, or null before the first and when signed out. */
  get(): AccountJobs | null;
  subscribe(listener: () => void): () => void;
  /** Asks now, and again in 3 seconds if a job is still going. */
  refresh(): Promise<void>;
}

/** A store over `read`, which `schedule` runs again after a wait; schedule answers a way to cancel. */
export function createJobStore({ read, schedule }: { read: () => Promise<AccountJobs | null>; schedule: (run: () => void, ms: number) => () => void }): JobStore {
  let current: AccountJobs | null = null;
  let cancel: (() => void) | null = null;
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
    // A list that couldn't be read keeps the last one, and asks again only if a job was going.
    if (answer !== null) {
      current = answer;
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

/** The person's jobs, asked for once when the first component that needs them is drawn. */
export function useJobs(): AccountJobs | null {
  useEffect(() => {
    if (started) return;
    started = true;
    void jobStore.refresh();
  }, []);
  return useSyncExternalStore(jobStore.subscribe, jobStore.get, () => null);
}
