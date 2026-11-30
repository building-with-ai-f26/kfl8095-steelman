import { describe, expect, test } from "vitest";
import { useTestDatabase } from "../support/database.ts";
import { useSignIn } from "../support/sign-in.ts";

// Better Auth's own routes refuse a suspended account's session too (J-06,
// L-01; M3d-42, from the builder's answer 12 of Nov 29). Suspending ends an
// account's sessions (M3d-36), but a session written while suspend ran can
// outlive it. Steelman's routes and get-session already end such a session
// first. Picking a username, asking for a code to a new email, and changing
// the email are Better Auth's routes, and they read the session themselves.
// Each now ends the session first too, so it changes nothing and answers as a
// request with no cookie does. An account that isn't suspended uses each
// route as before.
//
// The race is made the way suspension.test.ts makes it: the person signs in
// for real, and then the test sets suspended_at over the live session. Each
// route ends every session of the account, so each case uses a new person.

const db = useTestDatabase({ migrated: true });
const api = useSignIn(db, { seed: 4201 });

let n = 0;
/** A new address for each use, so codes and limits don't mix between tests. */
const newAddress = () => `racer${++n}@school.example.edu`;

const askToChange = (cookie: string | undefined, newEmail: string) => api.request("POST", "/api/auth/email-otp/request-email-change", { cookie, body: { newEmail } });
const change = (cookie: string | undefined, newEmail: string, otp: string) => api.request("POST", "/api/auth/email-otp/change-email", { cookie, body: { newEmail, otp } });
const pick = (cookie: string | undefined, username: string) => api.request("POST", "/api/auth/update-user", { cookie, body: { username } });
const sentTo = (address: string) => api.outbox.filter((message) => message.to === address);

const idOf = async (email: string) => (await db.client.query("select id from account where email = $1", [email])).rows[0].id as string;
const accountRow = async (id: string) => (await db.client.query("select email, username from account where id = $1", [id])).rows[0] as { email: string; username: string | null };
const sessionsOf = async (id: string) => Number((await db.client.query("select count(*) from sign_in.session where account_id = $1", [id])).rows[0].count);
/** Every email sign-in has counted against an address's hourly limit. */
const emailsCounted = async () => Number((await db.client.query("select count(*) from sign_in.sent_email")).rows[0].count);
const suspend = async (id: string) => {
  await db.client.query("update account set suspended_at = $1 where id = $2", [api.clock.now(), id]);
};

/** Someone signed in by code who hasn't picked a username yet. */
async function someone() {
  const email = newAddress();
  const cookie = await api.signedIn(email);
  const id = await idOf(email);
  expect(await accountRow(id)).toEqual({ email, username: null });
  return { email, cookie, id };
}

describe("a suspended account's session on Better Auth's own routes", () => {
  test("J-06, L-01: picking a username with a session that outlived the suspension picks none and answers as signed out", async () => {
    const lin = await someone();
    await suspend(lin.id);
    expect(await sessionsOf(lin.id)).toBe(1);

    const withCookie = await pick(lin.cookie, `lin_${n}`);
    expect(await accountRow(lin.id)).toEqual({ email: lin.email, username: null });
    expect(await sessionsOf(lin.id)).toBe(0);
    const signedOut = await pick(undefined, `lin_${n}`);
    expect({ status: withCookie.status, body: withCookie.body }).toEqual({ status: signedOut.status, body: signedOut.body });
    expect(withCookie.status).toBe(401);
  });

  test("J-06, L-01: asking for a code to a new email with such a session sends nothing and answers as signed out", async () => {
    const tess = await someone();
    await suspend(tess.id);
    const next = newAddress();
    const countedBefore = await emailsCounted();

    const withCookie = await askToChange(tess.cookie, next);
    expect(sentTo(next)).toEqual([]);
    expect(await emailsCounted()).toBe(countedBefore);
    expect(await sessionsOf(tess.id)).toBe(0);
    const signedOut = await askToChange(undefined, next);
    expect({ status: withCookie.status, body: withCookie.body }).toEqual({ status: signedOut.status, body: signedOut.body });
    expect(withCookie.status).toBe(401);
    expect(sentTo(next)).toEqual([]);
  });

  test("J-06, L-01: changing the email with such a session, even with the right code, changes nothing and answers as signed out", async () => {
    const ravi = await someone();
    const next = newAddress();
    // The code was asked for before the suspension, so only the suspension can refuse the change.
    expect((await askToChange(ravi.cookie, next)).status).toBe(200);
    const otp = api.codeFor(next);
    await suspend(ravi.id);

    const withCookie = await change(ravi.cookie, next, otp);
    expect(await accountRow(ravi.id)).toEqual({ email: ravi.email, username: null });
    expect(sentTo(ravi.email).filter((message) => message.kind === "changed")).toEqual([]);
    expect(await sessionsOf(ravi.id)).toBe(0);
    const signedOut = await change(undefined, next, otp);
    expect({ status: withCookie.status, body: withCookie.body }).toEqual({ status: signedOut.status, body: signedOut.body });
    expect(withCookie.status).toBe(401);
    expect(await accountRow(ravi.id)).toEqual({ email: ravi.email, username: null });
  });

  test("J-06, L-01: asking who is signed in with such a session answers with no session, and the session row is gone", async () => {
    const omar = await someone();
    await suspend(omar.id);

    const answer = await api.request("GET", "/api/auth/get-session", { cookie: omar.cookie });
    expect(answer.status).toBe(200);
    expect(answer.body).toBeNull();
    expect(await sessionsOf(omar.id)).toBe(0);
  });

  test("J-06, L-01: an account that isn't suspended picks a username, gets a code, and changes its email as before", async () => {
    const maya = await someone();
    const username = `maya_${n}`;
    const picked = await pick(maya.cookie, username);
    expect(picked.status).toBe(200);
    expect((await accountRow(maya.id)).username).toBe(username);

    const next = newAddress();
    expect((await askToChange(maya.cookie, next)).status).toBe(200);
    expect(sentTo(next).at(-1)).toMatchObject({ kind: "change-email" });

    const changed = await change(maya.cookie, next, api.codeFor(next));
    expect(changed.status).toBe(200);
    expect(await accountRow(maya.id)).toEqual({ email: next, username });
    expect(sentTo(maya.email).at(-1)).toMatchObject({ kind: "changed", newEmail: next });
    expect(await sessionsOf(maya.id)).toBe(1);
  });
});
