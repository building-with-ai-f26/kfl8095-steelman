// The AI switches (K-04, M4b-1; plans/ai-buildout.md §4, "Data", and §5,
// "Turning it off"): a steelman's, a space's, and each person's own, kept as
// columns on board, space, and account (migration 0022).
//
// aiOn reads the three rows and asks the shared rule (aiFor, shared/src/ai.ts).
// Every AI action asks aiOn and nothing else, so the rule lives in one place.
// It takes the database or a transaction, so a job's start can ask it inside
// the transaction that spends the credits (M4c).
//
// A steelman's switch is a board setting: one write through the write path
// with the `settings` action, the Owner's, safe to send twice (invariant 10),
// with a change row that holds no text (invariant 7). A space's switch is in
// spaces.ts (setSpaceAi), through writeToSpace. A person's own names no
// account: it is always the asker's.

import { aiFor, boardAiOf, canInSpace, itemIdInput } from "@steelman/shared";
import type { AiAnswer, AiFeature, AiSwitches, BoardAi, SpaceAi } from "@steelman/shared";
import type { Db } from "./db/database.ts";
import { cancelQueuedJobs } from "./runner/jobs.ts";
import { asSpaceRole } from "./spaces.ts";
import { writeToBoard } from "./write-path.ts";
import type { Services, WriteResult } from "./write-path.ts";

/**
 * The three switches for one steelman and one reader, or null when there's no such steelman. A board whose space was
 * deleted counts as one outside any space, as it does everywhere else (access.ts), so a deleted space's switch never
 * keeps its steelmen's AI off.
 */
async function readSwitches(db: Db, boardId: string, person: string | null): Promise<AiSwitches | null> {
  const board = await db
    .selectFrom("board as b")
    .leftJoin("space as s", (join) => join.onRef("s.id", "=", "b.space_id").on("s.deleted_at", "is", null))
    .select(["b.ai_on as steelman", "s.id as space", "s.ai_on as spaceOn", "s.ai_checks as checks", "s.ai_drafts as drafts"])
    .where("b.id", "=", boardId)
    .executeTakeFirst();
  if (!board) return null;
  const reader = person === null ? undefined : await db.selectFrom("account").select("ai_on").where("id", "=", person).executeTakeFirst();
  return {
    steelman: board.steelman,
    space: board.space === null ? null : { on: board.spaceOn ?? false, checks: board.checks ?? false, drafts: board.drafts ?? false },
    reader: reader?.ai_on ?? null,
  };
}

/**
 * Whether AI is on for this steelman and person, and for one feature when it is named; when it is off, which switch
 * turned it off. A steelman that isn't there has AI off by its own switch. Every AI action asks this and nothing else.
 */
export async function aiOn(db: Db, boardId: string, person: string | null, feature?: AiFeature): Promise<AiAnswer> {
  const switches = await readSwitches(db, boardId, person);
  return switches ? aiFor(switches, feature) : { on: false, offBy: "steelman" };
}

/**
 * What the board's snapshot and change poll say about AI (Standing.ai), or undefined to leave it out. `spaceShown` is
 * whether the board's space is named to this reader (spaceShownTo). A reader it isn't named to is told that AI the space
 * turned off is off by the steelman, so the answer never points at a space they can't see. aiOn, which every AI action
 * asks, doesn't change.
 */
export async function boardAiFor(db: Db, boardId: string, person: string | null, spaceShown: boolean): Promise<BoardAi | undefined> {
  const switches = await readSwitches(db, boardId, person);
  const ai = switches ? boardAiOf(switches) : undefined;
  return ai && !spaceShown && ai.offBy === "space" ? { ...ai, offBy: "steelman" } : ai;
}

/**
 * The Owner turns the steelman's AI on or off. The setting it already has is already done. Turning it off cancels and
 * refunds the steelman's queued AI jobs in the same transaction (M4c-2), and leaves running ones to finish.
 */
export function setBoardAi({ db, clock }: Services, boardId: string, person: string | null, on: boolean): Promise<WriteResult> {
  return writeToBoard(db, clock, boardId, person, {
    action: "settings",
    load: async (trx) => (await trx.selectFrom("board").select("ai_on").where("id", "=", boardId).executeTakeFirst()) ?? null,
    async change(trx, board, seq) {
      if (board.ai_on === on) return "already_done";
      await trx.updateTable("board").set({ ai_on: on }).where("id", "=", boardId).execute();
      await trx
        .insertInto("change")
        .values({ board_id: boardId, seq, at: clock.now(), actor_id: person!, kind: "ai_changed", subject_kind: "board", subject_id: boardId, after: JSON.stringify({ on }) })
        .execute();
      if (!on) await cancelQueuedJobs(trx, { board: boardId }, clock.now());
      return "done";
    },
  });
}

/**
 * A person turns their own AI on or off. "signed_out" when there's no such account, or it was deleted. Turning it off
 * cancels and refunds their queued AI jobs in the same transaction (M4c-2). Their account row is held first, as a job's
 * start and Delete account hold it (the lock order in runner/jobs.ts).
 */
export async function setOwnAi({ db, clock }: Services, person: string, on: boolean): Promise<"done" | "already_done" | "signed_out"> {
  return db.transaction().execute(async (trx) => {
    const account = await trx.selectFrom("account").select("ai_on").where("id", "=", person).where("deleted_at", "is", null).forNoKeyUpdate().executeTakeFirst();
    if (!account) return "signed_out";
    if (account.ai_on === on) return "already_done";
    await trx.updateTable("account").set({ ai_on: on }).where("id", "=", person).where("deleted_at", "is", null).execute();
    if (!on) await cancelQueuedJobs(trx, { person }, clock.now());
    return "done";
  });
}

/**
 * A space's three switches, for its settings page (M4b-2): read by those who may change them, its Owner and Admins
 * (`space_edit`). A Member, who knows the space is there, is told not allowed; anyone else, and a space that doesn't
 * exist or was deleted, gets null, as Make public's counts answer.
 */
export async function readSpaceAi(db: Db, person: string, spaceId: string): Promise<SpaceAi | "not_allowed" | null> {
  if (!itemIdInput.safeParse(spaceId).success) return null;
  const row = await db
    .selectFrom("space as s")
    .innerJoin("space_member as m", (join) => join.onRef("m.space_id", "=", "s.id").on("m.account_id", "=", person))
    .select(["s.ai_on", "s.ai_checks", "s.ai_drafts", "m.role"])
    .where("s.id", "=", spaceId)
    .where("s.deleted_at", "is", null)
    .executeTakeFirst();
  const role = row ? asSpaceRole(row.role) : null;
  if (!row || role === null) return null;
  if (canInSpace(person, role, "space_edit") !== null) return "not_allowed";
  return { on: row.ai_on, checks: row.ai_checks, drafts: row.ai_drafts };
}

/** A person's own switch, for the account page (M4b-2), or null when there's no such account, or it was deleted. */
export async function readOwnAi(db: Db, person: string): Promise<{ on: boolean } | null> {
  const account = await db.selectFrom("account").select("ai_on").where("id", "=", person).where("deleted_at", "is", null).executeTakeFirst();
  return account ? { on: account.ai_on } : null;
}

