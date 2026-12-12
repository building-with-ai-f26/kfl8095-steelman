import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { addAccount, addMember, seedBoard } from "../support/board.ts";
import { useDraftApi } from "../support/draft-start.ts";
import { useTestDatabase } from "../support/database.ts";

// Who may ask AI for a draft (K-03, K-04, M4f-1; the M4f backlog's "Who may
// ask"): the rule book's existing `add` action, a Contributor's and every
// role above, never on a closed steelman. Each of the seven personas asks
// through POST /api/boards/:board/arguments/:argument/drafts, on an open
// steelman and on a closed one. A person who may not ask spends nothing, and
// no job is written for them.

const db = useTestDatabase({ migrated: true });
const api = useDraftApi(db, 7101);
const ids = createSeededIds(7103);

const PERSONAS = ["owner", "editor", "contributor", "voter", "viewer", "signed out", "non-member"] as const;
type Persona = (typeof PERSONAS)[number];

/** An invited-only steelman with AI on, one of each persona, and 5 credits for each who is signed in. */
async function cast() {
  const b = await seedBoard(db.client, ids);
  await db.client.query("update board set general_access = 'invited', ai_on = true where id = $1", [b.board]);
  const person = { owner: b.ana, contributor: b.ben, "signed out": undefined } as Record<Persona, string | undefined>;
  for (const [persona, name] of [["editor", "eve"], ["voter", "vic"], ["viewer", "val"]] as const) {
    person[persona] = await addAccount(db.client, ids, name, { confirmed: true });
    await addMember(db.client, b.board, person[persona]!, persona);
  }
  person["non-member"] = await addAccount(db.client, ids, "sam", { confirmed: true });
  for (const persona of PERSONAS) {
    const account = person[persona];
    if (account) await api.grant(account, 5);
  }
  return { b, person };
}

const balance = async (person: string): Promise<number> => (await db.client.query("select balance from credit_account where account_id = $1", [person])).rows[0]?.balance ?? 0;
const jobsOf = async (person: string): Promise<number> => (await db.client.query("select count(*)::int as n from ai_job where asked_by = $1", [person])).rows[0].n;

const OPEN: Record<Persona, { status: number; reason?: string }> = {
  owner: { status: 200 },
  editor: { status: 200 },
  contributor: { status: 200 },
  voter: { status: 403, reason: "not_allowed" },
  viewer: { status: 403, reason: "not_allowed" },
  "signed out": { status: 401, reason: "signed_out" },
  "non-member": { status: 403, reason: "no_access" },
};
const CLOSED: Record<Persona, { status: number; reason: string }> = {
  owner: { status: 409, reason: "board_closed" },
  editor: { status: 409, reason: "board_closed" },
  contributor: { status: 409, reason: "board_closed" },
  voter: { status: 403, reason: "not_allowed" },
  viewer: { status: 403, reason: "not_allowed" },
  "signed out": { status: 401, reason: "signed_out" },
  "non-member": { status: 403, reason: "no_access" },
};

describe("who may ask for a wording draft", () => {
  test("M4f-1, K-03, K-04: on an open steelman, a Contributor and every role above start a draft for 3 credits, and the others are refused and spend nothing", async () => {
    const { b, person } = await cast();
    for (const persona of PERSONAS) {
      const account = person[persona];
      const answer = await api.draft(b.board, b.argument, { focus: "" }, account);
      const expected = OPEN[persona];
      expect(answer.status, persona).toBe(expected.status);
      if (expected.status === 200) {
        expect(answer.body, persona).toMatchObject({ status: "started", balance: 2, job: { kind: "wording_draft", board: b.board, argument: b.argument, revision: null, state: "queued", price: 3 } });
        expect(answer.body.job, persona).not.toHaveProperty("option");
        expect(api.queued, persona).toContain(answer.body.job.job);
        // Stopped at once, so the next persona's start isn't the same thing twice.
        expect((await api.call("POST", `/api/account/jobs/${answer.body.job.job}/stop`, account)).body, persona).toEqual({ status: "stopped" });
        expect(await balance(account!), persona).toBe(5);
      } else {
        expect(answer.body, persona).toEqual({ status: "refused", reason: expected.reason });
        if (account) {
          expect(await balance(account), persona).toBe(5);
          expect(await jobsOf(account), persona).toBe(0);
        }
      }
    }
  });

  test("M4f-1, K-03: on a closed steelman nobody may ask for a draft, and nobody spends anything", async () => {
    const { b, person } = await cast();
    await db.client.query("update board set closed_at = $2 where id = $1", [b.board, api.clock.now()]);
    for (const persona of PERSONAS) {
      const account = person[persona];
      expect(await api.draft(b.board, b.argument, { focus: "" }, account), persona).toEqual({ status: CLOSED[persona].status, body: { status: "refused", reason: CLOSED[persona].reason } });
      if (account) {
        expect(await balance(account), persona).toBe(5);
        expect(await jobsOf(account), persona).toBe(0);
      }
    }
  });
});
