-- Email notification choices (L-07, M-07, M3e-5; plans/architecture.md §2,
-- the account table): whether Steelman emails a person once a day about
-- replies to their comments, and about steelmen they took part in that close
-- the next day. Both are on by default, as GitHub subscribes you to what you
-- take part in, so every account, old and new, reads on. A constant default,
-- not the database's clock.
--
-- Additive, so the code already running keeps working (AGENTS.md rule 7): it
-- never reads the columns. The app's role already updates account.

alter table account add column email_replies boolean not null default true;
alter table account add column email_closing boolean not null default true;
