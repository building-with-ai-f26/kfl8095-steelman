import { execFile, spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { NOON, addAccount, seedBoard } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";

// The two start commands as processes (M4c-4, K-02). A deploy that starts
// the runner or the service with a bad setting must stop at once, with one
// sentence on stderr that names the setting, so the new version never takes
// traffic. settings.test.ts checks every case of the pure checks; this runs
// the entry files for the cases that matter most, and starts each one once.

const run = promisify(execFile);
const APP = join(import.meta.dirname, "..", "..", "..");
const TSX = join(APP, "node_modules", ".bin", "tsx");
const RUNNER = join(APP, "server", "src", "runner-main.ts");
const SERVICE = join(APP, "server", "src", "main.ts");
const KEY = `sk-or-v1-${"0123456789abcdef".repeat(4)}`;

const db = useTestDatabase({ migrated: true });

/** The environment a process gets: none of the shell's own settings that this item reads, then these. */
function envWith(settings: Record<string, string>): NodeJS.ProcessEnv {
  const inherited = { ...process.env };
  for (const name of ["DATABASE_URL", "APP_ENVIRONMENT", "AI_GATEWAY", "OPENROUTER_API_KEY", "AI_QUEUE", "AI_RUNNER_URL", "AI_TASKS_ACCOUNT", "WEB_DIRECTORY", "NODE_ENV", "PORT", "HOST"]) delete inherited[name];
  return { ...inherited, ...settings };
}

/** Runs an entry file that should refuse to start, and answers its exit code and what it printed. */
async function refused(entry: string, settings: Record<string, string>) {
  try {
    const { stdout, stderr } = await run(TSX, [entry], { cwd: APP, env: envWith(settings), timeout: 20_000 });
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

/** Starts an entry file, waits for `path` to answer on its port, answers the body, and stops the process. */
function startedAnswer(entry: string, settings: Record<string, string>, path: string): Promise<unknown> {
  return startedThen(entry, settings, path, async (_base, first) => first);
}

/** Starts an entry file, waits for `path` to answer on its port, then runs `ask` against it, and stops the process. */
async function startedThen<T>(entry: string, settings: Record<string, string>, path: string, ask: (base: string, first: { status: number; body: unknown }) => Promise<T>): Promise<T> {
  const port = await freePort();
  const child = spawn(TSX, [entry], { cwd: APP, env: envWith({ ...settings, PORT: String(port) }), stdio: ["ignore", "pipe", "pipe"] });
  let printed = "";
  child.stdout.on("data", (chunk) => (printed += chunk));
  child.stderr.on("data", (chunk) => (printed += chunk));
  try {
    for (let tries = 0; tries < 100; tries++) {
      if (child.exitCode !== null) throw new Error(`It exited with ${child.exitCode}: ${printed}`);
      const response = await fetch(`http://127.0.0.1:${port}${path}`).catch(() => null);
      if (response) return await ask(`http://127.0.0.1:${port}`, { status: response.status, body: await response.json() });
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`It never answered: ${printed}`);
  } finally {
    child.kill();
  }
}

describe("the runner's start", () => {
  const sentences = {
    fakeInProduction: "AI_GATEWAY is fake in production, where people would pay for answers no model wrote, so the runner doesn't start.",
    missing: "OPENROUTER_API_KEY isn't set, and AI_GATEWAY is openrouter, so the runner doesn't start.",
    placeholder: "OPENROUTER_API_KEY still holds the placeholder that Terraform writes, so the runner doesn't start.",
    shape: "OPENROUTER_API_KEY doesn't look like an OpenRouter key, which starts with sk-or-, so the runner doesn't start.",
    noDatabase: "DATABASE_URL isn't set, so the runner can't reach the job table and doesn't start.",
  };
  const cases: { name: string; settings: Record<string, string>; sentence: string; secret?: string }[] = [
    { name: "the fake gateway in production", settings: { APP_ENVIRONMENT: "production", AI_GATEWAY: "fake" }, sentence: sentences.fakeInProduction },
    { name: "openrouter with no key", settings: { APP_ENVIRONMENT: "staging", AI_GATEWAY: "openrouter" }, sentence: sentences.missing },
    { name: "openrouter with the placeholder", settings: { APP_ENVIRONMENT: "staging", AI_GATEWAY: "openrouter", OPENROUTER_API_KEY: "not-set-yet" }, sentence: sentences.placeholder },
    {
      name: "openrouter with a key of the wrong shape",
      settings: { APP_ENVIRONMENT: "staging", AI_GATEWAY: "openrouter", OPENROUTER_API_KEY: "secret-value-of-the-wrong-shape-123456" },
      sentence: sentences.shape,
      secret: "secret-value-of-the-wrong-shape-123456",
    },
    { name: "openrouter with a well-formed key and no DATABASE_URL", settings: { APP_ENVIRONMENT: "staging", AI_GATEWAY: "openrouter", OPENROUTER_API_KEY: KEY, DATABASE_URL: "" }, sentence: sentences.noDatabase, secret: KEY },
  ];
  for (const { name, settings, sentence, secret } of cases) {
    test(`M4c-4, K-02: it exits with its sentence on ${name}`, async () => {
      const answer = await refused(RUNNER, { DATABASE_URL: db.url, ...settings });
      expect(answer).toEqual({ code: 1, stdout: "", stderr: sentence });
      if (secret) expect(answer.stderr + answer.stdout).not.toContain(secret);
    }, 30_000);
  }

  test("M4c-4, K-02: deployed with no APP_ENVIRONMENT, it exits with its sentence", async () => {
    const answer = await refused(RUNNER, { DATABASE_URL: db.url, AI_GATEWAY: "fake", NODE_ENV: "production", WEB_DIRECTORY: "/srv/web/dist" });
    expect(answer).toEqual({
      code: 1,
      stdout: "",
      stderr: "APP_ENVIRONMENT isn't set, and a deployed runner needs it to say whether it runs in staging or production, so the runner doesn't start.",
    });
  }, 30_000);

  test("M4c-4, K-02: with no DATABASE_URL, it exits with its sentence", async () => {
    expect(await refused(RUNNER, { APP_ENVIRONMENT: "local", AI_GATEWAY: "fake" })).toEqual({ code: 1, stdout: "", stderr: "DATABASE_URL isn't set, so the runner can't reach the job table and doesn't start." });
  }, 30_000);

  test("M4c-4, K-02: it starts on local with the fake gateway and answers /health", async () => {
    expect(await startedAnswer(RUNNER, { DATABASE_URL: db.url, APP_ENVIRONMENT: "local", AI_GATEWAY: "fake" }, "/health")).toEqual({ status: 200, body: { status: "ok" } });
  }, 40_000);
});

describe("the service's start", () => {
  test("M4c-4, K-02: it exits with its sentence when one of AI's queue settings is set and another isn't", async () => {
    const answer = await refused(SERVICE, { DATABASE_URL: db.url, AI_QUEUE: "projects/p/locations/us-central1/queues/ai-jobs", AI_TASKS_ACCOUNT: "tasks@p.iam.gserviceaccount.com" });
    expect(answer.code).toBe(1);
    expect(answer.stderr).toBe(
      "AI_QUEUE, AI_RUNNER_URL, and AI_TASKS_ACCOUNT must all be set or all be unset, but only AI_QUEUE and AI_TASKS_ACCOUNT are set, so the service doesn't start.",
    );
  }, 30_000);

  test("M4c-4, K-02: not deployed, with none of them, it starts and answers /api/health", async () => {
    expect(await startedAnswer(SERVICE, { DATABASE_URL: db.url }, "/api/health")).toMatchObject({ status: 200, body: { status: "ok" } });
  }, 40_000);

  test("M4c-4, K-02: deployed with none of them, it starts with no jobs: the list can't test, and the test job's route isn't there", async () => {
    const ids = createSeededIds(6401);
    const b = await seedBoard(db.client, ids);
    const person = await addAccount(db.client, ids, "deployed_owner", { confirmed: true });
    // A session written straight to the table, and its cookie signed as Better Auth signs it, since a deployed
    // service sends its codes through Resend, which this test doesn't reach.
    const secret = "a-test-secret-that-is-long-enough-for-better-auth";
    const token = "deployed-session-token";
    await db.client.query("insert into sign_in.session (id, account_id, token, expires_at, created_at, updated_at) values ($1, $2, $3, $4, $5, $5)", [
      ids.itemId(),
      person,
      token,
      new Date(Date.now() + 60 * 60_000),
      NOON,
    ]);
    const cookie = `better-auth.session_token=${encodeURIComponent(`${token}.${createHmac("sha256", secret).update(token).digest("base64")}`)}`;
    // The container's built web app, which only has to be there.
    const web = await mkdtemp(join(tmpdir(), "steelman-web-"));
    await writeFile(join(web, "index.html"), "<!doctype html><title>Steelman</title>");
    const settings = {
      DATABASE_URL: db.url,
      NODE_ENV: "production",
      WEB_DIRECTORY: web,
      APP_ORIGIN: "http://127.0.0.1",
      BETTER_AUTH_SECRET: secret,
      RESEND_API_KEY: "re_not_used",
      EMAIL_FROM: "Steelman <codes@steelman.test>",
    };
    const answers = await startedThen(SERVICE, settings, "/api/health", async (base, health) => {
      const list = await fetch(`${base}/api/account/jobs`, { headers: { cookie } });
      const start = await fetch(`${base}/api/boards/${b.board}/test-jobs`, { method: "POST", headers: { cookie, origin: "http://127.0.0.1" } });
      return { health, list: { status: list.status, body: await list.json() }, start: { status: start.status, body: await start.json() } };
    });
    expect(answers.health).toMatchObject({ status: 200, body: { status: "ok" } });
    expect(answers.list).toMatchObject({ status: 200, body: { canTest: false, running: [], ended: [] } });
    expect(answers.start).toEqual({ status: 404, body: { reason: "not_found" } });
  }, 40_000);
});
