// The runner's start command (M4c-4, K-02): `node server/dist/runner.mjs` in
// the container, built from this file by scripts/build.mjs. It is the
// service's image with another start command (plans/decisions/010).
//
// It reads DATABASE_URL, APP_ENVIRONMENT, AI_GATEWAY, OPENROUTER_API_KEY,
// AI_FETCHER_URL, HOST, and PORT. Before it listens, it runs the startup checks
// (runner/settings.ts) and stops at once on a bad setting, with one sentence
// on stderr, so a deploy with a bad setting never takes traffic.

import { createDatabase } from "./db/database.ts";
import { fakeGateway } from "./runner/gateway.ts";
import { buildRunner } from "./runner/server.ts";
import { readEnvironment, readGateway } from "./runner/settings.ts";
import { systemClock } from "./system.ts";
import { readFetcherUrl } from "./runner/settings.ts";

function refuse(sentence: string): never {
  console.error(sentence);
  process.exit(1);
}

// Deployed means what it means for the service (main.ts): the container sets WEB_DIRECTORY, and only `npm run dev`
// says development.
const deployed = process.env.NODE_ENV !== "development" && Boolean(process.env.WEB_DIRECTORY);

const environment = readEnvironment(process.env.APP_ENVIRONMENT, { deployed, needed: true, who: "runner" });
if (!environment.ok) refuse(environment.sentence);

// The fetcher's address, which a deployed runner must have (M4e-5). The evidence check reads its sources through it,
// once the check is wired into this start (waiting-M4e-5.patch, on top of M4e-4's OpenRouter gateway).
const fetcherUrl = readFetcherUrl(process.env.AI_FETCHER_URL, { deployed });
if (!fetcherUrl.ok) refuse(fetcherUrl.sentence);
// A runner always needs its environment, so the check above never answers "unset" here.
const named = environment.value ?? refuse("APP_ENVIRONMENT isn't set, so the runner doesn't start.");

const gateway = readGateway(process.env, named);
if (!gateway.ok) refuse(gateway.sentence);

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) refuse("DATABASE_URL isn't set, so the runner can't reach the job table and doesn't start.");

const db = createDatabase(databaseUrl);
const runner = buildRunner({
  services: { db, clock: systemClock },
  // The only gateway M4c has: readGateway refuses openrouter until a real model's gateway is built (M4d).
  gateway: fakeGateway(),
  // One JSON line for each run, as Cloud Logging reads them. It names the job and what happened, and no person.
  report: (job, result) => console.log(JSON.stringify({ severity: result.status === "failed" || result.status === "unreachable" ? "WARNING" : "INFO", message: "The runner ran a job.", job, ...result })),
});
runner.addHook("onClose", () => db.destroy());

// In the container the runner listens on every address (HOST=0.0.0.0, PORT=8080). On a laptop, this machine only.
const port = Number(process.env.PORT || 3001);
const host = process.env.HOST || "127.0.0.1";
await runner.listen({ port, host });
console.log(`Steelman runner listening on http://${host}:${port} (${named}, ${gateway.value} gateway)`);
