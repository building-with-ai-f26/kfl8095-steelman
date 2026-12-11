-- A purchase's credits expire once (K-04, M4d-5; plans/ai-buildout.md §7,
-- "Expiry and refunds").
--
-- The daily job writes one ledger row with the reason 'expiry' for what is
-- left of a purchase whose credits_expire_at has passed. It checks for an
-- earlier one under the person's credit account lock, and this index makes
-- the database hold it too: a purchase has at most one expiry row, so two
-- daily runs at once can't both write one. The index names that one word
-- only to tie it to the purchase, as credit_ledger_one_purchase (0025) does.
--
-- No new grants: the app's role already adds ledger rows with a purchase_id
-- (0025). Additive, so the code already running keeps working (AGENTS.md
-- rule 7): it writes no expiry rows.

create unique index credit_ledger_one_expiry on credit_ledger (purchase_id) where reason = 'expiry';
