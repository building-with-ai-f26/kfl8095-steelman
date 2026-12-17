-- The starter steelman (M-09; the builder's decision of December 17, 2026):
-- whether the account was given its copy of "Does a hot dog count as a
-- sandwich?", so it is given once, and deleting the copy never brings it back
-- (server/src/starter-board.ts). A yes or no, and not when or which steelman,
-- because giving it once needs no more.
--
-- Every account already here starts as not given. The service gives a copy at
-- the next sign-in, or when a session is renewed, to one that is on no
-- steelman.
--
-- Additive, so the code already running keeps working (AGENTS.md rule 7).

alter table account add column starter_given boolean not null default false;
