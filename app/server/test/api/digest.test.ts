import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { DAILY_EMAILS } from "../../src/email-limits.ts";
import { sendDigests } from "../../src/jobs/digest.ts";
import { dailyRun } from "../../src/jobs/daily.ts";
import { openUnsubscribe } from "../../src/unsubscribe.ts";
import { addAccount, addMember, seedBoard, write } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { outboxEmail } from "../support/outbox.ts";
import type { Sent } from "../support/outbox.ts";
import { useTestDatabase } from "../support/database.ts";

// The daily email: replies and closing soon (M3e-6, L-07). Once a day at
// most, to each account with an email and a choice on: replies by other
// people to their comments since the last email, on steelmen they can still
// open, leaving out hidden and deleted replies and replies whose wording or
// option is gone; and steelmen they took part in that close within a day.
// It quotes no comment text and holds no other person's email address. It
// carries the List-Unsubscribe headers, stays inside the day's budget, and
// logs counts only.

const db = useTestDatabase({ migrated: true });
const api = useApi(db);
const ids = createSeededIds(3912);

const HOUR = 3_600_000;
const SECRET = "test-only-signing-key-not-a-secret-0000000000";
const ORIGIN = "https://steelman.test";

let appDb: Db;
beforeAll(() => {
  appDb = createDatabase(db.url);
});
afterAll(async () => {
  await appDb.destroy();
});

const outbox: Sent[] = [];
const logged: string[] = [];
const run = () => sendDigests({ db: appDb, clock: api.clock }, { sender: outboxEmail(outbox), origin: ORIGIN, secret: SECRET, log: (line) => logged.push(line) });
const to = (address: string) => outbox.filter((sent) => sent.kind === "digest" && sent.to === address);
const emailOf = async (account: string) => (await db.client.query("select email from account where id = $1", [account])).rows[0].email as string;
const nameOf = async (account: string) => (await db.client.query("select username from account where id = $1", [account])).rows[0].username as string;

/** A board where Ben, with an email, wrote a comment, and Lin, with an email too, can reply to it. */
async function threadAndReplier(): Promise<{ b: SeededBoard; ben: string; lin: string; comment: string }> {
  const b = await seedBoard(db.client, ids);
  await db.client.query("update account set email = username || '@example.test', email_verified = true where id in ($1, $2)", [b.ana, b.ben]);
  const lin = await addAccount(db.client, ids, "lin", { confirmed: true });
  await addMember(db.client, b.board, lin, "contributor");
  const comment = ids.itemId();
  expect((await api.post(`/api/boards/${b.board}/comments`, { as: b.ben, body: { id: comment, body: "Is that true on weekdays too?" } })).status).toBe(200);
  return { b, ben: b.ben, lin, comment };
}

const reply = async (board: string, as: string, parent: string, body = "Yes, it holds on weekdays.", on: { versionId?: string } = {}) => {
  const id = ids.itemId();
  expect((await api.post(`/api/boards/${board}/comments`, { as, body: { id, parentId: parent, body, ...on } })).status).toBe(200);
  return id;
};

describe("replies", () => {
  test("L-07: a reply gives one email on the next run, with the replier's username, the question, and the comment's link, and none on the run after", async () => {
    const { b, ben, lin, comment } = await threadAndReplier();
    const id = await reply(b.board, lin, comment);
    api.clock.advance(HOUR);

    await run();
    const [email, ...more] = to(await emailOf(ben));
    expect(more).toEqual([]);
    expect(email!.digest!.text).toContain(`${await nameOf(lin)} replied to your comment on “Should our library open on Sundays?”.\n${ORIGIN}/b/${b.board}/c/${id}`);
    expect(email!.digest!.text).not.toContain("Yes, it holds on weekdays.");
    expect(email!.digest!.text).not.toContain("@");

    api.clock.advance(24 * HOUR);
    await run();
    expect(to(await emailOf(ben))).toHaveLength(1);
  });

  test("L-07: your own reply gives none, and replies on two steelmen make one email", async () => {
    const first = await threadAndReplier();
    await reply(first.b.board, first.ben, first.comment, "I meant on weekdays.");
    api.clock.advance(HOUR);
    await run();
    expect(to(await emailOf(first.ben))).toEqual([]);

    const second = await seedBoard(db.client, ids);
    await addMember(db.client, second.board, first.ben, "contributor");
    await addMember(db.client, second.board, first.lin, "contributor");
    const there = ids.itemId();
    await api.post(`/api/boards/${second.board}/comments`, { as: first.ben, body: { id: there, body: "A second question?" } });
    await reply(first.b.board, first.lin, first.comment);
    await reply(second.board, first.lin, there);
    api.clock.advance(24 * HOUR);
    await run();
    const sent = to(await emailOf(first.ben));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.digest!.text.match(/replied to your comment/g)).toHaveLength(2);
  });

  test("L-07: a hidden or deleted reply, one on a deleted wording, and one on a steelman the person was removed from are left out", async () => {
    const { b, ben, lin, comment } = await threadAndReplier();
    const hidden = await reply(b.board, lin, comment, "Hidden.");
    expect((await api.put(`/api/boards/${b.board}/comments/${hidden}/hidden`, { as: b.ana, body: { reason: "spam" } })).body).toMatchObject({ status: "done" });
    const deleted = await reply(b.board, lin, comment, "Deleted.");
    expect((await api.delete(`/api/boards/${b.board}/comments/${deleted}`, { as: lin })).body).toMatchObject({ status: "done" });
    const onWording = ids.itemId();
    await api.post(`/api/boards/${b.board}/comments`, { as: ben, body: { id: onWording, versionId: b.version, body: "On the wording." } });
    await reply(b.board, lin, onWording, "Reply on a wording.", { versionId: b.version });
    await write(db.client, b.board, (seq) => db.client.query("update version set deleted_at = $2, changed_seq = $3 where id = $1", [b.version, api.clock.now(), seq]));
    api.clock.advance(HOUR);
    await run();
    expect(to(await emailOf(ben))).toEqual([]);

    const other = await threadAndReplier();
    await reply(other.b.board, other.lin, other.comment);
    expect((await api.delete(`/api/boards/${other.b.board}/people/${other.ben}`, { as: other.b.ana })).body).toMatchObject({ status: "done" });
    await db.client.query("update board set general_access = 'invited' where id = $1", [other.b.board]);
    api.clock.advance(24 * HOUR);
    await run();
    expect(to(await emailOf(other.ben))).toEqual([]);
  });

  test("L-07, M-07: a choice turned off gives none of that kind while the other still arrives, and a deleted account gets none", async () => {
    const { b, ben, lin, comment } = await threadAndReplier();
    await reply(b.board, lin, comment);
    await db.client.query("update board set closes_at = $2 where id = $1", [b.board, new Date(api.clock.now().getTime() + 20 * HOUR)]);
    await db.client.query("update account set email_replies = false where id = $1", [ben]);
    api.clock.advance(HOUR);
    await run();
    const [email] = to(await emailOf(ben));
    expect(email!.digest!.text).not.toContain("replied to your comment");
    expect(email!.digest!.text).toContain("closes on");

    const gone = await threadAndReplier();
    await reply(gone.b.board, gone.lin, gone.comment);
    const address = await emailOf(gone.ben);
    expect((await api.post("/api/account/delete", { as: gone.ben, body: { username: await nameOf(gone.ben) } })).status).toBe(200);
    api.clock.advance(24 * HOUR);
    await run();
    expect(to(address)).toEqual([]);
  });
});

describe("closing soon", () => {
  test("L-07: a steelman closing in 20 hours is in the email once, one closing in 30 hours not yet, and a closed one never", async () => {
    const b = await seedBoard(db.client, ids);
    const voter = await addAccount(db.client, ids, "vee", { confirmed: true });
    await addMember(db.client, b.board, voter, "voter");
    await api.put(`/api/boards/${b.board}/arguments/${b.argument}/importance`, { as: voter, body: { value: 1 } });
    const later = await seedBoard(db.client, ids);
    await addMember(db.client, later.board, voter, "voter");
    await api.put(`/api/boards/${later.board}/arguments/${later.argument}/importance`, { as: voter, body: { value: 1 } });
    const shut = await seedBoard(db.client, ids);
    await addMember(db.client, shut.board, voter, "voter");
    await api.put(`/api/boards/${shut.board}/arguments/${shut.argument}/importance`, { as: voter, body: { value: 1 } });
    const now = api.clock.now().getTime();
    await db.client.query("update board set closes_at = $2 where id = $1", [b.board, new Date(now + 20 * HOUR)]);
    await db.client.query("update board set closes_at = $2 where id = $1", [later.board, new Date(now + 30 * HOUR)]);
    await db.client.query("update board set closes_at = $2, closed_at = $3 where id = $1", [shut.board, new Date(now + 10 * HOUR), new Date(now)]);
    const address = await emailOf(voter);

    await run();
    const [first] = to(address);
    const closesAt = new Date(now + 20 * HOUR);
    const when = `${closesAt.toLocaleString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })} at ${closesAt.toISOString().slice(11, 16)} UTC`;
    expect(first!.digest!.text).toContain(`“Should our library open on Sundays?” closes on ${when}.\n${ORIGIN}/b/${b.board}\n`);
    expect(first!.digest!.text).not.toContain(later.board);
    expect(first!.digest!.text).not.toContain(shut.board);

    api.clock.advance(24 * HOUR);
    await run();
    const sent = to(address);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.digest!.text).toContain(`/b/${later.board}`);
    expect(sent[1]!.digest!.text).not.toContain(`/b/${b.board}\n`);
  });
});

describe("the email itself, the budget, and the log", () => {
  test("L-07: the email carries both headers' link, every line is a full sentence, its footer's link turns these emails off, and a second run in a row sends nothing", async () => {
    const { b, ben, lin, comment } = await threadAndReplier();
    await reply(b.board, lin, comment);
    api.clock.advance(HOUR);
    await run();
    const [email] = to(await emailOf(ben));
    const { text, unsubscribe } = email!.digest!;
    expect(unsubscribe).toMatch(new RegExp(`^${ORIGIN}/api/unsubscribe\\?token=[A-Za-z0-9_-]+$`));
    for (const line of text.split("\n").filter((each) => each && !each.startsWith("https://"))) expect(line, line).toMatch(/^\S.*[.?!]$/);
    const page = /https:\/\/steelman\.test\/unsubscribe#([A-Za-z0-9_-]+)/.exec(text)?.[1];
    expect(openUnsubscribe(SECRET, page)).toEqual({ account: ben, kind: "all" });
    expect(openUnsubscribe(SECRET, new URL(unsubscribe).searchParams.get("token"))).toEqual({ account: ben, kind: "all" });
    expect(text).toContain(`${ORIGIN}/account`);

    const before = outbox.length;
    await run();
    expect(outbox.length).toBe(before);
  });

  test("L-07: at the day's budget the rest wait for the next run, the log counts them, and the log holds no address", async () => {
    const { b, ben, lin, comment } = await threadAndReplier();
    await reply(b.board, lin, comment);
    api.clock.advance(HOUR);
    const now = api.clock.now();
    await db.client.query("insert into sign_in.sent_email (address_hash, sent_at) select 'daily-email-budget', $1 from generate_series(1, $2)", [now, DAILY_EMAILS]);
    logged.length = 0;

    const held = await run();
    expect(held.waiting).toBeGreaterThanOrEqual(1);
    expect(to(await emailOf(ben))).toEqual([]);
    for (const line of logged) expect(line).not.toContain("@");

    api.clock.advance(25 * HOUR);
    const later = await run();
    expect(later.sent).toBeGreaterThanOrEqual(1);
    expect(to(await emailOf(ben))).toHaveLength(1);
  });

  test("L-07: the daily run without the email's settings skips it with a warning and still cleans up", async () => {
    const warned: string[] = [];
    const result = await dailyRun(appDb, api.clock, undefined, { digest: null, warn: (line) => warned.push(line) });
    expect(result.digest).toBe("not_set_up");
    expect(result.codes).toBeGreaterThanOrEqual(0);
    expect(warned.join("\n")).toMatch(/daily email/i);
  });
});
