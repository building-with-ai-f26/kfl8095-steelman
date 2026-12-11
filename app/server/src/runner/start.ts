// Starting a job and handing it to the queue (M4c-4, K-02, K-04). The
// service's routes (M4c-5) call this: startJob checks and spends in one
// transaction, then the queue is asked to run the job. When the queue
// refuses, the job is failed with the reason `queue`, which gives the credit
// back, and the answer says so.

import type { Environment } from "./settings.ts";
import { failJob, printAlert, startJob } from "./jobs.ts";
import type { AlertLog, JobServices, StartResult } from "./jobs.ts";
import type { JobQueue } from "./queue.ts";

/** What a person asks to start. */
export type StartInput = Parameters<typeof startJob>[1];

/** A start's answer, or a job that started and that the queue refused, which has been failed and refunded. */
export type StartAndQueueResult = StartResult | { status: "queue_refused"; job: string; reason: string };

/** Starts a job and adds it to the queue. A start that is refused never reaches the queue. */
export async function startAndQueue(services: JobServices, queue: JobQueue, input: StartInput, log: AlertLog = printAlert): Promise<StartAndQueueResult> {
  const started = await startJob(services, input, log);
  if (started.status !== "started") return started;
  const added = await queue.add(started.job.job);
  if (added.status === "added") return started;
  await failJob(services, started.job.job, "queue");
  return { status: "queue_refused", job: started.job.job, reason: added.reason };
}

/** What the service holds for AI's jobs when its queue is set up (AppDependencies.jobs). */
export interface JobsDependencies {
  queue: JobQueue;
  /** The environment's name, so a route can refuse the test job in production (M4c-5). */
  environment: Environment;
  /** Starts a job and adds it to the queue, as startAndQueue does. */
  startAndQueue(input: StartInput): Promise<StartAndQueueResult>;
}

/** The service's jobs piece, on these services and this queue. */
export function jobsWith(services: JobServices, queue: JobQueue, environment: Environment): JobsDependencies {
  return { queue, environment, startAndQueue: (input) => startAndQueue(services, queue, input) };
}
