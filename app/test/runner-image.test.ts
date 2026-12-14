// The runner's start command is in the image, and it never reaches the AI
// slice (M4c-4, K-02). scripts/build.mjs bundles server/src/runner-main.ts
// into server/dist/runner.mjs, which the deploy starts with
// `node server/dist/runner.mjs`. image-unchanged.test.ts checks the four
// programs it lists; this bundles the runner the same way and checks that it
// takes in nothing from server/src/ai, the slice's scripts, or pdfjs-dist.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, test } from "vitest";

const APP = join(import.meta.dirname, "..");
const EXTERNAL = ["better-auth", "fastify", "kysely", "pg"];

test("M4c-4, K-02: the build names the runner's entry, so it comes out as server/dist/runner.mjs", () => {
  const buildScript = readFileSync(join(APP, "scripts", "build.mjs"), "utf8");
  expect(buildScript).toContain(`runner: "server/src/runner-main.ts"`);
  expect(buildScript).toContain(`outExtension: { ".js": ".mjs" }`);
});

test("M4c-4, K-02: the runner's start command imports nothing from the AI slice", async () => {
  const result = await build({
    entryPoints: { runner: "server/src/runner-main.ts" },
    absWorkingDir: APP,
    bundle: true,
    write: false,
    metafile: true,
    platform: "node",
    target: "node22",
    format: "esm",
    external: EXTERNAL,
    logLevel: "silent",
    outdir: "unused",
  });
  const inputs = Object.keys(result.metafile.inputs);
  expect(inputs.some((input) => input.startsWith("server/src/runner/run.ts"))).toBe(true);
  // From M4e-4 the runner may take in M4a's request and answer reading (model.ts), the quote rule (quote.ts), and the
  // reading limits (limits.ts), none of which opens the network, reads a page, or loads pdf.js.
  const allowed = ["server/src/ai/model.ts", "server/src/ai/quote.ts", "server/src/ai/limits.ts"];
  expect(inputs.filter((input) => (input.startsWith("server/src/ai/") && !allowed.includes(input)) || input.startsWith("scripts/ai-") || input.includes("pdfjs-dist"))).toEqual([]);
}, 60_000);
