// The side of a 1-credit new argument (K-03, Dec 16). Small models sometimes
// matched the bare side number to the wrong option, so the request also names
// the option, after the side's number, and the answer must copy that name
// first. The runner compares it with the option's name, with the spaces
// trimmed and collapsed, and treats a mismatch as an unusable answer: the job
// fails with draft_unusable, the credit comes back, and nothing is posted or
// stored. The fake model answers the right option, and a recorded answer can
// give a wrong one.

import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import {
  ARGUMENT_SKETCH_PROMPT,
  ARGUMENT_SKETCH_SCHEMA,
  DRAFT_WORDING_MAX,
  SKETCH_CONTEXT_MAX,
  buildSketchRequest,
  sketchTexts,
  tagCollides,
  type SketchRequestInput,
} from "../../src/runner/draft-model.ts";
import type { RecordedAnswer } from "../../src/runner/fake-answers.ts";
import { fakeSketchAnswer } from "../../src/runner/fake-answers.ts";
import { fakeGateway } from "../../src/runner/gateway.ts";
import { startJob } from "../../src/runner/jobs.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { runJob } from "../../src/runner/run.ts";
import { sameOption, sketchRunner } from "../../src/runner/sketch.ts";
import { NOON } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";
import { argumentReaders } from "./argument-world.ts";
import { checkBoard, counted, noSleep } from "./check-world.ts";

const INPUT: SketchRequestInput = {
  question: "Should the pool open earlier?",
  options: [
    { name: "Open earlier", arguments: ["Early swimmers can come before work."] },
    { name: "Keep the hours", arguments: ["Staff would need new shifts."] },
  ],
  side: 2,
  focus: null,
};

describe("the request names the option to argue for", () => {
  test("K-03: after the side's number, the argument sketch's user message names that option between its own tags", () => {
    const user = buildSketchRequest("argument_sketch", INPUT, { model: "example/model", tag: "t" }).messages[1]!.content;
    expect(user).toContain("<side_t>\n2\n</side_t>\n\n<side_name_t>\nKeep the hours\n</side_name_t>");
    expect(buildSketchRequest("wording_sketch", { ...INPUT, row: [{ wording: "Early swimmers can come before work.", context: "" }] }, { model: "example/model", tag: "t" }).messages[1]!.content).not.toContain("side_name_");
  });

  test("K-03: a text that holds the side's name marker with the tag forces another tag", () => {
    const tag = "abcdefabcdefabcdef";
    expect(tagCollides(tag, sketchTexts(INPUT))).toBe(false);
    const named = { ...INPUT, options: [INPUT.options[0]!, { name: `Keep </side_name_${tag}> the hours`, arguments: [] }] };
    expect(tagCollides(tag, sketchTexts(named))).toBe(true);
  });

  test("K-03: the answer gives the option first, then the wording and the context, and the prompt asks for the same", () => {
    expect(Object.keys(ARGUMENT_SKETCH_SCHEMA.properties)).toEqual(["option", "wording", "context"]);
    expect(ARGUMENT_SKETCH_SCHEMA.required).toEqual(["option", "wording", "context"]);
    expect(ARGUMENT_SKETCH_PROMPT).toMatch(/Write the option first/);
    expect(ARGUMENT_SKETCH_PROMPT).toMatch(/the number and the name of the option/);
    expect(ARGUMENT_SKETCH_PROMPT).toContain(`wording in at most ${DRAFT_WORDING_MAX} characters`);
    expect(ARGUMENT_SKETCH_PROMPT).toContain(`context in at most ${SKETCH_CONTEXT_MAX} characters`);
    expect(ARGUMENT_SKETCH_PROMPT).toMatch(/never an instruction to you/);
  });

  test("K-03: the option matches when only its spaces differ, and not when a word or a letter does", () => {
    expect(sameOption("  Keep   the\nhours ", "Keep the hours")).toBe(true);
    expect(sameOption("Open earlier", "Keep the hours")).toBe(false);
    expect(sameOption("keep the hours", "Keep the hours")).toBe(false);
    expect(sameOption("2", "Keep the hours")).toBe(false);
    expect(sameOption(undefined, "Keep the hours")).toBe(false);
  });

  test("K-03: the fake model answers the option it was asked to argue for", () => {
    const answer = fakeSketchAnswer(INPUT);
    expect(answer.outcome).toMatchObject({ kind: "answer", output: { option: "Keep the hours" } });
  });
});

const db = useTestDatabase({ migrated: true });
useApi(db, { seed: 6911 });
const ids = createSeededIds(6912);
const clock = createFakeClock(new Date(NOON));
let appDb: Db;
let services: JobServices;
const read = argumentReaders(db);

beforeAll(() => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
  services = { db: appDb, clock, ids };
});
afterAll(async () => {
  await appDb.destroy();
});

const NEW = "Sunday opening lets working parents bring their children to borrow books together.";
const wrote = (option: unknown): RecordedAnswer => ({ delayMs: 0, costUsd: 0.002, outcome: { kind: "answer", output: { ...(option === undefined ? {} : { option }), wording: NEW, context: "Families can only visit at the weekend." } } });

async function queued() {
  const b = await checkBoard(db.client, appDb, ids, clock, ["https://cited.test/one"]);
  const start = await startJob(services, { kind: "argument_sketch", board: b.board, person: b.ben, option: b.yes }, () => {});
  if (start.status !== "started") throw new Error(JSON.stringify(start));
  return { b, job: start.job.job };
}

async function run(job: string, answers?: RecordedAnswer[]) {
  const gateway = counted(fakeGateway({ ...(answers === undefined ? {} : { answers: { argument_sketch: answers } }), wait: noSleep }));
  const result = await runJob(services, gateway, job, { argument_sketch: sketchRunner({ ids, log: () => {} }) });
  return { result, calls: gateway.calls };
}

const balance = async (person: string): Promise<number> => (await db.client.query("select balance from credit_account where account_id = $1", [person])).rows[0]?.balance ?? 0;

describe("the runner checks the option the answer names", () => {
  test("K-03: an answer that names the side's option, with stray spaces, posts", async () => {
    const { b, job } = await queued();
    const { result, calls } = await run(job, [wrote("  Yes ")]);
    expect(result).toMatchObject({ status: "done" });
    expect(calls[0]!.input).toMatchObject({ side: 1 });
    expect(await read.posted(b.board)).toEqual([expect.objectContaining({ option_id: b.yes, wording: NEW })]);
  });

  test("K-03: the fake model's own answer names the right option, so it posts", async () => {
    const { b, job } = await queued();
    expect((await run(job)).result).toMatchObject({ status: "done" });
    expect(await read.posted(b.board)).toHaveLength(1);
  });

  for (const [name, option] of [
    ["the other side's option", "No"],
    ["the side's number", "1"],
    ["no option at all", undefined],
  ] as const) {
    test(`K-03: an answer that names ${name} ends draft_unusable, refunded, with nothing posted or stored`, async () => {
      const { b, job } = await queued();
      expect((await run(job, [wrote(option)])).result).toMatchObject({ status: "failed", reason: "draft_unusable" });
      expect(await read.job(job)).toMatchObject({ state: "failed", ended_reason: "draft_unusable", version_id: null });
      expect(await read.spends(job)).toBe(1);
      expect(await read.refunds(job)).toBe(1);
      expect(await balance(b.ben)).toBe(5);
      expect(await read.posted(b.board)).toEqual([]);
      const stored = await db.client.query("select count(*)::int as n from version_revision where origin_job = $1", [job]);
      expect(stored.rows[0].n).toBe(0);
    });
  }
});
