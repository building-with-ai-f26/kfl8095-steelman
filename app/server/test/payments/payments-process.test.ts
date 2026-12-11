import { execFile, spawn } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";
import { useTestDatabase } from "../support/database.ts";

// Stripe's settings when the service starts, as a process (K-04, M4d-3;
// plans/ai-buildout.md §4, "Keys that were never set stop the start"). A
// deploy with a bad Stripe setting must stop at once, with one sentence on
// stderr that never prints any part of a key, so the new version never takes
// traffic. With neither setting, the service starts as it does today, with
// buying off. settings.test.ts checks every case of the pure check. The keys
// are made up, and each is built from pieces so the secret scan never sees a
// whole key-shaped string. No case here starts the service with a key it
// takes, so the real Stripe module is never built.

const run = promisify(execFile);
const APP = join(import.meta.dirname, "..", "..", "..");
const TSX = join(APP, "node_modules", ".bin", "tsx");
const SERVICE = join(APP, "server", "src", "main.ts");

const made = (prefix: string) => `${prefix}${"0123456789abcdef".repeat(2)}`;
const TEST_KEY = made("sk_" + "test_");
const LIVE_KEY = made("rk_" + "live_");
const WEBHOOK = made("whsec_");

const db = useTestDatabase({ migrated: true });

/** The environment a process gets: none of the shell's own settings that the start reads, then these. */
function envWith(settings: Record<string, string>): NodeJS.ProcessEnv {
  const inherited = { ...process.env };
  for (const name of [
    "DATABASE_URL",
    "APP_ENVIRONMENT",
    "AI_QUEUE",
    "AI_RUNNER_URL",
    "AI_TASKS_ACCOUNT",
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
    "WEB_DIRECTORY",
    "NODE_ENV",
    "PORT",
    "HOST",
    "APP_ORIGIN",
    "BETTER_AUTH_SECRET",
    "RESEND_API_KEY",
    "EMAIL_FROM",
  ])
    delete inherited[name];
  return { ...inherited, ...settings };
}

/** Runs the service where it should refuse to start, and answers its exit code and what it printed. */
async function refused(settings: Record<string, string>) {
  try {
    const { stdout, stderr } = await run(TSX, [SERVICE], { cwd: APP, env: envWith(settings), timeout: 20_000 });
    return { code: 0, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string };
    return { code: failed.code, stdout: failed.stdout.trim(), stderr: failed.stderr.trim() };
  }
}

/** A port nothing is listening on. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (address === null || typeof address === "string") throw new Error("no port");
  return address.port;
}

const SENTENCES = {
  oneOnly: "STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET must both be set or both be unset, but only STRIPE_SECRET_KEY is set, so the service doesn't start.",
  placeholder: "STRIPE_SECRET_KEY still holds the placeholder that Terraform writes, so the service doesn't start.",
  webhookPlaceholder: "STRIPE_WEBHOOK_SECRET still holds the placeholder that Terraform writes, so the service doesn't start.",
  keyShape: "STRIPE_SECRET_KEY doesn't look like a Stripe secret key, which starts with sk_test_, rk_test_, sk_live_, or rk_live_, so the service doesn't start.",
  webhookShape: "STRIPE_WEBHOOK_SECRET doesn't look like a Stripe webhook secret, which starts with whsec_, so the service doesn't start.",
  noEnvironment: "APP_ENVIRONMENT isn't set, and a deployed service with Stripe's settings needs it to say whether it runs in staging or production, so the service doesn't start.",
  liveOutside: "STRIPE_SECRET_KEY is a live key, and only production takes live payments, so the service doesn't start.",
  testInProduction: "STRIPE_SECRET_KEY is a test key, and production takes only live payments, so the service doesn't start.",
};

describe("the service's start with Stripe's settings", () => {
  const WRONG_KEY = "a-secret-value-of-the-wrong-shape-123456";
  const WRONG_WEBHOOK = "a-webhook-value-of-the-wrong-shape-123456";
  const deployed = { NODE_ENV: "production", WEB_DIRECTORY: "/srv/web/dist", APP_ORIGIN: "https://steelman.test", BETTER_AUTH_SECRET: "x".repeat(40), RESEND_API_KEY: "re_not_used", EMAIL_FROM: "Steelman <codes@steelman.test>" };
  const cases: { name: string; settings: Record<string, string>; sentence: string; secrets: string[] }[] = [
    { name: "the secret key without the webhook secret", settings: { STRIPE_SECRET_KEY: TEST_KEY }, sentence: SENTENCES.oneOnly, secrets: [TEST_KEY] },
    { name: "Terraform's placeholder as the secret key", settings: { STRIPE_SECRET_KEY: "not-set-yet", STRIPE_WEBHOOK_SECRET: WEBHOOK }, sentence: SENTENCES.placeholder, secrets: [WEBHOOK] },
    { name: "Terraform's placeholder as the webhook secret", settings: { STRIPE_SECRET_KEY: TEST_KEY, STRIPE_WEBHOOK_SECRET: "not-set-yet" }, sentence: SENTENCES.webhookPlaceholder, secrets: [TEST_KEY] },
    { name: "a secret key of the wrong shape", settings: { STRIPE_SECRET_KEY: WRONG_KEY, STRIPE_WEBHOOK_SECRET: WEBHOOK }, sentence: SENTENCES.keyShape, secrets: [WRONG_KEY, WEBHOOK] },
    { name: "a webhook secret of the wrong shape", settings: { STRIPE_SECRET_KEY: TEST_KEY, STRIPE_WEBHOOK_SECRET: WRONG_WEBHOOK }, sentence: SENTENCES.webhookShape, secrets: [TEST_KEY, WRONG_WEBHOOK] },
    { name: "a live key on staging", settings: { APP_ENVIRONMENT: "staging", STRIPE_SECRET_KEY: LIVE_KEY, STRIPE_WEBHOOK_SECRET: WEBHOOK }, sentence: SENTENCES.liveOutside, secrets: [LIVE_KEY, WEBHOOK] },
    { name: "a live key run locally", settings: { STRIPE_SECRET_KEY: LIVE_KEY, STRIPE_WEBHOOK_SECRET: WEBHOOK }, sentence: SENTENCES.liveOutside, secrets: [LIVE_KEY, WEBHOOK] },
    { name: "a test key in production", settings: { APP_ENVIRONMENT: "production", STRIPE_SECRET_KEY: TEST_KEY, STRIPE_WEBHOOK_SECRET: WEBHOOK }, sentence: SENTENCES.testInProduction, secrets: [TEST_KEY, WEBHOOK] },
    { name: "both settings, deployed, with no APP_ENVIRONMENT", settings: { ...deployed, STRIPE_SECRET_KEY: TEST_KEY, STRIPE_WEBHOOK_SECRET: WEBHOOK }, sentence: SENTENCES.noEnvironment, secrets: [TEST_KEY, WEBHOOK] },
  ];
  for (const { name, settings, sentence, secrets } of cases) {
    test(`M4d-3, K-04: it exits with its sentence, and prints no key, on ${name}`, async () => {
      const answer = await refused({ DATABASE_URL: db.url, ...settings });

      expect(answer).toEqual({ code: 1, stdout: "", stderr: sentence });
      for (const secret of secrets) {
        // No part of a key: not the whole, and not the part after its prefix.
        expect(answer.stderr + answer.stdout).not.toContain(secret);
        expect(answer.stderr + answer.stdout).not.toContain(secret.slice(-16));
      }
    }, 30_000);
  }

  test("M4d-4, K-04: with both of Stripe's settings valid but sign-in not set up, it exits with one sentence and prints no key", async () => {
    // Not deployed and not under `npm run dev`, with no sign-in settings: sign-in is off, so buying could never be on.
    const answer = await refused({ DATABASE_URL: db.url, STRIPE_SECRET_KEY: TEST_KEY, STRIPE_WEBHOOK_SECRET: WEBHOOK });

    expect(answer.code).toBe(1);
    expect(answer.stdout).toBe("");
    expect(answer.stderr.split("\n").at(-1)).toBe(
      "Stripe's settings are set, but sign-in isn't set up, and nobody can buy credits or reach Stripe's webhook without it, so the service doesn't start.",
    );
    for (const secret of [TEST_KEY, WEBHOOK]) expect(answer.stderr).not.toContain(secret.slice(-16));
  }, 30_000);

  test("M4d-3, K-04: with neither setting, it starts as it does today and answers /api/health", async () => {
    const port = await freePort();
    const child = spawn(TSX, [SERVICE], { cwd: APP, env: envWith({ DATABASE_URL: db.url, PORT: String(port) }), stdio: ["ignore", "pipe", "pipe"] });
    let printed = "";
    child.stdout.on("data", (chunk) => (printed += chunk));
    child.stderr.on("data", (chunk) => (printed += chunk));
    try {
      let health: { status: number; body: unknown } | undefined;
      for (let tries = 0; tries < 100 && !health; tries++) {
        if (child.exitCode !== null) throw new Error(`It exited with ${child.exitCode}: ${printed}`);
        const response = await fetch(`http://127.0.0.1:${port}/api/health`).catch(() => null);
        if (response) health = { status: response.status, body: await response.json() };
        else await new Promise((resolve) => setTimeout(resolve, 200));
      }
      expect(health).toMatchObject({ status: 200, body: { status: "ok" } });
      expect(printed).not.toContain("STRIPE");
    } finally {
      child.kill();
    }
  }, 40_000);
});
