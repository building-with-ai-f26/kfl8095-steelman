-- Each person's credit account and the ledger (K-04, M4b-3; plans/ai-buildout.md
-- §4, "Data", "Credits, step by step", and "Deleting an account").
--
-- credit_account  One row per person, made the first time their credits move,
--                 with their balance. A space has none.
-- credit_ledger   One row per movement of credits: a signed whole number that
--                 is never zero, the reason, who caused it, a note, the spend
--                 a refund gives back, and the time.
--
-- What the database holds true:
--   * The app's role adds ledger rows and never changes or deletes one.
--   * The balance moves only in the statement that adds a ledger row: a
--     trigger after each insert adds the row's amount to the balance. The app's
--     role has no right to set the balance itself, by an update or when it
--     makes the account, so the balance always equals the ledger's sum.
--   * A spend is refunded at most once (refund_of is unique).
--   * A refund names a row on the same account that took credits away, for
--     the opposite amount.
--
-- The reasons (grant, spend, refund, write_off, and later purchase, reversal,
-- expiry, and adjustment) are words the app checks and the database doesn't
-- (Q24). A balance below zero is allowed, because M4d's reversal of credits
-- already spent needs it. Times come from the app's clock, never the
-- database's.
--
-- Why a trigger and not one function the app calls: take_change_number (0002)
-- is a function because the app asks it for a number. Here the app asks for
-- nothing back, and a trigger also covers a ledger row added by plain SQL, so
-- no insert can leave the balance behind. The trigger runs after the insert,
-- so a row that "on conflict do nothing" skips moves nothing. It runs as the
-- tables' owner (security definer), because the app's role may not touch the
-- balance.
--
-- The lock: the app locks a person's credit account row by setting its
-- updated_at, as take_change_number's update locks a board's row. That is why
-- both roles may update updated_at and nothing else.
--
-- Additive, so the code already running keeps working (AGENTS.md rule 7): it
-- never reads the two tables.

create table credit_account (
  account_id  text primary key references account (id),
  -- Moved only by credit_ledger_moves_balance below.
  balance     integer not null default 0,
  created_at  timestamptz not null,
  -- Set by every write that locks the row.
  updated_at  timestamptz not null
);

create table credit_ledger (
  id          bigint generated always as identity primary key,
  account_id  text not null references credit_account (account_id),
  amount      integer not null check (amount <> 0),
  reason      text not null,
  -- The person for a spend, the operator stand-in for a builder's grant, or nobody.
  caused_by   text references account (id),
  note        text,
  -- The spend a refund gives back, at most once.
  refund_of   bigint unique references credit_ledger (id),
  at          timestamptz not null
);

-- "This person's ledger, in order", for the usage list (M4b-4) and the export.
create index credit_ledger_account on credit_ledger (account_id, id);

create function credit_ledger_moves_balance() returns trigger
  language plpgsql security definer set search_path = public, pg_temp as $$
declare
  given_back credit_ledger%rowtype;
begin
  if new.refund_of is not null then
    select * into given_back from credit_ledger where id = new.refund_of;
    if not found then
      raise exception 'No such ledger row: %', new.refund_of using errcode = 'foreign_key_violation';
    end if;
    if given_back.account_id <> new.account_id then
      raise exception 'A refund must give back a spend on the same account' using errcode = 'check_violation';
    end if;
    if given_back.amount >= 0 then
      raise exception 'Only a spend, a row that took credits away, can be refunded' using errcode = 'check_violation';
    end if;
    if new.amount <> -given_back.amount then
      raise exception 'A refund must be for the opposite amount of its spend (%, not %)', -given_back.amount, new.amount
        using errcode = 'check_violation';
    end if;
  end if;
  update credit_account set balance = balance + new.amount where account_id = new.account_id;
  return null;
end $$;

create trigger credit_ledger_moves_balance after insert on credit_ledger
  for each row execute function credit_ledger_moves_balance();

-- The service: reads both tables, makes a person's account at zero, locks it
-- by setting its time, and adds ledger rows. Nothing else.
grant select on credit_account, credit_ledger to steelman_app;
grant insert (account_id, created_at, updated_at) on credit_account to steelman_app;
grant update (updated_at) on credit_account to steelman_app;
grant insert (account_id, amount, reason, caused_by, note, refund_of, at) on credit_ledger to steelman_app;

-- Account deletion (ai-buildout.md §4, "Deleting an account"): it reads the
-- person's balance, locks their account, and writes off what is left with one
-- ledger row. Their rows stay under their own erased account, so nothing moves
-- to the stand-in.
grant select on credit_account, credit_ledger to steelman_account_deletion;
grant update (updated_at) on credit_account to steelman_account_deletion;
grant insert (account_id, amount, reason, caused_by, note, at) on credit_ledger to steelman_account_deletion;
