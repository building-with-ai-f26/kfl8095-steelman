// Invitations by email (H-01, M-07, M3e-1; plans/architecture.md §2, the
// invite table). The Owner invites an address at a role, as Google Drive's
// Add people takes an email. The address is never looked up: every
// invitation is kept pending under its address, whether or not an account
// has it, as GitHub keeps an invitation pending under the address it was sent
// to. So the answer is the same either way, and the Owner can't use the form
// to learn who has an account.
//
// Only the Owner's people answer lists pending invitations (listInvites), and
// the Owner changes one's role or cancels it. Each goes through the one write
// path, under the policy's "share", so a closed board refuses all three. The
// change log records a new invitation with its role and never the address,
// because the log can't be scrubbed later (invariant 7). A changed role and a
// cancelled invitation write no change row, as a vote writes none.

import { sql } from "kysely";
import { INVITE_LASTS_DAYS, MEMBER_ROLES, ROLES } from "@steelman/shared";
import type { Clock, IdSource, PendingInvite, Role } from "@steelman/shared";
import type { Db } from "./db/database.ts";
import { writeToBoard } from "./write-path.ts";
import type { Services, Trx, WriteResult } from "./write-path.ts";

const DAY = 86_400_000;

/**
 * The oldest an invitation may be and still count: one INVITE_LASTS_DAYS old is gone everywhere (the list, a new
 * invitation, a role change, Cancel, and taking it up) before the daily run deletes it (the second reader's finding).
 */
function oldestLive(clock: Pick<Clock, "now">): Date {
  return new Date(clock.now().getTime() - INVITE_LASTS_DAYS * DAY);
}

type MemberRole = Exclude<Role, "owner">;

/** What inviting an address did, beside the write's own answer: a new invitation, or a new role for one already there. */
export type EmailInviteResult = WriteResult & { invitation?: "new" | "changed" };

/**
 * The Owner invites `email`, already in its one form (emailInviteInput), at `role`. The same address and role again is
 * already done; the same address at a new role changes the invitation that's there.
 */
export async function inviteByEmail({ db, clock }: Services, ids: IdSource, boardId: string, person: string | null, email: string, role: MemberRole): Promise<EmailInviteResult> {
  let invitation: "new" | "changed" = "new";
  const result = await writeToBoard(db, clock, boardId, person, {
    action: "share",
    load: async (trx) => ({ existing: (await trx.selectFrom("invite").select(["id", "role", "invited_at"]).where("board_id", "=", boardId).where("email", "=", email).executeTakeFirst()) ?? null }),
    async change(trx, found, seq) {
      // One 7 days old is gone, as if the daily run had deleted it: a new invitation replaces it, and is emailed.
      const existing = found.existing && found.existing.invited_at > oldestLive(clock) ? found.existing : null;
      if (found.existing && !existing) await trx.deleteFrom("invite").where("id", "=", found.existing.id).execute();
      if (existing?.role === role) return "already_done";
      if (existing) {
        invitation = "changed";
        await trx.updateTable("invite").set({ role }).where("id", "=", existing.id).execute();
        return "done";
      }
      const now = clock.now();
      // Another request for the same address may have added it meanwhile: the board's lock makes them take turns, so it can't.
      await trx.insertInto("invite").values({ id: ids.itemId(), board_id: boardId, email, role, invited_by: person!, invited_at: now }).execute();
      // The role, and no address: the log can't be scrubbed later.
      await trx
        .insertInto("change")
        .values({ board_id: boardId, seq, at: now, actor_id: person!, kind: "invite_sent", subject_kind: "board", subject_id: boardId, after: JSON.stringify({ role }) })
        .execute();
      return "done";
    },
  });
  return result.status === "done" ? { ...result, invitation } : result;
}

/** The Owner changes a pending invitation's role. Another board's invitation, or one that's gone, isn't found. */
export async function setInviteRole({ db, clock }: Services, boardId: string, person: string | null, inviteId: string, role: MemberRole): Promise<WriteResult> {
  return writeToBoard(db, clock, boardId, person, {
    action: "share",
    load: async (trx) => (await trx.selectFrom("invite").select("role").where("board_id", "=", boardId).where("id", "=", inviteId).where("invited_at", ">", oldestLive(clock)).executeTakeFirst()) ?? null,
    async change(trx, invite) {
      if (invite.role === role) return "already_done";
      await trx.updateTable("invite").set({ role }).where("board_id", "=", boardId).where("id", "=", inviteId).execute();
      return "done";
    },
  });
}

/** The Owner cancels a pending invitation. Another board's invitation, or one that's gone, isn't found. */
export async function cancelInvite({ db, clock }: Services, boardId: string, person: string | null, inviteId: string): Promise<WriteResult> {
  return writeToBoard(db, clock, boardId, person, {
    action: "share",
    load: async (trx) => (await trx.selectFrom("invite").select("id").where("board_id", "=", boardId).where("id", "=", inviteId).where("invited_at", ">", oldestLive(clock)).executeTakeFirst()) ?? null,
    async change(trx) {
      await trx.deleteFrom("invite").where("board_id", "=", boardId).where("id", "=", inviteId).execute();
      return "done";
    },
  });
}

/** A board's pending invitations, oldest first, for its Owner's people answer alone. */
export async function listInvites(db: Db, clock: Pick<Clock, "now">, boardId: string): Promise<PendingInvite[]> {
  const rows = await db.selectFrom("invite").select(["id", "email", "role", "invited_at"]).where("board_id", "=", boardId).where("invited_at", ">", oldestLive(clock)).orderBy("invited_at").orderBy("email").execute();
  return rows.flatMap((row) => (MEMBER_ROLES as readonly string[]).includes(row.role) ? [{ id: row.id, email: row.email, role: row.role as MemberRole, invitedAt: row.invited_at.toISOString() }] : []);
}

/** The invitations a person sent, for Download your data, oldest first: which board, the address, the role, and when. */
export async function exportInvitations(db: Db, person: string): Promise<{ board: string; email: string; role: string; invitedAt: string }[]> {
  const rows = await db.selectFrom("invite").select(["board_id", "email", "role", "invited_at"]).where("invited_by", "=", person).orderBy("invited_at").orderBy("email").execute();
  return rows.map((row) => ({ board: row.board_id, email: row.email, role: row.role, invitedAt: row.invited_at.toISOString() }));
}

/**
 * Takes up this person's pending invitation to the board, if they have one (M3e-2, H-01): when their confirmed email is
 * the invited address and the invitation is under INVITE_LASTS_DAYS old, it becomes a member row joined by invitation,
 * and the invitation is deleted, in one statement. No token and no Accept step, as Google Docs, Notion, and Figma let
 * the invited address in once it signs in. Called only when they open the board (app.ts's letIn), never when they read
 * their list, so the Owner learns which username an address has only once its holder opens the board.
 *
 * It never lowers a role and never touches the Owner's row: someone already on the board keeps the higher of their role
 * and the invited one, and now counts as invited, so turning the link off leaves them their role. Two requests at once
 * make one member row: the second finds the invitation gone, or meets the first's row on conflict.
 *
 * The steelman is held first, FOR KEY SHARE, as the member row's own foreign key holds it, and then the invitation is
 * deleted. An erasure takes them in the same order (eraseBoard), so the two can't wait on each other (I-08). One that
 * was erased while this waited lets nobody in. The delete reads the held row, so it can't run before it.
 */
export async function takeUpInvite(db: Db | Trx, clock: Pick<Clock, "now">, boardId: string, person: string): Promise<void> {
  const now = clock.now();
  const oldest = new Date(now.getTime() - INVITE_LASTS_DAYS * DAY);
  await sql`
    with held as materialized (
      select b.id from board b where b.id = ${boardId} and b.deleted_at is null for key share
    ), taken as (
      delete from invite i
      using held, account a
      where i.board_id = held.id and a.id = ${person}
        and a.email_verified and a.deleted_at is null and a.suspended_at is null
        and i.email = lower(normalize(a.email, NFKC))
        and i.invited_at > ${oldest}
      returning i.board_id, i.role
    )
    insert into board_member (board_id, account_id, role, joined_via, joined_at)
    select board_id, ${person}, role, 'invite', ${now} from taken
    where role = any(${[...MEMBER_ROLES]})
    on conflict (board_id, account_id) do update
      set role = case when array_position(${[...ROLES]}::text[], excluded.role) > array_position(${[...ROLES]}::text[], board_member.role) then excluded.role else board_member.role end,
          joined_via = 'invite'
      where board_member.role <> 'owner'`.execute(db);
}

/**
 * Deletes pending invitations INVITE_LASTS_DAYS old or more (M3e-2; architecture §7, Retention), for the daily run.
 *
 * @returns How many were deleted.
 */
export async function deleteOldInvites(db: Db, clock: Pick<Clock, "now">): Promise<number> {
  const oldest = new Date(clock.now().getTime() - INVITE_LASTS_DAYS * DAY);
  const deleted = await db.deleteFrom("invite").where("invited_at", "<=", oldest).executeTakeFirst();
  return Number(deleted.numDeletedRows);
}
