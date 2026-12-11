// Nothing the image runs reaches the AI slice (M4a-2, K-02). The slice and
// its PDF library are for the builder's own machine: the four programs the
// container runs (scripts/build.mjs) are bundled here as the build bundles
// them, and none of them may take in server/src/ai, the slice's scripts, or
// pdfjs-dist. The PDF library is a development-only package, pinned exactly.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, test } from "vitest";

const APP = join(import.meta.dirname, "..");
const ENTRY_POINTS = {
  main: "server/src/main.ts",
  "migrate-cli": "server/src/db/migrate-cli.ts",
  "daily-cli": "server/src/jobs/daily-cli.ts",
  "operator-cli": "server/src/jobs/operator-cli.ts",
};
const EXTERNAL = ["better-auth", "fastify", "kysely", "pg"];

test("M4a-2, M4e-5, K-02: nothing the image runs imports the AI slice beyond the request, the quote rule, and the limits", async () => {
  // The same entry points and packages as the real build, so a new entry point there fails here first.
  const buildScript = readFileSync(join(APP, "scripts", "build.mjs"), "utf8");
  for (const path of Object.values(ENTRY_POINTS)) expect(buildScript).toContain(`"${path}"`);
  expect(buildScript).toContain(`external: ${JSON.stringify(EXTERNAL).replace(/,/g, ", ")}`);

  const result = await build({ entryPoints: ENTRY_POINTS, absWorkingDir: APP, bundle: true, write: false, metafile: true, platform: "node", target: "node22", format: "esm", external: EXTERNAL, logLevel: "silent", outdir: "unused" });
  const inputs = Object.keys(result.metafile.inputs);
  expect(inputs.some((input) => input.startsWith("server/src/main.ts"))).toBe(true);
  // From M4e-5 the service runs the evidence check in its own process under `npm run dev`, so the four programs may take
  // in M4a's request and answer reading (model.ts), the quote rule (quote.ts), and the reading limits (limits.ts), as the
  // runner may. None of them opens the network, reads a page, or loads pdf.js: only the fetcher does (M4e-3's fetcher-build.test.ts).
  const allowed = ["server/src/ai/model.ts", "server/src/ai/quote.ts", "server/src/ai/limits.ts"];
  expect(inputs.filter((input) => (input.startsWith("server/src/ai/") && !allowed.includes(input)) || input.startsWith("scripts/ai-") || input.includes("pdfjs-dist"))).toEqual([]);
}, 60_000);

test("M4a-2, M4e-3, K-02: the PDF library is a run-time package of server alone, pinned to one version", () => {
  const read = (path: string) => JSON.parse(readFileSync(join(APP, path), "utf8")) as Record<string, Record<string, string> | undefined>;
  const root = read("package.json");
  expect(root.dependencies?.["pdfjs-dist"]).toBeUndefined();
  expect(root.devDependencies?.["pdfjs-dist"]).toBeUndefined();
  expect(read("server/package.json").dependencies?.["pdfjs-dist"]).toMatch(/^\d+\.\d+\.\d+$/);
  for (const workspace of ["shared", "web"]) {
    const pkg = read(`${workspace}/package.json`);
    expect(pkg.dependencies?.["pdfjs-dist"]).toBeUndefined();
    expect(pkg.devDependencies?.["pdfjs-dist"]).toBeUndefined();
  }
});
