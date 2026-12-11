-- The job table (K-04, K-02, M4c-2; plans/ai-buildout.md §4, "Data", "How it
-- runs on what we have", and "Credits, step by step").
--
-- ai_job  One row per AI action: its kind, its board, the wording's revision
--         it is about (by the three-part key an assessment uses, and empty
--         for a test job), who asked and pays, the price and the price list's
--         version, the spend that paid for it, the dollars it cost and the
--         most it may cost, the model, the prompt's version, its state, why it
--         ended, the step it is on, and its times. The hourly limit and the
--         daily ceiling are counted from these rows.
-- credit_ledger.job_id  The job a spend or a refund is for.
--
-- What the database holds true:
--   * A job belongs to a real board, and its revision, when it has one, is a
--     real revision on that same board. The version and the revision number
--     are given together or not at all.
--   * A job is claimed once: claimed_at is set at most once and is never
--     changed or cleared afterwards (a trigger). A queued job has no claim,
--     and a running job has one, so a claimed job can't go back to queued.
--   * The spend that paid for a job is named once, and never changed.
--   * The app's role can't delete a job, or change what was asked for (its
--     kind, board, revision, person, price, cap, prompt, and start time).
--
-- The states (queued, running, done, failed, stopped, cancelled) and the
-- reasons a job ends are words the app checks, not the database (Q24). The
-- two checks below name "queued" and "running" only to tie them to the claim.
--
-- Boards and wordings are never deleted as rows: deleting a board or a
-- wording erases its text and keeps the row (invariant 6, account.ts
-- deleteBoard), and no role may delete either. So the job's references to
-- them are plain foreign keys, which refuse a deletion rather than taking
-- the job or its ledger rows with it, and a person's job history and ledger
-- outlive the board or the wording they were about.
--
-- A job's ID is made by the app (ids.itemId(), 20 URL-safe characters), as
-- every other item's is, because the runner's address carries it (M4c-3).
-- Times come from the app's clock, never the database's.
--
-- Additive, so the code already running keeps working (AGENTS.md rule 7): it
-- never reads the new table or the new column.

create table ai_job (
  id              text primary key,
  kind            text not null,
  board_id        text not null references board (id),
  version_id      text,
  rev             integer,
  asked_by        text not null references account (id),
  price           integer not null,
  price_version   text not null,
  -- Null only inside the transaction that starts the job: the job is written, then its spend, then this.
  spend_entry     bigint references credit_ledger (id),
  -- Null until the job ends; the most it may cost is the cap.
  cost_usd        numeric,
  cost_cap_usd    numeric not null,
  model           text,
  prompt_version  text,
  state           text not null,
  ended_reason    text,
  step            text,
  created_at      timestamptz not null,
  claimed_at      timestamptz,
  ended_at        timestamptz,
  foreign key (board_id, version_id, rev) references version_revision (board_id, version_id, rev),
  constraint ai_job_revision_whole check ((version_id is null) = (rev is null)),
  constraint ai_job_queued_unclaimed check (state <> 'queued' or claimed_at is null),
  constraint ai_job_running_claimed check (state <> 'running' or claimed_at is not null)
);

-- A person's jobs, newest first, and the hourly limit's count.
create index ai_job_person on ai_job (asked_by, created_at);
-- The jobs on a board, for a steelman's switch.
create index ai_job_board on ai_job (board_id);
-- The daily ceiling's sum over today's jobs.
create index ai_job_created on ai_job (created_at);

create function ai_job_set_once() returns trigger language plpgsql as $$
begin
  if old.claimed_at is not null and new.claimed_at is distinct from old.claimed_at then
    raise exception 'A job is claimed once: its claim time can''t be changed or cleared' using errcode = 'check_violation';
  end if;
  if old.spend_entry is not null and new.spend_entry is distinct from old.spend_entry then
    raise exception 'A job''s spend is named once and never changed' using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger ai_job_set_once before update on ai_job
  for each row execute function ai_job_set_once();

alter table credit_ledger add column job_id text references ai_job (id);
-- A job's spend and refund, for the usage list (M4c-5) and the job's own refund check.
create index credit_ledger_job on credit_ledger (job_id) where job_id is not null;

-- The service: reads jobs, starts one, and moves it through its life.
grant select on ai_job to steelman_app;
grant insert (id, kind, board_id, version_id, rev, asked_by, price, price_version, cost_cap_usd, prompt_version, state, created_at) on ai_job to steelman_app;
grant update (spend_entry, cost_usd, model, state, ended_reason, step, claimed_at, ended_at) on ai_job to steelman_app;
grant insert (job_id) on credit_ledger to steelman_app;

-- Account deletion stops the person's queued and running jobs and gives each
-- one's credit back before it writes off the balance (ai-buildout.md §4,
-- "Deleting an account"), so it reads jobs, ends them, and adds a refund that
-- names the spend and the job.
grant select on ai_job to steelman_account_deletion;
grant update (state, ended_reason, ended_at) on ai_job to steelman_account_deletion;
grant insert (refund_of, job_id) on credit_ledger to steelman_account_deletion;
