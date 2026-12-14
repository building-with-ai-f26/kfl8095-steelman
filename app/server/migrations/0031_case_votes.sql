-- The two votes on a side's whole case (B-10, B-08, M5-2; plans/build-plan.md,
-- "M5. Votes on a side's whole case").
--
-- "I agree with this case" (the thumbs-up) and "Are the strongest arguments
-- for the case represented here?" (Yes or No, only on the side the reader
-- agrees with) are one row per person per steelman. That is the whole rule the database holds (invariant 1,
-- plans/architecture.md §2): a reader agrees with one side at a time, the
-- answer belongs to that side, and agreeing with another side replaces the
-- row. Taking the thumbs-up back deletes the row, and the answer with it.
--
-- strongest   true for Yes, false for No, null when not answered.
--
-- Who may vote, refusing an answer from someone who doesn't agree, and
-- refusing a deleted side are the service's to check (Q24).
--
-- An option caches its three totals, kept in the same transaction as each
-- vote, as an argument's importance is (migration 0003).
--
-- Additive, so the code already running keeps working (AGENTS.md rule 7): it
-- never reads the new table or columns, and the counts start at zero.

create table case_vote (
  board_id    text not null references board (id),
  account_id  text not null references account (id),
  option_id   text not null,
  strongest   boolean,
  agreed_at   timestamptz not null,
  answered_at timestamptz,
  primary key (board_id, account_id),
  foreign key (board_id, option_id) references option (board_id, id)
);
create trigger case_vote_change_number before insert or update or delete on case_vote
  for each row execute function require_change_number();

-- How many people agree with the side, and how many of them answered Yes and No.
alter table option add column agree_voters integer not null default 0;
alter table option add column strongest_yes integer not null default 0;
alter table option add column strongest_no integer not null default 0;

-- The service adds, changes, and takes back a vote (invariant 1), and keeps the
-- option's counts. Its update right on option covers every column already;
-- the three are named so the grant says what the votes need.
grant select, insert, update, delete on case_vote to steelman_app;
grant update (agree_voters, strongest_yes, strongest_no) on option to steelman_app;

-- Deleting an account deletes the person's rows and recounts the sides they
-- were counted on (M5-4 writes that code). It may stamp the option already
-- (migration 0009).
grant select, delete on case_vote to steelman_account_deletion;
grant update (agree_voters, strongest_yes, strongest_no) on option to steelman_account_deletion;
