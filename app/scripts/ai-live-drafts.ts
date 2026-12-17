// Measures whole drafts with a live search (K-03, K-04; record 007):
//
//   npm run ai:live-drafts -- --limit 2.00
//
// It runs a row's draft and a side's draft on each invented steelman in
// evals/live-drafts/, through the app's own job, gateways, and fetcher, on a
// throwaway database it starts and removes (ai-live-drafts-lib.ts). Only a
// person runs it: it needs OPENROUTER_API_KEY, it spends money, and it opens
// the public pages the searches find. No test or workflow starts it for real.
//
// Use nothing else on the same key while it runs: it tells what a search cost
// by how far the key's own usage moves.
//
// --limit is the most the run may cost, in dollars, and it is required.
// --only takes the IDs of some steelmen, separated by commas, such as the ones
// an earlier run didn't reach. --kind takes wording_draft or argument_draft to
// run only a row's drafts or only a side's. --out takes a folder for the
// results.

import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import pg from "pg";
import { MODELS, OPENROUTER_MODELS_URL, checkPrices, type ModelPrice } from "../server/src/ai/model.ts";
import { createDatabase } from "../server/src/db/database.ts";
import { migrate } from "../server/src/db/migrate.ts";
import { CHECK } from "../server/src/runner/check-model.ts";
import { DRAFTS } from "../server/src/runner/draft-model.ts";
import type { OpenRouterFetch } from "../server/src/runner/openrouter.ts";
import { localReader } from "../server/src/runner/reader.ts";
import { systemClock, systemIds } from "../server/src/system.ts";
import { startPostgres } from "../server/test/support/postgres.ts";
import { LIVE_KINDS, loadSteelmen, readKeyUsage, runLiveDrafts, summarizeLive, summaryText, writeLiveRun } from "./ai-live-drafts-lib.ts";

const APP = join(import.meta.dirname, "..");
/** Not the port `npm run dev` uses, so this run always talks to the fetcher it started. */
const FETCHER_PORT = 3012;

function fail(sentence: string): never {
  process.stderr.write(`${sentence}\n`);
  process.exit(1);
}
const say = (sentence: string) => process.stderr.write(`${sentence}\n`);
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

const values = (() => {
  try {
    return parseArgs({ options: { limit: { type: "string" }, only: { type: "string" }, kind: { type: "string" }, out: { type: "string" } }, strict: true }).values;
  } catch {
    return fail("The script couldn't read its options, so it sent nothing. It takes --limit, --only, --kind, and --out, each followed by its value.");
  }
})();

// Every check that can refuse comes before anything starts.
const key = (process.env.OPENROUTER_API_KEY ?? "").trim();
if (key === "") fail("OPENROUTER_API_KEY is not set, so the script sent nothing.");
if (!/^[\x21-\x7e]+$/.test(key)) fail("OPENROUTER_API_KEY holds a character that can't go in a request header, so the script sent nothing.");
const limitUsd = Number(values.limit);
if (values.limit === undefined || !Number.isFinite(limitUsd) || limitUsd <= 0) fail("Give a spending limit in dollars with --limit, for example --limit 2.00.");
const all = loadSteelmen();
const only = values.only?.split(",").map((id) => id.trim()) ?? all.map((one) => one.id);
for (const id of only) if (!all.some((one) => one.id === id)) fail(`There is no steelman called ${id}, so the script sent nothing.`);
const steelmen = all.filter((one) => only.includes(one.id));
const kinds = LIVE_KINDS.filter((kind) => values.kind === undefined || kind === values.kind);
if (kinds.length === 0) fail(`The kind ${values.kind} isn't wording_draft or argument_draft, so the script sent nothing.`);

// The price list is public, so reading it needs no key and costs nothing.
let models: ModelPrice[] = MODELS.filter((model) => model.id === CHECK.model || model.id === DRAFTS.wording_draft.model || model.id === DRAFTS.argument_draft.model);
const listed = await fetch(OPENROUTER_MODELS_URL, { redirect: "error", signal: AbortSignal.timeout(30_000) })
  .then((response) => (response.ok ? (response.json() as Promise<unknown>) : null))
  .catch(() => null);
if (listed === null) say("OpenRouter's list of prices couldn't be read, so the script uses its own prices.");
else {
  const checked = checkPrices(models, listed);
  if (checked.missing.length > 0) fail(`OpenRouter doesn't list ${checked.missing.join(" or ")} today, so the script sent nothing.`);
  checked.notes.forEach(say);
  models = checked.models;
}

const usageNow = () => readKeyUsage(key, fetch);
if ((await usageNow()) === null) fail("OpenRouter's key endpoint couldn't be read, and the script needs it to tell what a search costs, so it sent nothing.");

const outDir = resolve(values.out ?? join(APP, "reports", "ai-live-drafts", systemClock.now().toISOString().replace(/[:.]/g, "-")));

say("The script is starting a throwaway database and the app's fetcher.");
const postgres = await startPostgres();
// The fetcher gets the same bare settings `npm run dev` gives it, so it never holds the key.
const fetcher = spawn(join(APP, "node_modules", ".bin", "tsx"), [join(APP, "server", "src", "fetcher-main.ts")], {
  stdio: ["ignore", "ignore", "inherit"],
  env: { PATH: process.env.PATH ?? "", NODE_ENV: "development", PORT: String(FETCHER_PORT) },
});
let fetcherEnded = false;
fetcher.on("exit", () => (fetcherEnded = true));

const closers: (() => Promise<unknown>)[] = [];
let failure: string | null = null;
try {
  const fetcherUrl = `http://127.0.0.1:${FETCHER_PORT}`;
  for (let tries = 0; ; tries++) {
    if (fetcherEnded || tries > 60) throw new Error(`The fetcher didn't start on port ${FETCHER_PORT}.`);
    if (await fetch(`${fetcherUrl}/health`).then((response) => response.ok, () => false)) break;
    await wait(500);
  }
  if (fetcherEnded) throw new Error(`Another program is using port ${FETCHER_PORT}.`);

  const name = `live_drafts_${randomUUID().replaceAll("-", "")}`;
  const maker = new pg.Client({ connectionString: postgres.url });
  await maker.connect();
  await maker.query(`create database ${name}`);
  await maker.end();
  const url = new URL(postgres.url);
  url.pathname = `/${name}`;
  await migrate(url.href);
  const admin = new pg.Client({ connectionString: url.href });
  await admin.connect();
  closers.push(() => admin.end());
  const asApp = new URL(url.href);
  asApp.searchParams.set("options", "-c role=steelman_app");
  const db = createDatabase(asApp.href);
  closers.push(() => db.destroy());

  say(`The script is running ${steelmen.length * kinds.length} drafts, with a limit of $${limitUsd.toFixed(2)}. Use nothing else on this key until it ends.`);
  let told = 0;
  const run = await runLiveDrafts({
    steelmen,
    admin,
    services: { db, clock: systemClock, ids: systemIds },
    reader: localReader({ fetcherUrl }),
    key,
    send: fetch as unknown as OpenRouterFetch,
    readUsage: usageNow,
    wait,
    limitUsd,
    kinds,
    models,
    onRow: (soFar) => {
      writeLiveRun(outDir, soFar);
      for (const row of soFar.rows.slice(told)) say(`${row.steelman}, ${row.kind}: it ${row.posted ? "was posted" : `wasn't posted (${row.reason ?? row.status})`} and cost ${(row.totalUsd * 100).toFixed(2)}¢. The run has counted $${soFar.spentUsd.toFixed(4)}.`);
      told = soFar.rows.length;
    },
  });
  process.stdout.write(`${summaryText(summarizeLive(run))}\nThe script wrote the results to ${outDir}.\n`);
} catch (error) {
  // No error from a request reaches here: the gateways and the key's reader keep them, since one could hold the key.
  failure = `The run broke: ${(error instanceof Error ? error.message : String(error)).replaceAll(key, "[the key]")} Every draft that ended before is in ${outDir}.`;
} finally {
  fetcher.kill();
  for (const close of closers) await close().catch(() => {});
  await postgres.stop();
}
if (failure !== null) fail(failure);
