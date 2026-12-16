import { describe, expect, test } from "vitest";
import { INVITE_LASTS_DAYS } from "@steelman/shared";
import { createDatabase } from "../../src/db/database.ts";
import { dailyCleanUp, dailyRun } from "../../src/jobs/daily.ts";
import { useSignIn } from "../support/sign-in.ts";
import { useTestDatabase } from "../support/database.ts";

// An invitation is taken up when that address opens the board (M3e-2, H-01).
// A pending invitation becomes a member row, joined by invitation, when a
// signed-in person whose confirmed email is the invited address opens the
// board, with no token and no Accept step, as Google Docs, Notion, and Figma
// let the invited address in once it signs in. Reading the list alone takes
// up nothing, so the Owner learns which username an address has only when its
// holder opens the board. Taking one up never lowers a role and never touches
// the Owner's row. An invitation lasts 7 days; the daily run deletes older ones.

const db = useTestDatabase({ migrated: true });
const api = useSignIn(db, { google: true, seed: 3904 });

const DAY = 86_400_000;
const QUESTION = "Should the library open on Sundays?";

let n = 0;
/** Someone signed in by code with a username, and the account's ID. */
async function person(prefix = "p") {
  n++;
  const email = `${prefix}${n}@school.example.edu`;
  const cookie = await api.signedIn(email, `${prefix}_${n}`);
  const id = (await db.client.query("select id from account where email = $1", [email])).rows[0].id as string;
  return { email, cookie, id };
}

/** An Owner, signed in, with an invited-only board. */
async function ownerWithBoard() {
  const owner = await person("owner");
  const made = await api.request("POST", "/api/boards", { cookie: owner.cookie, body: { question: QUESTION, options: ["Yes", "No"], access: { general: "invited", linkRole: "contributor" } } });
  expect(made.status).toBe(200);
  return { ...owner, board: made.body.board as string };
}

const invite = (owner: { cookie: string; board: string }, email: string, role: string) => api.request("POST", `/api/boards/${owner.board}/invites`, { cookie: owner.cookie, body: { email, role } });
const open = (cookie: string, board: string) => api.request("GET", `/api/boards/${board}`, { cookie });
const listed = async (cookie: string, board: string) => ((await api.request("GET", "/api/boards", { cookie })).body.boards as { id: string }[]).some((each) => each.id === board);
const membership = async (board: string, account: string) =>
  (await db.client.query("select role, joined_via from board_member where board_id = $1 and account_id = $2", [board, account])).rows;
const pendingFor = async (board: string) => (await db.client.query("select email from invite where board_id = $1 order by email", [board])).rows.map((row) => row.email as string);

describe("taking up an invitation", () => {
  test("H-01: someone new who signs in by code, then opens the board, gets the invited role and finds it in their list", async () => {
    const owner = await ownerWithBoard();
    const email = `new${++n}@school.example.edu`;
    await invite(owner, email, "voter");

    const cookie = await api.signedIn(email, `new_${n}`);
    const read = await open(cookie, owner.board);

    expect(read.status).toBe(200);
    expect(read.body.role).toBe("voter");
    expect(await listed(cookie, owner.board)).toBe(true);
    expect(await pendingFor(owner.board)).toEqual([]);
  });

  test("H-01: someone new who signs in with Google, then opens the board, gets the invited role", async () => {
    const owner = await ownerWithBoard();
    const email = `googler${++n}@school.example.edu`;
    await invite(owner, email, "contributor");

    const signedIn = await api.signInWithGoogle({ sub: `google-${n}`, email, emailVerified: true });
    expect(signedIn.cookie).toBeDefined();
    const read = await api.request("GET", `/api/boards/${owner.board}`, { cookie: signedIn.cookies });

    expect(read.status).toBe(200);
    expect(read.body.role).toBe("contributor");
  });

  test("H-01: reading the list alone takes up nothing, and the Owner sees no username for the address until it opens the board", async () => {
    const owner = await ownerWithBoard();
    const lin = await person("lin");
    await invite(owner, lin.email, "voter");

    expect(await listed(lin.cookie, owner.board)).toBe(false);
    expect(await membership(owner.board, lin.id)).toEqual([]);
    const before = await api.request("GET", `/api/boards/${owner.board}/people`, { cookie: owner.cookie });
    expect((before.body.people as { id: string }[]).map((each) => each.id)).toEqual([owner.id]);

    expect((await open(lin.cookie, owner.board)).body.role).toBe("voter");
    const after = await api.request("GET", `/api/boards/${owner.board}/people`, { cookie: owner.cookie });
    expect((after.body.people as { id: string }[]).map((each) => each.id)).toContain(lin.id);
    expect(after.body.invites).toEqual([]);
  });

  test("H-01: another address gets nothing, and an unconfirmed email takes up nothing", async () => {
    const owner = await ownerWithBoard();
    const lin = await person("lin");
    const sam = await person("sam");
    await invite(owner, lin.email, "voter");

    expect((await open(sam.cookie, owner.board)).status).toBe(403);
    await db.client.query("update account set email_verified = false where id = $1", [lin.id]);
    expect((await open(lin.cookie, owner.board)).status).toBe(403);
    expect(await pendingFor(owner.board)).toEqual([lin.email]);
  });

  test("H-01: an existing account gets in when it next opens the board, and so does one that changes its email to an invited address", async () => {
    const owner = await ownerWithBoard();
    const lin = await person("lin");
    await invite(owner, lin.email.toUpperCase(), "editor");
    expect((await open(lin.cookie, owner.board)).body.role).toBe("editor");

    const kai = await person("kai");
    const next = `kai.new${n}@school.example.edu`;
    await invite(owner, next, "viewer");
    expect((await open(kai.cookie, owner.board)).status).toBe(403);
    expect((await api.request("POST", "/api/auth/email-otp/request-email-change", { cookie: kai.cookie, body: { newEmail: next } })).status).toBe(200);
    expect((await api.request("POST", "/api/auth/email-otp/change-email", { cookie: kai.cookie, body: { newEmail: next, otp: api.codeFor(next) } })).status).toBe(200);

    expect((await open(kai.cookie, owner.board)).body.role).toBe("viewer");
  });
});

describe("taking one up never lowers a role", () => {
  test("H-01: a link member invited at a lower role keeps theirs, and keeps it when the link is turned off", async () => {
    const owner = await ownerWithBoard();
    await api.request("PUT", `/api/boards/${owner.board}/access`, { cookie: owner.cookie, body: { general: "link", linkRole: "contributor" } });
    const lin = await person("lin");
    expect((await open(lin.cookie, owner.board)).body.role).toBe("contributor");
    await invite(owner, lin.email, "viewer");

    expect((await open(lin.cookie, owner.board)).body.role).toBe("contributor");
    await api.request("PUT", `/api/boards/${owner.board}/access`, { cookie: owner.cookie, body: { general: "invited", linkRole: "contributor" } });

    expect((await open(lin.cookie, owner.board)).body.role).toBe("contributor");
    expect(await membership(owner.board, lin.id)).toEqual([{ role: "contributor", joined_via: "invite" }]);
  });

  test("H-01: a link member invited at a higher role takes it, and keeps it when the link is turned off", async () => {
    const owner = await ownerWithBoard();
    await api.request("PUT", `/api/boards/${owner.board}/access`, { cookie: owner.cookie, body: { general: "link", linkRole: "viewer" } });
    const lin = await person("lin");
    expect((await open(lin.cookie, owner.board)).body.role).toBe("viewer");
    await invite(owner, lin.email, "editor");

    expect((await open(lin.cookie, owner.board)).body.role).toBe("editor");
    await api.request("PUT", `/api/boards/${owner.board}/access`, { cookie: owner.cookie, body: { general: "invited", linkRole: "viewer" } });
    expect((await open(lin.cookie, owner.board)).body.role).toBe("editor");
  });

  test("H-01: a named member at a higher role, and the Owner's own address, keep the role they had", async () => {
    const owner = await ownerWithBoard();
    const lin = await person("lin");
    const name = (await db.client.query("select username from account where id = $1", [lin.id])).rows[0].username;
    await api.request("POST", `/api/boards/${owner.board}/invites`, { cookie: owner.cookie, body: { username: name, role: "editor" } });
    await invite(owner, lin.email, "voter");
    await invite(owner, owner.email, "viewer");

    expect((await open(lin.cookie, owner.board)).body.role).toBe("editor");
    expect((await open(owner.cookie, owner.board)).body.role).toBe("owner");
    expect(await membership(owner.board, owner.id)).toEqual([{ role: "owner", joined_via: "invite" }]);
    expect(await pendingFor(owner.board)).toEqual([]);
  });

  test("H-01: two requests at once make one member row", async () => {
    const owner = await ownerWithBoard();
    const lin = await person("lin");
    await invite(owner, lin.email, "voter");

    const answers = await Promise.all([open(lin.cookie, owner.board), open(lin.cookie, owner.board), api.request("GET", `/api/boards/${owner.board}/people`, { cookie: lin.cookie })]);

    for (const answer of answers) expect(answer.status).toBe(200);
    expect(await membership(owner.board, lin.id)).toEqual([{ role: "voter", joined_via: "invite" }]);
  });
});

describe("an invitation lasts 7 days", () => {
  test("H-01, M-07: one past 7 days isn't taken up, and the daily run deletes it while dailyCleanUp's own answer stays as it was", async () => {
    const owner = await ownerWithBoard();
    const lin = await person("lin");
    const kai = await person("kai");
    await invite(owner, lin.email, "voter");
    api.clock.advance(INVITE_LASTS_DAYS * DAY - 60_000);
    await invite(owner, kai.email, "voter");
    api.clock.advance(2 * 60_000);

    expect((await open(lin.cookie, owner.board)).status).toBe(403);
    const database = createDatabase(db.url);
    try {
      const cleaned = await dailyCleanUp(database, api.clock);
      expect(Object.keys(cleaned).sort()).toEqual(["codes", "sentEmails", "sessions", "usernames"]);
      expect(await pendingFor(owner.board)).toEqual([lin.email, kai.email].sort());

      const run = await dailyRun(database, api.clock);
      expect(run.invitesExpired).toBeGreaterThanOrEqual(1);
      expect(await pendingFor(owner.board)).toEqual([kai.email]);
    } finally {
      await database.destroy();
    }
    expect((await open(kai.cookie, owner.board)).body.role).toBe("voter");
  });
});
