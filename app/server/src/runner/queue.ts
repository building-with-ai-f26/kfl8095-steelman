// The job queue (M4c-3, K-02): one interface, "add this job", with two
// versions, as email has (email.ts). Deployed, the service adds a task to
// Cloud Tasks, which calls the private runner service with a token it signs
// (plans/decisions/010-runner-and-fetcher.md). Locally and in tests, the job
// runs in the same process.
//
// Adding a job never throws for a refusal or a network failure. It answers
// "refused" with a short reason, so the caller can fail the job and refund it.

import { itemIdInput } from "@steelman/shared";

export type QueueAnswer = { status: "added" } | { status: "refused"; reason: string };

export interface JobQueue {
  add(job: string): Promise<QueueAnswer>;
}

const METADATA_TOKEN_URL = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";

/** Cloud Tasks' longest deadline for a task that calls an address, which is also the runner's request limit. */
const DISPATCH_DEADLINE = "1800s";

/** Neither Google request may hold the person's request for long. */
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Adds jobs to Cloud Tasks through its REST API, with no package
 * (cloud.google.com/tasks/docs/reference/rest/v2/projects.locations.queues.tasks/create).
 * `queue` is the queue's full path, `projects/…/locations/…/queues/…`.
 * `runnerUrl` is the runner service's bare address, which is also the token's
 * audience, because Cloud Run wants the audience to be the service's own address.
 * `tasksAccount` is the account whose token Cloud Tasks signs for the runner.
 */
export function cloudTasksQueue({
  queue,
  runnerUrl,
  tasksAccount,
  fetch: send = fetch,
}: {
  queue: string;
  runnerUrl: string;
  tasksAccount: string;
  fetch?: typeof fetch;
}): JobQueue {
  const runner = runnerUrl.replace(/\/+$/, "");
  return {
    async add(job) {
      // The ID goes into an address, so only the shape the app makes is let through.
      if (!itemIdInput.safeParse(job).success) return { status: "refused", reason: "The job's ID isn't the shape the app makes." };
      try {
        // The token is fetched for each job, with no cache. That is simple, and a
        // job is rare enough that the extra local request costs nothing that matters.
        const tokenResponse = await send(METADATA_TOKEN_URL, {
          method: "GET",
          headers: { "metadata-flavor": "Google" },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!tokenResponse.ok) return { status: "refused", reason: `The metadata server refused the token with status ${tokenResponse.status}.` };
        const token: unknown = await tokenResponse.json();
        const accessToken = typeof token === "object" && token !== null && "access_token" in token ? token.access_token : undefined;
        if (typeof accessToken !== "string" || accessToken === "") return { status: "refused", reason: "The metadata server gave no access token." };

        // The task isn't named: the job is claimed once in the database, which is what stops a second run (record 010).
        const taskResponse = await send(`https://cloudtasks.googleapis.com/v2/${queue}/tasks`, {
          method: "POST",
          headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          body: JSON.stringify({
            task: {
              httpRequest: {
                url: `${runner}/jobs/${job}/run`,
                httpMethod: "POST",
                oidcToken: { serviceAccountEmail: tasksAccount, audience: runner },
              },
              dispatchDeadline: DISPATCH_DEADLINE,
            },
          }),
        });
        if (!taskResponse.ok) return { status: "refused", reason: `Cloud Tasks refused the task with status ${taskResponse.status}.` };
        return { status: "added" };
      } catch {
        // A network error or a timeout. The reason names no address or token, since it may reach the logs.
        return { status: "refused", reason: "The job couldn't be added because a request failed." };
      }
    },
  };
}

/**
 * Runs each job in the same process, for `npm run dev` and the tests. `add`
 * answers at once, and `run` starts on a later turn of the event loop, after
 * the caller's own work. A run that throws is passed to `onError`, so a
 * failed run never crashes the process.
 */
export function inProcessQueue(
  run: (job: string) => Promise<void>,
  { onError = (job, error) => console.error(`The job ${job} failed while running in process.`, error) }: { onError?: (job: string, error: unknown) => void } = {},
): JobQueue {
  return {
    async add(job) {
      setImmediate(() => {
        // Starting from a resolved promise also catches a run that throws before it returns a promise.
        Promise.resolve()
          .then(() => run(job))
          .catch((error: unknown) => onError(job, error));
      });
      return { status: "added" };
    },
  };
}
