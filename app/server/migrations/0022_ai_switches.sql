-- The three AI switches (K-04, M4b-1; plans/ai-buildout.md §4, "Data", and
-- plans/build-plan.md, "What M4b settles that the plan left open"): on or off
-- for a steelman, a space, and a person, kept as columns where the app keeps
-- every other setting of that kind.
--
-- board.ai_on        Off until the steelman's Owner turns it on (Q1).
-- space.ai_on        Off until the space's Owner or an Admin turns it on.
-- space.ai_checks    Whether the space allows evidence checks. On, so turning
-- space.ai_drafts    a space's AI on allows both of its features.
-- account.ai_on      On: a person's own switch only hides AI from them.
--
-- A steelman's AI is on for a reader only when all three of its switches are
-- on; the rule is aiFor in shared/src/ai.ts, which the service asks through
-- server/src/ai-switches.ts. The defaults are constants, never the database's
-- clock. No new grant: the service may already update all three tables
-- (0006 and 0016).
--
-- Additive, so the code already running keeps working (AGENTS.md rule 7): it
-- never reads these columns.

alter table board add column ai_on boolean not null default false;
alter table space add column ai_on boolean not null default false;
alter table space add column ai_checks boolean not null default true;
alter table space add column ai_drafts boolean not null default true;
alter table account add column ai_on boolean not null default true;
