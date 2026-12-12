// The build makes the fetcher's start command (M4e-3, K-02). scripts/build.mjs
// bundles server/src/fetcher-main.ts into server/dist/fetcher.mjs in its own
// esbuild call, with fastify and pdfjs-dist outside the bundle, and copies the
// PDF child beside it, so `node server/dist/fetcher.mjs` can start it.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const APP = join(import.meta.dirname, "..");

test("M4e-3, K-02: the build names the fetcher's entry and its outside packages, and copies the PDF child into server/dist", () => {
  const buildScript = readFileSync(join(APP, "scripts", "build.mjs"), "utf8");
  expect(buildScript).toContain(`entryPoints: { fetcher: "server/src/fetcher-main.ts" }`);
  expect(buildScript).toContain(`external: ["fastify", "pdfjs-dist"]`);
  expect(buildScript).toContain(`copyFileSync(join(app, "server", "src", "ai", "pdf-child.mjs"), join(app, "server", "dist", "pdf-child.mjs"))`);
});
