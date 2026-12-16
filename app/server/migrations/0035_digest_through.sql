-- How far the daily email has covered each person's replies (L-07, M3e-6;
-- plans/architecture.md §2, the account table, and §7, Retention): it lists
-- replies after this time, and moves it to the run's time once an email goes,
-- so it also keeps the email to once a day. The daily run sets it a day back
-- the first time it sees an account with an email. Kept for the life of the
-- account.
--
-- Additive, so the code already running keeps working (AGENTS.md rule 7): it
-- never reads the column. The app's role already updates account.

alter table account add column digest_through timestamptz;
