import { describe, expect, test } from "vitest";
import { useTestDatabase } from "../support/database.ts";
import { useSignIn } from "../support/sign-in.ts";

// The free credits go to each email address once, ever (K-04, M-07; the
// builder's decision of December 18: "The free credit limit should really just
// be 25. Deleting and re-creating an account shouldn't give more."). These
// tests sign up for real, delete the account through Delete account, and sign
// up again. The address is remembered as a keyed one-way hash with the day,
// in a table that names no account (migration 0041), and Delete account
// leaves that row.

const db = useTestDatabase({ migrated: true });
const api = useSignIn(db, { seed: 4111 });

const accountOf = async (email: string): Promise<string> => (await db.client.query("select id from account where email = $1", [email])).rows[0].id;
const balanceOf = async (account: string): Promise<number> => (await db.client.query("select balance from credit_account where account_id = $1", [account])).rows[0]?.balance ?? 0;
const ledgerOf = async (account: string) => (await db.client.query("select amount, reason from credit_ledger where account_id = $1 order by id", [account])).rows;
const remembered = async () => (await db.client.query("select address_hash, given_on::text as given_on from start_credit_address order by address_hash")).rows;

/** Signs up with an address typed as given, which may have capitals and spaces around it. */
const signUpAs = async (typed: string): Promise<string> => {
  expect((await api.requestCode(typed)).status).toBe(200);
  const signed = await api.signIn(typed, api.codeFor(typed.trim()));
  if (!signed.cookie) throw new Error(`Signing in failed: ${signed.status}`);
  return signed.cookie;
};

const deleteAccount = async (cookie: string, username: string) => {
  expect((await api.request("POST", "/api/account/delete", { cookie, body: { username } })).status).toBe(200);
};

describe("the free credits, once per email address", () => {
  test("K-04, M-07: signing up gives 25; after the account is deleted, signing up again with the same address in other capitals and with spaces gives none", async () => {
    const cookie = await api.signedIn("gil@x.edu", "oc_gil");
    const first = await accountOf("gil@x.edu");
    expect(await balanceOf(first)).toBe(25);

    await deleteAccount(cookie, "oc_gil");
    expect((await db.client.query("select email, deleted_at is not null as deleted from account where id = $1", [first])).rows).toEqual([{ email: null, deleted: true }]);

    const again = await signUpAs("  GIL@X.edu ");
    const second = await accountOf("gil@x.edu");
    expect(second).not.toBe(first);
    expect(await ledgerOf(second)).toEqual([]);
    expect(await balanceOf(second)).toBe(0);
    expect((await api.request("GET", "/api/account/credits", { cookie: again })).body).toMatchObject({ balance: 0, rows: [] });

    // Signing in again later gives none either.
    await api.signedIn("gil@x.edu");
    expect(await balanceOf(second)).toBe(0);
  });

  test("K-04, M-07: a different address still gets 25", async () => {
    await api.signedIn("hana@x.edu");
    expect(await balanceOf(await accountOf("hana@x.edu"))).toBe(25);
  });

  test("K-04, M-07: the table holds no address in clear text and no account ID", async () => {
    await api.signedIn("ivo@x.edu");
    const ivo = await accountOf("ivo@x.edu");
    const rows = await remembered();
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(Object.keys(row)).toEqual(["address_hash", "given_on"]);
      expect(row.address_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.given_on).toBe(api.clock.now().toISOString().slice(0, 10));
    }
    const everything = JSON.stringify(rows);
    for (const leak of ["@", "ivo", "gil", "hana", ivo]) expect(everything).not.toContain(leak);
  });

  test("K-04, M-07: Delete account still works, and it leaves every row", async () => {
    const cookie = await api.signedIn("jun@x.edu", "oc_jun");
    const jun = await accountOf("jun@x.edu");
    const before = await remembered();

    await deleteAccount(cookie, "oc_jun");

    expect((await db.client.query("select email, deleted_at is not null as deleted from account where id = $1", [jun])).rows).toEqual([{ email: null, deleted: true }]);
    expect((await api.request("GET", "/api/account", { cookie })).status).toBe(401);
    expect(await remembered()).toEqual(before);
  });

  test("K-04, M-07: an account given its credits before this change has its address remembered at its next sign-in, so deleting it and signing up again gives none", async () => {
    const cookie = await api.signedIn("kai@x.edu", "oc_kai");
    const kai = await accountOf("kai@x.edu");
    // As the version before this one left it: the credits given and no address remembered.
    await db.client.query("delete from start_credit_address");
    expect(await remembered()).toEqual([]);

    await api.signedIn("kai@x.edu");
    expect(await remembered()).toHaveLength(1);
    expect(await balanceOf(kai)).toBe(25);

    await deleteAccount(cookie, "oc_kai");
    await api.signedIn("kai@x.edu");
    expect(await balanceOf(await accountOf("kai@x.edu"))).toBe(0);
  });
});
