import { PassThrough } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { buildApp } from "../../src/app.ts";
import { createDatabase } from "../../src/db/database.ts";
import { resendEmail } from "../../src/email.ts";
import type { EmailSender } from "../../src/email.ts";
import { DAILY_EMAILS, INVITE_EMAILS_PER_ADDRESS, takeInviteEmail } from "../../src/email-limits.ts";
import { dailyCleanUp } from "../../src/jobs/daily.ts";
import { NOON, seedBoard } from "../support/board.ts";
import { outboxEmail } from "../support/outbox.ts";
import { useSignIn } from "../support/sign-in.ts";
import { useTestDatabase } from "../support/database.ts";

// The invitation email, and its limits (M3e-3, H-01, L-07). Every invitation
// by email is emailed once, inside the request, after it is saved: who invited
// you, the question, and the role, with the board's link, as Google's sharing
// email carries them, so there is no landing screen (H-05). Inviting by
// username, the same address again, and a new role send nothing. Two limits in
// Postgres: 5 invitation emails an hour to one address, counted apart from its
// sign-in codes, and 60 a day across the service for invitations and the daily
// email, never sign-in codes. Over either, or with no sender, or when the
// sender refuses, the invitation is saved and the answer says the email wasn't
// sent, and no log line holds the address.

const db = useTestDatabase({ migrated: true });
const api = useSignIn(db, { seed: 3905 });

const QUESTION = "Should the library open on Sundays?";
const ORIGIN = "https://steelman.test";

let n = 0;
async function ownerWithBoard() {
  n++;
  const email = `owner${n}@school.example.edu`;
  const username = `owner_${n}`;
  const cookie = await api.signedIn(email, username);
  const made = await api.request("POST", "/api/boards", { cookie, body: { question: QUESTION, options: ["Yes", "No"], access: { general: "invited", linkRole: "contributor" } } });
  expect(made.status).toBe(200);
  return { cookie, username, board: made.body.board as string };
}

const invite = (owner: { cookie: string; board: string }, email: string, role = "voter") => api.request("POST", `/api/boards/${owner.board}/invites`, { cookie: owner.cookie, body: { email, role } });
const invitesTo = (address: string) => api.outbox.filter((sent) => sent.kind === "invite" && sent.to === address);
const budgetRows = async () => Number((await db.client.query("select count(*) from sign_in.sent_email where address_hash = 'daily-email-budget'")).rows[0].count);

describe("the invitation email", () => {
  test("H-01, H-05: each invitation by email sends one email, to that address, with the inviter's username, the question, the role, and the board's link, and no code", async () => {
    const owner = await ownerWithBoard();
    const answer = await invite(owner, "Maya.Chen@Example.test", "voter");

    expect(answer.body).toMatchObject({ status: "done", invitation: "new", email: "sent" });
    const [sent, ...more] = invitesTo("maya.chen@example.test");
    expect(more).toEqual([]);
    expect(sent).toMatchObject({ code: "", invite: { inviter: owner.username, question: QUESTION, role: "voter", link: `${ORIGIN}/b/${owner.board}` } });
  });

  test("H-01: inviting by username, the same address again, and a new role send nothing", async () => {
    const owner = await ownerWithBoard();
    const other = await ownerWithBoard();
    await invite(owner, "lin@example.test", "voter");
    const before = api.outbox.length;

    await api.request("POST", `/api/boards/${owner.board}/invites`, { cookie: owner.cookie, body: { username: other.username, role: "voter" } });
    expect((await invite(owner, "lin@example.test", "voter")).body).toEqual({ status: "already_done" });
    const changed = await invite(owner, "lin@example.test", "editor");
    expect(changed.body).toMatchObject({ status: "done", invitation: "changed" });
    expect(changed.body.email).toBeUndefined();
    const id = (await db.client.query("select id from invite where board_id = $1", [owner.board])).rows[0].id;
    await api.request("PUT", `/api/boards/${owner.board}/invites/${id}`, { cookie: owner.cookie, body: { role: "viewer" } });

    expect(api.outbox.length).toBe(before);
  });

  test("H-01, L-07: every line of the email is a full sentence, and Resend is sent its subject and text", async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof globalThis.fetch;
    const sender = resendEmail({ apiKey: "re_test_not_a_key", from: "Steelman <sign-in@steelman.test>", fetch });

    await sender.sendInvite("maya.chen@example.test", { inviter: "lin_zhao", question: QUESTION, role: "contributor", link: `${ORIGIN}/b/abc` });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.resend.com/emails");
    expect(calls[0]!.body).toMatchObject({ to: ["maya.chen@example.test"], subject: "lin_zhao invited you to a steelman" });
    const text = String(calls[0]!.body.text);
    expect(text).toBe(
      `lin_zhao invited you to “${QUESTION}” on Steelman. You can contribute.\n\n${ORIGIN}/b/abc\n\nSign in with this email address to open it.\n\nIf you don’t know lin_zhao, you can ignore this email.\n`,
    );
    for (const line of text.split("\n").filter((each) => each && !each.startsWith("https://"))) expect(line, line).toMatch(/^\S.*[.?!]$/);
  });
});

describe("the limits", () => {
  test("L-07: the sixth invitation email to one address in an hour is held, and that address still gets five sign-in codes", async () => {
    const address = `held${++n}@school.example.edu`;
    const answers = [];
    for (let i = 0; i < INVITE_EMAILS_PER_ADDRESS + 1; i++) answers.push((await invite(await ownerWithBoard(), address)).body.email);

    expect(answers).toEqual([...Array(INVITE_EMAILS_PER_ADDRESS).fill("sent"), "not_sent"]);
    expect(invitesTo(address)).toHaveLength(INVITE_EMAILS_PER_ADDRESS);
    expect(await db.client.query("select count(*)::int as n from invite where email = $1", [address]).then((r) => r.rows[0].n)).toBe(INVITE_EMAILS_PER_ADDRESS + 1);

    for (let i = 0; i < 5; i++) expect((await api.requestCode(address)).status).toBe(200);
    expect(api.outbox.filter((sent) => sent.to === address && sent.code !== "")).toHaveLength(5);
  });

  test("L-07: across two service instances and under concurrent requests, one address gets exactly five invitation emails an hour", async () => {
    const first = createDatabase(db.url);
    const second = createDatabase(db.url);
    try {
      const clock = createFakeClock(new Date(Date.now()));
      const address = `race${++n}@school.example.edu`;
      const taken = await Promise.all(Array.from({ length: 12 }, (_, i) => takeInviteEmail(i % 2 ? first : second, clock, address)));
      expect(taken.filter((each) => each === "ok")).toHaveLength(INVITE_EMAILS_PER_ADDRESS);
    } finally {
      await first.destroy();
      await second.destroy();
    }
  });

  test("L-07: at the day's budget the invitation is saved and the answer says the email wasn't sent, while sign-in codes still go; the clean-up inside the day leaves the count", async () => {
    const owner = await ownerWithBoard();
    const used = await budgetRows();
    const now = new Date(Date.now());
    for (let i = used; i < DAILY_EMAILS; i++) await db.client.query("insert into sign_in.sent_email (address_hash, sent_at) values ('daily-email-budget', $1)", [now]);

    const answer = await invite(owner, "late@example.test");
    expect(answer.body).toMatchObject({ status: "done", invitation: "new", email: "not_sent" });
    expect(invitesTo("late@example.test")).toEqual([]);
    expect(await db.client.query("select count(*)::int as n from invite where board_id = $1", [owner.board]).then((r) => r.rows[0].n)).toBe(1);
    expect((await api.requestCode("late@example.test")).status).toBe(200);
    expect(api.outbox.filter((sent) => sent.to === "late@example.test" && sent.code !== "")).toHaveLength(1);

    const database = createDatabase(db.url);
    try {
      api.clock.advance(60 * 60 * 1000);
      await dailyCleanUp(database, api.clock);
    } finally {
      await database.destroy();
    }
    expect(await budgetRows()).toBe(DAILY_EMAILS);
    // A day later the budget's rows are a day old, and the clean-up deletes them (the budget's own window).
    api.clock.advance(24 * 60 * 60 * 1000);
    const database2 = createDatabase(db.url);
    try {
      await dailyCleanUp(database2, api.clock);
    } finally {
      await database2.destroy();
    }
    expect(await budgetRows()).toBe(0);
  });
});

describe("when the email can't be sent", () => {
  const logs = new PassThrough();
  const lines: string[] = [];
  logs.on("data", (chunk: Buffer) => lines.push(...chunk.toString("utf8").split("\n").filter(Boolean)));
  const printed: string[] = [];
  const refusing: EmailSender = {
    ...outboxEmail([]),
    async sendInvite() {
      throw new Error("Resend refused the invitation email: 422");
    },
  };
  let refuses: FastifyInstance;
  let none: FastifyInstance;
  const ids = createSeededIds(3906);
  beforeAll(async () => {
    const clock = createFakeClock(new Date(NOON));
    refuses = buildApp({ clock, ids, database: createDatabase(db.url), mode: "test", logs, signIn: { origin: ORIGIN, secret: "test-only-signing-key-not-a-secret-0000000000", email: refusing } });
    none = buildApp({ clock, ids, database: createDatabase(db.url), mode: "test", logs });
    await refuses.ready();
    await none.ready();
  });
  afterAll(async () => {
    await refuses.close();
    await none.close();
  });

  test("H-01, M-07: when the sender refuses, or there is none, the invitation is saved, the answer says the email wasn't sent, and no log line holds the address", async () => {
    const original = console.error;
    console.error = (...args: unknown[]) => void printed.push(args.map(String).join(" "));
    try {
      for (const [app, address] of [
        [refuses, "refused@example.test"],
        [none, "nobody@example.test"],
      ] as const) {
        const b = await seedBoard(db.client, ids);
        const answer = await app.inject({
          method: "POST",
          url: `/api/boards/${b.board}/invites`,
          headers: { "x-steelman-test-user": b.ana, "content-type": "application/json" },
          payload: JSON.stringify({ email: address, role: "voter" }),
        });
        expect(answer.statusCode).toBe(200);
        expect(answer.json()).toMatchObject({ status: "done", invitation: "new", email: "not_sent" });
        expect((await db.client.query("select email from invite where board_id = $1", [b.board])).rows).toEqual([{ email: address }]);
      }
    } finally {
      console.error = original;
    }
    for (const line of [...lines, ...printed]) {
      expect(line).not.toContain("refused@");
      expect(line).not.toContain("nobody@");
    }
  });
});
