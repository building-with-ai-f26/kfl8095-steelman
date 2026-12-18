-- A steelman's instructions (I-09, M7-2; the builder, December 17, 2026): an
-- optional plain text that the Owner writes under the question, such as the
-- reading and the day's rules for a class. Null until the Owner writes some.
-- The service checks its length (Q24), so the database sets none.
--
-- The service may already update the board table (0006). The role that erases
-- a steelman empties its question (0009), so it may empty these words too.
--
-- Additive, so the code already running keeps working (AGENTS.md rule 7).

alter table board add column instructions text;

grant update (instructions) on board to steelman_account_deletion;
