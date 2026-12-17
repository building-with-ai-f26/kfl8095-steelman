import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { isAllowedUsername, isExamplePerson } from "@steelman/shared";
import { createSeededIds } from "@steelman/shared/testing";
import { releaseHeldUsernames } from "../../src/account.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { sendDigests } from "../../src/jobs/digest.ts";
import { STARTER, STARTER_PEOPLE } from "../../src/starter-content.ts";
import { addAccount } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { useSignIn } from "../support/sign-in.ts";

// The starter steelman (M-09; the builder's decision of December 17: "I also
// think everyone should start with a pre-loaded demo board so they don't just
// have an empty page when they sign in."). A new account owns a copy of "Does
// a hot dog count as a sandwich?" before it first sees Home. These tests sign
// up for real, by an emailed code and through the stand-in for Google.

const db = useTestDatabase({ migrated: true });
const api = useSignIn(db, { google: true, seed: 3721 });
const ids = createSeededIds(3722);
const DAY = 24 * 60 * 60_000;

let kysely: Db;
beforeAll(() => {
  kysely = createDatabase(db.url);
});
afterAll(async () => {
  await kysely.destroy();
});

const rows = async (text: string, values: unknown[] = []) => (await db.client.query(text, values)).rows;
const accountOf = async (email: string): Promise<string> => (await rows("select id from account where email = $1", [email]))[0].id;
const home = async (cookie: string) => (await api.request("GET", "/api/boards", { cookie })).body.boards;
/** Leaves an account as one the version before this one made: never given the starter steelman, and on no steelman. */
const asTheOldVersionLeftIt = async (account: string) => {
  await db.client.query("delete from board_member where account_id = $1", [account]);
  await db.client.query("update account set starter_given = false where id = $1", [account]);
};

describe("a new account's starter steelman", () => {
  test("M-09, E-03: signing up with an emailed code puts it on Home, owned by the person, in no space, and marked as an example", async () => {
    const cookie = await api.signedIn("ada@x.edu", "sb_ada");
    const now = api.clock.now().toISOString();
    expect(await home(cookie)).toEqual([
      {
        id: expect.stringMatching(/^[A-Za-z0-9_-]{12}$/),
        question: "Does a hot dog count as a sandwich?",
        options: [
          { name: "Yes", arguments: 4 },
          { name: "No", arguments: 4 },
        ],
        role: "owner",
        owner: "sb_ada",
        changedAt: now,
        createdAt: now,
        comments: 2,
        example: true,
      },
    ]);
  });

  test("M-09, L-01: signing up with Google gives it too, and signing in again either way gives no second one", async () => {
    const google = { sub: "google-ben", email: "ben@x.edu", emailVerified: true };
    const first = await api.signInWithGoogle(google);
    expect(await home(first.cookie!)).toHaveLength(1);
    const again = await api.signInWithGoogle(google);
    expect(await home(again.cookie!)).toHaveLength(1);
    expect(await home(await api.signedIn("ben@x.edu"))).toHaveLength(1);
  });

  test("M-09: each person's copy is their own, private, and nobody else can open it", async () => {
    const cal = await api.signedIn("cal@x.edu", "sb_cal");
    const dee = await api.signedIn("dee@x.edu", "sb_dee");
    const [board] = await home(cal);
    expect((await home(dee))[0].id).not.toBe(board.id);
    const read = await api.request("GET", `/api/boards/${board.id}`, { cookie: cal });
    expect(read.body).toMatchObject({ role: "owner", access: { general: "invited" }, board: { closed: false } });
    expect((await api.request("GET", `/api/boards/${board.id}`, { cookie: dee })).status).toBe(403);
    // The owner alone is on it: the example people are not members, so no list of people and no heir is one of them.
    expect((await api.request("GET", `/api/boards/${board.id}/people`, { cookie: cal })).body.people).toEqual([{ id: await accountOf("cal@x.edu"), name: "sb_cal", role: "owner" }]);
  });

  test("M-09, B-05: it opens with the best wording first, an order the votes made, and credibility that differs", async () => {
    const cookie = await api.signedIn("eli@x.edu", "sb_eli");
    const [{ id }] = await home(cookie);
    const { body } = await api.request("GET", `/api/boards/${id}`, { cookie });
    const version = (v: string) => body.versions.find((row: { id: string }) => row.id === v);
    const columns = body.options.map((option: { id: string }) =>
      body.order.arguments[option.id].map((a: string) => {
        const argument = body.arguments.find((row: { id: string }) => row.id === a);
        const best = version(body.order.versions[a][0]);
        return [best.wording, argument.importance, best.yes, best.no, body.order.versions[a].length];
      }),
    );
    expect(columns).toEqual([
      [
        ["A sandwich is a filling between slices of bread or inside a split roll. A hot dog is a sausage inside a split roll.", 5, 5, 1, 3],
        ["A meatball sub is a sandwich. A hot dog is the same thing with one long meatball.", 3, 0, 0, 1],
        ["New York State lists hot dogs on buns as sandwiches for sales tax, and the tax office isn’t known for its jokes.", 1, 6, 0, 1],
        ["You hold it in one hand, the filling falls out of the other end, and you need a napkin. It’s a sandwich.", -1, 0, 0, 1],
      ],
      [
        ["If you asked for a sandwich and someone handed you a hot dog, you’d think they misheard you.", 6, 0, 0, 2],
        ["If a hot dog counts, so does a taco, and soon the word “sandwich” just means “lunch.”", 4, 0, 0, 1],
        ["A sandwich has a top and a bottom. A hot dog only has a left and a right.", 2, 0, 0, 1],
        ["The National Hot Dog and Sausage Council says that a hot dog isn’t a sandwich, and nobody has thought about it more.", 1, 2, 3, 1],
      ],
    ]);
    expect(body.sources.map((source: { link: string }) => source.link)).toEqual(expect.arrayContaining([expect.stringMatching(/^https:\/\//)]));
    expect(body.sources).toHaveLength(3);
    expect(body.comments).toHaveLength(2);
    // Nobody ran AI on it, so it shows no AI result, mark, or switch that is on.
    expect(body.versions.some((row: object) => "check" in row || "ai" in row)).toBe(false);
    expect(body.ai?.on ?? false).toBe(false);
  });

  test("M-09, B-10: six example people agree with Yes and five with No, they differ on whether the strongest arguments are there, and the owner's own votes are empty", async () => {
    const cookie = await api.signedIn("eve@x.edu", "sb_eve");
    const [{ id }] = await home(cookie);
    const votes = async () => (await api.request("GET", `/api/boards/${id}`, { cookie })).body.options.map((option: { caseVotes: object }) => option.caseVotes);
    expect(await votes()).toEqual([
      { agree: 6, yes: 5, no: 1, myAgree: false, myStrongest: null },
      { agree: 5, yes: 3, no: 2, myAgree: false, myStrongest: null },
    ]);
    // The owner agrees too, as on any steelman, and only their own side's count moves.
    const [yes] = (await api.request("GET", `/api/boards/${id}`, { cookie })).body.options;
    expect((await api.request("PUT", `/api/boards/${id}/options/${yes.id}/agreement`, { cookie, body: { agree: true } })).body.status).toBe("done");
    expect(await votes()).toMatchObject([{ agree: 7, myAgree: true }, { agree: 5, myAgree: false }]);
  });

  test("M-09: its owner can vote, assess, comment, add, invite, and rename, as on any steelman they made", async () => {
    const cookie = await api.signedIn("fay@x.edu", "sb_fay");
    await api.signedIn("fin@x.edu", "sb_fin");
    const [{ id }] = await home(cookie);
    const { body } = await api.request("GET", `/api/boards/${id}`, { cookie });
    const [argument] = body.arguments;
    const cited = body.versions.find((row: { sourceIds: string[] }) => row.sourceIds.length > 0);
    const write = async (method: "PUT" | "POST", path: string, sent: unknown) => (await api.request(method, `/api/boards/${id}${path}`, { cookie, body: sent })).body.status;
    expect(await write("PUT", `/arguments/${argument.id}/importance`, { value: 1 })).toBe("done");
    expect(await write("PUT", `/versions/${cited.id}/articulation`, { value: 1 })).toBe("done");
    expect(await write("PUT", `/versions/${cited.id}/assessment`, { rev: cited.rev, supported: true })).toBe("done");
    expect(await write("POST", "/arguments", { id: ids.itemId(), optionId: body.options[0].id, versionId: ids.itemId(), wording: "A hot dog is lunch.", context: "" })).toBe("done");
    expect(await write("POST", "/comments", { id: ids.itemId(), versionId: cited.id, body: "I agree." })).toBe("done");
    expect(await write("PUT", "/question", { question: "Is a taco a sandwich?" })).toBe("done");
    expect(await write("POST", "/invites", { username: "sb_fin", role: "contributor" })).toBe("done");
    const after = (await api.request("GET", `/api/boards/${id}`, { cookie })).body;
    expect(after.arguments.find((row: { id: string }) => row.id === argument.id).importance).toBe(argument.importance + 1);
    expect((await api.request("GET", `/api/boards/${id}/history`, { cookie })).status).toBe(200);
  });
});

describe("who gets it, and how often", () => {
  test("M-09: an account that stopped before its first session gets it at its next sign-in", async () => {
    const gus = ids.itemId();
    await db.client.query("insert into account (id, email, email_verified, created_at) values ($1, 'gus@x.edu', true, $2)", [gus, api.clock.now()]);
    expect(await home(await api.signedIn("gus@x.edu"))).toHaveLength(1);
  });

  test("M-09: an account that was here before and is on no steelman gets it within a day of use, without signing in again, and once", async () => {
    const cookie = await api.signedIn("hal@x.edu", "sb_hal");
    await asTheOldVersionLeftIt(await accountOf("hal@x.edu"));
    expect(await home(cookie)).toEqual([]);

    api.clock.advance(DAY + 60_000);
    expect(await home(cookie)).toHaveLength(1);
    api.clock.advance(DAY + 60_000);
    expect(await home(cookie)).toHaveLength(1);
  });

  test("M-09: an account that was here before and has joined a steelman doesn't get it", async () => {
    const maker = await api.signedIn("ivy@x.edu", "sb_ivy");
    const made = (await api.request("POST", "/api/boards", { cookie: maker, body: { question: "Should we meet on Fridays?", options: ["Yes", "No"] } })).body.board;
    const cookie = await api.signedIn("jan@x.edu", "sb_jan");
    await asTheOldVersionLeftIt(await accountOf("jan@x.edu"));
    await api.request("GET", `/api/boards/${made}`, { cookie });
    expect((await home(await api.signedIn("jan@x.edu"))).map((board: { id: string }) => board.id)).toEqual([made]);
  });

  test("M-09: once it is gone, it never comes back", async () => {
    const cookie = await api.signedIn("kit@x.edu", "sb_kit");
    const kit = await accountOf("kit@x.edu");
    // No screen deletes a steelman yet, so this leaves what deleting one leaves: the row marked deleted, and no members.
    const [{ id }] = await home(cookie);
    await db.client.query("update board set question = '', deleted_at = $2 where id = $1", [id, api.clock.now()]);
    await db.client.query("delete from board_member where board_id = $1", [id]);
    expect(await home(await api.signedIn("kit@x.edu"))).toEqual([]);
    api.clock.advance(DAY + 60_000);
    expect(await home(await api.signedIn("kit@x.edu"))).toEqual([]);
    expect(await rows("select id from board where created_by = $1", [kit])).toHaveLength(1);
  });

  test("M-09, L-01: signing in works when it can't be made, says so in the log without naming anyone, and the next sign-in gives it", async () => {
    const said: string[] = [];
    const error = console.error;
    console.error = (line: unknown) => void said.push(String(line));
    await db.client.query("alter table published_order add constraint broken check (board_id = '') not valid");
    try {
      expect(await home(await api.signedIn("lou@x.edu", "sb_lou"))).toEqual([]);
    } finally {
      console.error = error;
      await db.client.query("alter table published_order drop constraint broken");
    }
    expect(said).toEqual(["sign-in error: the starter steelman wasn't given, and the next sign-in tries again"]);
    // Nothing half made is left behind.
    expect(await rows("select id from board where created_by = $1", [await accountOf("lou@x.edu")])).toEqual([]);
    expect(await home(await api.signedIn("lou@x.edu"))).toHaveLength(1);
  });

  test("M-09, L-01: the log line says which failure it was by the error's code, on the same line, and names no one", async () => {
    const said: string[] = [];
    const error = console.error;
    console.error = (...parts: unknown[]) => void said.push(parts.map(String).join(" "));
    await db.client.query("alter table published_order add constraint broken check (board_id = '') not valid");
    try {
      await api.signedIn("noor@x.edu", "sb_noor");
    } finally {
      console.error = error;
      await db.client.query("alter table published_order drop constraint broken");
    }
    // 23514 is Postgres's check_violation, as the broken rule above makes it.
    expect(said).toEqual(["sign-in error: the starter steelman wasn't given, and the next sign-in tries again (23514)"]);
    expect(said.join(" ")).not.toContain(await accountOf("noor@x.edu"));
  });

  test("M-09, J-06: a suspended account gets none", async () => {
    await api.signedIn("may@x.edu", "sb_may");
    const may = await accountOf("may@x.edu");
    await asTheOldVersionLeftIt(may);
    await db.client.query("update account set suspended_at = $2 where id = $1", [may, api.clock.now()]);
    await api.requestCode("may@x.edu");
    expect((await api.signIn("may@x.edu")).status).toBe(403);
    expect(await rows("select board_id from board_member where account_id = $1", [may])).toEqual([]);
  });
});

describe("the example people", () => {
  test("M-09: there are eleven of them in all, whoever signs up, and no person can sign in as one or pick such a name", async () => {
    await api.signedIn("ned@x.edu", "sb_ned");
    const people = await rows("select id, username, email, email_verified, deleted_at is not null as closed from account where id like 'example.%' order by id");
    expect(people).toEqual(STARTER_PEOPLE.map((id) => ({ id, username: id, email: null, email_verified: false, closed: true })));
    for (const name of STARTER_PEOPLE) {
      expect(isExamplePerson(name)).toBe(true);
      expect(isAllowedUsername(name)).toBe(false);
    }
    const cookie = await api.signedIn("ola@x.edu");
    expect((await api.request("POST", "/api/auth/update-user", { cookie, body: { username: "example.mustard" } })).status).toBe(400);
  });

  test("M-09, H-01, G-04, L-03: nobody finds, invites, or adds one, and none has a profile", async () => {
    const cookie = await api.signedIn("pam@x.edu", "sb_pam");
    const [{ id }] = await home(cookie);
    expect((await api.request("POST", `/api/boards/${id}/invites`, { cookie, body: { username: "example.mustard", role: "viewer" } })).status).not.toBe(200);
    const space = ids.itemId();
    expect((await api.request("POST", "/api/spaces", { cookie, body: { id: space, name: "Pod 6" } })).status).toBe(200);
    expect((await api.request("POST", `/api/spaces/${space}/invites`, { cookie, body: { username: "example.mustard", role: "member" } })).status).not.toBe(200);
    expect((await api.request("GET", "/api/people/example.mustard", { cookie })).status).toBe(404);
    expect((await api.request("GET", "/api/test-users")).body.users.filter((user: { username: string | null }) => user.username?.startsWith("example."))).toEqual([]);
  });

  test("M-09, M-07: their names stay when the names of accounts deleted 30 days ago are released", async () => {
    await api.signedIn("quy@x.edu", "sb_quy");
    await releaseHeldUsernames(kysely, { now: () => new Date(api.clock.now().getTime() + 60 * DAY) });
    expect(await rows("select username from account where id like 'example.%' order by id")).toEqual(STARTER_PEOPLE.map((username) => ({ username })));
  });
});

describe("what it leaves alone", () => {
  test("M-09, L-09, L-03: the owner's statistics and profile count nothing they didn't write", async () => {
    const cookie = await api.signedIn("ray@x.edu", "sb_ray");
    expect((await api.request("GET", "/api/account/statistics", { cookie })).body).toEqual({ arguments: 0, argumentsInTopThree: 0, wordings: 0, wordingsLeading: 0, sources: 0, comments: 0, boards: 0 });
    expect((await api.request("GET", "/api/people/sb_ray", { cookie })).body).toMatchObject({ arguments: [], wordings: [], sources: [] });
  });

  test("M-09, M-12: it doesn't count against how many steelmen a person may make in an hour", async () => {
    const cookie = await api.signedIn("sam@x.edu", "sb_sam");
    const make = () => api.request("POST", "/api/boards", { cookie, body: { question: "Is this one more?", options: ["Yes", "No"] } });
    for (let made = 0; made < 20; made++) expect((await make()).status).toBe(200);
    expect((await make()).status).toBe(429);
  });

  test("M-09, L-07: the daily email says nothing about it", async () => {
    await api.signedIn("tia@x.edu", "sb_tia");
    const sent: string[] = [];
    await sendDigests({ db: kysely, clock: { now: () => new Date(api.clock.now().getTime() + 60_000) } }, { sender: { sendDigest: async (to: string) => void sent.push(to) }, origin: "https://steelman.test", secret: "test-only" });
    expect(sent).toEqual([]);
  });

  test("M-09, M-07: Download your data lists it as a steelman the person owns, with nothing in it as theirs", async () => {
    const cookie = await api.signedIn("uma@x.edu", "sb_uma");
    const data = (await api.request("GET", "/api/account/data", { cookie })).body;
    expect(data.boards).toEqual([expect.objectContaining({ role: "owner", asked: { question: STARTER.question, options: ["Yes", "No"] }, wrote: [], sources: [] })]);
    expect(data.votes).toEqual({ importance: [], articulation: [], setAsideByCombine: [], evidence: [], case: [] });
    expect(data.comments).toEqual([]);
    expect(JSON.stringify(data)).not.toContain("example.");
  });

  test("M-09, M-07: deleting the account deletes its copy, with its text and its votes, and no one else's", async () => {
    const other = await api.signedIn("val@x.edu", "sb_val");
    const cookie = await api.signedIn("wes@x.edu", "sb_wes");
    const [{ id }] = await home(cookie);
    expect((await api.request("POST", "/api/account/delete", { cookie, body: { username: "sb_wes" } })).status).toBe(200);
    expect(await rows("select question, deleted_at is not null as gone from board where id = $1", [id])).toEqual([{ question: "", gone: true }]);
    for (const table of ["importance_vote", "articulation_vote", "assessment", "case_vote", "board_member"]) expect(await rows(`select 1 from ${table} where board_id = $1`, [id]), table).toEqual([]);
    expect(await rows("select 1 from version_revision where board_id = $1 and wording is not null", [id])).toEqual([]);
    expect(await rows("select 1 from comment where board_id = $1 and body is not null", [id])).toEqual([]);
    expect(await home(other)).toHaveLength(1);
  });

  test("M-09, M-07: a copy shared with a contributor passes to them when its owner's account is deleted, never to an example person", async () => {
    const cookie = await api.signedIn("xan@x.edu", "sb_xan");
    const heir = await api.signedIn("yui@x.edu", "sb_yui");
    const [{ id }] = await home(cookie);
    expect((await api.request("POST", `/api/boards/${id}/invites`, { cookie, body: { username: "sb_yui", role: "contributor" } })).status).toBe(200);
    expect((await api.request("POST", "/api/account/delete", { cookie, body: { username: "sb_xan" } })).status).toBe(200);
    expect((await home(heir)).find((board: { id: string }) => board.id === id)).toMatchObject({ role: "owner", example: true });
  });

  test("M-09: an account added straight to the database gets nothing until it signs in, and a steelman a person makes isn't marked as an example", async () => {
    const zed = await addAccount(db.client, ids, "sb_zed", { confirmed: true });
    expect(await rows("select board_id from board_member where account_id = $1", [zed])).toEqual([]);
    const cookie = await api.signedIn("abe@x.edu", "sb_abe");
    const made = (await api.request("POST", "/api/boards", { cookie, body: { question: "Is it an example?", options: ["Yes", "No"] } })).body.board;
    expect((await home(cookie)).find((board: { id: string }) => board.id === made)).not.toHaveProperty("example");
  });
});

test("M-09, M-08: the privacy page says that Steelman keeps whether an account was given the example steelman", async () => {
  expect(await readFile(new URL("../../../web/src/Privacy.tsx", import.meta.url), "utf8")).toContain("We keep whether you were given the example steelman, so that you get it only once.");
});
