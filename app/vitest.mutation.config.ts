import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

// The tests the mutation run uses (stryker.config.json): those that exercise
// shared/ and the server, the code it mutates. Left out: the tooling and web
// tests, which never run that code; the planted-bug tests, which run their
// own changed copies of it; and the simulation and soak tests. Those two are
// random, so a break they catch one night they may miss the next, and the
// simulation alone made a run take 15 hours instead of about one. They still
// run in `npm run check`. Same settings as vitest.config.ts otherwise.
//
// Also left out: app-icon.test.ts and link-preview.test.ts, which build web/ with Vite to check what it serves. Vite
// reads the prototype's stylesheet from docs/, outside app/, and Stryker's copy of app/ has no docs/ beside it, so the
// build failed and stopped every nightly mutation run from Nov 25 (issue 132) and again from Dec 17 (issue 241). These
// tests run none of the code the mutation run breaks, and they still run in `npm run check`.
// test/mutation-tests.test.ts fails when another test that builds web/ is missing from this list.
//
// Stryker works in a copy of app/ whose node_modules links back to the real
// one, so `@steelman/shared` would load the original, unchanged shared/ and
// the server's tests would never see a break in it. These aliases load the
// copy's own.
const here = import.meta.dirname;
const alias = [
  { find: /^@steelman\/shared\/testing$/, replacement: resolve(here, "shared/src/testing.ts") },
  { find: /^@steelman\/shared$/, replacement: resolve(here, "shared/src/index.ts") },
];

export default defineConfig({
  test: {
    retry: 0,
    allowOnly: false,
    projects: [
      { resolve: { alias }, test: { name: "shared", include: ["shared/test/**/*.test.ts"] } },
      {
        resolve: { alias },
        test: {
          name: "server",
          include: ["server/test/**/*.test.ts"],
          exclude: ["server/test/simulation/**", "server/test/soak/**", "server/test/api/app-icon.test.ts", "server/test/api/link-preview.test.ts"],
          globalSetup: ["server/test/support/global-setup.ts"],
        },
      },
    ],
  },
});
