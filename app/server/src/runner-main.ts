// The runner's start command (M4c-4, K-02): `node server/dist/runner.mjs` in
// the container, built from this file by scripts/build.mjs. It is the
// service's image with another start command (plans/decisions/010).
//
// It reads DATABASE_URL, APP_ENVIRONMENT, AI_GATEWAY, OPENROUTER_API_KEY,
// AI_FETCHER_URL, HOST, and PORT. Before it listens, it runs the startup checks
// (runner/settings.ts) and stops at once on a bad setting, with one sentence
// on stderr, so a deploy with a bad setting never takes traffic.

import { MODELS } from "./ai/model.ts";
import { createDatabase } from "./db/database.ts";
import { CHECK } from "./runner/check-model.ts";
import { fakeGateway, type Gateway } from "./runner/gateway.ts";
import { openRouterGateway } from "./runner/openrouter.ts";
import { buildRunner } from "./runner/server.ts";
import { RUNNER_CONNECTIONS, readEnvironment, readGateway } from "./runner/settings.ts";
import { systemClock, systemIds } from "./system.ts";
import { checkRunner } from "./runner/check.ts";
import { priceOf } from "./runner/prices.ts";
import { cloudRunReader, localReader } from "./runner/reader.ts";
import { readFetcherUrl } from "./runner/settings.ts";
import { draftRoutes, openRouterDraftsGateway, routedGateway } from "./runner/openrouter-drafts.ts";
import { argumentDraftRunner } from "./runner/argument-draft.ts";
import { sketchRunner } from "./runner/sketch.ts";
import { wordingDraftRunner } from "./runner/wording-draft.ts";

function refuse(sentence: string): never {
  console.error(sentence);
  process.exit(1);
}

// Deployed means what it means for the service (main.ts): the container sets WEB_DIRECTORY, and only `npm run dev`
// says development.
const deployed = process.env.NODE_ENV !== "development" && Boolean(process.env.WEB_DIRECTORY);

const environment = readEnvironment(process.env.APP_ENVIRONMENT, { deployed, needed: true, who: "runner" });
if (!environment.ok) refuse(environment.sentence);
// A runner always needs its environment, so the check above never answers "unset" here.
const named = environment.value ?? refuse("APP_ENVIRONMENT isn't set, so the runner doesn't start.");

// OpenRouter starts only once the check names a model and its price is measured rather than estimated (M4e-4, M4e-5).
const gateway = readGateway(process.env, named, CHECK.model, priceOf("check").measured?.estimate === true);
if (!gateway.ok) refuse(gateway.sentence);

// The fetcher's address, which a deployed runner must have (M4e-5). Deployed, the check reads each source through it
// with an identity token; locally, through the dev fetcher at this address or at its default one, with no token.
const fetcherUrl = readFetcherUrl(process.env.AI_FETCHER_URL, { deployed });
if (!fetcherUrl.ok) refuse(fetcherUrl.sentence);
const fetcherAddress = fetcherUrl.value;
const reader = deployed && fetcherAddress ? cloudRunReader({ fetcherUrl: fetcherAddress }) : localReader(fetcherAddress ? { fetcherUrl: fetcherAddress } : {});

/**
 * The fake gateway, or OpenRouter's: the check's gateway for the check's model at its price in model.ts's table
 * (M4e-4), and the drafts' gateway for each draft whose model is named (M4f-3), which sends nothing for a draft with no
 * model or a price that is still an estimate.
 */
function chosenGateway(name: "fake" | "openrouter"): Gateway {
  if (name === "fake") return fakeGateway();
  const priced = MODELS.find((model) => model.id === CHECK.model);
  // The guard (test/eval-fingerprint.test.ts) refuses a named model with no price, so this is a second net.
  if (!priced) return refuse("The evidence check's model has no price in the table, so the runner doesn't start with AI_GATEWAY set to openrouter.");
  // readGateway has checked the key's shape, so it is set here.
  const key = (process.env.OPENROUTER_API_KEY ?? "").trim();
  return routedGateway({
    check: openRouterGateway({ key, model: priced.id, price: priced.price, effort: CHECK.effort }),
    drafts: openRouterDraftsGateway({ key, routes: draftRoutes(MODELS) }),
  });
}
const chosen = chosenGateway(gateway.value);

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) refuse("DATABASE_URL isn't set, so the runner can't reach the job table and doesn't start.");

const db = createDatabase(databaseUrl, { connections: RUNNER_CONNECTIONS });
const runner = buildRunner({
  services: { db, clock: systemClock },
  gateway: chosen,
  // The evidence check, which reads its sources through the fetcher and logs one line of counts for each check, and a
  // row's wording draft, which reads the sources its row cites through the same fetcher (M4f-3).
  kinds: {
    check: checkRunner({ reader }),
    wording_draft: wordingDraftRunner({ reader, ids: systemIds }),
    argument_draft: argumentDraftRunner({ reader, ids: systemIds }),
    wording_sketch: sketchRunner({ ids: systemIds }),
    argument_sketch: sketchRunner({ ids: systemIds }),
  },
  // One JSON line for each run, as Cloud Logging reads them. It names the job and what happened, and no person.
  report: (job, result) => console.log(JSON.stringify({ severity: result.status === "failed" || result.status === "unreachable" ? "WARNING" : "INFO", message: "The runner ran a job.", job, ...result })),
});
runner.addHook("onClose", () => db.destroy());

// In the container the runner listens on every address (HOST=0.0.0.0, PORT=8080). On a laptop, this machine only.
const port = Number(process.env.PORT || 3001);
const host = process.env.HOST || "127.0.0.1";
await runner.listen({ port, host });
console.log(`Steelman runner listening on http://${host}:${port} (${named}, ${gateway.value} gateway)`);
