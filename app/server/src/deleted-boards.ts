// Deleting a steelman (I-08; plans/architecture.md §2, "Deleting a steelman";
// the builder, December 17, 2026). Its Owner deletes it, and it is gone for
// everyone at once. For DELETED_STEELMAN_KEPT_DAYS the Owner can restore it.
// After that the daily run erases it for good, and the Owner can erase one
// sooner, from Recently deleted.
//
// Deleting sets board.deleted_at, which every read and write already takes to
// mean that the steelman is gone (the list, profiles, statistics, the daily
// email, spaces, AI, the write path), so none of them had to learn about this.
// It also sets board.trashed_at (migration 0038), which says it can be
// restored. Nothing else on it changes, so restoring it brings back the same
// steelman: its people, its votes, its space, and its link.
//
// Erasing is what an account's deletion does to a steelman nobody can take
// (Q11), under the same database role, so there is one erasure and not two.
//
// A deleted steelman takes no writes. A closing time that passes meanwhile
// writes nothing, as it never does, so one that was to close while it was
// deleted comes back closed.

import { sql } from "kysely";
import { DELETED_STEELMAN_KEPT_DAYS, INVITE_LASTS_DAYS } from "@steelman/shared";
import type { Clock, DeletedSteelman } from "@steelman/shared";
import { entryTo } from "./access.ts";
import type { Db } from "./db/database.ts";
import { cancelJobsOfDeletedBoard } from "./runner/jobs.ts";
import { writeToBoard } from "./write-path.ts";
import type { Services, Trx, WriteResult } from "./write-path.ts";

const DAY = 86_400_000;

/** The board `b` was deleted by its Owner and hasn't been erased: erasing one empties its question. */
const restorable = sql<boolean>`(b.deleted_at is not null and b.trashed_at is not null and b.question <> '')`;

/** A steelman deleted at this moment or before has had its days, and only the daily run may touch it. */
const timeUp = (clock: Pick<Clock, "now">) => new Date(clock.now().getTime() - DELETED_STEELMAN_KEPT_DAYS * DAY);

/** When a steelman deleted at `trashedAt` may be erased. */
export const erasedAfter = (trashedAt: Date) => new Date(trashedAt.getTime() + DELETED_STEELMAN_KEPT_DAYS * DAY);

/** Whether the board is standing, deleted and can still be restored, or neither, which every write answers as not found. */
async function stateOf(trx: Trx, clock: Pick<Clock, "now">, boardId: string): Promise<{ deleted: boolean } | null> {
  const board = await trx.selectFrom("board as b").select(["b.deleted_at", "b.trashed_at", restorable.as("restorable")]).where("b.id", "=", boardId).executeTakeFirst();
  if (!board) return null;
  if (!board.deleted_at) return { deleted: false };
  return board.restorable && board.trashed_at! > timeUp(clock) ? { deleted: true } : null;
}

/** The change row for either, with no text (invariant 7). Both show in History once the steelman is back. */
const note = (trx: Trx, row: { board: string; seq: number; at: Date; actor: string; kind: "board_deleted" | "board_restored" }) =>
  trx.insertInto("change").values({ board_id: row.board, seq: row.seq, at: row.at, actor_id: row.actor, kind: row.kind, subject_kind: "board", subject_id: row.board }).execute();

/**
 * The Owner deletes the steelman. Its queued and running AI jobs stop in the same transaction, and each one's credits
 * come back. One already deleted is already done.
 */
export async function deleteSteelman({ db, clock }: Services, boardId: string, person: string | null): Promise<WriteResult> {
  const result = await writeToBoard(db, clock, boardId, person, {
    action: "trash",
    onDeleted: true,
    load: (trx) => stateOf(trx, clock, boardId),
    async change(trx, state, seq) {
      if (state.deleted) return "already_done";
      const now = clock.now();
      await cancelJobsOfDeletedBoard(trx, boardId, now);
      await trx.updateTable("board").set({ deleted_at: now, trashed_at: now }).where("id", "=", boardId).execute();
      await note(trx, { board: boardId, seq, at: now, actor: person!, kind: "board_deleted" });
      return "done";
    },
  });
  // Someone who deletes steelmen isn't new, so an account from before the starter steelman (M-09) is never given one
  // because it erased its last. In a statement of its own, since every other transaction takes the account first.
  if (result.status === "done") await db.updateTable("account").set({ starter_given: true }).where("id", "=", person!).where("starter_given", "=", false).execute();
  return result;
}

/** The Owner restores a deleted steelman, as it was. One that isn't deleted is already done, and one whose days are up isn't found. */
export function restoreSteelman({ db, clock }: Services, boardId: string, person: string | null): Promise<WriteResult> {
  return writeToBoard(db, clock, boardId, person, {
    action: "trash",
    onDeleted: true,
    load: (trx) => stateOf(trx, clock, boardId),
    async change(trx, state, seq) {
      if (!state.deleted) return "already_done";
      await trx.updateTable("board").set({ deleted_at: null, trashed_at: null }).where("id", "=", boardId).execute();
      await note(trx, { board: boardId, seq, at: clock.now(), actor: person!, kind: "board_restored" });
      return "done";
    },
  });
}

/** The Owner erases a deleted steelman now. One that isn't in Recently deleted isn't found, so nothing erases a standing one. */
export function eraseSteelman({ db, clock }: Services, boardId: string, person: string | null): Promise<WriteResult> {
  return writeToBoard(db, clock, boardId, person, {
    action: "trash",
    onDeleted: true,
    async load(trx) {
      const state = await stateOf(trx, clock, boardId);
      return state?.deleted ? state : null;
    },
    async change(trx, _state, seq) {
      await asErasingRole(trx);
      await eraseBoard(trx, boardId, clock.now(), seq);
      return "done";
    },
  });
}

/** The person's deleted steelmen that they can still restore, the one deleted last first. */
export async function listDeleted(db: Db, clock: Pick<Clock, "now">, person: string): Promise<DeletedSteelman[]> {
  const boards = await db
    .selectFrom("board as b")
    .innerJoin("board_member as m", (join) => join.onRef("m.board_id", "=", "b.id").on("m.account_id", "=", person).on("m.role", "=", "owner"))
    .select(["b.id", "b.question", "b.trashed_at"])
    .where(restorable)
    .where("b.trashed_at", ">", timeUp(clock))
    .orderBy("b.trashed_at", "desc")
    .orderBy("b.id")
    .execute();
  return boards.map((board) => ({ id: board.id, question: board.question, deletedAt: board.trashed_at!.toISOString(), erasedAt: erasedAfter(board.trashed_at!).toISOString() }));
}

/**
 * Whether this person is told that the steelman was deleted: only someone who could open it, by their role, its space,
 * its link, or an invitation that still stands. Anyone else is answered as for a steelman that never was, and so is
 * everyone once it is erased. Asking adds nobody to it.
 */
export async function deletedFor(db: Db, clock: Pick<Clock, "now">, boardId: string, person: string | null): Promise<boolean> {
  if (person === null) return false;
  const board = await db.selectFrom("board as b").select("b.id").where("b.id", "=", boardId).where(restorable).executeTakeFirst();
  if (!board) return false;
  if ((await entryTo(db, boardId, person)).role !== null) return true;
  const invited = await db
    .selectFrom("invite as i")
    .innerJoin("account as a", (join) => join.on("a.id", "=", person).on("a.email_verified", "=", true))
    .select("i.id")
    .where("i.board_id", "=", boardId)
    .where("i.email", "=", sql<string>`lower(normalize(a.email, NFKC))`)
    .where("i.invited_at", ">", new Date(clock.now().getTime() - INVITE_LASTS_DAYS * DAY))
    .executeTakeFirst();
  return invited !== undefined;
}

/**
 * The daily run's part (architecture §7, Retention): erases each steelman that was deleted DELETED_STEELMAN_KEPT_DAYS
 * ago or more, one transaction each, looking again once it holds the board, in case its Owner's account just went.
 *
 * @returns How many were erased.
 */
export async function eraseDeletedBoards({ db, clock }: { db: Db; clock: Pick<Clock, "now"> }): Promise<number> {
  const due = (reader: Db | Trx) => reader.selectFrom("board as b").select("b.id").where(restorable).where("b.trashed_at", "<=", timeUp(clock));
  let erased = 0;
  for (const { id } of await due(db).orderBy("b.id").execute()) {
    await db.transaction().execute(async (trx) => {
      const seq = Number((await sql<{ seq: string }>`select take_change_number(${id}) as seq`.execute(trx)).rows[0]!.seq);
      if (!(await due(trx).where("b.id", "=", id).executeTakeFirst())) return;
      await asErasingRole(trx);
      await eraseBoard(trx, id, clock.now(), seq);
      erased++;
    });
  }
  return erased;
}

/** Whether the steelman was deleted by its Owner and is waiting to be erased, for account.ts, which then hands it to nobody. */
export async function isRestorable(trx: Trx, boardId: string): Promise<boolean> {
  return (await trx.selectFrom("board as b").select("b.id").where("b.id", "=", boardId).where(restorable).executeTakeFirst()) !== undefined;
}

/** For the rest of the transaction, the role that may erase and nothing more (migration 0009). The service's own may not. */
const asErasingRole = (trx: Trx) => sql`set local role steelman_account_deletion`.execute(trx);

/**
 * Erases a board for good, under the deletion role: when an account's deletion leaves nobody to take it (Q11), and 30
 * days after its Owner deleted it. Like a deleted wording, its rows stay with every text erased (invariant 6), so the
 * change log stays as it is (invariant 8); its link answers that it doesn't exist. The votes on it and the reports go
 * too.
 */
export async function eraseBoard(trx: Trx, boardId: string, now: Date, seq: number): Promise<void> {
  // Its change number is taken already, which other writes wait for. A page that a job has just read is saved without
  // one (saveSnapshotIfStanding), so this waits for those too, and keeps out any that come after.
  await trx.selectFrom("board").select("id").where("id", "=", boardId).forUpdate().execute();
  await trx.updateTable("board").set({ question: "", question_context: null, deleted_at: now }).where("id", "=", boardId).execute();
  await trx.updateTable("option").set({ name: "", agree_voters: 0, strongest_yes: 0, strongest_no: 0, changed_seq: seq }).where("board_id", "=", boardId).execute();
  await trx.updateTable("version_revision").set({ wording: null, context: null }).where("board_id", "=", boardId).execute();
  await trx.updateTable("source").set({ name: "", locator: "", finding: "", backs_up: "", limits: "", changed_seq: seq }).where("board_id", "=", boardId).execute();
  await trx.updateTable("comment").set({ body: null, deleted_at: sql`coalesce(deleted_at, ${now})`, changed_seq: seq } as never).where("board_id", "=", boardId).execute();
  // Its evidence checks, each result's sources with it, and then what the fetcher saved of its sources (K-02, M4e-2).
  await trx.deleteFrom("ai_result").where("board_id", "=", boardId).execute();
  await trx.deleteFrom("source_snapshot").where("board_id", "=", boardId).execute();
  await trx.deleteFrom("importance_vote").where("board_id", "=", boardId).execute();
  await trx.deleteFrom("combine_vote").where("board_id", "=", boardId).execute();
  await trx.deleteFrom("articulation_vote").where("board_id", "=", boardId).execute();
  await trx.deleteFrom("assessment").where("board_id", "=", boardId).execute();
  await trx.deleteFrom("case_vote").where("board_id", "=", boardId).execute();
  // A report's note is someone's words too (I-08).
  await trx.deleteFrom("report").where("board_id", "=", boardId).execute();
  await trx.deleteFrom("comment_report").where("board_id", "=", boardId).execute();
  await trx.updateTable("argument").set({ importance: 0, importance_voters: 0, changed_seq: seq }).where("board_id", "=", boardId).execute();
  await trx.updateTable("version").set({ articulation: 0, articulation_voters: 0, yes: 0, no: 0, changed_seq: seq }).where("board_id", "=", boardId).execute();
  await trx.deleteFrom("board_member").where("board_id", "=", boardId).execute();
  // Its pending invitations by email (M3e-1), which would otherwise let no one in to a board that's gone.
  await trx.deleteFrom("invite").where("board_id", "=", boardId).execute();
}
