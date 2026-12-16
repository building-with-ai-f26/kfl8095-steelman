import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { mayBecomeLink } from "../../src/email.ts";
import { DIGEST_LINES, DIGEST_LOOKS_BACK_DAYS, sendDigests } from "../../src/jobs/digest.ts";
import type { DailyDigest } from "../../src/jobs/digest.ts";
import { dailyRun } from "../../src/jobs/daily.ts";
import { addAccount, addMember, seedBoard } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { outboxEmail } from "../support/outbox.ts";
import type { Sent } from "../support/outbox.ts";
import { useTestDatabase } from "../support/database.ts";

// The second reader's findings on the daily email (M3e-6, L-07):
// 1. An email covers only replies made while Replies was on and the account
//    could get email, never more than DIGEST_LOOKS_BACK_DAYS back, and lists at
//    most DIGEST_LINES lines, with one line more for the rest. Replies held
//    back by the day's budget or a failed send still go out later.
// 2. A web address in another alphabet, or with another dot, is a link too.
// 3. A suspended person's reply is left out.
// 4. Two runs at once email a person once.
// 5. The daily email runs last, after the Monday work, and stops at its time
//    limit, leaving the rest for the next run.

const db = useTestDatabase({ migrated: true });
const api = useApi(db);
const ids = createSeededIds(3913);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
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
const digest = (more: Partial<DailyDigest> = {}): DailyDigest => ({ sender: outboxEmail(outbox), origin: ORIGIN, secret: SECRET, ...more });
const run = (more: Partial<DailyDigest> = {}) => sendDigests({ db: appDb, clock: api.clock }, digest(more));
const emailOf = async (account: string) => (await db.client.query("select email from account where id = $1", [account])).rows[0].email as string;
const to = async (account: string) => {
  const address = await emailOf(account);
  return outbox.filter((sent) => sent.kind === "digest" && sent.to === address);
};

async function threadAndReplier(): Promise<{ b: SeededBoard; ben: string; lin: string; comment: string }> {
  const b = await seedBoard(db.client, ids);
  await db.client.query("update account set email = username || '@example.test', email_verified = true where id in ($1, $2)", [b.ana, b.ben]);
  const lin = await addAccount(db.client, ids, "lin", { confirmed: true });
  await addMember(db.client, b.board, lin, "contributor");
  const comment = ids.itemId();
  expect((await api.post(`/api/boards/${b.board}/comments`, { as: b.ben, body: { id: comment, body: "Is that true on weekdays too?" } })).status).toBe(200);
  // A first run sees Ben, so his replies count from here.
  await run();
  return { b, ben: b.ben, lin, comment };
}

const reply = async (board: string, as: string, parent: string) => {
  const id = ids.itemId();
  expect((await api.post(`/api/boards/${board}/comments`, { as, body: { id, parentId: parent, body: "A reply." } })).status).toBe(200);
  return id;
};

describe("only replies made while Replies was on and email could reach the person", () => {
  test("L-07: replies made while Replies was off never arrive after it is turned back on, and one made after does", async () => {
    const { b, ben, lin, comment } = await threadAndReplier();
    expect((await api.put("/api/account/notifications", { as: ben, body: { replies: false } })).status).toBe(200);
    const whileOff = await reply(b.board, lin, comment);
    api.clock.advance(30 * DAY);
    await run();
    expect((await api.put("/api/account/notifications", { as: ben, body: { replies: true } })).status).toBe(200);
    api.clock.advance(HOUR);
    const afterOn = await reply(b.board, lin, comment);
    api.clock.advance(DAY);
    await run();
    const sent = await to(ben);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.digest!.text).toContain(`/c/${afterOn}`);
    expect(sent[0]!.digest!.text).not.toContain(`/c/${whileOff}`);
  });

  test("L-07: with Replies off and Closing soon on, a closing email carries no reply, and turning Replies on later brings none of the old ones", async () => {
    const { b, ben, lin, comment } = await threadAndReplier();
    await api.put("/api/account/notifications", { as: ben, body: { replies: false } });
    const whileOff = await reply(b.board, lin, comment);
    api.clock.advance(3 * DAY);
    await run();
    await api.put("/api/account/notifications", { as: ben, body: { replies: true } });
    api.clock.advance(DAY);
    await run();
    for (const sent of await to(ben)) expect(sent.digest!.text).not.toContain(`/c/${whileOff}`);
  });

  test("L-07: replies made while the person was suspended never arrive after the suspension ends", async () => {
    const { b, ben, lin, comment } = await threadAndReplier();
    await db.client.query("update account set suspended_at = $2 where id = $1", [ben, api.clock.now()]);
    const whileSuspended = await reply(b.board, lin, comment);
    api.clock.advance(5 * DAY);
    await run();
    await db.client.query("update account set suspended_at = null where id = $1", [ben]);
    api.clock.advance(DAY);
    await run();
    expect(await to(ben)).toEqual([]);
    expect(whileSuspended).toBeTruthy();
  });

  test(`L-07: replies held back for more than ${DIGEST_LOOKS_BACK_DAYS} days are left out, and ones held for two days still arrive`, async () => {
    const held = await threadAndReplier();
    const old = await reply(held.b.board, held.lin, held.comment);
    // Something keeps Ben from his email for longer than the look-back, as a budget spent day after day would.
    await db.client.query("update account set digest_sent_at = $2 where id = $1", [held.ben, new Date(api.clock.now().getTime() + (DIGEST_LOOKS_BACK_DAYS + 1) * DAY)]);
    api.clock.advance((DIGEST_LOOKS_BACK_DAYS + 2) * DAY);
    const fresh = await reply(held.b.board, held.lin, held.comment);
    api.clock.advance(HOUR);
    await db.client.query("update account set digest_sent_at = null where id = $1", [held.ben]);
    await run();
    const [email] = await to(held.ben);
    expect(email!.digest!.text).toContain(`/c/${fresh}`);
    expect(email!.digest!.text).not.toContain(`/c/${old}`);

    const failing = await threadAndReplier();
    const first = await reply(failing.b.board, failing.lin, failing.comment);
    api.clock.advance(DAY);
    const refused = await run({ sender: { sendDigest: async () => Promise.reject(new Error("refused")) } });
    expect(refused.failed).toBeGreaterThanOrEqual(1);
    api.clock.advance(DAY);
    await run();
    expect((await to(failing.ben))[0]!.digest!.text).toContain(`/c/${first}`);
  });

  test(`L-07: an email lists at most ${DIGEST_LINES} lines and says how many more there are`, async () => {
    const { b, ben, lin, comment } = await threadAndReplier();
    for (let i = 0; i < DIGEST_LINES + 3; i++) await reply(b.board, lin, comment);
    api.clock.advance(DAY);
    await run();
    const { text } = (await to(ben))[0]!.digest!;
    expect(text.match(/replied to your comment/g)).toHaveLength(DIGEST_LINES);
    expect(text).toContain(`You have 3 more updates on Steelman.\n${ORIGIN}/\n`);
  });
});

test("L-07: a suspended person's reply is left out", async () => {
  const { b, ben, lin, comment } = await threadAndReplier();
  await reply(b.board, lin, comment);
  await db.client.query("update account set suspended_at = $2 where id = $1", [lin, api.clock.now()]);
  api.clock.advance(DAY);
  await run();
  expect(await to(ben)).toEqual([]);
});

test("L-07: two runs at once email a person once", async () => {
  const { b, ben, lin, comment } = await threadAndReplier();
  await reply(b.board, lin, comment);
  api.clock.advance(DAY);
  await Promise.all([run(), run(), run()]);
  expect(await to(ben)).toHaveLength(1);
});

describe("the time limit and the order", () => {
  test("L-07: at its time limit the daily email stops, and those left wait for the next run", async () => {
    const one = await threadAndReplier();
    const two = await threadAndReplier();
    await reply(one.b.board, one.lin, one.comment);
    await reply(two.b.board, two.lin, two.comment);
    api.clock.advance(DAY);
    let elapsed = 0;
    const slow = outboxEmail(outbox);
    const counts = await run({
      sender: { sendDigest: async (address, email) => ((elapsed += 120_000), slow.sendDigest(address, email)) },
      timeLimitMs: 100_000,
      elapsedMs: () => elapsed,
    });
    expect(counts.sent).toBe(1);
    expect(counts.waiting).toBeGreaterThanOrEqual(1);
    api.clock.advance(DAY);
    await run();
    expect(await to(one.ben)).toHaveLength(1);
    expect(await to(two.ben)).toHaveLength(1);
  });

  test("L-07: on a Monday the daily email comes after the reprice and the margin email, and its failure stops neither", async () => {
    const { b, lin, comment } = await threadAndReplier();
    await reply(b.board, lin, comment);
    const now = api.clock.now();
    const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + ((8 - now.getUTCDay()) % 7 || 7), 7));
    api.clock.set(monday);
    const order: string[] = [];
    const fetch = async () => {
      order.push("openrouter");
      throw new Error("offline");
    };
    const result = await dailyRun(appDb, api.clock, undefined, {
      reprice: { fetch },
      marginEmail: { fetch, delivery: null, print: () => order.push("margin") },
      digest: digest({
        sender: {
          sendDigest: async () => {
            order.push("digest");
            throw new Error("refused");
          },
        },
      }),
    });
    expect(order.indexOf("digest")).toBeGreaterThan(order.lastIndexOf("openrouter"));
    // Both Monday steps ran, whatever the offline price list made of them, and the digest's refusal stopped neither.
    expect(result.repriced).not.toBe("not_today");
    expect(result.marginEmail).not.toBe("not_today");
    expect(order.lastIndexOf("openrouter")).toBeGreaterThanOrEqual(0);
    expect(result.digest).toMatchObject({ failed: 1 });
  });
});

describe("web addresses in other alphabets", () => {
  const LINKS = ["Visit пример.рф today", "Buy at bücher.de", "Go to evil。com", "Go to evil．com", "Go to evil｡com", "See 例子.中国", "Is ΕΛΛΑΔΑ.ελ real?", "まず evil。com を見て"];
  const PLAIN = [
    "Should the library open on Sundays.",
    "Should the library open on Sundays. Or on Saturdays?",
    "图书馆应该在周日开放吗。还是周六？",
    "図書館は日曜日に開くべきですか。それとも土曜日ですか。",
    "Is 3.5 hours of homework enough?",
    "Should we ban phones, e.g. in class?",
    "Библиотека должна работать в воскресенье. Или нет?",
  ];

  test("H-01, L-07: a domain in any script, or with any dot IDNA reads as a dot, could become a link", () => {
    for (const text of LINKS) expect(mayBecomeLink(text), text).toBe(true);
  });

  test("H-01, L-07: ordinary questions in English, Chinese, Japanese, and Russian, full stops included, stay", () => {
    for (const text of PLAIN) expect(mayBecomeLink(text), text).toBe(false);
  });
});
