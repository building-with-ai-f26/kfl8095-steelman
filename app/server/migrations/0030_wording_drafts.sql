-- AI drafts: what a draft is for, and which job a wording came from (K-03,
-- K-04, M4f-1; plans/ai-buildout.md §4, "How AI output joins the board",
-- rule 2, and the M4f backlog's choices).
--
-- version_revision.origin_job  The AI job a revision came from, on the same
--                              board. The runner sets it on a draft's first
--                              revision when it adds the wording. An edit
--                              makes a revision without one.
-- ai_job.argument_id           The argument a row draft is for (M4f), on the
--                              job's board.
-- ai_job.option_id             The option a side draft is for (M4g), on the
--                              job's board.
-- ai_job.focus                 The asker's note, kept only while the job
--                              runs and cleared when it ends.
-- ai_job.draft_counts          What a draft read, as numbers (how many
--                              wordings and sources), for the byline's hover.
-- ai_job (board_id, id)        A unique key, so a revision can name a job on
--                              its own board.
--
-- What the database holds true:
--   * A revision's origin names a job on the revision's own board, and no
--     role can change it once the revision is added, nor set it on a
--     revision that was added without one (a trigger). The app's role sets
--     it with the revision, through its insert right on the table.
--   * A job's argument and option are rows of the job's own board, and the
--     app's role can't change either.
--   * A job's note can only be cleared: no role can write a new one or
--     change it (a trigger). The app's role may update the note's column.
--   * A job's revision is set at most once: a job started without one may be
--     given one, so a draft can name the wording it posted, and no role can
--     change or clear it after (a trigger). The app's role may update the
--     two columns, and the existing check keeps them whole.
--   * A job is the origin of at most one revision (a unique index).
--   * A revision's origin is a job asked for by the revision's author (a
--     trigger on insert). A job that isn't on the revision's board is left
--     to the foreign key, which refuses it.
--   * A job given its revision after it started names a revision whose
--     origin is that job (the same trigger as above). The job's foreign key
--     to its revision (migration 0024) already makes the wording come first
--     in the save's transaction, so this is checked when the job is updated.
--
-- The kinds of job, the note's 200 characters, and the names of the counts
-- are the app's to check, not the database's (Q24).
--
-- Additive, so the code already running keeps working (AGENTS.md rule 7):
-- it never reads the new columns, every new column is empty on the rows that
-- exist, and the new key only adds an index.

alter table ai_job add constraint ai_job_board_key unique (board_id, id);

alter table ai_job add column argument_id text;
alter table ai_job add column option_id text;
alter table ai_job add column focus text;
alter table ai_job add column draft_counts jsonb;
alter table ai_job add constraint ai_job_argument_on_board foreign key (board_id, argument_id) references argument (board_id, id);
alter table ai_job add constraint ai_job_option_on_board foreign key (board_id, option_id) references option (board_id, id);

-- A person's running draft of one row, which a start looks for.
create index ai_job_argument on ai_job (asked_by, argument_id) where argument_id is not null;

alter table version_revision add column origin_job text;
alter table version_revision add constraint version_revision_origin_on_board foreign key (board_id, origin_job) references ai_job (board_id, id);

create function version_revision_origin_set_once() returns trigger language plpgsql as $$
begin
  if new.origin_job is distinct from old.origin_job then
    raise exception 'A revision''s origin is set when it is added and never changed' using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger version_revision_origin_set_once before update on version_revision
  for each row execute function version_revision_origin_set_once();

create unique index version_revision_origin_once on version_revision (origin_job) where origin_job is not null;

create function version_revision_origin_asker() returns trigger language plpgsql as $$
declare
  asker text;
begin
  if new.origin_job is not null then
    select asked_by into asker from ai_job where board_id = new.board_id and id = new.origin_job;
    if found and asker is distinct from new.created_by then
      raise exception 'A revision''s origin must be a job asked for by the revision''s author' using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;

create trigger version_revision_origin_asker before insert on version_revision
  for each row execute function version_revision_origin_asker();

create function ai_job_draft_set_once() returns trigger language plpgsql as $$
begin
  if old.version_id is not null and (new.version_id is distinct from old.version_id or new.rev is distinct from old.rev) then
    raise exception 'A job''s revision is set once and never changed' using errcode = 'check_violation';
  end if;
  if old.version_id is null and new.version_id is not null and not exists (
    select 1 from version_revision r
    where r.board_id = new.board_id and r.version_id = new.version_id and r.rev = new.rev and r.origin_job = new.id
  ) then
    raise exception 'A job given its revision after it started names a revision whose origin is that job' using errcode = 'check_violation';
  end if;
  if new.focus is not null and new.focus is distinct from old.focus then
    raise exception 'A job''s note can only be cleared' using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger ai_job_draft_set_once before update on ai_job
  for each row execute function ai_job_draft_set_once();

-- The service: starts a draft for its argument or option with its note,
-- clears the note, records what the draft read, and names the wording it
-- posted.
grant insert (argument_id, option_id, focus) on ai_job to steelman_app;
grant update (focus, draft_counts, version_id, rev) on ai_job to steelman_app;
