// What the fetcher's start command takes in, and what the other five don't
// (M4e-3, K-02). The fetcher is the only program that opens an address a
// stranger supplied and the only one that starts pdf.js, in its child
// (server/src/ai/pdf-child.mjs). It keeps nothing, so it takes in no database
// code. Each program is bundled here as scripts/build.mjs bundles it.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { build, type Metafile } from "esbuild";
import { expect, test } from "vitest";

const APP = join(import.meta.dirname, "..");
const OTHERS = {
  main: "server/src/main.ts",
  "migrate-cli": "server/src/db/migrate-cli.ts",
  "daily-cli": "server/src/jobs/daily-cli.ts",
  "operator-cli": "server/src/jobs/operator-cli.ts",
  runner: "server/src/runner-main.ts",
};
const EXTERNAL = ["better-auth", "fastify", "kysely", "pg", "pdfjs-dist"];

async function bundle(entryPoints: Record<string, string>): Promise<Metafile> {
  const result = await build({ entryPoints, absWorkingDir: APP, bundle: true, write: false, metafile: true, platform: "node", target: "node22", format: "esm", external: EXTERNAL, logLevel: "silent", outdir: "unused" });
  return result.metafile;
}

test("M4e-3, K-02: the fetcher takes in M4a's reader, the node network, and the PDF converter, and no database code", async () => {
  const metafile = await bundle({ fetcher: "server/src/fetcher-main.ts" });
  const inputs = Object.keys(metafile.inputs);
  for (const file of ["server/src/fetcher/server.ts", "server/src/ai/fetch-source.ts", "server/src/ai/reading.ts", "server/src/ai/node-network.ts", "server/src/ai/pdf.ts"]) {
    expect(inputs).toContain(file);
  }
  expect(inputs.filter((input) => input.startsWith("server/src/db/") || input.startsWith("server/src/runner/") || input.startsWith("scripts/"))).toEqual([]);
  const outsidePackages = Object.values(metafile.outputs).flatMap((output) => output.imports.filter((entry) => entry.external).map((entry) => entry.path));
  expect(outsidePackages.filter((path) => !path.startsWith("node:"))).toEqual(["fastify"]);
  // pdf.js is loaded only by the child the converter starts.
  expect(readFileSync(join(APP, "server", "src", "ai", "pdf-child.mjs"), "utf8")).toContain('await import("pdfjs-dist/legacy/build/pdf.mjs")');
}, 60_000);

test("M4e-3, K-02: the other five programs take in neither the fetcher nor the PDF converter nor pdf.js", async () => {
  const metafile = await bundle(OTHERS);
  const inputs = Object.keys(metafile.inputs);
  expect(inputs).toContain("server/src/main.ts");
  expect(inputs.filter((input) => input.startsWith("server/src/fetcher") || input.startsWith("server/src/ai/pdf") || input.includes("pdfjs-dist"))).toEqual([]);
  const outsidePackages = Object.values(metafile.outputs).flatMap((output) => output.imports.filter((entry) => entry.external).map((entry) => entry.path));
  expect(outsidePackages.filter((path) => path.includes("pdfjs-dist"))).toEqual([]);
}, 60_000);
