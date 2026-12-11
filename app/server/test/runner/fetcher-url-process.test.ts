import { execFile, spawn } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";
import { useTestDatabase } from "../support/database.ts";

// A deployed runner needs the fetcher's address (M4e-5, K-02; record 010).
// The runner reads each source through the fetcher, so a deploy that leaves
// AI_FETCHER_URL out stops at once with one sentence on stderr and never
// takes traffic. A deployed runner that has it starts.

const run = promisify(execFile);
const APP = join(import.meta.dirname, "..", "..", "..");
const TSX = join(APP, "node_modules", ".bin", "tsx");
const RUNNER = join(APP, "server", "src", "runner-main.ts");
const FETCHER = "https://steelman-fetcher-abc123-uc.a.run.app";

const db = useTestDatabase({ migrated: true });

/** The settings of a deployed runner on staging with the fake gateway, as the container gives them, with none of the shell's own. */
function deployed(settings: Record<string, string>): NodeJS.ProcessEnv {
  const inherited = { ...process.env };
  for (const name of ["DATABASE_URL", "APP_ENVIRONMENT", "AI_GATEWAY", "OPENROUTER_API_KEY", "AI_FETCHER_URL", "WEB_DIRECTORY", "NODE_ENV", "PORT", "HOST"]) delete inherited[name];
  return { ...inherited, DATABASE_URL: db.url, APP_ENVIRONMENT: "staging", AI_GATEWAY: "fake", NODE_ENV: "production", WEB_DIRECTORY: "/srv/web/dist", HOST: "127.0.0.1", ...settings };
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (address === null || typeof address === "string") throw new Error("no port");
  return address.port;
}

describe("the runner's start with the fetcher's address", () => {
  test("M4e-5, K-02: a deployed runner with no AI_FETCHER_URL exits with its sentence", async () => {
    let answer: { code: number; stdout: string; stderr: string };
    try {
      const { stdout, stderr } = await run(TSX, [RUNNER], { cwd: APP, env: deployed({}), timeout: 20_000 });
      answer = { code: 0, stdout: stdout.trim(), stderr: stderr.trim() };
    } catch (error) {
      const failed = error as { code: number; stdout: string; stderr: string };
      answer = { code: failed.code, stdout: failed.stdout.trim(), stderr: failed.stderr.trim() };
    }
    expect(answer).toEqual({ code: 1, stdout: "", stderr: "AI_FETCHER_URL isn't set, and a deployed runner needs it to reach the fetcher that reads sources, so the runner doesn't start." });
  }, 30_000);

  test("M4e-5, K-02: a deployed runner with AI_FETCHER_URL starts and answers /health", async () => {
    const port = await freePort();
    const child = spawn(TSX, [RUNNER], { cwd: APP, env: deployed({ AI_FETCHER_URL: FETCHER, PORT: String(port) }), stdio: ["ignore", "pipe", "pipe"] });
    let printed = "";
    child.stdout.on("data", (chunk) => (printed += chunk));
    child.stderr.on("data", (chunk) => (printed += chunk));
    try {
      let body: unknown;
      for (let tries = 0; tries < 100 && body === undefined; tries++) {
        if (child.exitCode !== null) throw new Error(`It exited with ${child.exitCode}: ${printed}`);
        const response = await fetch(`http://127.0.0.1:${port}/health`).catch(() => null);
        if (response) body = await response.json();
        else await new Promise((resolve) => setTimeout(resolve, 200));
      }
      expect(body).toEqual({ status: "ok" });
    } finally {
      child.kill();
    }
  }, 40_000);
});
