-- What account deletion may do to purchases and refunds (K-04, M4d-6;
-- plans/ai-buildout.md §7, "Expiry and refunds").
--
-- Delete account refunds what is unused of each of the person's paid,
-- undisputed purchases whose credits haven't expired, in the transaction
-- that erases the account and before the write-off. For each one it reads
-- the purchase and its earlier refunds, adds a 'reversal' ledger row that
-- names the purchase, and adds a credit_refund row that is 'asked' and
-- started by 'deletion'. The service sends the refund to Stripe after the
-- commit, as the app's own role, so the deletion role never reads Stripe's
-- IDs and never moves a refund on.
--
-- The least it needs, column by column:
--   credit_purchase  reads the purchase's ID, buyer, credits, cents, state,
--                    and its three times (paid, disputed, credits expire).
--   credit_refund    reads each earlier refund's purchase, cents, and state,
--                    to keep a refund under what Stripe still holds; adds a
--                    refund row without Stripe's IDs or a returned_by.
--   credit_ledger    adds a row that names its purchase (it could already
--                    add the other columns, 0023 and 0024).
--
-- No new table, column, or rule. Additive, so the code already running keeps
-- working (AGENTS.md rule 7): it never uses these grants.

grant select (id, buyer, credits, cents, state, paid_at, disputed_at, credits_expire_at) on credit_purchase to steelman_account_deletion;
grant select (purchase_id, cents, state) on credit_refund to steelman_account_deletion;
grant insert (id, purchase_id, credits, cents, started_by, state, taken_by, created_at, updated_at) on credit_refund to steelman_account_deletion;
grant insert (purchase_id) on credit_ledger to steelman_account_deletion;
