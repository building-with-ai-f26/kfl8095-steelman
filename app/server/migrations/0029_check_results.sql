-- The evidence check's tables (K-02, M-07, M4e-2; plans/ai-buildout.md §4,
-- "Data" and "How AI output joins the board", and §8).
--
-- source_snapshot   What the fetcher saw of one source: the link asked for,
--                   the final address, the time, the status, the content
--                   type, the size, whether it was read and the reason word
--                   when it wasn't, the hash of the text, and the text. The
--                   text is kept for 30 days and then cleared by the daily
--                   job, which keeps the hash. A snapshot belongs to the
--                   source, not to a wording, so a later check of the same
--                   source within 30 days can reuse it.
-- ai_result         One finished check, keyed by its job: the wording's
--                   revision by the three-part key, the verdict word, how
--                   many sources it was given and how many it couldn't read,
--                   the model, the prompt's fingerprint, the time, and the
--                   board's change number it was saved under.
-- ai_result_source  One row for each source the check was given, in order:
--                   the source, the snapshot read (none when it wasn't
--                   fetched), the outcome word, the reason word for a source
--                   not read, and the quote, basis, and limits.
-- ai_job            Gains a unique key on its ID, board, and revision, so a
--                   result can point at its own job's revision.
--
-- A result never stores the prompt, the model's whole reply, a source's text
-- (only the snapshot holds it), or anything about the asker beyond the job's
-- account.
--
-- What the database holds true:
--   * A result belongs to one job and to that job's revision: its key is the
--     job, and the job, board, wording, and revision together must be the
--     job's own.
--   * A result is saved under the board's next change number, as every write
--     to a board is (invariant 9), and so are its sources.
--   * A result's sources and their snapshots are on the result's board, and
--     a snapshot named is a snapshot of that very source.
--   * The app's role can delete a result and its sources but never change
--     them (it has no update right on either).
--   * A snapshot's only change is clearing its text (a trigger, for every
--     role). The app's role may update the text column alone, and can't
--     delete a snapshot.
--
-- The verdict words (supports, partly, doesnt, unread), the outcome words
-- (supports, partly, doesnt, not_enough, dead_link, not_read, unavailable,
-- quote_dropped), the reason words, the 60,000-byte cap on the text, and the
-- lengths of the quote, basis, and limits are the app's to check, not the
-- database's (Q24). Times come from the app's clock, never the database's.
--
-- Erasing (§4, rule 3): deleting a wording deletes its results in the same
-- transaction (writing.ts deleteWording), and the sources' rows go with each
-- result. Deleting a board with its owner's account deletes its results and
-- snapshots (account.ts deleteBoard). A wording's deletion keeps the board's
-- snapshots, because sources belong to the board.
--
-- Additive, so the code already running keeps working (AGENTS.md rule 7): it
-- never reads the new tables, and the new key on ai_job only adds an index.

alter table ai_job add constraint ai_job_revision_key unique (id, board_id, version_id, rev);

create table source_snapshot (
  id              bigint generated always as identity primary key,
  board_id        text not null references board (id),
  source_id       text not null,
  asked_url       text not null,
  -- Null when no answer came back.
  final_url       text,
  fetched_at      timestamptz not null,
  status          integer,
  content_type    text,
  size_bytes      integer,
  read            boolean not null,
  not_read_reason text,
  -- Null when nothing was read.
  text_hash       text,
  -- Cleared 30 days after fetched_at by the daily job.
  text            text,
  unique (board_id, source_id, id),
  foreign key (board_id, source_id) references source (board_id, id)
);

-- A source's latest snapshot, for reuse within 30 days.
create index source_snapshot_source on source_snapshot (board_id, source_id, fetched_at);
-- The daily job's sweep over text still kept.
create index source_snapshot_text_kept on source_snapshot (fetched_at) where text is not null;

create function source_snapshot_only_clears() returns trigger language plpgsql as $$
begin
  if to_jsonb(new) - 'text' is distinct from to_jsonb(old) - 'text'
     or (new.text is not null and new.text is distinct from old.text) then
    raise exception 'A snapshot''s only change is clearing its text' using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger source_snapshot_only_clears before update on source_snapshot
  for each row execute function source_snapshot_only_clears();

create table ai_result (
  job_id             text primary key references ai_job (id),
  board_id           text not null references board (id),
  version_id         text not null,
  rev                integer not null,
  verdict            text not null,
  sources_given      integer not null,
  sources_unread     integer not null,
  model              text not null,
  prompt_fingerprint text not null,
  created_at         timestamptz not null,
  -- The board's change number the result was saved under.
  changed_seq        bigint not null,
  unique (board_id, job_id),
  foreign key (board_id, version_id, rev) references version_revision (board_id, version_id, rev),
  foreign key (job_id, board_id, version_id, rev) references ai_job (id, board_id, version_id, rev)
);

-- A wording's results, for the read path and for deleting a wording.
create index ai_result_wording on ai_result (board_id, version_id, rev);

-- Only on insert: a result is never changed, and its deletion runs inside a
-- write that has already taken the number.
create trigger ai_result_stamp before insert on ai_result
  for each row execute function require_stamp();

create table ai_result_source (
  job_id          text not null,
  board_id        text not null references board (id),
  position        integer not null,
  source_id       text not null,
  snapshot_id     bigint,
  outcome         text not null,
  not_read_reason text,
  quote           text,
  basis           text,
  limits          text,
  primary key (job_id, position),
  foreign key (board_id, job_id) references ai_result (board_id, job_id) on delete cascade,
  foreign key (board_id, source_id) references source (board_id, id),
  foreign key (board_id, source_id, snapshot_id) references source_snapshot (board_id, source_id, id)
);

create trigger ai_result_source_change_number before insert on ai_result_source
  for each row execute function require_change_number();

-- The service: saves snapshots and results, reads them, clears a snapshot's
-- text, and deletes a wording's results. Nothing else.
grant select on source_snapshot, ai_result, ai_result_source to steelman_app;
grant insert (board_id, source_id, asked_url, final_url, fetched_at, status, content_type, size_bytes, read, not_read_reason, text_hash, text) on source_snapshot to steelman_app;
grant update (text) on source_snapshot to steelman_app;
grant insert (job_id, board_id, version_id, rev, verdict, sources_given, sources_unread, model, prompt_fingerprint, created_at, changed_seq) on ai_result to steelman_app;
grant insert (job_id, board_id, position, source_id, snapshot_id, outcome, not_read_reason, quote, basis, limits) on ai_result_source to steelman_app;
grant delete on ai_result, ai_result_source to steelman_app;

-- Account deletion: a board nobody else can open is deleted with its
-- results and snapshots.
grant select (board_id, job_id) on ai_result to steelman_account_deletion;
grant select (board_id, job_id) on ai_result_source to steelman_account_deletion;
grant select (board_id) on source_snapshot to steelman_account_deletion;
grant delete on ai_result, ai_result_source, source_snapshot to steelman_account_deletion;
