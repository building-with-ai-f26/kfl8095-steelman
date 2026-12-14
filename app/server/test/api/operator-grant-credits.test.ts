import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { balanceOf, grantCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { provisionServiceLogin } from "../../src/db/service-login.ts";
import { parseOperatorArgs, report, runOperator } from "../../src/jobs/operator.ts";
import { addAccount } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";

// The builder's grant command (K-04, M4b-5; plans/ai-buildout.md §12): the
// operator job's `grant-credits <username> <amount>` adds one grant row to the
// ledger, caused by the `steelman` stand-in, and prints the balance before and
// after. It refuses a bad amount, an unknown username, and a deleted or
// suspended account, each with its own sentence and no change. Unlike the
// other commands it is not safe to run twice, and its usage line says so.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(4105);
const clock = createFakeClock(new Date("2026-12-10T12:00:00Z"));
const AMOUNT = "The amount must be a whole number from 1 to 10,000.";

let kysely: Db;
beforeAll(() => {
  kysely = createDatabase(db.url);
});
afterAll(async () => {
  await kysely.destroy();
});

/** Runs one operator command, as the job does. */
async function operate(...args: string[]) {
  const command = parseOperatorArgs(args);
  if ("error" in command) throw new Error(command.error);
  return runOperator(kysely, clock, command);
}

/** A person with a username, and that username. */
async function person(name: string) {
  const id = await addAccount(db.client, ids, name);
  const username = (await db.client.query("select username from account where id = $1", [id])).rows[0].username as string;
  return { id, username };
}

const ledger = async (account: string) => (await db.client.query("select amount, reason, caused_by from credit_ledger where account_id = $1 order by id", [account])).rows;
const give = (account: string, amount: number) => kysely.transaction().execute((trx) => grantCredits(trx, { account, amount, causedBy: null, at: clock.now() }));

describe("parsing the grant command", () => {
  test("M4b-5, K-04: grant-credits takes a username and a whole number of credits", () => {
    expect(parseOperatorArgs(["grant-credits", "lin_zhao", "50"])).toEqual({ command: "grant-credits", username: "lin_zhao", amount: 50 });
    expect(parseOperatorArgs([" grant-credits ", " lin_zhao ", " 1 "])).toEqual({ command: "grant-credits", username: "lin_zhao", amount: 1 });
    expect(parseOperatorArgs(["grant-credits", "lin_zhao", "10000"])).toEqual({ command: "grant-credits", username: "lin_zhao", amount: 10_000 });
  });

  test("M4b-5, K-04: an amount that isn't a whole number from 1 to 10,000 is refused with its own sentence", () => {
    for (const amount of ["0", "10001", "-5", "1.5", "abc", "1e3", "10,000", ""]) {
      expect(parseOperatorArgs(["grant-credits", "lin_zhao", amount]), amount).toEqual({ error: AMOUNT });
    }
  });

  test("M4b-5, K-04: the usage text names the command and says that running it twice grants twice", () => {
    const usage = parseOperatorArgs(["grant-credits", "lin_zhao"]);
    expect(usage).toEqual({ error: expect.stringContaining("grant-credits <username> <amount>") });
    expect(usage).toEqual({ error: expect.stringContaining("Running grant-credits twice grants the credits twice.") });
    expect(parseOperatorArgs([])).toEqual(usage);
  });
});

describe("what the grant command says", () => {
  test("M4b-5, K-04: a grant says the balance before and after, with one credit said as one", () => {
    expect(report({ command: "grant-credits", result: "done", username: "lin_zhao", before: 10, after: 60 })).toEqual({ ok: true, sentence: "lin_zhao had 10 credits and now has 60." });
    expect(report({ command: "grant-credits", result: "done", username: "lin_zhao", before: 1, after: 2 })).toEqual({ ok: true, sentence: "lin_zhao had 1 credit and now has 2." });
    expect(report({ command: "grant-credits", result: "done", username: "lin_zhao", before: 0, after: 1 })).toEqual({ ok: true, sentence: "lin_zhao had 0 credits and now has 1." });
  });

  test("M4b-5, K-04: an unknown, deleted, or suspended account each says so and fails", () => {
    expect(report({ command: "grant-credits", result: "unknown", username: "nobody" })).toEqual({ ok: false, sentence: "No account has the username nobody." });
    expect(report({ command: "grant-credits", result: "deleted", username: "lin_zhao" })).toEqual({ ok: false, sentence: "The account lin_zhao is deleted, so Steelman granted no credits." });
    expect(report({ command: "grant-credits", result: "suspended", username: "lin_zhao" })).toEqual({ ok: false, sentence: "lin_zhao is suspended, so Steelman granted no credits." });
  });
});

describe("running the grant command", () => {
  test("M4b-5, K-04: a grant adds one row caused by the steelman stand-in and prints the balance before and after", async () => {
    const lin = await person("grant_lin");
    await give(lin.id, 10);

    expect(await operate("grant-credits", lin.username.toUpperCase(), "50")).toEqual({ ok: true, sentence: `${lin.username} had 10 credits and now has 60.` });
    expect(await balanceOf(kysely, lin.id)).toBe(60);
    expect(await ledger(lin.id)).toEqual([
      { amount: 10, reason: "grant", caused_by: null },
      { amount: 50, reason: "grant", caused_by: "steelman" },
    ]);
  });

  test("M4b-5, K-04: run twice, it grants twice", async () => {
    const lin = await person("grant_twice");

    expect(await operate("grant-credits", lin.username, "5")).toEqual({ ok: true, sentence: `${lin.username} had 0 credits and now has 5.` });
    expect(await operate("grant-credits", lin.username, "5")).toEqual({ ok: true, sentence: `${lin.username} had 5 credits and now has 10.` });
    expect((await ledger(lin.id)).map((row) => row.amount)).toEqual([5, 5]);
  });

  test("M4b-5, K-04: an unknown username, a deleted account, and a suspended account each print their sentence and change nothing", async () => {
    const gone = await person("grant_gone");
    await give(gone.id, 3);
    await db.client.query("update account set deleted_at = $2 where id = $1", [gone.id, clock.now()]);
    const held = await person("grant_held");
    await give(held.id, 3);
    await db.client.query("update account set suspended_at = $2 where id = $1", [held.id, clock.now()]);
    const rows = async () => Number((await db.client.query("select count(*) from credit_ledger")).rows[0].count);
    const before = await rows();

    expect(await operate("grant-credits", "no_such_person", "5")).toEqual({ ok: false, sentence: "No account has the username no_such_person." });
    expect(await operate("grant-credits", gone.username, "5")).toEqual({ ok: false, sentence: `The account ${gone.username} is deleted, so Steelman granted no credits.` });
    expect(await operate("grant-credits", held.username, "5")).toEqual({ ok: false, sentence: `${held.username} is suspended, so Steelman granted no credits.` });
    expect(await rows()).toBe(before);
    expect(await balanceOf(kysely, gone.id)).toBe(3);
    expect(await balanceOf(kysely, held.id)).toBe(3);
  });
});

describe("the grant command under the service's database login", () => {
  const LOGIN = `test_service_login_${ids.itemId().slice(0, 8).toLowerCase().replace(/[^a-z0-9]/g, "x")}`;
  const PASSWORD = "a-password-for-this-test-only";
  let service: Db;
  beforeAll(async () => {
    await provisionServiceLogin(db.url, { name: LOGIN, password: PASSWORD });
    const url = new URL(db.url);
    url.username = LOGIN;
    url.password = PASSWORD;
    service = createDatabase(url.href);
  });
  afterAll(async () => {
    await service?.destroy();
    await db.client.query(`drop role if exists ${LOGIN}`);
  });

  test("M4b-5, K-04: a grant works with only the service's rights", async () => {
    const lin = await person("grant_service");
    const command = parseOperatorArgs(["grant-credits", lin.username, "7"]);
    if ("error" in command) throw new Error(command.error);

    expect(await runOperator(service, clock, command)).toEqual({ ok: true, sentence: `${lin.username} had 0 credits and now has 7.` });
    expect(await balanceOf(kysely, lin.id)).toBe(7);
  });
});

const run = promisify(execFile);
const APP = join(import.meta.dirname, "..", "..", "..");
const TSX = join(APP, "node_modules", ".bin", "tsx");
const CLI = join(APP, "server", "src", "jobs", "operator-cli.ts");

/** Runs the command line with these arguments against the test database, and answers its exit code and what it printed. */
async function cli(args: string[]) {
  const inherited = { ...process.env };
  delete inherited.DATABASE_URL;
  try {
    const { stdout, stderr } = await run(TSX, [CLI, ...args], { cwd: APP, env: { ...inherited, DATABASE_URL: db.url } });
    return { code: 0, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string };
    return { code: failed.code, stdout: failed.stdout.trim(), stderr: failed.stderr.trim() };
  }
}

describe("the grant command as a process", () => {
  test("M4b-5, K-04: a grant prints its sentence to stdout and exits cleanly", async () => {
    const lin = await person("grant_cli");

    expect(await cli(["grant-credits", lin.username, "60"])).toEqual({ code: 0, stdout: `${lin.username} had 0 credits and now has 60.`, stderr: "" });
    expect(await balanceOf(kysely, lin.id)).toBe(60);
  }, 30_000);

  test("M4b-5, K-04: a bad amount prints its sentence to stderr, exits with an error, and grants nothing", async () => {
    const lin = await person("grant_cli_bad");

    expect(await cli(["grant-credits", lin.username, "0"])).toEqual({ code: 1, stdout: "", stderr: AMOUNT });
    expect(await ledger(lin.id)).toEqual([]);
  }, 30_000);

  test("M4b-5, K-04: a suspended account prints its sentence to stderr and exits with an error", async () => {
    const lin = await person("grant_cli_held");
    await db.client.query("update account set suspended_at = $2 where id = $1", [lin.id, clock.now()]);

    expect(await cli(["grant-credits", lin.username, "5"])).toEqual({ code: 1, stdout: "", stderr: `${lin.username} is suspended, so Steelman granted no credits.` });
  }, 30_000);
});
