import { buildApp } from "./app.ts";
import type { AppDependencies } from "./app.ts";
import { createDatabase } from "./db/database.ts";
import { resendEmail, terminalEmail } from "./email.ts";
import { finishStartedPurchases } from "./payments/recover.ts";
import { finishUnansweredRefunds } from "./payments/refunds.ts";
import { readPaymentSettings } from "./payments/settings.ts";
import { fakeGateway } from "./runner/gateway.ts";
import { checkRunner } from "./runner/check.ts";
import { cloudTasksQueue, inProcessQueue } from "./runner/queue.ts";
import { localReader } from "./runner/reader.ts";
import { runJob } from "./runner/run.ts";
import { readEnvironment, readQueueSettings } from "./runner/settings.ts";
import { jobsWith } from "./runner/start.ts";
import { argumentDraftRunner } from "./runner/argument-draft.ts";
import { sketchRunner } from "./runner/sketch.ts";
import { wordingDraftRunner } from "./runner/wording-draft.ts";
import { writtenOnce } from "./starter-board.ts";
import { systemClock, systemIds, throwawaySecret } from "./system.ts";

// PORT is set by `npm run dev` locally and by the host when deployed.
const port = Number(process.env.PORT || 3000);

// Only `npm run dev` says "development", which turns on the test-user switch.
// Anything else, including nothing, runs as production.
const mode = process.env.NODE_ENV === "development" ? "development" : "production";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) console.warn("DATABASE_URL isn't set, so only /api/health is available (see app/.env.example).");

// In the container (it sets WEB_DIRECTORY), a missing setting is a bad deploy: stop at once, so the release
// fails, rather than start without a database or sign-in and pass the health check.
const deployed = mode === "production" && Boolean(process.env.WEB_DIRECTORY);
const needed = ["DATABASE_URL", "APP_ORIGIN", "BETTER_AUTH_SECRET", "RESEND_API_KEY", "EMAIL_FROM"].filter((name) => !process.env[name]);
if (deployed && needed.length > 0) {
  console.error(`Not starting: ${needed.join(", ")} not set (see app/.env.example).`);
  process.exit(1);
}

// AI's queue (M4c-4): the three settings are all set or all unset, and a deployed service that has them must name
// its environment. With none of them, a deployed service starts as it did before M4c, with AI off.
const queueSettings = readQueueSettings(process.env);
if (!queueSettings.ok) {
  console.error(queueSettings.sentence);
  process.exit(1);
}
const environment = readEnvironment(process.env.APP_ENVIRONMENT, { deployed, needed: queueSettings.value !== undefined, who: "service" });
if (!environment.ok) {
  console.error(environment.sentence);
  process.exit(1);
}
const queueSetUp = queueSettings.value;
const environmentName = environment.value;

// Buying credits (M4d-3): Stripe's two settings are both set or both unset, have a key's shape, and match the
// environment. With neither, the service starts as it did before M4d, with buying off.
const paymentSettings = readPaymentSettings(process.env, environmentName);
if (!paymentSettings.ok) {
  console.error(paymentSettings.sentence);
  process.exit(1);
}
const paymentsSetUp = paymentSettings.value;

// Sign-in. Locally, codes are printed to the terminal. Deployed, they're
// emailed through Resend (M1-14a), and the service needs its address and a
// signing secret; without all of them it runs without sign-in rather than
// print codes into its logs.
function signInFor(): AppDependencies["signIn"] {
  if (mode === "development") {
    return {
      origin: process.env.APP_ORIGIN || "http://localhost:5173",
      secret: process.env.BETTER_AUTH_SECRET || throwawaySecret(),
      email: terminalEmail,
      ...googleFor(),
    };
  }
  const { APP_ORIGIN: origin, BETTER_AUTH_SECRET: secret, RESEND_API_KEY: apiKey, EMAIL_FROM: from } = process.env;
  const missing = Object.entries({ APP_ORIGIN: origin, BETTER_AUTH_SECRET: secret, RESEND_API_KEY: apiKey, EMAIL_FROM: from })
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (missing.length > 0) {
    console.warn(`Sign-in is off: ${missing.join(", ")} not set (see app/.env.example).`);
    return undefined;
  }
  // Trimmed: a secret pasted into Secret Manager easily keeps a newline, which breaks an HTTP header.
  return { origin: origin!, secret: secret!, email: resendEmail({ apiKey: apiKey!.trim(), from: from! }), ...googleFor() };
}
const signIn = databaseUrl ? signInFor() : undefined;

// Stripe's settings with no sign-in (or no database) would serve with buying off and no webhook route, so Stripe's
// events would go unanswered. A service handed Stripe's settings must be able to take payments, so it doesn't start.
if (paymentsSetUp && !signIn) {
  console.error("Stripe's settings are set, but sign-in isn't set up, and nobody can buy credits or reach Stripe's webhook without it, so the service doesn't start.");
  process.exit(1);
}

// Google sign-in, when both of its settings are there. Locally, the staging
// OAuth client, which lists http://localhost:5173 (plans/build-plan.md, M1).
function googleFor(): { google?: NonNullable<AppDependencies["signIn"]>["google"] } {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (clientId && clientSecret) return { google: { clientId, clientSecret } };
  if (clientId || clientSecret) console.warn("Google sign-in is off: it needs both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.");
  return {};
}

// Analytics in the browser (M-08), when there's a PostHog key. Without one, the web app sends nothing.
const posthogKey = process.env.POSTHOG_KEY;
const analytics = posthogKey ? { key: posthogKey, host: process.env.POSTHOG_HOST || "https://us.i.posthog.com" } : undefined;

const database = databaseUrl ? createDatabase(databaseUrl) : undefined;

// AI's jobs (M4c-4). Deployed with the queue's settings, a job is added to Cloud Tasks, which calls the private runner.
// Under `npm run dev`, and anywhere else that isn't deployed, the job runs in this same process with the fake model.
// Deployed without the settings, there is no queue, and AI is off.
function jobsFor(): AppDependencies["jobs"] {
  if (!database) return undefined;
  const services = { db: database, clock: systemClock, ids: systemIds };
  if (!deployed) {
    const gateway = fakeGateway();
    // The evidence check reads its sources through the dev fetcher on this machine (scripts/dev.mjs), with no token.
    const check = checkRunner({ reader: localReader() });
    // A row's wording draft reads the sources its row cites through the same dev fetcher (M4f-3).
    const wording_draft = wordingDraftRunner({ reader: localReader(), ids: systemIds });
    // A side's argument draft opens the pages its search found through the same dev fetcher (M4g-3).
    const argument_draft = argumentDraftRunner({ reader: localReader(), ids: systemIds });
    // The drafts without sources read nothing (M4g-7).
    const sketch = sketchRunner({ ids: systemIds });
    const queue = inProcessQueue(async (job) => void (await runJob(services, gateway, job, { check, wording_draft, argument_draft, wording_sketch: sketch, argument_sketch: sketch })));
    return jobsWith(services, queue, environmentName ?? "local");
  }
  if (queueSetUp && environmentName) return jobsWith(services, cloudTasksQueue(queueSetUp), environmentName);
  return undefined;
}
const jobs = jobsFor();

// Buying credits (M4d-3), when Stripe's settings were taken. Stripe's page sends the person back to the site's own
// address, the one sign-in uses (APP_ORIGIN), never one taken from a request. Without sign-in nobody can buy, so
// buying stays off. Stripe's library is loaded only then, so a service with buying off never loads it.
async function paymentsFor(): Promise<AppDependencies["payments"]> {
  if (!database || !signIn || !paymentsSetUp) return undefined;
  const { stripePayments } = await import("./payments/stripe.ts");
  return { stripe: stripePayments(paymentsSetUp.secretKey, { webhookSecret: paymentsSetUp.webhookSecret }), origin: signIn.origin };
}
const payments = await paymentsFor();

const app = buildApp({
  clock: systemClock,
  ids: systemIds,
  mode,
  // In the container, the built web app is served from the same address as the API (M1-14a).
  ...(process.env.WEB_DIRECTORY ? { webDirectory: process.env.WEB_DIRECTORY } : {}),
  // Deployed, one JSON line per request for Cloud Logging. `npm run dev` keeps its terminal quiet.
  ...(mode === "production" ? { logs: process.stdout } : {}),
  // In the container, Cloud Run's front end is the one proxy before the service (architecture §7, rate limits). If a
  // load balancer or another proxy is ever put in front (T4), the last X-Forwarded-For entry becomes that proxy's,
  // and everyone would share one sign-in limit: this must change with it.
  ...(deployed ? { behindProxy: true } : {}),
  ...(analytics ? { analytics } : {}),
  ...(database ? { database } : {}),
  ...(signIn ? { signIn } : {}),
  ...(jobs ? { jobs } : {}),
  ...(payments ? { payments } : {}),
});
// In a container the service must listen on every address (HOST=0.0.0.0); on a laptop, only this machine.
const host = process.env.HOST || "127.0.0.1";
await app.listen({ port, host });
console.log(`Steelman service listening on http://${host}:${port} (${mode})`);

// The starter steelman is written once and kept in memory as the service starts (M-09, starter-board.ts), so the first
// person to sign up doesn't wait for it. An error is printed in one line and stops nothing: the first sign-up tries again.
if (signIn && database) {
  writtenOnce(database).catch((error: unknown) => {
    console.error(JSON.stringify({ severity: "ERROR", message: "Steelman couldn't get its starter steelman ready, and tries again at the next sign-up.", error: error instanceof Error ? error.message : String(error) }));
  });
}

// Refunds left unanswered when a service stopped between the two steps (M4d-6, payments/refunds.ts) are finished once
// the service listens. It doesn't hold up the start, and an error is printed in one line and stops nothing.
if (payments && database) {
  finishUnansweredRefunds({ db: database, clock: systemClock }, payments)
    .then((done) => {
      if (done.recorded + done.sent + done.failed + done.left > 0) console.log(JSON.stringify({ severity: "INFO", message: "Steelman finished refunds left unanswered.", ...done }));
    })
    .catch((error: unknown) => {
      console.error(JSON.stringify({ severity: "ERROR", message: "Steelman couldn't finish the refunds left unanswered, and tries again at its next start.", error: error instanceof Error ? error.message : String(error) }));
    });
  // Purchases still started, in case Stripe's webhook for a payment was lost (payments/recover.ts), in the same way.
  finishStartedPurchases({ db: database, clock: systemClock, ids: systemIds }, payments)
    .then((done) => {
      if (done.paid + done.expired > 0) console.log(JSON.stringify({ severity: "INFO", message: "Steelman asked Stripe about purchases left started.", ...done }));
    })
    .catch((error: unknown) => {
      console.error(JSON.stringify({ severity: "ERROR", message: "Steelman couldn't ask Stripe about the purchases left started, and tries again at its next start.", error: error instanceof Error ? error.message : String(error) }));
    });
}
