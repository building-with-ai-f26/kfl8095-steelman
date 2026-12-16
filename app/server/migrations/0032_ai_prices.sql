-- Prices that follow costs (K-04, M4j-4; plans/build-plan.md, M4j, "Where
-- the price lives" and "The counts on each job"; plans/ai-buildout.md §7,
-- "Prices that follow costs").
--
-- ai_price  One row for each kind of AI job at each weekly reprice, and one
--           for each pause and each resume: the credits, the cost cap in
--           dollars, when the price takes effect, the multiple the run
--           measured (empty when there were too few jobs), why the row was
--           written, whether the kind is paused, and when it was written. A
--           kind's price is its latest row in effect, or the floor in
--           prices.ts when it has none.
-- ai_job.input_tokens, output_tokens, searches
--           What the job's model calls used, added up from OpenRouter's
--           `usage`, so the reprice can price a job again at the day's list.
--           Empty for older jobs, and for a job whose calls reported none.
--
-- What the database holds true:
--   * A price row is never changed or deleted: the app's role may only add
--     rows and read them, and no role but the owner may do more.
--   * A job's counts are set at most once: a count that holds a value can't
--     be changed or cleared afterwards (a trigger). The app's role may update
--     the three columns.
--
-- The kinds, the reasons (raise, lower, hold, pause, resume), and the bands
-- a price moves in are the app's to check, not the database's (Q24).
--
-- Additive, so the code already running keeps working (AGENTS.md rule 7): it
-- never reads the new table or the new columns, and every new column is empty
-- on the rows that exist.

create table ai_price (
  id            bigint generated always as identity primary key,
  kind          text not null,
  credits       integer not null,
  cost_cap_usd  numeric not null,
  effective_at  timestamptz not null,
  multiple      numeric,
  reason        text not null,
  paused        boolean not null,
  created_at    timestamptz not null
);

-- A kind's rows, for its price at a time.
create index ai_price_kind on ai_price (kind, effective_at);

alter table ai_job add column input_tokens integer;
alter table ai_job add column output_tokens integer;
alter table ai_job add column searches integer;

create function ai_job_counts_set_once() returns trigger language plpgsql as $$
begin
  if (old.input_tokens is not null and new.input_tokens is distinct from old.input_tokens)
     or (old.output_tokens is not null and new.output_tokens is distinct from old.output_tokens)
     or (old.searches is not null and new.searches is distinct from old.searches) then
    raise exception 'A job''s counts are set once and never changed' using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger ai_job_counts_set_once before update on ai_job
  for each row execute function ai_job_counts_set_once();

-- The service: reads prices and adds one, and records a job's counts.
grant select, insert on ai_price to steelman_app;
grant update (input_tokens, output_tokens, searches) on ai_job to steelman_app;
