-- A steelman's context (I-09, M7-2; the builder, December 17, 2026): an
-- optional plain text that the Owner writes under the question, such as
-- background or a link to read first. Null until the Owner writes some.
-- Named question_context, not context, because a wording's revision already
-- has a context column (0003), and the two would clash in a query that joins
-- them.
-- The service checks its length (Q24), so the database sets none.
--
-- The service may already update the board table (0006). The role that erases
-- a steelman empties its question (0009), so it may empty these words too.
--
-- Additive, so the code already running keeps working (AGENTS.md rule 7).

alter table board add column question_context text;

grant update (question_context) on board to steelman_account_deletion;
