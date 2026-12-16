-- Invitations by email (H-01, M-07, M3e-1; plans/architecture.md §2, the
-- invite table, and §7, Retention).
--
-- An Owner invites an email address to their board at a role. The address is
-- never looked up: every invitation is kept here, pending, whether or not an
-- account has that address, until that address opens the board (M3e-2), the
-- Owner cancels it, or it is 7 days old and the daily run deletes it.
--
-- What the database holds true: an invitation names a real board and the real
-- account that sent it, and there is one per address per board. The address
-- is kept in its one form (emailAddress in shared), so capitals and a
-- full-width @ can't make a second. Times come from the service's clock,
-- never the database's.
--
-- The roles an invitation may give and what an address looks like are the
-- service's to check, not the database's (Q24).
--
-- Additive, so the code already running keeps working (AGENTS.md rule 7): it
-- never reads the table.

create table invite (
  id          text primary key,
  board_id    text not null references board (id),
  email       text not null,
  role        text not null,
  invited_by  text not null references account (id),
  invited_at  timestamptz not null,
  -- One pending invitation per address per board.
  unique (board_id, email)
);

-- "Which invitations are for this address?", for taking one up (M3e-2).
create index invite_email on invite (email);
-- "Which invitations did this person send?", for Download your data and account deletion.
create index invite_invited_by on invite (invited_by);
-- "Which invitations are 7 days old?", for the daily run.
create index invite_invited_at on invite (invited_at);

-- The service adds an invitation, changes its role, and deletes it when it is
-- cancelled, taken up, or old. It never changes who sent it or the address.
grant select, insert, delete on invite to steelman_app;
grant update (role) on invite to steelman_app;

-- Account deletion (architecture §2, the deletion table): the invitations a
-- person sent, and those to their address, are deleted, and so are a deleted
-- board's. It reads the table to find them.
grant select, delete on invite to steelman_account_deletion;
