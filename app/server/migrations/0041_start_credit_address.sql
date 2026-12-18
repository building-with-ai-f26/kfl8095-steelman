-- The free credits go to each email address once, ever (K-04, M-07; the
-- builder's decision of December 18, 2026: "The free credit limit should
-- really just be 25. Deleting and re-creating an account shouldn't give
-- more."). Deleting an account erases its email, so without this a person
-- could delete their account and sign up again with the same address for 25
-- more.
--
-- One row for each address that has had its free credits: a keyed one-way
-- hash of the address in its one form (trimmed, Unicode NFKC, lower case, as
-- the account's unique index compares them; no Gmail dot or plus rules), and
-- the day. The key is the service's sign-in secret, so the hash can't be
-- worked out, or checked against a guessed address, without it. The row names
-- no account, and it holds a day rather than a time, so it can't be matched to
-- the account's ledger row by the moment both were written.
--
-- The service adds a row in the transaction that gives the credits
-- (server/src/credits.ts) and never changes or deletes one. Delete account
-- leaves it, because that row is what stops a second grant: the role that
-- deletes an account (0009) gets no right to the table at all.
--
-- The accounts already here get no row from this migration, because the
-- migration doesn't hold the secret. The service adds an account's row when
-- it next makes or renews a session for it (about once a day while it is
-- used). An account deleted before then, or before this change, has no row,
-- so its address can get the credits once more.
--
-- Additive, so the code already running keeps working (AGENTS.md rule 7).

create table start_credit_address (
  address_hash text primary key,
  given_on     date not null
);

grant select, insert on start_credit_address to steelman_app;
