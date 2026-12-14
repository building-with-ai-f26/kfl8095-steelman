// The job queue behind one interface (M4c-3, K-02). The deployed version adds
// a Cloud Tasks task with two plain requests: a token from Cloud Run's metadata
// server, then the task itself. Both go through an injected `fetch`, so these
// tests use no network. The local version runs the job in the same process,
// after the caller's turn has ended.

import { describe, expect, test } from "vitest";
import { cloudTasksQueue, inProcessQueue } from "../../src/runner/queue.ts";

const QUEUE = "projects/steelman-staging/locations/us-central1/queues/ai-jobs";
const RUNNER = "https://steelman-runner-abc123-uc.a.run.app";
const TASKS_ACCOUNT = "tasks@steelman-staging.iam.gserviceaccount.com";
const JOB = "AbCdEfGhIjKlMnOpQr_-";
const METADATA = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";

interface Sent {
  url: string;
  init: RequestInit;
}

/** A fetch that records each request and answers from a script, one answer per call. */
function scriptedFetch(answers: Array<() => Response>) {
  const sent: Sent[] = [];
  const send = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), init: init ?? {} });
    const next = answers[sent.length - 1];
    if (!next) throw new Error("No answer was scripted for this request.");
    return next();
  }) as typeof fetch;
  return { sent, send };
}

const tokenAnswer = () => Response.json({ access_token: "token-from-metadata", expires_in: 3599, token_type: "Bearer" });
const taskAnswer = () => Response.json({ name: `${QUEUE}/tasks/123` });

function queueWith(answers: Array<() => Response>) {
  const { sent, send } = scriptedFetch(answers);
  return { sent, queue: cloudTasksQueue({ queue: QUEUE, runnerUrl: RUNNER, tasksAccount: TASKS_ACCOUNT, fetch: send }) };
}

function headersOf(init: RequestInit): Headers {
  return new Headers(init.headers);
}

describe("the Cloud Tasks queue", () => {
  test("M4c-3, K-02: it asks the metadata server for a token, with its header", async () => {
    const { sent, queue } = queueWith([tokenAnswer, taskAnswer]);
    expect(await queue.add(JOB)).toEqual({ status: "added" });
    expect(sent[0]!.url).toBe(METADATA);
    expect(sent[0]!.init.method ?? "GET").toBe("GET");
    expect(headersOf(sent[0]!.init).get("metadata-flavor")).toBe("Google");
  });

  test("M4c-3, K-02: the task's request names the queue, the runner's address with the job, POST, 30 minutes, the signing account, and the runner as the audience", async () => {
    const { sent, queue } = queueWith([tokenAnswer, taskAnswer]);
    await queue.add(JOB);
    expect(sent).toHaveLength(2);
    const task = sent[1]!;
    expect(task.url).toBe(`https://cloudtasks.googleapis.com/v2/${QUEUE}/tasks`);
    expect(task.init.method).toBe("POST");
    expect(headersOf(task.init).get("authorization")).toBe("Bearer token-from-metadata");
    expect(headersOf(task.init).get("content-type")).toBe("application/json");
    expect(JSON.parse(String(task.init.body))).toEqual({
      task: {
        httpRequest: {
          url: `${RUNNER}/jobs/${JOB}/run`,
          httpMethod: "POST",
          oidcToken: { serviceAccountEmail: TASKS_ACCOUNT, audience: RUNNER },
        },
        dispatchDeadline: "1800s",
      },
    });
  });

  test("M4c-3, K-02: a refusal from Cloud Tasks answers refused with a reason and doesn't throw", async () => {
    const { queue } = queueWith([tokenAnswer, () => new Response("denied", { status: 403 })]);
    const answer = await queue.add(JOB);
    expect(answer).toEqual({ status: "refused", reason: "Cloud Tasks refused the task with status 403." });
  });

  test("M4c-3, K-02: a metadata server that refuses answers refused, and no task is sent", async () => {
    const { sent, queue } = queueWith([() => new Response("nope", { status: 500 }), taskAnswer]);
    expect(await queue.add(JOB)).toEqual({ status: "refused", reason: "The metadata server refused the token with status 500." });
    expect(sent).toHaveLength(1);
  });

  test("M4c-3, K-02: a metadata answer without a token answers refused", async () => {
    const { sent, queue } = queueWith([() => Response.json({ token_type: "Bearer" }), taskAnswer]);
    expect(await queue.add(JOB)).toEqual({ status: "refused", reason: "The metadata server gave no access token." });
    expect(sent).toHaveLength(1);
  });

  test("M4c-3, K-02: a fetch that throws answers refused", async () => {
    const throwing = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    const queue = cloudTasksQueue({ queue: QUEUE, runnerUrl: RUNNER, tasksAccount: TASKS_ACCOUNT, fetch: throwing });
    expect(await queue.add(JOB)).toEqual({ status: "refused", reason: "The job couldn't be added because a request failed." });
    const { queue: taskThrows } = queueWith([
      tokenAnswer,
      () => {
        throw new TypeError("fetch failed");
      },
    ]);
    expect(await taskThrows.add(JOB)).toEqual({ status: "refused", reason: "The job couldn't be added because a request failed." });
  });

  test("M4c-3, K-02: a job ID of the wrong shape is refused before any request", async () => {
    const { sent, queue } = queueWith([tokenAnswer, taskAnswer]);
    for (const job of ["", "short", "../../admin/run-all", `${JOB}x`, "AbCdEfGhIjKlMnOpQr/?"]) {
      expect(await queue.add(job)).toEqual({ status: "refused", reason: "The job's ID isn't the shape the app makes." });
    }
    expect(sent).toHaveLength(0);
  });

  test("M4c-3, K-02: a runner address written with a trailing slash gives the same task", async () => {
    const { sent, send } = scriptedFetch([tokenAnswer, taskAnswer]);
    const queue = cloudTasksQueue({ queue: QUEUE, runnerUrl: `${RUNNER}/`, tasksAccount: TASKS_ACCOUNT, fetch: send });
    await queue.add(JOB);
    const body = JSON.parse(String(sent[1]!.init.body));
    expect(body.task.httpRequest.url).toBe(`${RUNNER}/jobs/${JOB}/run`);
    expect(body.task.httpRequest.oidcToken.audience).toBe(RUNNER);
  });
});

describe("the in-process queue", () => {
  const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

  test("M4c-3, K-02: it answers added before the run starts, and runs the job afterwards", async () => {
    const ran: string[] = [];
    const queue = inProcessQueue(async (job) => void ran.push(job));
    expect(await queue.add(JOB)).toEqual({ status: "added" });
    expect(ran).toEqual([]);
    await nextTurn();
    expect(ran).toEqual([JOB]);
  });

  test("M4c-3, K-02: a run that throws is reported through onError and doesn't reject anything", async () => {
    const reported: Array<{ job: string; error: unknown }> = [];
    const failure = new Error("The runner broke.");
    const queue = inProcessQueue(
      async () => {
        throw failure;
      },
      { onError: (job, error) => void reported.push({ job, error }) },
    );
    expect(await queue.add(JOB)).toEqual({ status: "added" });
    await nextTurn();
    await nextTurn();
    expect(reported).toEqual([{ job: JOB, error: failure }]);
  });
});
