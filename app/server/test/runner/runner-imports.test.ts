// The gateway and the queue stand alone (M4c-3, K-02). Neither reaches M4a's
// slice in server/src/ai/, which the image must never run, nor the database or
// the job table, which a later item wires them to.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const RUNNER = join(import.meta.dirname, "..", "..", "src", "runner");
const FILES = ["gateway.ts", "fake-answers.ts", "queue.ts"];

test("M4c-3, K-02: the gateway and the queue import nothing from the AI slice, the database, or the job table", () => {
  for (const file of FILES) {
    const source = readFileSync(join(RUNNER, file), "utf8");
    const imports = [...source.matchAll(/\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((match) => match[1]!);
    for (const path of imports) {
      expect(path, `${file} imports ${path}`).not.toMatch(/(^|\/)ai\//);
      expect(path, `${file} imports ${path}`).not.toMatch(/(^|\/)db\/|^(pg|kysely)$|^pg-|embedded-postgres/);
      expect(path, `${file} imports ${path}`).not.toMatch(/(^|\/)(jobs|prices)(\.ts)?$/);
    }
  }
});
