import { PassThrough } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { buildApp } from "../../src/app.ts";
import { createDatabase } from "../../src/db/database.ts";
import { sealUnsubscribe } from "../../src/unsubscribe.ts";
import { NOON } from "../support/board.ts";
import { outboxEmail } from "../support/outbox.ts";
import { useSignIn } from "../support/sign-in.ts";
import { useTestDatabase } from "../support/database.ts";

// Email notification settings, and the unsubscribe link (M3e-5, L-07, M-07).
// Two choices on the account, Replies and Closing soon, both on, as GitHub
// subscribes you to what you take part in. They are read and changed at
// /api/account/notifications, apart from GET /api/account. An email's
// unsubscribe link carries one sealed value for an account and a kind, under
// a key derived from the sign-in secret, with nothing stored. POST
// /api/unsubscribe needs no session and no Origin, takes the one-click form
// body mail providers send (RFC 8058), turns that one setting off, and answers
// a blank 200 whether the link is good or not.

const db = useTestDatabase({ migrated: true });
const api = useSignIn(db, { seed: 3907 });

const SECRET = "test-only-signing-key-not-a-secret-0000000000";

let n = 0;
async function person() {
  n++;
  const email = `reader${n}@school.example.edu`;
  const cookie = await api.signedIn(email, `reader_${n}`);
  const id = (await db.client.query("select id from account where email = $1", [email])).rows[0].id as string;
  return { email, cookie, id, username: `reader_${n}` };
}

const read = (cookie?: string) => api.request("GET", "/api/account/notifications", cookie ? { cookie } : {});
const change = (cookie: string, body: unknown, origin?: string) => api.request("PUT", "/api/account/notifications", { cookie, body, ...(origin ? { origin } : {}) });
const choices = async (id: string) => (await db.client.query("select email_replies, email_closing from account where id = $1", [id])).rows[0];

/** What a mail provider's one-click button sends: a form body, no cookie, no Origin. */
const oneClick = (token: string) =>
  api.app.inject({ method: "POST", url: `/api/unsubscribe?token=${encodeURIComponent(token)}`, headers: { "content-type": "application/x-www-form-urlencoded" }, payload: "List-Unsubscribe=One-Click" });

describe("the two choices", () => {
  test("L-07, M-07: a new account reads both on, and an account from before the migration does too", async () => {
    const lin = await person();
    expect((await read(lin.cookie)).body).toEqual({ replies: true, closing: true });
    expect(await choices(lin.id)).toEqual({ email_replies: true, email_closing: true });
  });

  test("L-07: PUT changes one and leaves the other, and sent twice it changes nothing the second time", async () => {
    const lin = await person();
    const first = await change(lin.cookie, { replies: false });
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ replies: false, closing: true });
    const again = await change(lin.cookie, { replies: false });
    expect(again.body).toEqual({ replies: false, closing: true });
    expect(await choices(lin.id)).toEqual({ email_replies: false, email_closing: true });
    expect((await change(lin.cookie, { closing: false, replies: true })).body).toEqual({ replies: true, closing: false });
  });

  test("L-07: signed out is 401, another origin is refused, and a body with nothing to change or another field is invalid", async () => {
    const lin = await person();
    expect((await read()).status).toBe(401);
    expect((await api.request("PUT", "/api/account/notifications", { body: { replies: false } })).status).toBe(401);
    expect((await change(lin.cookie, { replies: false }, "https://elsewhere.example")).status).toBe(403);
    expect((await change(lin.cookie, {})).status).toBe(400);
    expect((await change(lin.cookie, { replies: "no" })).status).toBe(400);
    expect((await change(lin.cookie, { replies: false, digest: false })).status).toBe(400);
    expect(await choices(lin.id)).toEqual({ email_replies: true, email_closing: true });
  });

  test("M-07: Download your data carries the choices, and GET /api/account is unchanged", async () => {
    const lin = await person();
    await change(lin.cookie, { closing: false });
    expect((await api.request("GET", "/api/account/data", { cookie: lin.cookie })).body.emailNotifications).toEqual({ replies: true, closing: false });
    expect(Object.keys((await api.request("GET", "/api/account", { cookie: lin.cookie })).body).sort()).toEqual(["email", "signIn", "username"]);
  });
});

describe("the unsubscribe link", () => {
  test("L-07: a good link turns off only its kind, from a mail provider's one-click form with no cookie and no Origin, and answers a blank 200", async () => {
    const lin = await person();
    const answer = await oneClick(sealUnsubscribe(SECRET, lin.id, "replies"));
    expect(answer.statusCode).toBe(200);
    expect(answer.body).toBe("");
    expect(await choices(lin.id)).toEqual({ email_replies: false, email_closing: true });

    await oneClick(sealUnsubscribe(SECRET, lin.id, "closing"));
    expect(await choices(lin.id)).toEqual({ email_replies: false, email_closing: false });
  });

  test("L-07: a wrong, cut-short, or other kind's link changes nothing and still answers a blank 200", async () => {
    const lin = await person();
    const good = sealUnsubscribe(SECRET, lin.id, "replies");
    const other = sealUnsubscribe("another-secret-that-isnt-this-services-0000", lin.id, "replies");
    for (const token of ["", "nonsense", good.slice(0, -4), other, good.slice(0, 20), `${good}x`, "a".repeat(5000)]) {
      const answer = await oneClick(token);
      expect(answer.statusCode, token.slice(0, 30)).toBe(200);
      expect(answer.body).toBe("");
    }
    expect(await choices(lin.id)).toEqual({ email_replies: true, email_closing: true });
  });

  test("L-07: the page asks what a link is for, and the page's own POST carries the link in its body", async () => {
    const lin = await person();
    const token = sealUnsubscribe(SECRET, lin.id, "closing");
    const asked = await api.request("POST", "/api/unsubscribe/check", { body: { token } });
    expect(asked.status).toBe(200);
    expect(asked.body).toEqual({ kind: "closing" });
    expect((await api.request("POST", "/api/unsubscribe/check", { body: { token: "nonsense" } })).body).toEqual({ kind: null });
    expect(await choices(lin.id)).toEqual({ email_replies: true, email_closing: true });

    expect((await api.request("POST", "/api/unsubscribe", { body: { token } })).status).toBe(200);
    expect(await choices(lin.id)).toEqual({ email_replies: true, email_closing: false });
  });

  test("L-07, M-07: a deleted account's link does nothing, and the account's ID can't be read from the link", async () => {
    const lin = await person();
    const token = sealUnsubscribe(SECRET, lin.id, "replies");
    expect(token).not.toContain(lin.id);
    expect(Buffer.from(token, "base64url").toString("latin1")).not.toContain(lin.id);
    expect(sealUnsubscribe(SECRET, lin.id, "replies")).not.toBe(token);

    expect((await api.request("POST", "/api/account/delete", { cookie: lin.cookie, body: { username: lin.username } })).status).toBe(200);
    expect((await oneClick(token)).statusCode).toBe(200);
    expect((await api.request("POST", "/api/unsubscribe/check", { body: { token } })).body).toEqual({ kind: null });
    expect(await choices(lin.id)).toEqual({ email_replies: true, email_closing: true });
  });
});

describe("services with and without sign-in", () => {
  const logs = new PassThrough();
  const lines: string[] = [];
  logs.on("data", (chunk: Buffer) => lines.push(...chunk.toString("utf8").split("\n").filter(Boolean)));
  let logged: FastifyInstance;
  let none: FastifyInstance;
  beforeAll(async () => {
    const clock = createFakeClock(new Date(NOON));
    logged = buildApp({ clock, ids: createSeededIds(3908), database: createDatabase(db.url), mode: "test", logs, signIn: { origin: "https://steelman.test", secret: SECRET, email: outboxEmail([]) } });
    none = buildApp({ clock, ids: createSeededIds(3909), database: createDatabase(db.url), mode: "test" });
    await logged.ready();
    await none.ready();
  });
  afterAll(async () => {
    await logged.close();
    await none.close();
  });

  test("L-07: a service without sign-in settings answers 404 on both routes", async () => {
    expect((await none.inject({ method: "POST", url: "/api/unsubscribe?token=x", headers: { "content-type": "application/x-www-form-urlencoded" }, payload: "List-Unsubscribe=One-Click" })).statusCode).toBe(404);
    expect((await none.inject({ method: "POST", url: "/api/unsubscribe/check", headers: { "content-type": "application/json" }, payload: '{"token":"x"}' })).statusCode).toBe(404);
  });

  test("M-07: no line the service logs holds the sealed link", async () => {
    const token = sealUnsubscribe(SECRET, "someone", "replies");
    await logged.inject({ method: "POST", url: `/api/unsubscribe?token=${token}`, headers: { "content-type": "application/x-www-form-urlencoded" }, payload: "List-Unsubscribe=One-Click" });
    await logged.inject({ method: "POST", url: "/api/unsubscribe/check", headers: { "content-type": "application/json" }, payload: JSON.stringify({ token }) });
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const line of lines) expect(line).not.toContain(token.slice(0, 16));
  });
});
