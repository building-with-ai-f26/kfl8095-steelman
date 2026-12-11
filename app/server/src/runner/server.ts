// The runner service (M4c-4, K-02; plans/decisions/010-runner-and-fetcher.md).
// A small Fastify app with two routes and nothing else: no web files and no
// /api. Cloud Tasks delivers each job as POST /jobs/:job/run, and the request
// stays open for the whole job, so Cloud Run keeps the CPU on.
//
// Cloud Tasks tries again on any answer outside 2xx. So a job that is unknown,
// already claimed, or has a malformed ID answers 200: trying again would do
// nothing. Only a claim that couldn't reach the database answers 503, because
// a later try may find the database up and the job still queued.

import Fastify from "fastify";
import type { FastifyInstance } from "fastify";
import { itemIdInput } from "@steelman/shared";
import type { Services } from "../write-path.ts";
import type { Gateway } from "./gateway.ts";
import { runJob } from "./run.ts";
import type { KindRuns, RunResult } from "./run.ts";

export interface RunnerDependencies {
  /** The database and the clock. The caller closes the database: the runner doesn't. */
  services: Services;
  gateway: Gateway;
  /** The kinds that run their own way, such as the evidence check (check.ts). */
  kinds?: KindRuns;
  /** Hears what each run did, for one log line. Without it, nothing is logged. */
  report?: (job: string, result: RunResult) => void;
}

/** Builds the runner without starting it, so tests can call its routes and runner-main.ts can listen on a port. */
export function buildRunner({ services, gateway, kinds, report }: RunnerDependencies): FastifyInstance {
  const app = Fastify({ logger: false });

  app.get("/health", () => ({ status: "ok" }));

  // No token check here. The runner is a private Cloud Run service, and Cloud Run refuses a caller without the right
  // to call it before the request reaches this code (record 010). Only the `tasks` account has that right.
  app.post<{ Params: { job: string } }>("/jobs/:job/run", async (request, reply) => {
    const job = itemIdInput.safeParse(request.params.job);
    if (!job.success) return { status: "invalid" };
    const result = await runJob(services, gateway, job.data, kinds);
    report?.(job.data, result);
    if (result.status === "unreachable") return reply.code(503).send(result);
    return result;
  });

  return app;
}
