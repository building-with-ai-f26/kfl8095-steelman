-- Stripe's events and the credits taken back for money (K-04, M4d-4;
-- plans/ai-buildout.md §4, "Credits, step by step", and decision record 008).
--
-- stripe_event   One row for each of Stripe's events that changed something
--                here: Stripe's event ID, its type, and when it came.
-- credit_refund  One row each time a purchase's credits are taken back for
--                money: a refund, a dispute, or (M4d-6) a refund the person
--                asks for or one made for a payment that came after its
--                account was deleted. It holds
--                the purchase, the credits taken, the cents, Stripe's refund
--                ID or dispute ID, who started it, its state, the ledger row
--                that took the credits, the row that gave them back (a
--                dispute won), and its times.
-- credit_purchase.disputed_at  When a dispute was opened on the purchase's
--                payment. M4d-6's Refund button refuses a disputed purchase.
--
-- What the database holds true:
--   * Each of Stripe's events is written at most once (the key).
--   * A Stripe refund is recorded at most once, and so is a Stripe dispute
--     (both unique).
--
-- Who started a refund (person, stripe, dispute, or deletion) and its state
-- are words the app checks, not the database (Q24). A refund moves from
-- asked (written by the app, not yet answered by Stripe; M4d-6) to sent, or
-- to failed when Stripe refuses it and the credits come back. One that
-- Stripe started is written as sent. A dispute is open until it is won. A
-- refund's ID is made by the app (ids.itemId()), because M4d-6 tells Stripe
-- it as the request's idempotency key. Times come from the app's clock.
--
-- Additive, so the code already running keeps working (AGENTS.md rule 7): it
-- never reads the two new tables or the new column.

create table stripe_event (
  id           text primary key,
  type         text not null,
  received_at  timestamptz not null
);

create table credit_refund (
  id                  text primary key,
  purchase_id         text not null references credit_purchase (id),
  -- The credits taken back, which may be none when the purchase had nothing left.
  credits             integer not null,
  cents               integer not null,
  -- Stripe's refund (re_) or dispute (du_) this is for. A refund the app asks for has none until Stripe answers.
  stripe_refund       text unique,
  stripe_dispute      text unique,
  started_by          text not null,
  state               text not null,
  -- The reversal row that took the credits, and the adjustment row that gave them back.
  taken_by            bigint references credit_ledger (id),
  returned_by         bigint references credit_ledger (id),
  created_at          timestamptz not null,
  updated_at          timestamptz not null
);

-- A purchase's refunds and disputes, to work out what is left of it.
create index credit_refund_purchase on credit_refund (purchase_id);

alter table credit_purchase add column disputed_at timestamptz;

-- The service: writes each event once, writes refunds, and moves a refund on.
grant select on stripe_event, credit_refund to steelman_app;
grant insert (id, type, received_at) on stripe_event to steelman_app;
grant insert (id, purchase_id, credits, cents, stripe_refund, stripe_dispute, started_by, state, taken_by, created_at, updated_at) on credit_refund to steelman_app;
grant update (stripe_refund, state, returned_by, updated_at) on credit_refund to steelman_app;
grant update (disputed_at) on credit_purchase to steelman_app;

-- Account deletion gets nothing here: deleting an account refunds nothing.
