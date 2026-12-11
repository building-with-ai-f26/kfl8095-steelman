import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { addAccount, addMember, seedBoard } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";
import { addSpace, addSpaceMember, spaceChanges } from "../support/space.ts";

// The three AI switches (K-04, M4b-1; plans/ai-buildout.md §4, "Data", and
// §5, "Turning it off"): a steelman's, a space's, and each person's own, kept
// as columns where the app keeps every other setting of that kind. A
// steelman's switch is a board setting, so it takes the rule book's
// `settings` action (the Owner's, and not once the board is closed). A
// space's takes `space_edit` (its Owner's and its Admins'). A person's own
// names no account, so it is always the asker's. The seven board personas
// and three space personas each try each route.
//
// A switch reaches an open browser on its next poll: the board's snapshot
// and its change poll work out `ai` afresh on each answer, as they do
// `closing`. It is left out while the steelman's own switch is what keeps AI
// off, which is every steelman's default, so an ordinary answer keeps its
// shape.

const db = useTestDatabase({ migrated: true });
const api = useApi(db, { seed: 2201 });
const ids = createSeededIds(2202);

const BOARD_PERSONAS = ["owner", "editor", "contributor", "voter", "viewer", "signed out", "non-member"] as const;
const SPACE_PERSONAS = ["space owner", "space admin", "space member"] as const;
const PERSONAS = [...BOARD_PERSONAS, ...SPACE_PERSONAS] as const;
type Persona = (typeof PERSONAS)[number];

interface Cast {
  board: string;
  space: string;
  person: Record<Persona, string | undefined>;
}

/**
 * An invited-only board in a space, Pod 6, with one of each board persona. Its Owner is also a Member of Pod 6. Pod 6's
 * Owner, an Admin, and a Member are none of them on the board.
 */
async function cast(): Promise<Cast> {
  const b = await seedBoard(db.client, ids);
  const person = { owner: b.ana, contributor: b.ben, "signed out": undefined } as Cast["person"];
  for (const [persona, name] of [["editor", "eve"], ["voter", "vic"], ["viewer", "val"]] as const) {
    person[persona] = await addAccount(db.client, ids, name, { confirmed: true });
    await addMember(db.client, b.board, person[persona]!, persona);
  }
  person["non-member"] = await addAccount(db.client, ids, "sam", { confirmed: true });
  person["space owner"] = await addAccount(db.client, ids, "olu", { confirmed: true });
  const space = await addSpace(db.client, ids, person["space owner"]);
  for (const [persona, role, name] of [["space admin", "admin", "ada"], ["space member", "member", "mel"]] as const) {
    person[persona] = await addAccount(db.client, ids, name, { confirmed: true });
    await addSpaceMember(db.client, space, person[persona]!, role);
  }
  await addSpaceMember(db.client, space, b.ana, "member");
  await db.client.query("update board set general_access = 'invited', space_id = $2 where id = $1", [b.board, space]);
  return { board: b.board, space, person };
}

const signed = (as: string | undefined) => (as === undefined ? {} : { as });

const boardState = async (board: string) => ({
  board: (await db.client.query("select ai_on, last_seq from board where id = $1", [board])).rows[0],
  changes: (await db.client.query("select count(*)::int as n from change where board_id = $1", [board])).rows[0].n,
});
const spaceState = async (space: string) => ({
  space: (await db.client.query("select ai_on, ai_checks, ai_drafts from space where id = $1", [space])).rows[0],
  changes: await spaceChanges(db.client, space),
});
const accountSwitches = async (c: Cast) =>
  Object.fromEntries(
    await Promise.all(
      PERSONAS.filter((persona) => persona !== "signed out").map(async (persona) => [
        persona,
        (await db.client.query("select ai_on from account where id = $1", [c.person[persona]])).rows[0].ai_on as boolean,
      ]),
    ),
  );

/** What each persona is answered when they turn a steelman's AI on. */
function boardVerdict(persona: Persona): { status: number; reason?: string } {
  if (persona === "signed out") return { status: 401, reason: "signed_out" };
  if (persona === "owner") return { status: 200 };
  // Someone not on the board, the space's Owner, Admin, and Member among them: a space role gives nothing over a board's settings.
  if (persona === "non-member" || persona.startsWith("space ")) return { status: 403, reason: "no_access" };
  return { status: 403, reason: "not_allowed" };
}

/** What each persona is answered when they turn a space's AI on. */
function spaceVerdict(persona: Persona): { status: number; reason?: string } {
  if (persona === "signed out") return { status: 401, reason: "signed_out" };
  if (persona === "space owner" || persona === "space admin") return { status: 200 };
  // The board's Owner is a Member of the space: they learn it exists, and may not change it.
  if (persona === "space member" || persona === "owner") return { status: 403, reason: "not_allowed" };
  // To anyone else, a private space isn't there.
  return { status: 404 };
}

describe("who may turn each AI switch", () => {
  test.each(PERSONAS.map((persona) => [persona, boardVerdict(persona)] as const))("M4b-1, K-04: %s asks to turn a steelman's AI on", async (persona, verdict) => {
    const c = await cast();
    const before = await boardState(c.board);
    expect(before.board.ai_on).toBe(false);

    const answer = await api.put(`/api/boards/${c.board}/ai`, { ...signed(c.person[persona]), body: { on: true } });

    expect(answer.status).toBe(verdict.status);
    if (verdict.status === 200) {
      const seq = Number(before.board.last_seq) + 1;
      expect(answer.body).toEqual({ status: "done", seq });
      expect(await boardState(c.board)).toEqual({ board: { ai_on: true, last_seq: String(seq) }, changes: before.changes + 1 });
    } else {
      expect(answer.body).toEqual({ status: "refused", reason: verdict.reason });
      expect(await boardState(c.board)).toEqual(before);
    }
  });

  test.each(PERSONAS.map((persona) => [persona, spaceVerdict(persona)] as const))("M4b-1, K-04: %s asks to turn a space's AI on", async (persona, verdict) => {
    const c = await cast();
    const before = await spaceState(c.space);
    expect(before.space).toEqual({ ai_on: false, ai_checks: true, ai_drafts: true });

    const answer = await api.put(`/api/spaces/${c.space}/ai`, { ...signed(c.person[persona]), body: { on: true } });

    expect(answer.status).toBe(verdict.status);
    if (verdict.status === 200) {
      expect(answer.body).toEqual({ status: "done" });
      expect(await spaceState(c.space)).toEqual({ space: { ai_on: true, ai_checks: true, ai_drafts: true }, changes: before.changes + 1 });
    } else {
      expect(answer.body).toEqual(verdict.status === 404 ? { reason: "not_found" } : { status: "refused", reason: verdict.reason });
      expect(await spaceState(c.space)).toEqual(before);
    }
  });

  test.each(PERSONAS.map((persona) => [persona] as const))("M4b-1, K-04: %s asks to turn their own AI off, and only their own switch changes", async (persona) => {
    const c = await cast();
    const before = await accountSwitches(c);
    expect(Object.values(before).every((on) => on)).toBe(true);

    const answer = await api.put("/api/account/ai", { ...signed(c.person[persona]), body: { on: false } });

    if (persona === "signed out") {
      expect(answer.status).toBe(401);
      expect(answer.body).toEqual({ status: "refused", reason: "signed_out" });
      expect(await accountSwitches(c)).toEqual(before);
    } else {
      expect(answer.status).toBe(200);
      expect(answer.body).toEqual({ status: "done" });
      expect(await accountSwitches(c)).toEqual({ ...before, [persona]: false });
    }
  });

  test("M4b-1, K-04: a closed steelman's switch follows the settings row, so even its Owner is refused and nothing changes", async () => {
    const c = await cast();
    await db.client.query("update board set closed_at = $2 where id = $1", [c.board, "2026-11-16T11:00:00Z"]);
    const before = await boardState(c.board);

    for (const persona of PERSONAS) {
      const answer = await api.put(`/api/boards/${c.board}/ai`, { ...signed(c.person[persona]), body: { on: true } });
      const verdict = persona === "owner" ? { status: 409, reason: "board_closed" } : boardVerdict(persona);
      expect(answer.status, persona).toBe(verdict.status);
      expect(answer.body, persona).toEqual({ status: "refused", reason: verdict.reason });
    }
    expect(await boardState(c.board)).toEqual(before);
  });

  test("M4b-1, K-04: signed out, each route answers 401 and changes nothing", async () => {
    const c = await cast();
    for (const url of [`/api/boards/${c.board}/ai`, `/api/spaces/${c.space}/ai`, "/api/account/ai"]) {
      const answer = await api.put(url, { body: { on: false } });
      expect(answer.status, url).toBe(401);
      expect(answer.body, url).toEqual({ status: "refused", reason: "signed_out" });
    }
  });

  test("M4b-1, K-04: the same switch sent twice is already done the second time, and writes nothing more", async () => {
    const c = await cast();
    expect((await api.put(`/api/boards/${c.board}/ai`, { as: c.person.owner, body: { on: true } })).status).toBe(200);
    const board = await boardState(c.board);
    expect((await api.put(`/api/boards/${c.board}/ai`, { as: c.person.owner, body: { on: true } })).body).toEqual({ status: "already_done" });
    expect(await boardState(c.board)).toEqual(board);

    expect((await api.put(`/api/spaces/${c.space}/ai`, { as: c.person["space admin"], body: { on: true } })).status).toBe(200);
    const space = await spaceState(c.space);
    expect((await api.put(`/api/spaces/${c.space}/ai`, { as: c.person["space owner"], body: { on: true } })).body).toEqual({ status: "already_done" });
    expect(await spaceState(c.space)).toEqual(space);

    expect((await api.put("/api/account/ai", { as: c.person.voter, body: { on: true } })).body).toEqual({ status: "already_done" });
  });

  test("M4b-1, K-04: a space's Admin turns each AI feature off and on by itself, and the change row holds no text", async () => {
    const c = await cast();
    expect((await api.put(`/api/spaces/${c.space}/ai`, { as: c.person["space admin"], body: { drafts: false } })).status).toBe(200);
    expect((await spaceState(c.space)).space).toEqual({ ai_on: false, ai_checks: true, ai_drafts: false });
    expect((await api.put(`/api/spaces/${c.space}/ai`, { as: c.person["space admin"], body: { on: true, checks: false, drafts: true } })).status).toBe(200);
    expect((await spaceState(c.space)).space).toEqual({ ai_on: true, ai_checks: false, ai_drafts: true });
    const log = await db.client.query("select kind, after from space_change where space_id = $1 and kind = 'ai_changed' order by id", [c.space]);
    expect(log.rows).toEqual([
      { kind: "ai_changed", after: { on: false, checks: true, drafts: false } },
      { kind: "ai_changed", after: { on: true, checks: false, drafts: true } },
    ]);
  });

  test("M4b-1, K-04: a body that names no switch, or anything that isn't one, is refused as invalid", async () => {
    const c = await cast();
    for (const [url, as, body] of [
      [`/api/boards/${c.board}/ai`, c.person.owner, {}],
      [`/api/boards/${c.board}/ai`, c.person.owner, { on: "yes" }],
      [`/api/boards/${c.board}/ai`, c.person.owner, { on: true, checks: true }],
      [`/api/spaces/${c.space}/ai`, c.person["space owner"], {}],
      [`/api/spaces/${c.space}/ai`, c.person["space owner"], { duplicates: true }],
      ["/api/account/ai", c.person.voter, {}],
      ["/api/account/ai", c.person.voter, { on: 1 }],
    ] as const) {
      expect((await api.put(url, { as, body })).status, `${url} ${JSON.stringify(body)}`).toBe(400);
    }
  });
});

describe("a switch reaches an open browser on its next poll", () => {
  test("M4b-1, K-04: a second reader's poll shows ai change after the Owner turns it on, after the space turns it off, and not at all for another person's own switch", async () => {
    const c = await cast();
    const reader = c.person.contributor!;
    // The reader is in the space, so the answer may name it (a reader who isn't is told the steelman: see below).
    await addSpaceMember(db.client, c.space, reader, "member");
    const poll = async () => (await api.get(`/api/boards/${c.board}/changes?after=0`, { as: reader })).body;
    const snapshot = async () => (await api.get(`/api/boards/${c.board}`, { as: reader })).body;
    // The space allows AI to begin with, so only the steelman's own switch keeps it off: the answers keep their shape.
    expect((await api.put(`/api/spaces/${c.space}/ai`, { as: c.person["space owner"], body: { on: true } })).status).toBe(200);
    expect(await poll()).not.toHaveProperty("ai");
    expect(await snapshot()).not.toHaveProperty("ai");

    expect((await api.put(`/api/boards/${c.board}/ai`, { as: c.person.owner, body: { on: true } })).status).toBe(200);
    const on = { steelman: true, on: true, checks: true, drafts: true };
    expect((await poll()).ai).toEqual(on);
    expect((await snapshot()).ai).toEqual(on);

    expect((await api.put(`/api/spaces/${c.space}/ai`, { as: c.person["space admin"], body: { on: false } })).status).toBe(200);
    const offBySpace = { steelman: true, on: false, offBy: "space", checks: false, drafts: false };
    expect((await poll()).ai).toEqual(offBySpace);
    expect((await snapshot()).ai).toEqual(offBySpace);

    // The board's Owner turns their own AI off: the second reader's answer doesn't change.
    expect((await api.put("/api/account/ai", { as: c.person.owner, body: { on: false } })).status).toBe(200);
    expect((await poll()).ai).toEqual(offBySpace);
    expect((await api.put(`/api/spaces/${c.space}/ai`, { as: c.person["space admin"], body: { on: true } })).status).toBe(200);
    expect((await poll()).ai).toEqual(on);
    expect((await api.get(`/api/boards/${c.board}/changes?after=0`, { as: c.person.owner })).body.ai).toEqual({ steelman: true, on: false, offBy: "reader", checks: false, drafts: false });

    // The reader's own switch is theirs alone to change, and their next answer says so.
    expect((await api.put("/api/account/ai", { as: reader, body: { on: false } })).status).toBe(200);
    expect((await poll()).ai).toEqual({ steelman: true, on: false, offBy: "reader", checks: false, drafts: false });
  });

  test("M4b-1, K-04: a space that allows only checks says so in the answer, and a steelman outside a space passes the space's switch", async () => {
    const c = await cast();
    await api.put(`/api/spaces/${c.space}/ai`, { as: c.person["space owner"], body: { on: true, drafts: false } });
    await api.put(`/api/boards/${c.board}/ai`, { as: c.person.owner, body: { on: true } });
    expect((await api.get(`/api/boards/${c.board}`, { as: c.person.voter })).body.ai).toEqual({ steelman: true, on: true, checks: true, drafts: false });

    await db.client.query("update board set space_id = null where id = $1", [c.board]);
    expect((await api.get(`/api/boards/${c.board}`, { as: c.person.voter })).body.ai).toEqual({ steelman: true, on: true, checks: true, drafts: true });
  });
});

describe("a space the reader can't see", () => {
  test("M4b-1, K-04: once a space with AI off is deleted, its steelman passes the space's switch, as a steelman outside a space does", async () => {
    const c = await cast();
    await api.put(`/api/boards/${c.board}/ai`, { as: c.person.owner, body: { on: true } });
    expect((await api.get(`/api/boards/${c.board}`, { as: c.person.owner })).body.ai).toMatchObject({ on: false, offBy: "space" });

    // Its Owner deleted their account with no heir: the space is soft-deleted, and its boards keep space_id.
    await db.client.query("update space set deleted_at = $2 where id = $1", [c.space, "2026-11-16T11:00:00Z"]);
    const on = { steelman: true, on: true, checks: true, drafts: true };
    expect((await api.get(`/api/boards/${c.board}`, { as: c.person.voter })).body.ai).toEqual(on);
    expect((await api.get(`/api/boards/${c.board}/changes?after=0`, { as: c.person.owner })).body.ai).toEqual(on);
  });

  test("M4b-1, K-04: a link reader who isn't in the space is told AI is off by the steelman, never by the space, and a member is told the space", async () => {
    const c = await cast();
    await api.put(`/api/boards/${c.board}/ai`, { as: c.person.owner, body: { on: true } });
    await db.client.query("update board set general_access = 'link', link_role = 'voter' where id = $1", [c.board]);
    const linkReader = await addAccount(db.client, ids, "lin", { confirmed: true });
    const answers = async (as: string) => [(await api.get(`/api/boards/${c.board}`, { as })).body, (await api.get(`/api/boards/${c.board}/changes?after=0`, { as })).body];

    for (const as of [linkReader, c.person.voter!]) {
      for (const body of await answers(as)) {
        expect(body).not.toHaveProperty("space");
        expect(body.ai).toEqual({ steelman: true, on: false, offBy: "steelman", checks: false, drafts: false });
      }
    }
    // The board's Owner is a Member of the space, so the space is named to them.
    for (const body of await answers(c.person.owner!)) {
      expect(body.space).toMatchObject({ id: c.space });
      expect(body.ai).toEqual({ steelman: true, on: false, offBy: "space", checks: false, drafts: false });
    }
  });
});

describe("the export", () => {
  test("M4b-1, K-04: the export holds the person's own switch", async () => {
    const c = await cast();
    const exported = async () => (await api.get("/api/account/data", { as: c.person.voter })).body;
    expect((await exported()).ai).toEqual({ on: true });
    await api.put("/api/account/ai", { as: c.person.voter, body: { on: false } });
    expect((await exported()).ai).toEqual({ on: false });
  });
});
