import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { START_CREDITS, grantCredits, spendCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { parseOperatorArgs, runOperator } from "../../src/jobs/operator.ts";
import { marginReport, reportText } from "../../src/payments/margin.ts";
import type { Trx } from "../../src/write-path.ts";
import { addAccount } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { useSignIn } from "../support/sign-in.ts";

// Every new account starts with 25 credits (K-04, L-01; the builder's decision
// of December 17: "I think we should give everyone like 25 credits by default
// on account creation."; plans/ai-buildout.md §7). Nobody can use an account
// without a session, so the credits are given before the account's first
// session is made, whichever way it was made. These tests sign up for real, by
// an emailed code and through the stand-in for Google.

const db = useTestDatabase({ migrated: true });
const api = useSignIn(db, { google: true, seed: 3621 });
const ids = createSeededIds(3622);
const DAY = 24 * 60 * 60_000;

let kysely: Db;
beforeAll(() => {
  kysely = createDatabase(db.url);
});
afterAll(async () => {
  await kysely.destroy();
});

const accountOf = async (email: string): Promise<string> => (await db.client.query("select id from account where email = $1", [email])).rows[0].id;
const balanceOf = async (account: string): Promise<number> => (await db.client.query("select balance from credit_account where account_id = $1", [account])).rows[0]?.balance ?? 0;
const ledgerOf = async (account: string) => (await db.client.query("select amount, reason, caused_by from credit_ledger where account_id = $1 order by id", [account])).rows;
/** Takes an account's credits away as if the version before this one had made it. */
const asTheOldVersionLeftIt = async (account: string) => {
  await db.client.query("delete from credit_ledger where account_id = $1", [account]);
  await db.client.query("delete from credit_account where account_id = $1", [account]);
  // The version before December 18 remembered no address (migration 0041).
  await db.client.query("delete from start_credit_address");
};
const asApp = <T>(work: (trx: Trx) => Promise<T>) =>
  kysely.transaction().execute(async (trx) => {
    await sql`set local role steelman_app`.execute(trx);
    return work(trx);
  });

describe("a new account's starting credits", () => {
  test("K-04, L-01: the amount is 25", () => {
    expect(START_CREDITS).toBe(25);
  });

  test("K-04, L-01: signing up with an emailed code gives 25 credits, which the account page and the export say were given to start with", async () => {
    const cookie = await api.signedIn("ada@x.edu", "sc_ada");
    const ada = await accountOf("ada@x.edu");

    expect(await ledgerOf(ada)).toEqual([{ amount: 25, reason: "grant", caused_by: ada }]);
    const row = { id: expect.any(String), reason: "grant", amount: 25, at: api.clock.now().toISOString(), start: true };
    expect((await api.request("GET", "/api/account/credits", { cookie })).body).toEqual({ balance: 25, rows: [row], more: false });
    expect((await api.request("GET", "/api/account/data", { cookie })).body.credits).toEqual({ balance: 25, rows: [row] });
  });

  test("K-04, L-01: signing up with Google gives 25 credits, and signing in again either way gives no more", async () => {
    const google = { sub: "google-ben", email: "ben@x.edu", emailVerified: true };
    expect((await api.signInWithGoogle(google)).cookie).toBeDefined();
    const ben = await accountOf("ben@x.edu");
    expect(await balanceOf(ben)).toBe(25);

    expect((await api.signInWithGoogle(google)).cookie).toBeDefined();
    await api.signedIn("ben@x.edu");
    expect(await ledgerOf(ben)).toHaveLength(1);
    expect(await balanceOf(ben)).toBe(25);
  });

  test("K-04, L-01: signing in again after spending them gives none back", async () => {
    await api.signedIn("cal@x.edu");
    const cal = await accountOf("cal@x.edu");
    await asApp((trx) => spendCredits(trx, { account: cal, price: 25, at: api.clock.now() }));
    await api.signedIn("cal@x.edu");
    expect(await balanceOf(cal)).toBe(0);
  });

  test("K-04, L-01: an account whose sign-up stopped before its credits gets them at its next sign-in", async () => {
    // What a crash between the two leaves: the account, and no session or credits.
    const dee = ids.itemId();
    await db.client.query("insert into account (id, email, email_verified, created_at) values ($1, 'dee@x.edu', true, $2)", [dee, api.clock.now()]);
    await api.signedIn("dee@x.edu");
    expect(await balanceOf(dee)).toBe(25);
  });

  test("K-04, L-01: a person the old version signed up during the deploy gets them within a day of use, without signing in again", async () => {
    const cookie = await api.signedIn("eve@x.edu", "sc_eve");
    const eve = await accountOf("eve@x.edu");
    await asTheOldVersionLeftIt(eve);

    api.clock.advance(DAY + 60_000);
    expect((await api.request("GET", "/api/account", { cookie })).status).toBe(200);
    expect(await balanceOf(eve)).toBe(25);

    api.clock.advance(DAY + 60_000);
    await api.request("GET", "/api/account", { cookie });
    expect(await balanceOf(eve)).toBe(25);
  });

  test("K-04, J-06: a suspended account gets none, and gets them at its first sign-in once unsuspended", async () => {
    await api.signedIn("fay@x.edu", "sc_fay");
    const fay = await accountOf("fay@x.edu");
    await asTheOldVersionLeftIt(fay);
    const operate = async (...args: string[]) => {
      const command = parseOperatorArgs(args);
      if ("error" in command) throw new Error(command.error);
      return runOperator(kysely, api.clock, command);
    };
    await operate("suspend", "sc_fay");
    await api.requestCode("fay@x.edu");
    expect((await api.signIn("fay@x.edu")).status).toBe(403);
    expect(await balanceOf(fay)).toBe(0);

    await operate("unsuspend", "sc_fay");
    await api.signedIn("fay@x.edu");
    expect(await balanceOf(fay)).toBe(25);
  });

  test("K-04, M-07: deleting an account writes its starting credits off, and signing up again with the same address makes a new account with none, as the builder decided on December 18", async () => {
    const cookie = await api.signedIn("gus@x.edu", "sc_gus");
    const first = await accountOf("gus@x.edu");
    expect((await api.request("POST", "/api/account/delete", { cookie, body: { username: "sc_gus" } })).status).toBe(200);
    expect(await balanceOf(first)).toBe(0);

    await api.signedIn("gus@x.edu");
    const second = await accountOf("gus@x.edu");
    expect(second).not.toBe(first);
    expect(await balanceOf(second)).toBe(0);
  });
});

describe("the margin report", () => {
  test("K-04: starting credits are counted apart from the builder's grants, as given and not sold", async () => {
    const before = await marginReport(kysely, { now: api.clock.now() });
    await api.signedIn("hal@x.edu");
    const ivy = await addAccount(db.client, ids, "sc_ivy");
    await asApp((trx) => grantCredits(trx, { account: ivy, amount: 7, causedBy: null, at: api.clock.now() }));

    const report = await marginReport(kysely, { now: api.clock.now() });
    expect(report.startCredits! - before.startCredits!).toBe(25);
    expect(report.grantedCredits - before.grantedCredits).toBe(7);
    expect(report.purchases.count).toBe(0);
    const text = reportText(report);
    expect(text).toContain(`Steelman gave people ${report.startCredits} free credits to start with.`);
    expect(text.join(" ")).toContain("the builder granted 7 credits.");
  });

  test("K-04: a week with none given says nothing about them", async () => {
    const report = await marginReport(kysely, { now: new Date(api.clock.now().getTime() - 60 * DAY) });
    expect(report.startCredits).toBe(0);
    expect(reportText(report).join(" ")).not.toContain("to start with");
  });
});
