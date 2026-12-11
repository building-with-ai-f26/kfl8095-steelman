import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { addAccount, seedBoard } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";
import { addSpace, addSpaceMember } from "../support/space.ts";

// Reading the AI switches for the screens (K-04, M4b-2; plans/ai-buildout.md
// §5). A space's three switches are read by the people who may change them,
// its Owner and its Admins, as Make public's counts are: a Member is told
// they may not, and anyone else isn't told the space is there. A person
// reads only their own switch, since the request names no account. A
// board's switch needs no new read: its snapshot and poll carry it (M4b-1).
// History says a switch in a sentence, with the board's other settings.

const db = useTestDatabase({ migrated: true });
const api = useApi(db, { seed: 2301 });
const ids = createSeededIds(2302);

const PERSONAS = ["space owner", "space admin", "space member", "outsider", "signed out"] as const;
type Persona = (typeof PERSONAS)[number];

async function cast(): Promise<{ space: string; person: Record<Persona, string | undefined> }> {
  const person = { "signed out": undefined } as Record<Persona, string | undefined>;
  person["space owner"] = await addAccount(db.client, ids, "olu", { confirmed: true });
  const space = await addSpace(db.client, ids, person["space owner"]);
  for (const [persona, role, name] of [["space admin", "admin", "ada"], ["space member", "member", "mel"]] as const) {
    person[persona] = await addAccount(db.client, ids, name, { confirmed: true });
    await addSpaceMember(db.client, space, person[persona]!, role);
  }
  person.outsider = await addAccount(db.client, ids, "sam", { confirmed: true });
  return { space, person };
}

const signed = (as: string | undefined) => (as === undefined ? {} : { as });

describe("a space's AI switches", () => {
  test.each(PERSONAS.map((persona) => [persona] as const))("M4b-2, K-04: %s reads a space's AI switches", async (persona) => {
    const c = await cast();
    const answer = await api.get(`/api/spaces/${c.space}/ai`, signed(c.person[persona]));
    if (persona === "space owner" || persona === "space admin") {
      expect(answer.status).toBe(200);
      expect(answer.body).toEqual({ on: false, checks: true, drafts: true });
    } else if (persona === "space member") {
      expect(answer.status).toBe(403);
      expect(answer.body).toEqual({ status: "refused", reason: "not_allowed" });
    } else if (persona === "outsider") {
      expect(answer.status).toBe(404);
      expect(answer.body).toEqual({ reason: "not_found" });
    } else {
      expect(answer.status).toBe(401);
      expect(answer.body).toEqual({ status: "refused", reason: "signed_out" });
    }
  });

  test("M4b-2, K-04: the read follows a change, and a public space's switches are still only its Owner's and Admins' to read", async () => {
    const c = await cast();
    expect((await api.put(`/api/spaces/${c.space}/ai`, { as: c.person["space admin"], body: { on: true, drafts: false } })).status).toBe(200);
    expect((await api.get(`/api/spaces/${c.space}/ai`, { as: c.person["space owner"] })).body).toEqual({ on: true, checks: true, drafts: false });

    await db.client.query("update space set visibility = 'public' where id = $1", [c.space]);
    expect((await api.get(`/api/spaces/${c.space}/ai`, { as: c.person.outsider })).status).toBe(404);
    expect((await api.get(`/api/spaces/${c.space}/ai`, { as: c.person["space member"] })).status).toBe(403);
  });

  test("M4b-2, K-04: a malformed or unknown space is not found", async () => {
    const c = await cast();
    expect((await api.get("/api/spaces/not-an-id/ai", { as: c.person["space owner"] })).status).toBe(404);
    expect((await api.get(`/api/spaces/${ids.itemId()}/ai`, { as: c.person["space owner"] })).status).toBe(404);
  });
});

describe("a person's own AI switch", () => {
  test("M4b-2, K-04: a person reads their own switch, which follows their change and no one else's", async () => {
    const c = await cast();
    const read = async (as: string) => api.get("/api/account/ai", { as });
    expect(await read(c.person.outsider!)).toEqual({ status: 200, body: { on: true } });

    expect((await api.put("/api/account/ai", { as: c.person.outsider, body: { on: false } })).status).toBe(200);
    expect(await read(c.person.outsider!)).toEqual({ status: 200, body: { on: false } });
    expect(await read(c.person["space owner"]!)).toEqual({ status: 200, body: { on: true } });
  });

  test("M4b-2, K-04: signed out, the read answers 401, and a query naming someone else changes nothing", async () => {
    const c = await cast();
    expect(await api.get("/api/account/ai")).toEqual({ status: 401, body: { status: "refused", reason: "signed_out" } });
    await api.put("/api/account/ai", { as: c.person.outsider, body: { on: false } });
    expect((await api.get(`/api/account/ai?account=${c.person.outsider}`, { as: c.person["space owner"] })).body).toEqual({ on: true });
  });
});

describe("History", () => {
  test("M4b-2, K-04: a board's History says whether the Owner turned AI on or off", async () => {
    const b = await seedBoard(db.client, ids);
    expect((await api.put(`/api/boards/${b.board}/ai`, { as: b.ana, body: { on: true } })).status).toBe(200);
    expect((await api.put(`/api/boards/${b.board}/ai`, { as: b.ana, body: { on: false } })).status).toBe(200);
    const history = (await api.get(`/api/boards/${b.board}/history`, { as: b.ana })).body;
    const entries = (history.entries as { kind: string; detail: unknown }[]).filter((entry) => entry.kind === "ai_changed");
    expect(entries.map((entry) => entry.detail)).toEqual([{ on: false }, { on: true }]);
  });
});
