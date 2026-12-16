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

import { MEMBER_ROLES } from "@steelman/shared";
import type { IdSource, PendingInvite, Role } from "@steelman/shared";
import type { Db } from "./db/database.ts";
import { writeToBoard } from "./write-path.ts";
import type { Services, WriteResult } from "./write-path.ts";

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
    load: async (trx) => ({ existing: (await trx.selectFrom("invite").select(["id", "role"]).where("board_id", "=", boardId).where("email", "=", email).executeTakeFirst()) ?? null }),
    async change(trx, { existing }, seq) {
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
    load: async (trx) => (await trx.selectFrom("invite").select("role").where("board_id", "=", boardId).where("id", "=", inviteId).executeTakeFirst()) ?? null,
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
    load: async (trx) => (await trx.selectFrom("invite").select("id").where("board_id", "=", boardId).where("id", "=", inviteId).executeTakeFirst()) ?? null,
    async change(trx) {
      await trx.deleteFrom("invite").where("board_id", "=", boardId).where("id", "=", inviteId).execute();
      return "done";
    },
  });
}

/** A board's pending invitations, oldest first, for its Owner's people answer alone. */
export async function listInvites(db: Db, boardId: string): Promise<PendingInvite[]> {
  const rows = await db.selectFrom("invite").select(["id", "email", "role", "invited_at"]).where("board_id", "=", boardId).orderBy("invited_at").orderBy("email").execute();
  return rows.flatMap((row) => (MEMBER_ROLES as readonly string[]).includes(row.role) ? [{ id: row.id, email: row.email, role: row.role as MemberRole, invitedAt: row.invited_at.toISOString() }] : []);
}

/** The invitations a person sent, for Download your data, oldest first: which board, the address, the role, and when. */
export async function exportInvitations(db: Db, person: string): Promise<{ board: string; email: string; role: string; invitedAt: string }[]> {
  const rows = await db.selectFrom("invite").select(["board_id", "email", "role", "invited_at"]).where("invited_by", "=", person).orderBy("invited_at").orderBy("email").execute();
  return rows.map((row) => ({ board: row.board_id, email: row.email, role: row.role, invitedAt: row.invited_at.toISOString() }));
}
