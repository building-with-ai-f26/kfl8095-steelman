-- The daily email's two marks on each account (L-07, M3e-6; plans/architecture.md
-- §2, the account table, and §7, Retention). Both are kept for the life of
-- the account.
--
-- replies_through: replies after this time are still to be emailed. The daily
-- run moves it to the run's time whenever the person can't get replies (Replies
-- off, no confirmed email, or suspended), and when an email goes; turning
-- Replies on moves it too. So an email holds only replies made while Replies was
-- on, and replies held back by the day's budget or a failed send go out later.
-- Null until a daily run first sees the account, which sets it a day and an
-- hour back, so a run that starts late misses nothing.
--
-- digest_sent_at: when a run claimed the person's last email. It keeps the
-- email to once a day, keeps two runs at once from both sending, and says which
-- steelmen closing soon the last email already named.
--
-- Additive, so the code already running keeps working (AGENTS.md rule 7): it
-- never reads either column. The app's role already updates account.

alter table account add column replies_through timestamptz;
alter table account add column digest_sent_at timestamptz;
