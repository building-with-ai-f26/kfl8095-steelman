-- Reports on comments (J-01, D-01; the class simulation of December 17), as
-- migration 0010 said they would come: their own table beside `report`,
-- which is keyed by wording. Someone who can read a board flags someone
-- else's comment as spam, abusive, off-topic, or something else. Editors and
-- the owner see how many open reports a comment has and why, never who.
--
-- One report per person per comment, like a wording's: reporting again
-- replaces the reason, and withdrawing marks it withdrawn, so a report made
-- again later reuses the row. Reasons are words the service checks (Q24).
-- Hiding or deleting the comment resolves its open reports (resolved_at,
-- resolved_by, resolved_how "hidden" or "deleted"). There is no note: the comment itself is short and in view.
--
-- A report isn't board content and isn't in the change log: the table is the
-- only place that links a person to it. It is deleted with the reporter's
-- account, and with the board when the board is erased (architecture §2).
--
-- Additive, so the code already running keeps working (AGENTS.md rule 7).

create table comment_report (
  board_id     text not null references board (id),
  comment_id   text not null,
  reporter_id  text not null references account (id),
  reason       text not null,
  reported_at  timestamptz not null,
  withdrawn_at timestamptz,
  resolved_at  timestamptz,
  resolved_by  text references account (id),
  resolved_how text,
  -- The board's change number when it was last reported, withdrawn, or
  -- resolved. Only a moderator's request for changes, or the reporter's own,
  -- reads it, so a report doesn't show itself to anyone else.
  changed_seq  bigint not null,
  primary key (comment_id, reporter_id),
  foreign key (board_id, comment_id) references comment (board_id, id)
);

-- "Whose reports are these?", for Download your data and account deletion.
create index comment_report_reporter on comment_report (reporter_id);
-- "Which reports changed since change N?", for a poll.
create index comment_report_changes on comment_report (board_id, changed_seq);

grant select, insert, update on comment_report to steelman_app;

-- Account deletion: a reporter's reports go with them; a moderator's
-- resolutions are credited to the deleted-account stand-in; and open reports
-- on the comments it erases are resolved as deleted.
grant select, delete on comment_report to steelman_account_deletion;
grant update (resolved_at, resolved_by, resolved_how, changed_seq) on comment_report to steelman_account_deletion;
