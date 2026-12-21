// The service's connection to Postgres, through Kysely (a typed query
// builder: the SQL stays visible, and the compiler checks column names).
//
// The types below describe the tables in server/migrations. They are written
// by hand; when a migration changes a table, change its type here too.

import { Kysely, PostgresDialect } from "kysely";
import type { ColumnType, Generated, Transaction } from "kysely";
import pg from "pg";

/** Postgres returns bigint as text, so JavaScript never rounds it. Change numbers are read through Number(). */
type BigIntColumn = ColumnType<string, number | string, number | string>;

export interface Database {
  account: {
    id: string;
    /** Null until the person picks one, after their first sign-in. */
    username: string | null;
    email: ColumnType<string | null, string | null | undefined, string | null>;
    email_verified: ColumnType<boolean, boolean | undefined, boolean>;
    name: ColumnType<string, string | undefined, string>;
    image: ColumnType<string | null, string | null | undefined, string | null>;
    created_at: Date;
    updated_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
    deleted_at: Date | null;
    /** When the account was first shown the tour (L-02; migration 0011). Null until then. */
    tour_seen_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
    /** When the builder suspended the account (J-06; migration 0021). Null when it isn't suspended. */
    suspended_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
    /** The person's own AI switch (K-04, M4b-1; migration 0022): on unless they turned it off. */
    ai_on: Generated<boolean>;
    /** Whether the account was given its starter steelman (M-09; migration 0037), so it is given once. */
    starter_given: Generated<boolean>;
    /** Whether Steelman emails them once a day about replies, and about steelmen closing soon (L-07, M3e-5; migration 0034): on unless they turned it off. */
    email_replies: Generated<boolean>;
    email_closing: Generated<boolean>;
    /** Replies after this time are still to be emailed (L-07, M3e-6; migration 0035). Null until a daily run first sees them. */
    replies_through: ColumnType<Date | null, Date | null | undefined, Date | null>;
    /** When a daily run claimed their last daily email (M3e-6; migration 0035). */
    digest_sent_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
  };
  /** A changed username's old name, kept from others until ends_at (L-04; migration 0015). */
  username_hold: { old_name: string; account_id: string; ends_at: Date };
  /** An invitation by email nobody has taken up yet (H-01, M3e-1; migration 0033): the address in its one form, and the role it gives. */
  invite: { id: string; board_id: string; email: string; role: string; invited_by: string; invited_at: Date };
  /** A group of people, such as a class pod (G-03; migration 0016). Set deleted_at when it was deleted with its Owner's account; its text is erased. */
  space: {
    id: string;
    name: string;
    about: string;
    /** One of the six pale canvases or the twenty gradients (SPACE_CANVASES). */
    canvas: string;
    /** "private" until M3d-20 adds "public". */
    visibility: string;
    created_by: string;
    created_at: Date;
    deleted_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
    /** The space's AI switch, off until its Owner or an Admin turns it on, and the two features it allows, both on (K-04, M4b-1; migration 0022). */
    ai_on: Generated<boolean>;
    ai_checks: Generated<boolean>;
    ai_drafts: Generated<boolean>;
  };
  /**
   * A person's role in a space: "owner", "admin", or "member" (G-04; migration 0016), and how they came in:
   * "invite" when added by name, "join" when they joined by themselves (migration 0019).
   */
  space_member: { space_id: string; account_id: string; role: string; joined_via: string; joined_at: Date };
  /** One row per change to a space or its members, holding IDs and keywords only (migration 0016). */
  space_change: {
    id: ColumnType<string, never, never>;
    space_id: string;
    at: Date;
    actor_id: string;
    kind: string;
    before: ColumnType<unknown, string | undefined, never>;
    after: ColumnType<unknown, string | undefined, never>;
  };
  /**
   * A person's credits (K-04; migration 0023), made the first time they move. The balance moves only when a ledger row
   * is added, so the app never writes it; the app locks the row by setting updated_at.
   */
  credit_account: { account_id: string; balance: ColumnType<number, never, never>; created_at: Date; updated_at: Date };
  /**
   * One movement of a person's credits (K-04; migration 0023), never changed or deleted. The amount is signed and never
   * zero. The reason is one of CreditReason (credits.ts). refund_of names the spend a refund gives back.
   */
  credit_ledger: {
    id: ColumnType<string, never, never>;
    account_id: string;
    amount: number;
    reason: string;
    caused_by: ColumnType<string | null, string | null | undefined, never>;
    note: ColumnType<string | null, string | null | undefined, never>;
    refund_of: ColumnType<string | null, string | null | undefined, never>;
    /** The job a spend or a refund is for (migration 0024). */
    job_id: ColumnType<string | null, string | null | undefined, never>;
    /** The purchase a row is for (migration 0025): the row that adds its credits, at most one, and those that take them back. */
    purchase_id: ColumnType<string | null, string | null | undefined, never>;
    at: Date;
  };
  /**
   * An email address that has had its free credits (K-04, M-07; migration 0041), as a keyed one-way hash
   * (startCreditAddress in credits.ts), and the day, written as YYYY-MM-DD. It names no account, and it is never
   * changed or deleted, Delete account included.
   */
  start_credit_address: { address_hash: string; given_on: ColumnType<Date, string, never> };
  /**
   * One time a person started to buy a pack of credits (K-04, M4d-3; migration 0025). The buyer, the pack, its credits
   * and cents, the list's version, and the start time are written once and never changed. The state is one of
   * PurchaseState (payments/purchases.ts). Stripe's session and payment IDs are each unique.
   */
  credit_purchase: {
    id: ColumnType<string, string, never>;
    buyer: ColumnType<string, string, never>;
    pack: ColumnType<string, string, never>;
    credits: ColumnType<number, number, never>;
    cents: ColumnType<number, number, never>;
    price_version: ColumnType<string, string, never>;
    stripe_session: ColumnType<string | null, never, string>;
    stripe_payment: ColumnType<string | null, never, string>;
    state: string;
    created_at: ColumnType<Date, Date, never>;
    paid_at: ColumnType<Date | null, never, Date>;
    expired_at: ColumnType<Date | null, never, Date>;
    credits_expire_at: ColumnType<Date | null, never, Date>;
    /** When a dispute was opened on the purchase's payment (migration 0026). */
    disputed_at: ColumnType<Date | null, never, Date>;
  };
  /** One of Stripe's events that changed something here, written once (K-04, M4d-4; migration 0026). */
  stripe_event: {
    id: ColumnType<string, string, never>;
    type: ColumnType<string, string, never>;
    received_at: ColumnType<Date, Date, never>;
  };
  /**
   * One time a purchase's credits were taken back for money (K-04, M4d-4; migration 0026): a refund or a dispute. Who
   * started it is one of RefundStarter and its state one of RefundState (payments/webhook.ts). Stripe's refund and
   * dispute IDs are each unique. What it was for never changes; its Stripe refund ID, state, and the row that gave the
   * credits back may.
   */
  credit_refund: {
    id: ColumnType<string, string, never>;
    purchase_id: ColumnType<string, string, never>;
    credits: ColumnType<number, number, never>;
    cents: ColumnType<number, number, never>;
    stripe_refund: ColumnType<string | null, string | null | undefined, string>;
    stripe_dispute: ColumnType<string | null, string | null | undefined, never>;
    started_by: ColumnType<string, string, never>;
    state: string;
    taken_by: ColumnType<string | null, string | null | undefined, never>;
    returned_by: ColumnType<string | null, never, string>;
    created_at: ColumnType<Date, Date, never>;
    updated_at: Date;
  };
  /**
   * One AI action (K-04, K-02; migration 0024). Its state is one of JobState (runner/jobs.ts). The revision, when it has
   * one, is the wording's three-part key with board_id. claimed_at is set once. Money columns are numeric, which reads
   * back as a string. A draft (migration 0030) names its argument or option, carries the asker's note until it is
   * cleared, records what it read as numbers, and may be given its revision once, from empty.
   */
  ai_job: {
    id: ColumnType<string, string, never>;
    kind: ColumnType<string, string, never>;
    board_id: ColumnType<string, string, never>;
    version_id: ColumnType<string | null, string | null | undefined, string>;
    rev: ColumnType<number | null, number | null | undefined, number>;
    argument_id: ColumnType<string | null, string | null | undefined, never>;
    option_id: ColumnType<string | null, string | null | undefined, never>;
    focus: ColumnType<string | null, string | null | undefined, null>;
    draft_counts: ColumnType<Record<string, number> | null, never, string | null>;
    asked_by: ColumnType<string, string, never>;
    price: ColumnType<number, number, never>;
    price_version: ColumnType<string, string, never>;
    spend_entry: ColumnType<string | null, never, string>;
    cost_usd: ColumnType<string | null, never, string | number>;
    cost_cap_usd: ColumnType<string, string | number, never>;
    model: ColumnType<string | null, never, string>;
    prompt_version: ColumnType<string | null, string | null | undefined, never>;
    state: string;
    ended_reason: ColumnType<string | null, never, string>;
    step: ColumnType<string | null, never, string>;
    created_at: ColumnType<Date, Date, never>;
    claimed_at: ColumnType<Date | null, never, Date>;
    ended_at: ColumnType<Date | null, never, Date>;
    /** What the job's model calls used (migration 0032), set once when its run ends, and empty when no call reported any. */
    input_tokens: ColumnType<number | null, never, number>;
    output_tokens: ColumnType<number | null, never, number>;
    searches: ColumnType<number | null, never, number>;
  };
  /**
   * A kind's price from a weekly reprice, a pause, or a resume (K-04, M4j-4; migration 0032). The app adds rows and
   * never changes or deletes one. The reason is one of PriceReason (payments/current-price.ts). The ID is the
   * database's, and money and the multiple are numeric, so they read back as strings.
   */
  ai_price: {
    id: ColumnType<string, never, never>;
    kind: ColumnType<string, string, never>;
    credits: ColumnType<number, number, never>;
    cost_cap_usd: ColumnType<string, string | number, never>;
    effective_at: ColumnType<Date, Date, never>;
    multiple: ColumnType<string | null, string | number | null, never>;
    reason: ColumnType<string, string, never>;
    paused: ColumnType<boolean, boolean, never>;
    created_at: ColumnType<Date, Date, never>;
  };
  /**
   * What the fetcher saw of one source (K-02, M-07; migration 0029). Its only change is clearing its text, which the
   * daily job does 30 days after fetched_at, keeping the hash. The ID is the database's, so it reads back as a string.
   */
  source_snapshot: {
    id: ColumnType<string, never, never>;
    board_id: ColumnType<string, string, never>;
    source_id: ColumnType<string, string, never>;
    asked_url: ColumnType<string, string, never>;
    final_url: ColumnType<string | null, string | null | undefined, never>;
    fetched_at: ColumnType<Date, Date, never>;
    status: ColumnType<number | null, number | null | undefined, never>;
    content_type: ColumnType<string | null, string | null | undefined, never>;
    size_bytes: ColumnType<number | null, number | null | undefined, never>;
    read: ColumnType<boolean, boolean, never>;
    not_read_reason: ColumnType<string | null, string | null | undefined, never>;
    text_hash: ColumnType<string | null, string | null | undefined, never>;
    text: ColumnType<string | null, string | null | undefined, null>;
  };
  /**
   * One finished evidence check, keyed by its job and on that job's own revision (K-02; migration 0029). Saved under
   * the board's change number, and deleted, never changed. The verdict is supports, partly, doesnt, or unread.
   */
  ai_result: {
    job_id: ColumnType<string, string, never>;
    board_id: ColumnType<string, string, never>;
    version_id: ColumnType<string, string, never>;
    rev: ColumnType<number, number, never>;
    verdict: ColumnType<string, string, never>;
    sources_given: ColumnType<number, number, never>;
    sources_unread: ColumnType<number, number, never>;
    model: ColumnType<string, string, never>;
    prompt_fingerprint: ColumnType<string, string, never>;
    created_at: ColumnType<Date, Date, never>;
    changed_seq: ColumnType<string, number | string, never>;
  };
  /**
   * One source a check was given, in order (K-02; migration 0029). The snapshot is a snapshot of this source, or null
   * when it wasn't fetched. The outcome is supports, partly, doesnt, not_enough, dead_link, not_read, unavailable, or
   * quote_dropped.
   */
  ai_result_source: {
    job_id: ColumnType<string, string, never>;
    board_id: ColumnType<string, string, never>;
    position: ColumnType<number, number, never>;
    source_id: ColumnType<string, string, never>;
    snapshot_id: ColumnType<string | null, number | string | null | undefined, never>;
    outcome: ColumnType<string, string, never>;
    not_read_reason: ColumnType<string | null, string | null | undefined, never>;
    quote: ColumnType<string | null, string | null | undefined, never>;
    basis: ColumnType<string | null, string | null | undefined, never>;
    limits: ColumnType<string | null, string | null | undefined, never>;
  };
  /** A person an Admin or the Owner removed from a space, kept out until invited back (G-04, G-07; migration 0020). */
  space_block: { space_id: string; account_id: string; blocked_by: string; at: Date };
  // Sign-in's own tables (migration 0007). Better Auth reads and writes
  // these; the service's own code uses only sent_email.
  "sign_in.session": { id: string; account_id: string; token: string; expires_at: Date; created_at: Date; updated_at: Date };
  "sign_in.sign_in_method": { id: string; account_id: string; provider: string; provider_subject: string; created_at: Date; updated_at: Date };
  "sign_in.sign_in_code": { id: string; identifier: string; value: string; expires_at: Date; created_at: Date; updated_at: Date };
  "sign_in.sent_email": { address_hash: string; sent_at: Date };
  board: {
    id: string;
    question: string;
    /** The Owner's context under the question, or null for none (I-09, M7-2; migration 0039). Emptied when the steelman is erased. */
    question_context: ColumnType<string | null, string | null | undefined, string | null>;
    created_by: string;
    created_at: Date;
    closed_at: Date | null;
    /** The moment the Owner set the board to close (migration 0013), or null. */
    closes_at: Date | null;
    tick_seconds: Generated<number>;
    last_seq: ColumnType<string, never, never>;
    /** "invited", "link", or "space", everyone in the board's space (migrations 0008 and 0017). */
    general_access: Generated<string>;
    /** The role the link gives: "viewer", "voter", or "contributor". */
    link_role: Generated<string>;
    /** Set when it is gone for everyone: its Owner deleted it (I-08), or it was erased, by the daily run or with its Owner's account (Q11; migration 0009). Once erased, its text is gone. */
    deleted_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
    /** When its Owner deleted it (I-08; migration 0038). It can be restored while its question is still there (deleted-boards.ts). */
    trashed_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
    /** The space the board is in, or null (G-05, M3d-18; migration 0017). */
    space_id: ColumnType<string | null, string | null | undefined, string | null>;
    /** The steelman's AI switch, off until its Owner turns it on (K-04, M4b-1; migration 0022). */
    ai_on: Generated<boolean>;
  };
  /** A person's role on a board, and whether they came by the link or were added by name (migration 0008). */
  board_member: { board_id: string; account_id: string; role: string; joined_via: string; joined_at: Date };
  option: {
    id: string;
    board_id: string;
    name: string;
    position: number;
    created_at: Date;
    deleted_at: Date | null;
    /** Cached from case_vote (migration 0031): how many people agree with the side, and how many of them answered Yes and No. */
    agree_voters: Generated<number>;
    strongest_yes: Generated<number>;
    strongest_no: Generated<number>;
    changed_seq: BigIntColumn;
  };
  argument: {
    id: string;
    board_id: string;
    option_id: string;
    created_by: string;
    created_at: Date;
    created_seq: BigIntColumn;
    merged_into: string | null;
    deleted_at: Date | null;
    importance: Generated<number>;
    importance_voters: Generated<number>;
    changed_seq: BigIntColumn;
  };
  version: {
    id: string;
    board_id: string;
    argument_id: string;
    author_id: string;
    created_at: Date;
    created_seq: BigIntColumn;
    current_rev: number;
    hidden_at: Date | null;
    hidden_by: string | null;
    hidden_reason: string | null;
    deleted_at: Date | null;
    articulation: Generated<number>;
    articulation_voters: Generated<number>;
    yes: Generated<number>;
    no: Generated<number>;
    changed_seq: BigIntColumn;
  };
  version_revision: {
    version_id: string;
    board_id: string;
    rev: number;
    wording: string | null;
    context: string | null;
    why: string;
    importance_votes_before: number | null;
    articulation_votes_before: number | null;
    created_by: string;
    created_at: Date;
    /** The AI job a draft's first revision came from (migration 0030), set when it is added and never changed. */
    origin_job: ColumnType<string | null, string | null | undefined, never>;
  };
  revision_source: { version_id: string; rev: number; source_id: string; board_id: string };
  comment: {
    id: string;
    board_id: string;
    option_id: string | null;
    version_id: string | null;
    parent_id: string | null;
    author_id: string;
    body: string | null;
    created_at: Date;
    resolved_at: Date | null;
    hidden_at: Date | null;
    hidden_by: string | null;
    hidden_reason: string | null;
    deleted_at: Date | null;
    changed_seq: BigIntColumn;
  };
  report: {
    board_id: string;
    version_id: string;
    reporter_id: string;
    reason: string;
    note: string;
    reported_at: Date;
    withdrawn_at: Date | null;
    resolved_at: Date | null;
    resolved_by: string | null;
    resolved_how: string | null;
    changed_seq: BigIntColumn;
  };
  /** A report on a comment (J-01, D-01; migration 0040), one per person per comment. */
  comment_report: {
    board_id: string;
    comment_id: string;
    reporter_id: string;
    reason: string;
    reported_at: Date;
    withdrawn_at: Date | null;
    resolved_at: Date | null;
    resolved_by: string | null;
    resolved_how: string | null;
    changed_seq: BigIntColumn;
  };
  source: {
    id: string;
    board_id: string;
    name: string;
    locator: string;
    finding: string;
    backs_up: string;
    limits: string;
    added_by: string;
    created_at: Date;
    unavailable_at: Date | null;
    unavailable_by: string | null;
    changed_seq: BigIntColumn;
  };
  published_order: { board_id: string; computed_at: Date; arguments: ColumnType<unknown, string, string>; versions: ColumnType<unknown, string, string>; changed_seq: BigIntColumn };
  importance_vote: { argument_id: string; account_id: string; board_id: string; value: number; voted_at: Date };
  /**
   * A person's vote on a side's whole case (B-10, M5-2; migration 0031): one row per person per steelman, on the side
   * they agree with, and their answer to "Are the strongest arguments for the case represented here?" (true Yes, false No,
   * null not answered).
   */
  case_vote: { board_id: string; account_id: string; option_id: string; strongest: boolean | null; agreed_at: Date; answered_at: Date | null };
  /** Each person's importance votes on two arguments when they were combined (M3a-6), for undo and for asking them to vote again. */
  combine_vote: {
    board_id: string;
    seq: BigIntColumn;
    account_id: string;
    from_id: string;
    into_id: string;
    from_value: number | null;
    into_value: number | null;
    after_value: number | null;
    asked_again: boolean;
    revoted: Generated<boolean>;
  };
  articulation_vote: { version_id: string; account_id: string; board_id: string; value: number; voted_at: Date };
  assessment: { version_id: string; rev: number; account_id: string; board_id: string; supported: boolean; assessed_at: Date };
  change: {
    board_id: string;
    seq: BigIntColumn;
    at: Date;
    actor_id: string;
    kind: string;
    subject_kind: string;
    subject_id: string;
    before: ColumnType<unknown, string | undefined, never>;
    after: ColumnType<unknown, string | undefined, never>;
    reason: string | null;
  };
}

export type Db = Kysely<Database>;

/**
 * Runs `work` in a transaction of its own, or in the caller's when `db` is already one, so several writes can be saved
 * together or not at all (M-09, the starter steelman). Inside a caller's transaction, whatever `work` throws leaves what
 * it had done in place, and the caller throws to undo it all.
 */
export function inTransaction<T>(db: Db, work: (trx: Transaction<Database>) => Promise<T>): Promise<T> {
  return db.isTransaction ? work(db as Transaction<Database>) : db.transaction().execute(work);
}

/**
 * The most connections one copy of the service holds. The smallest Cloud SQL takes about 25, of which about 22 can be
 * used. Three copies of the service hold at most 15, and two of the AI job runner at most 4 (RUNNER_CONNECTIONS,
 * runner/settings.ts), so the daily job and a migration have room (app/test/connection-budget.test.ts).
 */
export const SERVICE_CONNECTIONS = 5;

/** Opens a pool of at most `connections` connections, the service's number unless the caller names another. A query past it waits for one to be free. */
export function createDatabase(url: string, { connections = SERVICE_CONNECTIONS }: { connections?: number } = {}): Db {
  const pool = new pg.Pool({ connectionString: url, max: connections });
  // The database can end a connection while it sits idle in the pool: Cloud SQL's maintenance does, and so does
  // dropping a test's database. The pool drops it and opens another when next needed; without this listener, Node
  // would treat it as an uncaught error and stop the process. The line names no person: only Postgres's reason.
  pool.on("error", (error) => console.warn(JSON.stringify({ severity: "WARNING", message: `A database connection ended while idle: ${error.message}` })));
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}
