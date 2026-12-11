// The fetcher as a running process (M4e-3, K-02), with no network: CI's
// offline run passes it. The test bundles server/src/fetcher-main.ts as the
// build does, into a folder under node_modules/.cache so Node finds fastify
// and pdf.js the way the image does, puts the PDF child beside it, and starts
// it with `node`. Every address it is asked for is refused before anything
// connects, so nothing leaves this machine.

import { execFile, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { isSecretSetting } from "../../src/fetcher/settings.ts";

const run = promisify(execFile);
const APP = join(import.meta.dirname, "..", "..", "..");
const VALUE = "a-value-that-must-never-be-printed";

let dist = "";

beforeAll(async () => {
  const cache = join(APP, "node_modules", ".cache");
  mkdirSync(cache, { recursive: true });
  dist = mkdtempSync(join(cache, "fetcher-test-"));
  await build({
    entryPoints: { fetcher: "server/src/fetcher-main.ts", pdf: "server/src/ai/pdf.ts" },
    absWorkingDir: APP,
    outdir: dist,
    outExtension: { ".js": ".mjs" },
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    external: ["fastify", "pdfjs-dist"],
    logLevel: "silent",
  });
  copyFileSync(join(APP, "server", "src", "ai", "pdf-child.mjs"), join(dist, "pdf-child.mjs"));
}, 60_000);

afterAll(() => {
  if (dist) rmSync(dist, { recursive: true, force: true });
});

/** The environment a process gets: the shell's, without any setting the fetcher reads or refuses, then these. */
function envWith(settings: Record<string, string>): NodeJS.ProcessEnv {
  const inherited: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (isSecretSetting(name, value) || ["DATABASE_URL", "APP_ENVIRONMENT", "WEB_DIRECTORY", "NODE_ENV", "PORT", "HOST"].includes(name)) continue;
    inherited[name] = value;
  }
  return { ...inherited, ...settings };
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (address === null || typeof address === "string") throw new Error("no port");
  return address.port;
}

/** Runs the built fetcher with settings that should stop it, and answers its exit code and what it printed. */
async function refused(settings: Record<string, string>) {
  try {
    const { stdout, stderr } = await run(process.execPath, [join(dist, "fetcher.mjs")], { env: envWith(settings), timeout: 20_000 });
    return { code: 0, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string };
    return { code: failed.code, stdout: failed.stdout.trim(), stderr: failed.stderr.trim() };
  }
}

describe("the built fetcher", () => {
  test("M4e-3, K-02: it starts, answers /health, and refuses its own port, localhost, and the metadata server through /read", async () => {
    const port = await freePort();
    const child = spawn(process.execPath, [join(dist, "fetcher.mjs")], { env: envWith({ PORT: String(port) }), stdio: ["ignore", "pipe", "pipe"] });
    let printed = "";
    child.stdout.on("data", (chunk) => (printed += chunk));
    child.stderr.on("data", (chunk) => (printed += chunk));
    const base = `http://127.0.0.1:${port}`;
    try {
      let health: unknown = null;
      for (let tries = 0; tries < 100 && health === null; tries++) {
        if (child.exitCode !== null) throw new Error(`It exited with ${child.exitCode}: ${printed}`);
        const response = await fetch(`${base}/health`).catch(() => null);
        if (response) health = await response.json();
        else await new Promise((resolve) => setTimeout(resolve, 200));
      }
      expect(health).toEqual({ status: "ok" });

      for (const locator of [`http://127.0.0.1:${port}/health`, "http://localhost/", "http://169.254.169.254/computeMetadata/v1/"]) {
        const response = await fetch(`${base}/read`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ locator }) });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ read: false, reason: "address_refused", locator });
      }
    } finally {
      child.kill();
    }
  }, 40_000);

  test("M4e-3, K-02: given DATABASE_URL, it exits with its sentence, which holds no value", async () => {
    const answer = await refused({ DATABASE_URL: `postgres://steelman:${VALUE}@127.0.0.1/steelman` });
    expect(answer).toEqual({ code: 1, stdout: "", stderr: "The fetcher was given DATABASE_URL, and it must hold no database address or secret, so it doesn't start." });
  }, 30_000);

  test("M4e-3, K-02: given a setting whose name ends in _KEY, it exits with its sentence, which holds no value", async () => {
    const answer = await refused({ OPENROUTER_API_KEY: VALUE });
    expect(answer).toEqual({ code: 1, stdout: "", stderr: "The fetcher was given OPENROUTER_API_KEY, and it must hold no database address or secret, so it doesn't start." });
    expect(answer.stderr).not.toContain(VALUE);
  }, 30_000);

  test("M4e-3, K-02: deployed with no APP_ENVIRONMENT, it exits with its sentence", async () => {
    expect(await refused({ NODE_ENV: "production", WEB_DIRECTORY: "/srv/web/dist" })).toEqual({
      code: 1,
      stdout: "",
      stderr: "APP_ENVIRONMENT isn't set, and a deployed fetcher needs it to say whether it runs in staging or production, so the fetcher doesn't start.",
    });
  }, 30_000);
});

describe("the PDF child beside the built fetcher", () => {
  /** Runs the built pdf.mjs's pdfToText on a file in a process of its own, holding a key-shaped setting, and answers what it printed. */
  async function convert(folder: string, file: string): Promise<string> {
    const script = `const { pdfToText } = await import(${JSON.stringify(join(folder, "pdf.mjs"))}); process.stdout.write(await pdfToText(new Uint8Array((await import("node:fs")).readFileSync(${JSON.stringify(file)}))));`;
    const { stdout } = await run(process.execPath, ["--input-type=module", "-e", script], { env: envWith({ OPENROUTER_API_KEY: VALUE }), timeout: 30_000 });
    return stdout;
  }

  test("M4e-3, K-02: the child in the built folder turns a PDF from app/eval/pages into text", async () => {
    const text = await convert(dist, join(APP, "eval", "pages", "library-trial.pdf"));
    expect(text.length).toBeGreaterThan(600);
  }, 40_000);

  test("M4e-3, K-02: the child started from the built folder has an empty environment", async () => {
    // The same built converter, with a child that prints the names of every setting it can see.
    const probe = mkdtempSync(join(APP, "node_modules", ".cache", "fetcher-probe-"));
    try {
      copyFileSync(join(dist, "pdf.mjs"), join(probe, "pdf.mjs"));
      writeFileSync(join(probe, "pdf-child.mjs"), 'import process from "node:process";\nprocess.stdout.write(JSON.stringify(Object.keys(process.env)));\n');
      const names = JSON.parse(await convert(probe, join(APP, "eval", "pages", "library-trial.pdf"))) as string[];
      // macOS adds __CF_USER_TEXT_ENCODING to every process it starts, which holds only a text encoding.
      expect(names.filter((name) => name !== "__CF_USER_TEXT_ENCODING")).toEqual([]);
    } finally {
      rmSync(probe, { recursive: true, force: true });
    }
  }, 40_000);
});
