// The slice's command line as a process (M4a-2, K-02). Each refusal here
// happens before any file is read or any request is sent, so these runs need
// no network and no key.

import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";

const run = promisify(execFile);
const APP = join(import.meta.dirname, "..", "..", "..");
const TSX = join(APP, "node_modules", ".bin", "tsx");
const CLI = join(APP, "scripts", "ai-slice.ts");

/** Runs the script with these arguments and this key, never one from the shell that runs the tests. */
async function cli(args: string[], key?: string) {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.OPENROUTER_API_KEY;
  if (key !== undefined) env.OPENROUTER_API_KEY = key;
  try {
    const { stdout, stderr } = await run(TSX, [CLI, ...args], { cwd: APP, env });
    return { code: 0, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string };
    return { code: failed.code, stdout: failed.stdout.trim(), stderr: failed.stderr.trim() };
  }
}

describe("the slice's command line", () => {
  test("M4a-2, K-02: with no key the script exits before any request and names the variable", async () => {
    expect(await cli(["--pairs", "no-such-file.csv", "--limit", "0.50"])).toEqual({ code: 1, stdout: "", stderr: "OPENROUTER_API_KEY is not set, so the script sent nothing." });
  }, 30_000);

  test("M4a-2, K-02: a key with a line break in it is refused before anything is sent, and the key isn't printed", async () => {
    expect(await cli(["--pairs", "no-such-file.csv", "--limit", "0.50"], "not-a-real-key\nX")).toEqual({
      code: 1,
      stdout: "",
      stderr: "OPENROUTER_API_KEY holds a character that can't go in a request header, so the script sent nothing.",
    });
  }, 30_000);

  test("M4a-2, K-02: a mistyped option is refused with a sentence, not a stack trace", async () => {
    expect(await cli(["--pair", "no-such-file.csv", "--limit", "0.50"], "not-a-real-key")).toEqual({
      code: 1,
      stdout: "",
      stderr: "The option --pair isn't one the script knows, so the script sent nothing. It takes --pairs, --limit, --models, --effort, --pages, and --out.",
    });
  }, 30_000);

  test("M4a-2, K-02: with no spending limit the script exits and says how to give one", async () => {
    const expected = { code: 1, stdout: "", stderr: "Give a spending limit in dollars with --limit, for example --limit 0.50." };
    expect(await cli(["--pairs", "no-such-file.csv"], "not-a-real-key")).toEqual(expected);
    expect(await cli(["--pairs", "no-such-file.csv", "--limit", "0"], "not-a-real-key")).toEqual(expected);
  }, 30_000);

  test("M4a-2, K-02: a model with no price in the script is refused before anything is sent", async () => {
    expect(await cli(["--pairs", "no-such-file.csv", "--limit", "0.50", "--models", "example/unpriced"], "not-a-real-key")).toEqual({
      code: 1,
      stdout: "",
      stderr: "The model example/unpriced has no price in the script, so it can't be checked against the limit.",
    });
  }, 30_000);

  test("M4a-2, K-02: a bad file of pairs is refused before anything is sent", async () => {
    const result = await cli(["--pairs", "server/test/ai/fixtures/pages/article.html", "--limit", "0.50"], "not-a-real-key");
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("server/test/ai/fixtures/pages/article.html has no pair_id column. It needs pair_id, wording, source, and may have label, label_by, kind, hard_kind.");
  }, 30_000);
});
