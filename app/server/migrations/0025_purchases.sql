-- A purchase of credits (K-04, M4d-3; plans/ai-buildout.md §4, "Data", and
-- §7, "Payments").
--
-- credit_purchase  One row each time a person starts to buy a pack: who buys
--                  it, the pack, its credits and cents, the price list's
--                  version, Stripe's Checkout session and payment, the state,
--                  and its times, among them when its credits expire.
-- credit_ledger.purchase_id  The purchase a ledger row is for: the row that
--                  adds its credits, and later the rows that take them back.
--
-- What the database holds true:
--   * A Stripe Checkout session belongs to at most one purchase, and so does
--     a Stripe payment (both unique).
--   * A purchase adds its credits with at most one ledger row: one row with
--     the reason 'purchase' for a purchase. The index names that one word
--     only to tie it to the purchase, as ai_job's checks name two states.
--   * The app's role writes a purchase once and can't change who bought it,
--     the pack, the credits, the cents, the list's version, or when it
--     started, and it can't delete one. It may change only the state,
--     Stripe's two IDs, and the later times (column-level grants below).
--
-- The states (started, paid, expired), the packs, and what a price may be
-- are words and numbers the app checks, not the database (Q24). A purchase's
-- ID is made by the app (ids.itemId()), because Stripe is told it: it is the
-- session's client_reference_id and the request's idempotency key. Times
-- come from the app's clock, never the database's.
--
-- Additive, so the code already running keeps working (AGENTS.md rule 7): it
-- never reads the new table or the new column.

create table credit_purchase (
  id                 text primary key,
  buyer              text not null references account (id),
  pack               text not null,
  credits            integer not null,
  cents              integer not null,
  price_version      text not null,
  -- Null until Stripe answers with the session (M4d-3) and the payment (M4d-4).
  stripe_session     text unique,
  stripe_payment     text unique,
  state              text not null,
  created_at         timestamptz not null,
  -- When Stripe said the payment went through, when an unpaid session expired,
  -- and when the purchase's credits expire (M4d-5).
  paid_at            timestamptz,
  expired_at         timestamptz,
  credits_expire_at  timestamptz
);

-- A person's purchases, newest first, and the hourly limit's count.
create index credit_purchase_buyer on credit_purchase (buyer, created_at);

alter table credit_ledger add column purchase_id text references credit_purchase (id);
-- At most one row adds a purchase's credits.
create unique index credit_ledger_one_purchase on credit_ledger (purchase_id) where reason = 'purchase';
-- A purchase's rows, for its refunds and reversals (M4d-4 to M4d-6).
create index credit_ledger_purchase on credit_ledger (purchase_id) where purchase_id is not null;

-- The service: reads purchases, writes one as started, and then moves it on.
grant select on credit_purchase to steelman_app;
grant insert (id, buyer, pack, credits, cents, price_version, state, created_at) on credit_purchase to steelman_app;
grant update (state, stripe_session, stripe_payment, paid_at, expired_at, credits_expire_at) on credit_purchase to steelman_app;
grant insert (purchase_id) on credit_ledger to steelman_app;

-- Account deletion gets nothing new here: a person's purchases stay under
-- their erased account, as their ledger rows do, and deleting an account
-- refunds nothing (its write-off takes bought credits too).
