-- The credits every account starts with (K-04; the builder's decision of
-- December 17, 2026; plans/ai-buildout.md §7).
--
-- A starting grant is a credit_ledger row with the reason 'grant' that the
-- account's own person caused (caused_by = account_id), since making the
-- account is what brought it. The builder's grants name the operator
-- stand-in, or nobody. So there is no new reason and no new column: the code
-- already running reads the row as a grant, which it spends first and never
-- refunds (AGENTS.md rule 7). A reason it didn't know would have stopped it
-- working out whose credits are left.
--
-- What the database holds true: an account has at most one starting grant.
-- The index names that one word only to tie the row to its account, as
-- credit_ledger_one_purchase (0025) does. How many credits it is for is the
-- app's to say (START_CREDITS in server/src/credits.ts), not the database's
-- (Q24).
--
-- Then each person's account that is here already gets 25 credits, once. It is
-- a number here because this happens once, whatever START_CREDITS becomes.
--   * A person's account has an email and isn't deleted or suspended. A test or
--     example account has no email. Both stand-ins are marked deleted.
--     A suspended account gets its credits from the service at its first
--     sign-in once it is unsuspended.
--   * The code already running never writes such a row, so nothing it does
--     during the deploy can double one. An account it makes after this runs
--     gets its credits from the new version, at its next sign-in or when its
--     session is renewed, and the index refuses a second row to any of them.
--
-- The time is the database's clock, because no service runs this. No column
-- takes its default from it.
--
-- The locks come first, in the order the service takes them (the account row,
-- then the credit account row, then the ledger), so a deletion or a spend
-- that is under way finishes first and neither waits on the other.

select id from account where email is not null and deleted_at is null and suspended_at is null order by id for share;
select account_id from credit_account order by account_id for update;

create unique index credit_ledger_one_start on credit_ledger (account_id) where reason = 'grant' and caused_by = account_id;

insert into credit_account (account_id, created_at, updated_at)
select id, now(), now() from account where email is not null and deleted_at is null and suspended_at is null
on conflict (account_id) do nothing;

-- The trigger on the ledger (0023) moves each balance.
insert into credit_ledger (account_id, amount, reason, caused_by, at)
select account.id, 25, 'grant', account.id, now()
from account join credit_account on credit_account.account_id = account.id
where account.email is not null and account.deleted_at is null and account.suspended_at is null
order by account.id;
