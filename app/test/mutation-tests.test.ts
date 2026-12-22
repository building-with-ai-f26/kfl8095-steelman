import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import mutationConfig from "../vitest.mutation.config.ts";

// The mutation run works in a copy of app/ with no docs/ beside it, and the web app's build reads docs/. So a test
// that builds the web app fails there, and one failing test stops all of the night's parts before any break is tried.
// It happened from November 25 (issue 132) and again from December 17 (issue 241). This fails on the pull request
// that adds such a test. The fix is to leave the test out in vitest.mutation.config.ts, where the reason is given.

const APP = join(import.meta.dirname, "..");
const BUILDS_WITH_VITE = /\bfrom\s+["']vite["']|\bimport\(\s*["']vite["']\s*\)/;

interface Project {
  test: { include: string[]; exclude?: string[] };
}
const projects = (mutationConfig as unknown as { test: { projects: Project[] } }).test.projects;
const files = projects.flatMap(({ test: { include, exclude = [] } }) => {
  const leftOut = new Set(globSync(exclude, { cwd: APP }));
  return globSync(include, { cwd: APP }).filter((file) => !leftOut.has(file));
});

describe("the mutation run's tests", () => {
  test("M3f-2: none of them builds the web app, which needs docs/ beside app/", () => {
    // The list isn't empty, so the check below looks at something.
    expect(files.length).toBeGreaterThan(100);
    expect(files.filter((file) => BUILDS_WITH_VITE.test(readFileSync(join(APP, file), "utf8")))).toEqual([]);
  });
});
