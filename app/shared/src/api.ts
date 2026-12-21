// What the API accepts and returns. The server checks every request body
// against these schemas, and the browser uses the same types, so the two
// can't disagree (plans/architecture.md §8, layer 1).

import { z } from "zod";
import { OPTIONS_PER_BOARD, commentBodyInput, emailAddress, contextInput, questionContextInput, itemIdInput, optionNameInput, questionInput, sourceInput, spaceAboutInput, spaceNameInput, wordingInput, USERNAME } from "./inputs.ts";
import type { AiOffBy, BoardAi } from "./ai.ts";
import type { CheckOutcome, CheckVerdict, SharedEnding } from "./check.ts";
import type { Closing } from "./closing.ts";
import type { BoardOrder } from "./order.ts";
import { LINK_ROLES } from "./policy.ts";
import type { Refusal, Role, SpaceAction, SpaceRole } from "./policy.ts";

/** A vote: +1, -1, or null to withdraw it. */
export const voteInput = z.strictObject({ value: z.union([z.literal(1), z.literal(-1), z.null()]) });

/** Agreeing with a side's whole case (B-10, B-08, M5-2): true agrees, moving it from any other side; false takes it back. */
export const agreementInput = z.strictObject({ agree: z.boolean() });

/** The answer to "Are the strongest arguments for the case represented here?" on the side the reader agrees with (B-10, M5-2): Yes, No, or null to take it back. */
export const strongestInput = z.strictObject({ strongest: z.boolean().nullable() });

/** An assessment names the revision the person read; null withdraws it. */
export const assessmentInput = z.strictObject({ rev: z.number().int().min(1), supported: z.boolean().nullable() });

/** A new argument arrives with its first wording, each with the ID the browser made for it. */
export const newArgumentInput = z.strictObject({
  id: itemIdInput,
  optionId: itemIdInput,
  versionId: itemIdInput,
  wording: wordingInput,
  context: contextInput,
});

/** A new option, with the ID the browser made for it, and an option's new name (M3a-2, A-07). */
export const newOptionInput = z.strictObject({ id: itemIdInput, name: optionNameInput });
export const renameOptionInput = z.strictObject({ name: optionNameInput });
/** The board's question, renamed in Settings (M3b-2, I-01), by New steelman's rules. */
export const renameQuestionInput = z.strictObject({ question: questionInput });
/** The steelman's context (I-09, M7-2), written in Settings: empty text removes it. */
export const questionContextBody = z.strictObject({ context: questionContextInput });
/** The moment a board closes (M3b-3, I-05), as an ISO date and time with its offset, or null to clear it. */
export const closingInput = z.strictObject({ closesAt: z.iso.datetime({ offset: true }).nullable() });
/** Combining a wording into another argument (M3a-6): the one it goes into. */
export const combineInput = z.strictObject({ into: itemIdInput });
/**
 * What combining a wording into an argument would do, for the dialog before it (M3a-7): whether the two arguments
 * become one, and if so how many people would be asked to vote again, and whether the reader is one. Never who.
 */
export interface CombinePreview {
  last: boolean;
  asked: number;
  you: boolean;
}
/** Separating a wording (M3a-6): the ID the browser made for its new argument. */
export const separateInput = z.strictObject({ argumentId: itemIdInput });

/** A new wording of an existing argument. */
export const newWordingInput = z.strictObject({ id: itemIdInput, wording: wordingInput, context: contextInput });

/**
 * A new comment (M3b-8, D-01): on an option, a wording, or, with neither, the question; never both. A reply
 * (M3b-9) also names its thread's first comment as `parentId`, and the same target as that thread.
 */
export const newCommentInput = z
  .strictObject({ id: itemIdInput, optionId: itemIdInput.optional(), versionId: itemIdInput.optional(), parentId: itemIdInput.optional(), body: commentBodyInput })
  .refine((comment) => comment.optionId === undefined || comment.versionId === undefined, { message: "A comment has one target or none." });

/** An edit names the revision it started from. */
export const editInput = z.strictObject({ baseRev: z.number().int().min(1), wording: wordingInput, context: contextInput });

/** A new source, added to a wording, with the ID the browser made for it (C-01). Editing one sends `sourceInput`. */
export const newSourceInput = z.strictObject({ id: itemIdInput, ...sourceInput.shape });

/**
 * Who can get in (H-02): only the people named on the board, or also anyone
 * with the link, as the link's role. Both are always sent, so the link role
 * is kept while the link is off. A board in a space (G-05, M3d-18) may
 * instead be shared with everyone in its space, at the same role, as Google
 * Drive offers "Anyone in <organisation>".
 */
export const accessInput = z.strictObject({ general: z.enum(["invited", "link", "space"]), linkRole: z.enum(LINK_ROLES) });
export type Access = z.infer<typeof accessInput>;

/** The space the Owner puts their board in (G-05, M3d-18), one they belong to, or null to take it out of its space. */
export const boardSpaceInput = z.strictObject({ space: itemIdInput.nullable() });

/** Why someone reports a wording (J-01), as the prototype's REASONS. */
export const REPORT_REASONS = ["spam", "abuse", "offtopic", "other"] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

/** A report: its reason, and a note, which Something else needs. */
export const reportInput = z
  .strictObject({ reason: z.enum(REPORT_REASONS), note: z.string().trim().max(500) })
  .refine(({ reason, note }) => reason !== "other" || note.length > 0, { message: "Say what's wrong with it.", path: ["note"] });

/** A moderator hides a wording (J-02, M2-4), giving one of the report reasons. */
export const hideInput = z.strictObject({ reason: z.enum(REPORT_REASONS) });

/** A report on a comment (J-01, D-01; the class simulation, Dec 17): a reason and nothing else, since the comment is in view. */
export const commentReportInput = z.strictObject({ reason: z.enum(REPORT_REASONS) });

// --- The AI mark (K-01, K-03, J-02, M4f-5) ---

/** Why a moderator hid a wording: a report reason, or "ai_draft" (J-02, M4f-5), which only a wording with the AI mark takes. */
export const HIDE_REASONS = [...REPORT_REASONS, "ai_draft"] as const;
export type HideReason = (typeof HIDE_REASONS)[number];

/** A moderator hides a wording (J-02, M2-4, M4f-5) with a hide reason. A comment is hidden with hideInput, which has no "ai_draft". */
export const hideWordingInput = z.strictObject({ reason: z.enum(HIDE_REASONS) });

/**
 * What an AI draft read (K-03, M4f-2, M4f-5), as `ai_job.draft_counts` holds it: how many of the row's wordings, how
 * many sources the row's top three wordings cite, and how many of those it could read (and so cites).
 */
export interface DraftCounts {
  wordings: number;
  sources: number;
  sourcesRead: number;
  /** A draft that searched (M4f-8, M4f-9): its searches, the new pages it read, and the citations its check kept. Left out before. */
  searches?: number;
  newPagesRead?: number;
  /** How many of the new pages the model cited, before its check (M4f-9). Left out by a job from before this count. */
  citations?: number;
  citationsKept?: number;
  /** How many of the kept ones support the wording only partly (Dec 17). Left out when none does. */
  citationsPartly?: number;
  /** 1 when no source backed the draft, so AI wrote this one without sources (Dec 21). Left out otherwise. */
  withoutSources?: number;
}

/**
 * The AI mark on a wording whose first revision an AI job wrote (K-01, M4f-5), from that job: its kind, the model's
 * display name, when it was asked for, and what it read. Code writes the hint from these; the model writes none of it.
 */
export interface VersionAi {
  kind: string;
  model: string;
  at: string;
  counts: DraftCounts;
}

// --- End of the AI mark ---

/** The roles the owner may give someone on Share's people list (M2-2b, Q27): any but Owner. */
export const MEMBER_ROLES = ["viewer", "voter", "contributor", "editor"] as const satisfies readonly Role[];

/** The owner sets someone's role on the board. */
export const memberRoleInput = z.strictObject({ role: z.enum(MEMBER_ROLES) });
/**
 * Adding someone to a board by their username, at a role (M3b-7, H-01). Usernames are kept in lower case, so the
 * capitals and a leading @ someone types don't count.
 */
export const inviteInput = z.strictObject({
  username: z
    .string()
    .transform((typed) => typed.trim().replace(/^@/, "").toLowerCase())
    .pipe(z.string().min(1).max(USERNAME.max)),
  role: z.enum(MEMBER_ROLES),
});

/** The longest email address an invitation takes: the most a mail server delivers to (RFC 5321's path limit). */
export const EMAIL_MAX = 254;

/**
 * Something with one @, text on both sides of it, no spaces, and a dot after the @. The only test that settles an
 * address is an email arriving, so this catches typing slips and nothing more, as GOV.UK's email pattern advises.
 */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Whether typed text is shaped like an email address the service takes for an invitation (M3e-4), so Share can say so before sending. */
export function isEmailAddress(typed: string): boolean {
  const address = emailAddress(typed);
  return address.length <= EMAIL_MAX && EMAIL_SHAPE.test(address);
}

/**
 * Inviting an email address to a board, at a role (M3e-1, H-01). The address is kept in its one form (emailAddress), so
 * capitals and a full-width @ make no second invitation.
 */
export const emailInviteInput = z.strictObject({
  email: z
    .string()
    .transform(emailAddress)
    .pipe(z.string().max(EMAIL_MAX).regex(EMAIL_SHAPE)),
  role: z.enum(MEMBER_ROLES),
});

/** The Owner changes a pending invitation's role (M3e-1). */
export const inviteRoleInput = z.strictObject({ role: z.enum(MEMBER_ROLES) });

/** A pending invitation by email, as the Owner's people answer lists it (M3e-1): nobody else is sent one. */
export interface PendingInvite {
  id: string;
  email: string;
  role: Exclude<Role, "owner">;
  /** When it was sent, as ISO 8601. */
  invitedAt: string;
}

/**
 * What inviting an email address answers when it's done (M3e-1, M3e-3): whether it's a new invitation or a new role
 * for one already there, and, for a new one, whether its email was sent. A new role sends no second email.
 */
export interface EmailInviteDone {
  status: "done";
  seq: number;
  invitation: "new" | "changed";
  email?: "sent" | "not_sent";
}

/** Someone on the board, as Share's people list shows them: by username, never by email. */
export interface Person {
  id: string;
  /** Null until they've chosen a username. */
  name: string | null;
  role: Role;
}

/** The six pale canvases (G-03), the prototype's CANVAS_IDS. A new space starts on stone. */
export const PALE_CANVASES = ["stone", "cool", "sand", "slate", "sage", "lilac"] as const;
export type PaleCanvas = (typeof PALE_CANVASES)[number];
/** The twenty gradient canvases (G-02, the builder, Dec 3), drawn by scripts/make-canvas-gradients.py in the same order. */
export const GRADIENT_CANVASES = [
  "indigo-hour", "cedar-smoke", "moon-haze", "kyoto-dusk", "harbor-dawn", "moss-light", "yuzu-grove", "aurora-field", "sage-horizon", "kelp-forest",
  "low-tide", "fuji-morning", "snow-country", "lantern-dusk", "tottori-dunes", "autumn-ridge", "persimmon-haze", "plum-ember", "shrine-gate", "red-horizon",
] as const;
/** A space's canvases: the pale ones first, then the gradients, as Space settings offers them. */
export const SPACE_CANVASES = [...PALE_CANVASES, ...GRADIENT_CANVASES] as const;
export type SpaceCanvas = (typeof SPACE_CANVASES)[number];

/**
 * Who can find a space (G-03, G-07): only its members, or, public, anyone with a Steelman account, who may join it
 * (M3d-20, after the security re-review of Nov 27).
 */
export const SPACE_VISIBILITIES = ["private", "public"] as const;
export type SpaceVisibility = (typeof SPACE_VISIBILITIES)[number];

/** A new space can only start private (M3d-17); only its Owner makes it public, afterwards, in its settings. */
export const NEW_SPACE_VISIBILITIES = ["private"] as const satisfies readonly SpaceVisibility[];

/**
 * Public spaces' limits (G-07, M3d-20; security review F9): one account owns at most 3, and Find spaces answers at most
 * 100, most members first, which the browser then filters by name and about text.
 */
export const PUBLIC_SPACES = { perOwner: 3, found: 100 } as const;

/** The roles an Admin or the Owner may give someone in a space (G-04): any but Owner. */
export const SPACE_MEMBER_ROLES = ["admin", "member"] as const satisfies readonly SpaceRole[];

/**
 * A new space (G-03, M3d-17), with the ID the browser made for it, so sending it twice makes one space. Its about text
 * and canvas may be left out (empty, and stone), and it can only start private.
 */
export const newSpaceInput = z.strictObject({
  id: itemIdInput,
  name: spaceNameInput,
  about: spaceAboutInput.optional(),
  canvas: z.enum(SPACE_CANVASES).optional(),
  visibility: z.enum(NEW_SPACE_VISIBILITIES).optional(),
});

/** A space's settings (G-03): all three are always sent, as Share sends both its settings. */
export const spaceSettingsInput = z.strictObject({ name: spaceNameInput, about: spaceAboutInput, canvas: z.enum(SPACE_CANVASES) });

/** A steelman's AI switch, or a person's own (K-04, M4b-1): on or off. */
export const aiSwitchInput = z.strictObject({ on: z.boolean() });

/** A space's AI switch and the two features it allows (K-04, M4b-1): any of the three, and at least one. */
export const spaceAiInput = z
  .strictObject({ on: z.boolean().optional(), checks: z.boolean().optional(), drafts: z.boolean().optional() })
  .refine((body) => body.on !== undefined || body.checks !== undefined || body.drafts !== undefined, { message: "Name at least one switch." });

/** A space's visibility, which only its Owner sets (G-03, G-07). */
export const spaceVisibilityInput = z.strictObject({ visibility: z.enum(SPACE_VISIBILITIES) });

/** Adding someone to a space by their username (G-04), tidied as a board invite's is. */
export const spaceInviteInput = z.strictObject({ username: inviteInput.shape.username, role: z.enum(SPACE_MEMBER_ROLES) });

/** Switching someone's role in a space between Admin and Member (G-04). */
export const spaceRoleInput = z.strictObject({ role: z.enum(SPACE_MEMBER_ROLES) });

/** A space as its members see it (G-03): its settings, the reader's role, and how many members it has. */
export interface SpaceSummary {
  id: string;
  name: string;
  about: string;
  canvas: SpaceCanvas;
  visibility: SpaceVisibility;
  role: SpaceRole;
  members: number;
}

/**
 * A public space as anyone signed in reads it (G-07, M3d-20): in Find spaces, and as its summary to someone who isn't
 * in it. Its name, about text, canvas, and member count, and never its members or its boards.
 */
export interface FoundSpace {
  id: string;
  name: string;
  about: string;
  canvas: SpaceCanvas;
  visibility: "public";
  members: number;
}

/** Find spaces' answer (G-07): at most PUBLIC_SPACES.found public spaces you aren't in, most members first. */
export interface FoundSpaces {
  spaces: FoundSpace[];
}

/**
 * What Make public's question counts (G-07, M3d-20), for the space's Owner: its members, the Owner's own steelmen
 * shared with everyone in it, which stay shared and open to anyone who joins, and the steelmen other members own that
 * are shared with it, which stop being shared.
 */
export interface MakePublicCounts {
  members: number;
  shared: number;
  unshared: number;
}

/** Your spaces: the ones you belong to, by name. */
export interface SpaceList {
  spaces: SpaceSummary[];
}

/** Someone in a space, as its members see them (G-04): by username, never by email. */
export interface SpaceMember {
  id: string;
  /** Null until they've chosen a username. */
  name: string | null;
  role: SpaceRole;
}

/**
 * What a write to a space answers. A space has no change number for readers to follow (it isn't synced live, as a
 * board is), so "done" carries none.
 */
export type SpaceWriteAnswer = { status: "done" } | { status: "already_done" } | { status: "refused"; reason: RefusalReason; retryAfter?: number };

/** Delete account (M-07): the username they typed to confirm. */
export const deleteAccountInput = z.strictObject({ username: z.string().max(100) });

/** A person's two email choices (L-07, M3e-5): once a day about replies to their comments, and about steelmen closing soon. */
export interface EmailNotifications {
  replies: boolean;
  closing: boolean;
}

/** Changing one or both email choices (M3e-5). Something must be named. */
export const emailNotificationsInput = z
  .strictObject({ replies: z.boolean().optional(), closing: z.boolean().optional() })
  .refine((choice) => choice.replies !== undefined || choice.closing !== undefined);

/** Changing your username (L-04): the new name. Its shape and whether it's reserved are judged by isAllowedUsername, as at first sign-in. */
export const usernameChangeInput = z.strictObject({ username: z.string().max(100) });

/**
 * What PUT /api/account/username answers (L-04). `again` is when a second change in 30 days is allowed, as an ISO
 * date and time, for the browser to say in the reader's own time zone.
 */
export type UsernameChangeAnswer =
  | { status: "done"; username: string }
  | { status: "already_done" }
  | { status: "refused"; reason: "taken" | "invalid" | "reserved" | "signed_out" | "wrong_origin" | "needs_username" }
  | { status: "refused"; reason: "too_soon"; again: string };

/**
 * A new board (F-01): its question and two to four options, each named
 * differently, ignoring capitals. The service chooses the board's ID: it is
 * the board's link, so it must be unguessable.
 */
export const newBoardInput = z
  .strictObject({
    question: questionInput,
    /** Its context (I-09, M7-2), if New steelman's Add context was used; empty or left out, none. */
    context: questionContextInput.optional(),
    options: z.array(optionNameInput).min(OPTIONS_PER_BOARD.min).max(OPTIONS_PER_BOARD.max),
    /** Who can get in from the start; left out, anyone with the link, as Contributor. */
    access: accessInput.optional(),
    /** The space it starts in (G-05, M3d-19), one its maker is in, which the service checks; left out, no space. */
    space: itemIdInput.optional(),
  })
  .refine(({ options }) => new Set(options.map((name) => name.toLowerCase())).size === options.length, {
    message: "Each option needs a different name.",
    path: ["options"],
  })
  // Only a board that starts in a space (M3d-19) can start shared with everyone in it.
  .refine(({ access, space }) => access?.general !== "space" || space !== undefined, {
    message: "Choose a space before you share a new steelman with everyone in it.",
    path: ["access", "general"],
  });
export type NewBoard = z.infer<typeof newBoardInput>;

/** "Changes after S": S is a change number the reader holds. */
export const changesQuery = z.strictObject({ after: z.string().regex(/^\d+$/).transform(Number) });

export interface OptionRow {
  id: string;
  name: string;
  position: number;
  deleted: boolean;
  changedSeq: number;
  /**
   * The two votes on this side's whole case (B-10, M5-2). The service always sends them; a row made without them, as
   * older tests make, counts as none.
   */
  caseVotes?: CaseVotes;
}

/**
 * A side's totals, for everyone who can open the steelman, and the reader's own row (B-10, B-08, M5-2): how many
 * people agree with the side and how many of them answered Yes and No to "Are the strongest arguments for the case represented here?";
 * whether the reader agrees with this side, and their answer on it (true Yes, false No, null none). A reader agrees with one
 * side at a time, so `myAgree` is true on one side at most.
 */
export interface CaseVotes {
  agree: number;
  yes: number;
  no: number;
  myAgree: boolean;
  myStrongest: boolean | null;
}

export interface ArgumentRow {
  id: string;
  optionId: string;
  /** The change number it was added at: arguments are "in the order they were added" by this. */
  createdSeq: number;
  importance: number;
  importanceVoters: number;
  deleted: boolean;
  mergedInto: string | null;
  changedSeq: number;
  /** The reader's own importance vote. */
  myVote: 1 | -1 | null;
  /** Present when the reader's two votes disagreed as this argument was combined, so they're asked to vote again (M3a-6, PRD §5). */
  askedAgain?: true;
}

export interface VersionRow {
  id: string;
  argumentId: string;
  authorId: string;
  authorName: string;
  createdSeq: number;
  rev: number;
  /** Null once deleted: the text is erased. */
  wording: string | null;
  context: string | null;
  /** The wording before the latest edit, for the "edited" mark; null if never edited. */
  previousWording: string | null;
  /** How many importance and articulation votes it had just before its latest edit, for the "edited" mark (Q22); null if never edited. */
  votesBefore: { importance: number; articulation: number } | null;
  sourceIds: string[];
  articulation: number;
  articulationVoters: number;
  /** Assessments of the current revision. */
  yes: number;
  no: number;
  deleted: boolean;
  /** Hidden by a moderator (M2-4): its text then reaches only Editors and the Owner. */
  hidden: boolean;
  /** Why, for everyone: "Removed by a moderator · Spam", or "· AI draft" (M4f-5). Null unless hidden. */
  hiddenReason: HideReason | null;
  changedSeq: number;
  myVote: 1 | -1 | null;
  /** The reader's assessment of the current revision. */
  myAssessment: boolean | null;
  /** The reader's own open report on it (M2-3), so they can withdraw it. */
  myReport: ReportReason | null;
  /** Its open reports, by reason: only for an Editor or the Owner, and null when there are none. Never who made them. */
  reports: { count: number; reasons: Partial<Record<ReportReason, number>>; notes: string[] } | null;
  /**
   * Its newest AI evidence check (K-02, M4e-7). Left out when it has none, when AI or the space's checks are off for the
   * reader, and when its text is hidden from them, so an ordinary answer keeps its shape.
   */
  check?: CheckSummary;
  /**
   * The AI mark (K-01, M4f-5): present when its first revision came from an AI job and its author hasn't edited it, for
   * every reader whatever their own AI switch. Left out otherwise, once it is deleted, and with the text when it is hidden
   * from the reader.
   */
  ai?: VersionAi;
}

/** A wording's newest check, as its row carries it (K-02, M4e-7). */
export interface CheckSummary {
  verdict: CheckVerdict;
  /** When the check was saved. */
  at: string;
  /** How many sources it was given, and how many of those it couldn't read. */
  sourcesGiven: number;
  sourcesUnread: number;
  /** Whether the wording or a source it read has changed since (checkOutOfDate). */
  outOfDate: boolean;
  /**
   * Only for a current check with no verdict: from when another may be asked for, or null when asking again can't help
   * until the wording or its sources change (checkStanding). Left out when a check may be asked for now, and for a check
   * with a verdict.
   */
  askAgain?: string | null;
  /** Only for a current check with no verdict whose every source ended for one cause: that cause, so the robot says it. */
  why?: SharedEnding;
}

/**
 * A wording's newest check in full, as GET /api/boards/:board/versions/:version/check answers it (K-02, M4e-7): to
 * anyone who may read the wording's text, while AI and the space's checks are on for them. Every field is plain text.
 */
export interface CheckDetails extends Omit<CheckSummary, "askAgain" | "why"> {
  version: string;
  /** The revision it read. */
  rev: number;
  /** Who asked for it: "deleted_account" once they have deleted their account. */
  askedByName: string;
  model: string;
  /** Each source it was given, in order: what it found, the reason word for one it didn't read, and the quote, basis, and limits. */
  sources: { source: string; name: string; outcome: CheckOutcome; reason: string | null; quote: string | null; basis: string | null; limits: string | null }[];
}

export interface SourceRow {
  id: string;
  name: string;
  locator: string;
  /** The locator as a link, when it is an http or https address. */
  link: string | null;
  finding: string;
  /** Kept, but no longer asked for or shown (the builder, Nov 14): the finding can say it. */
  backsUp: string;
  limits: string;
  /** Who added it, by ID and username: only they may edit it. */
  addedBy: string;
  addedByName: string;
  /** Reported as one that can't be opened (C-02). */
  unavailable: boolean;
  /** Who reported it, by ID and username, and when; left out when it isn't reported (M3a-3). */
  report?: { by: string; byName: string; at: string };
  changedSeq: number;
}

/**
 * A comment on the question, an option, or a wording (D-01, M3b-10), or a reply to one. A reply names its thread's
 * first comment as its parent and has the thread's target.
 */
export interface CommentRow {
  id: string;
  /** The target: an option, a wording, or neither for the question, never both. */
  optionId: string | null;
  versionId: string | null;
  /** For a reply: its thread's first comment. Null on a first comment. */
  parentId: string | null;
  /** Who wrote it, by ID and username: "deleted_account" once they have deleted their account. */
  authorId: string;
  authorName: string;
  /** Null once deleted, since the text is erased; while hidden, null for anyone below Editor (M3b-14). */
  body: string | null;
  createdAt: string;
  /** Set on a thread's first comment while the thread is resolved. */
  resolved: boolean;
  deleted: boolean;
  /** Hidden by an Editor or the Owner (M3b-14), who still read its text; nobody else does. */
  hidden: boolean;
  /** Why it was hidden, one of the report reasons; left out when it isn't hidden, or was hidden without one. */
  hiddenReason?: ReportReason;
  /** The reader's own open report on it (J-01), so they can withdraw it; left out when they have none. */
  myReport?: ReportReason;
  /** Its open reports, by reason: only for an Editor or the Owner, and left out when there are none. Never who made them. */
  reports?: { count: number; reasons: Partial<Record<ReportReason, number>> };
  changedSeq: number;
}

/**
 * Where a link to a comment leads (M3b-13, D-01, M-06), as GET /api/boards/:board/comments/:id answers it: the
 * comment stands, it was deleted (or never was on this board), or its wording or option is gone. Only the state, never
 * the comment's text or author.
 */
export type CommentLinkState = "stands" | "deleted" | "subject_removed";

/**
 * One entry in a board's History (M3a-4, J-03): who did what, when, to what, and why; never what anyone wrote. Most
 * are rows of the change log. A new argument or wording has no such row, so its entry is built from the wording's
 * own row (`argument_added`, `wording_added`; the subject is the wording).
 */
export interface HistoryEntry {
  /** The change number of the write. An addition's is the write that added it, which can be one a change-log row has too. */
  seq: number;
  at: string;
  actorName: string;
  kind: string;
  subjectKind: string;
  subjectId: string;
  /** A moderator's stated reason, where the action has one. */
  reason: string | null;
  /** What the entry needs beyond its subject: the wording and source a source change was on, the person and role of a role change, the access set. */
  detail: {
    version?: string;
    source?: string;
    argumentDeleted?: true;
    accountName?: string;
    role?: Role;
    general?: Access["general"];
    linkRole?: Role;
    /**
     * A board shared with everyone in a space, or put in one (G-05, M3d-18): the space's name, sent only to a reader who
     * is in that space, so no one else learns it.
     */
    spaceName?: string;
    /** A board taken out of its space (M3d-18). */
    outOfSpace?: true;
    /** A combine or separation (M3a-8): the argument the wording left, the one it joined or became, and whether two arguments became one. */
    from?: string;
    into?: string;
    argument?: string;
    merged?: true;
    /** An undo: the change it undid. */
    undoes?: number;
    /** An edit of a source that cleared its "can't be opened" report (C-02). */
    cleared?: true;
    /** A closing time that was set (M3b-3): the moment, as an ISO date and time. */
    closesAt?: string;
    /** A steelman's AI switch (K-04, M4b-2): whether the Owner turned it on or off. */
    on?: boolean;
    /**
     * The AI mark (M4f-5): on a wording's addition, that an AI job wrote its first revision; on an edit, that this is the
     * first edit of such a wording, so it started from an AI draft.
     */
    aiDraft?: true;
  };
}

export interface LogRow {
  seq: number;
  at: string;
  actorName: string;
  kind: string;
  subjectKind: string;
  subjectId: string;
  reason: string | null;
}

export interface BoardSnapshot {
  /** `context` (I-09, M7-2) only on a steelman that has some, so one without it answers as before. */
  board: { id: string; question: string; closed: boolean; seq: number; context?: string };
  options: OptionRow[];
  arguments: ArgumentRow[];
  versions: VersionRow[];
  sources: SourceRow[];
  /** The latest published shared order. */
  order: BoardOrder;
  /** Comments whose subject stands (M3b-10), only when there are some, so a board without them answers as before. */
  comments?: CommentRow[];
}

export interface BoardChanges {
  /** The board's change number now: ask for changes after this next time. */
  seq: number;
  options: OptionRow[];
  arguments: ArgumentRow[];
  versions: VersionRow[];
  sources: SourceRow[];
  /** A newer published order, if there is one. */
  order: BoardOrder | null;
  log: LogRow[];
  /** The board's question, only when it was renamed after S (M3b-2), so an ordinary answer keeps its shape. */
  question?: string;
  /** The steelman's context (I-09, M7-2), only when it changed after S: an empty string once it was removed. */
  context?: string;
  /**
   * Comments stamped after S whose subject stands, and every comment on a subject History's Restore brought back after
   * S (M3b-10). Only when there are some, so an ordinary answer keeps its shape.
   */
  comments?: CommentRow[];
}

/**
 * One board in the list (E-03): its question, its options with how many arguments each has, the reader's role, its
 * owner, when it last changed, when it was made, and its open comment count.
 */
export interface BoardListing {
  id: string;
  question: string;
  options: { name: string; arguments: number }[];
  role: Role;
  /** The owner's username, as Google Drive's list shows each file's owner. */
  owner: string;
  /** The last write of any kind: a new argument or wording, an edit, a vote, an assessment, a change of sources or access. */
  changedAt: string;
  /** When the board was made, which Newest sorts by (M3d-13). No later write changes it. */
  createdAt: string;
  /**
   * How many open comments the board has, by its speech bubbles' rule (openCount, M3d-13): replies count, and deleted
   * comments, resolved threads, and comments on a deleted or hidden wording or a deleted option don't.
   */
  comments: number;
  /** Only when the board is closed or has a closing time (M3b-3). */
  closing?: Closing;
  /**
   * The ID of the board's space (G-05, E-08, M3d-19), only for a reader who is in that space, so the sidebar can count
   * a space's boards and the list can show them under it. Its name and canvas come from the reader's own spaces.
   */
  space?: string;
  /** Only on a starter steelman (M-09): example people wrote it and voted on it. */
  example?: true;
}

/**
 * Your statistics (L-09, M3d-14): counts of what you wrote, worked out on each request from the boards where you still
 * have a role, leaving out deleted, hidden, and merged items. Only you are sent them. Nothing counts a vote or an
 * assessment, so nothing here says how anyone voted.
 */
export interface AccountStatistics {
  /** Arguments you wrote that stand: not deleted, not combined into another, with a wording still shown. */
  arguments: number;
  /** How many of those are in their option's top three, by the board's Strongest case rule (CASE_SIZE). */
  argumentsInTopThree: number;
  /** Wordings you wrote that are neither deleted nor hidden, on arguments that stand. */
  wordings: number;
  /** How many of those lead their argument's row, by the same rule. */
  wordingsLeading: number;
  /** Sources you added. */
  sources: number;
  /** Comments and replies you wrote that are neither deleted nor hidden, on a subject that's still there. */
  comments: number;
  /** The boards where you wrote at least one of the above. */
  boards: number;
}

/**
 * One movement of your own credits (K-04, M4b-4), for History on the account page and the export. It names no
 * one: not who gave the credits, and no note but a refund's, which says why the credits came back.
 */
export interface CreditRow {
  /** The ledger row's number, which the next page starts before. */
  id: string;
  /** A purchase, a reversal (credits taken back for money returned at Stripe), an expiry, and an adjustment (credits given back) came with M4d. */
  reason: "grant" | "spend" | "refund" | "write_off" | "purchase" | "reversal" | "expiry" | "adjustment";
  /** Signed: above zero when credits came in, below zero when they went out. */
  amount: number;
  at: string;
  /** Why a refund came back, when it says. */
  note?: string;
  /** Set only on the grant that is the free credits every account starts with (Dec 17). */
  start?: true;
  /**
   * The kind of AI job a spend or its refund was for, such as "wording_draft" (M4f-4), when it was for one. Only the
   * export sends it: since Dec 16 the account page's read sends no spend and no refund.
   */
  kind?: string;
  /** The person's own purchase a purchase, reversal, expiry, or adjustment row moved credits for (M4d-13). Not exported. */
  purchase?: string;
}

/**
 * Your credits (K-04, M4b-4): the balance, and your ledger rows newest first, 50 at a time, with whether there are more.
 * Since Dec 16 the rows leave out AI use (each spend, and each spend given back); the balance still counts it.
 */
export interface AccountCredits {
  balance: number;
  rows: CreditRow[];
  more: boolean;
}

/** An AI job's state (K-02, M4c-2). Queued and running are a job still going; the rest have ended. */
export type JobState = "queued" | "running" | "done" | "failed" | "stopped" | "cancelled";

/** One of your AI jobs, as your job list sends it (K-02, M4c-5), with times as ISO strings. */
export interface JobView {
  job: string;
  /** The job's kind, such as "test". */
  kind: string;
  board: string;
  revision: { version: string; rev: number } | null;
  /** The argument a row's wording draft is for (M4f-1). Left out for a job that isn't for one. */
  argument?: string;
  /** The option a side's argument draft is for (M4g). Left out for a job that isn't for one. */
  option?: string;
  state: JobState;
  /** The step a running job is on, a key of JOB_STEPS, or null before its first. */
  step: string | null;
  /** Why it ended, as a word such as "stopped_by_person", or null. A done job has one only when it cost less than its price. */
  endedReason: string | null;
  /** Only for a check that gave no verdict (read_nothing) and whose every source ended for one cause: that cause. */
  why?: SharedEnding;
  price: number;
  /** What it cost in the end, in credits. Left out when that is its price, or when it ended with every credit given back. */
  paid?: number;
  /** Set once a draft with Search on found no source and goes on to write one without (K-03, K-04). Left out otherwise. */
  withoutSources?: true;
  createdAt: string;
  endedAt: string | null;
}

/**
 * Your AI jobs (K-02, K-04, M4c-5; GET /api/account/jobs): those queued or running and your last 10 that ended,
 * newest first; whether the test job can be started here (never in production); its price; your balance; and the
 * service's time, which says how long ago a job ended whatever the browser's clock says.
 */
export interface AccountJobs {
  running: JobView[];
  ended: JobView[];
  canTest: boolean;
  testPrice: number;
  balance: number;
  now: string;
  /** Whether credits can be bought here (M4d-7), so a short-credits hint can say where to buy more. The service always sends it; a list without it says buying is off. */
  canBuy?: boolean;
  /** What an evidence check costs (M4e-8), for the Check button's face. The service always sends it. */
  checkPrice?: number;
  /**
   * What each AI draft costs (M4f-4), by kind, only where drafts are offered: wherever the service has AI's queue. The
   * form's toggle is drawn only for a kind listed here, and Start's face carries its price.
   */
  draftPrices?: { wording_draft: number; argument_draft: number };
  /** The prices of the drafts without sources where drafts are offered (M4g-8), which the forms start when Search is off. */
  sketchPrices?: { wording_sketch: number; argument_sketch: number };
  /**
   * Each raise of a price this list carries that is waiting to take effect (M4j-7): its kind, its new credits, and when
   * it takes effect. Left out with none waiting.
   */
  priceChanges?: PriceChange[];
  /** The kinds switched off because they lose money (M4j-8), whose buttons aren't drawn. Left out with none. */
  paused?: string[];
}

/** A raise of a kind's price that takes effect later (M4j-7). Until then the old price holds. */
export interface PriceChange {
  kind: string;
  credits: number;
  /** When the new price takes effect, as an ISO time. */
  from: string;
}

/** The answer to starting a test job (POST /api/boards/:board/test-jobs): the job, or a refusal with its reason and numbers. */
export type TestJobAnswer =
  | { status: "started"; job: JobView; balance: number }
  | { status: "refused"; reason: "ai_off"; offBy: AiOffBy }
  | { status: "refused"; reason: "short"; price: number; balance: number }
  | { status: "refused"; reason: "hourly_limit"; limit: number }
  /** The person already has the most jobs one person may have queued or running at once. */
  | { status: "refused"; reason: "running_limit"; limit: number }
  | { status: "refused"; reason: "daily_ceiling" }
  /** The person's stopped and failed jobs, which cost them nothing, have cost Steelman the most a day allows. */
  | { status: "refused"; reason: "unpaid_limit" }
  /** A new buyer has spent the most bought credits a day allows in their first week (M4e-6). */
  | { status: "refused"; reason: "new_buyer_limit"; limit: number }
  /** The kind is switched off because it loses money, and nothing was spent (M4j-8). */
  | { status: "refused"; reason: "kind_paused" }
  /** The price the start named isn't the price now (M4j-5): nothing was spent, and `price` is the price now. */
  | { status: "refused"; reason: "price_changed"; price: number }
  | { status: "refused"; reason: Refusal }
  /** The job started and the queue refused it, so it failed and its credit came back. */
  | { status: "queue_refused"; job: string };

/**
 * The price a start's button showed (M4j-5), optional: when it is given and isn't the price now, the start is refused
 * with price_changed and nothing is spent. Left out, the start charges the price now.
 */
const shownPrice = z.number().int().min(0).optional();

/** Asking AI to check a wording (K-02, M4e-6): the revision the reader saw, and the price its button showed. */
export const checkInput = z.strictObject({ rev: z.number().int().min(1), credits: shownPrice });

/**
 * The answer to asking for a check (POST /api/boards/:board/versions/:version/checks): the job, or a refusal with its
 * reason and numbers. Besides every refusal a test job can get, a check is refused when the reader saw an old revision
 * (revision_changed, so the browser refreshes), when the wording is deleted or hidden, when none of its first 10 sources
 * has a web link that isn't marked unavailable, when a check of it is already queued or running, when its newest check
 * is current and has a verdict, and when that check gave none and asking again can't help (nothing_changed) or can't until an hour after it
 * (too_soon).
 */
export type CheckStartAnswer =
  | TestJobAnswer
  | { status: "refused"; reason: "version_deleted" | "version_hidden" | "revision_changed" | "no_readable_source" | "already_checking" | "already_checked" | "nothing_changed" | "too_soon" };

/** The most characters in the note a person gives AI with a draft (M4f-1). */
export const DRAFT_FOCUS_MAX = 200;

/**
 * Asking AI for a draft (K-03, M4f-1): the asker's note, its ends trimmed, at most 200 characters, possibly empty or
 * left out. `research: false` asks for the draft without sources (M4g-7); left out or true, the researched draft.
 * `credits` is the price its button showed (M4j-5).
 */
export const draftInput = z.strictObject({
  focus: z
    .string()
    .transform((text) => text.trim())
    .pipe(z.string().max(DRAFT_FOCUS_MAX))
    .default(""),
  research: z.boolean().default(true),
  credits: shownPrice,
});

/**
 * The answer to asking for a row's wording draft (POST /api/boards/:board/arguments/:argument/drafts): the job, or a
 * refusal with its reason and numbers. Besides every refusal a test job can get, a draft is refused when the argument
 * was deleted, when the row has no wording that isn't hidden or deleted, when the asker's draft of the same row is
 * already queued or running, and when the asker has started 5 drafts in the last hour.
 */
export type DraftStartAnswer =
  | TestJobAnswer
  | { status: "refused"; reason: "argument_deleted" | "no_wording" | "already_drafting" }
  | { status: "refused"; reason: "draft_hourly_limit"; limit: number };

/**
 * The answer to asking for a side's argument draft (POST /api/boards/:board/options/:option/drafts, M4g-1): the job, or
 * a refusal. Besides every refusal a test job can get, it is refused when the option was deleted, when the asker's draft
 * of the same side is already queued or running, and when the asker has started 5 drafts of either kind in the last hour.
 */
export type SideDraftStartAnswer =
  | TestJobAnswer
  | { status: "refused"; reason: "option_deleted" | "already_drafting" }
  | { status: "refused"; reason: "draft_hourly_limit"; limit: number };

/** The answer to Stop (POST /api/account/jobs/:job/stop) for one of your own jobs. */
export type StopJobAnswer = { status: "stopped" } | { status: "already_ended" };

/** Buying a pack (K-04, M4d-3): its ID, and nothing else. What a pack costs and holds is the service's to say. */
export const purchaseInput = z.strictObject({ pack: z.string() });

/** A pack of credits on sale (K-04, M4d-3): its ID, its price in cents, and how many credits it holds. */
export interface PackView {
  id: string;
  cents: number;
  credits: number;
}

/** A purchase's state: started when the person left for Stripe's page, paid when Stripe said so, expired when the page lapsed unpaid. */
export type PurchaseState = "started" | "paid" | "expired";

/** One of your purchases (K-04, M4d-3), with times as ISO strings. */
export interface PurchaseView {
  purchase: string;
  pack: string;
  credits: number;
  cents: number;
  state: PurchaseState;
  createdAt: string;
  paidAt: string | null;
  /** A paid purchase's credits that are unused (M4d-5): granted credits are spent first, then the oldest purchase's. */
  unused?: number;
  /** When a paid purchase's credits expire, 12 months after its payment. */
  creditsExpireAt?: string | null;
  /**
   * Whether a paid purchase's unused credits can still be refunded: within 14 days of its payment, before they expire,
   * and not disputed (M4d-6).
   */
  refundable?: boolean;
  /**
   * What refunds of this purchase took back and asked Stripe to return to the card (M4d-7), only when it has one that
   * was asked for or sent. `unanswered` only while Stripe hasn't answered one of them yet.
   */
  refunded?: { credits: number; cents: number; unanswered?: true };
  /** Only when a dispute was opened on the purchase's payment (M4d-7). */
  disputed?: true;
  /** The credits its disputes took back and haven't given back, only when there are some (K-04, Dec 16). */
  takenByDispute?: number;
}

/** Your purchases (GET /api/account/purchases): whether buying is on here, the packs on sale, and your purchases, newest first. */
export interface AccountPurchases {
  canBuy: boolean;
  packs: PackView[];
  purchases: PurchaseView[];
}

/**
 * The answer to starting a purchase (POST /api/account/purchases): Stripe's page's address, a refusal, or Stripe
 * failing, which leaves the purchase started with no credits.
 */
export type StartPurchaseAnswer =
  | { status: "started"; purchase: string; url: string }
  | { status: "refused"; reason: "unknown_pack" }
  | { status: "refused"; reason: "hourly_limit"; limit: number }
  | { status: "failed"; reason: "stripe_failed"; purchase: string };

/**
 * The answer to refunding a purchase (POST /api/account/purchases/:purchase/refund; K-04, M4d-6). Refunded: the unused
 * credits taken back and the cents Stripe sends back to the card. Refused, with why. Failed: Stripe refused, and the
 * credits came back (`stripe_failed`); or Stripe didn't answer, the credits stay taken, and the refund is finished
 * later (`stripe_unanswered`).
 */
export type RefundPurchaseAnswer =
  | { status: "refunded"; credits: number; cents: number }
  | { status: "refused"; reason: "not_paid" | "disputed" | "too_late" | "nothing_unused" }
  /** The person has asked for the most refunds an hour allows, or has had the most 30 days allow. */
  | { status: "refused"; reason: "hourly_limit" | "monthly_limit"; limit: number }
  | { status: "failed"; reason: "stripe_failed" | "stripe_unanswered"; credits: number };

/**
 * One thing a person wrote, on a profile (L-03, M3d-16): an argument, a wording, or a source, on a board where the
 * viewer has a role.
 */
export interface ProfileItem {
  /** The argument's, the wording's, or the source's ID. */
  id: string;
  board: string;
  /** The board's question, sent only for a board where the viewer has a role. */
  question: string;
  /** The wording whose card the item opens: an argument's earliest wording shown, or the earliest shown one citing a source. */
  version: string;
  /** The wording as it reads now, or the source's name. */
  text: string;
  /** When it was added. */
  at: string;
}

/**
 * A person's profile (L-03, M3d-16): their username, and what they wrote on the boards where the viewer has a role,
 * newest first, with the service's time now for each item's age. The username is the account's current one, so a
 * name held after a change answers with the new name. Nothing here counts a vote, an assessment, or points.
 */
export interface Profile {
  username: string;
  /** Whether this is the viewer's own profile. */
  you: boolean;
  now: string;
  /** Arguments the person started that stand. */
  arguments: ProfileItem[];
  /** The person's other wordings that are shown, on arguments that stand. */
  wordings: ProfileItem[];
  /** Sources the person added that a shown wording cites. */
  sources: ProfileItem[];
}

/** The list, most recently changed first, with the service's time now, so "3h ago" doesn't depend on the reader's clock. */
export interface BoardList {
  now: string;
  boards: BoardListing[];
  /** How many deleted steelmen the reader can restore (I-08); left out when there are none, so Home offers Recently deleted only when something is in it. */
  deleted?: number;
}

/** A steelman its Owner deleted and can still restore, in Recently deleted (I-08), and when it may be erased. */
export interface DeletedSteelman {
  id: string;
  question: string;
  deletedAt: string;
  erasedAt: string;
}

/**
 * A board's space, for a reader in it (M3d-18). `visibility` is there only when the space is public (M3d-20), for
 * Share's hint, so a private space's answer keeps its shape.
 */
export interface BoardSpace {
  id: string;
  name: string;
  visibility?: "public";
}

/**
 * Sent with the snapshot and with every answer about changes: who can get in
 * now, and the reader's own role now, since the owner can change either at
 * any moment.
 */
export interface Standing {
  access: Access;
  role: Role;
  /**
   * The board's space (G-05, M3d-18), only for a reader who is in it, so an ordinary answer keeps its shape and no one
   * outside a space learns its name.
   */
  space?: BoardSpace;
  /** Only when the board is closed or has a closing time (M3b-3), so an open board's answers keep their shape. */
  closing?: Closing;
  /**
   * Only for the board's Owner, and only while the board is shared with its space and the Owner isn't a member of it
   * (M3d-40, H-02, G-05): then no one can open it through the space, and Share says so. An ordinary answer keeps its
   * shape.
   */
  spaceClosed?: true;
  /**
   * Whether AI is on here for this reader (K-04, M4b-1), worked out afresh on each answer as `closing` is, so a switch
   * reaches an open browser on its next poll. Left out while the steelman's own switch is what keeps AI off, its
   * default, so an ordinary answer keeps its shape.
   */
  ai?: BoardAi;
}

/**
 * What the web app asks the service when it starts. `analytics` is the
 * PostHog project key and address, or null when the service was given none,
 * and then the browser sends nothing (M-08).
 */
/** Where PostHog's scripts come from, for its address: us.i.posthog.com's are at us-assets.i.posthog.com. */
export function posthogAssetsHost(host: string): string {
  return host.replace(".i.posthog.com", "-assets.i.posthog.com");
}

export interface PublicConfig {
  analytics: { key: string; host: string } | null;
  /**
   * Which AI actions this service would accept a start of (K-04, Dec 17), so the web app shows AI's controls only where
   * they work. Left out where it would accept none, which is a service with no queue.
   */
  ai?: AiStarts;
}

/**
 * The AI a service can start: evidence checks and drafts, each wherever it has a queue. They are told apart because a
 * version from before December 21 starts checks and no drafts in production, and a rollback can bring one back.
 */
export interface AiStarts {
  checks: boolean;
  drafts: boolean;
}

/** Why the server refused a write. */
export type RefusalReason =
  | "signed_out"
  /** Signed in, but with no role on this board. */
  | "no_access"
  /** Their role on this board doesn't allow it. */
  | "not_allowed"
  | "board_closed"
  | "not_author"
  | "test_users_off"
  | "argument_deleted"
  /** A wording is combined only into another argument in its option (M3a-6). */
  | "not_same_option"
  /** An argument's only wording can't be separated from it (M3a-6). */
  | "only_wording"
  /** A combine or separation that something moved again since can't be undone (M3a-6, as Canny won't unmerge a post merged again). */
  | "combined_since"
  /** Only a combine or a separation can be undone this way (M3a-6). */
  | "cant_undo"
  /** The option was deleted (M3a-2). */
  | "option_deleted"
  /** An answer to "Are the strongest arguments for the case represented here?" from someone who doesn't agree with that side (B-10, M5-2). */
  | "not_agreed"
  /** An option with arguments can't be deleted; they'd have nowhere to go (M3a-2). */
  | "option_not_empty"
  /** A board keeps at least two options, and at most four (OPTIONS_PER_BOARD). */
  | "too_few_options"
  | "too_many_options"
  /** Another option on the board already has that name, capitals aside (A-07). */
  | "option_name_taken"
  | "version_deleted"
  | "revision_changed"
  | "needs_evidence"
  /** "AI draft" is a hide reason only for a wording with the AI mark (M4f-5). */
  | "not_ai_draft"
  /** A new item's ID is already used by something else. */
  | "id_taken"
  /** Signed in, but hasn't picked a username yet, so there is nothing to credit a write to. */
  | "needs_username"
  /** A write carrying a session cookie came from another site, or didn't say where from (cross-site request forgery). */
  | "wrong_origin"
  /** Over a rate limit (architecture §7): nothing was saved; `retryAfter` says how many seconds until it would be. */
  | "too_many"
  /** The person invited is the board's Owner, who has access already (M3b-7). */
  | "already_member"
  /** A reply, resolve, or reopen named a reply: only a thread's first comment can be replied to, resolved, or reopened (M3b-9). */
  | "not_a_thread"
  /** A reply named another target than its thread's (M3b-9). */
  | "not_same_thread"
  /** The thread was resolved, so a reply to it isn't added (M3b-9, architecture §3). */
  | "thread_resolved"
  /** The thread's first comment was deleted by its author or hidden by a moderator, so it takes no reply, resolve, or reopen (M3b-9). */
  | "thread_deleted"
  /** An Editor or the Owner doesn't hide, or restore, a comment of their own (M3b-14). */
  | "own_comment"
  /** A comment its author deleted can't be hidden or restored: its text is erased already (M3b-14). */
  | "comment_deleted"
  /** No one demotes or removes a space's Owner, and the Owner can't leave (M3d-17). The screen says "The owner of a space keeps that role." */
  | "owner_keeps_role"
  /**
   * The board isn't in a space, or the space named isn't one the Owner is in (G-05, M3d-18). A space the Owner isn't in
   * answers as one that doesn't exist does, so no one learns that it exists.
   */
  | "no_space"
  /**
   * Only a public space's Admins and its Owner put a board in it, when it is made or later (G-05, M3d-34). The screen
   * says SPACE_ADMINS_POST.
   */
  | "space_admins_post"
  /** One account owns at most 3 public spaces (G-07, M3d-20; security review F9). The screen says PUBLIC_SPACES_MOST. */
  | "too_many_public_spaces";

/** What a Member who tries to put a board in a public space is told (M3d-34). */
export const SPACE_ADMINS_POST = "Only the space’s admins can add steelmen to a public space.";

/**
 * The space action that puts a board in a space of this visibility (M3d-34): any member's in a private space, and only
 * its Admins' and Owner's otherwise. A word the service doesn't know counts as public, so it grants nothing more.
 */
export function postingIn(visibility: string): SpaceAction {
  return visibility === "private" ? "space_read" : "space_post";
}

/** What an Owner who tries to make a fourth space public is told (M3d-20). */
export const PUBLIC_SPACES_MOST = "You already own 3 public spaces. Make one of them private first.";

/**
 * The space action that reads a space's member list (G-04, G-07, M3d-20; security review F6): any member's in a
 * private space, and only its Admins' and its Owner's in a public one, as the builder decided on Nov 28. A word the
 * service doesn't know counts as public, so it grants nothing more. A public space asks space_people, which is the
 * Admins' and the Owner's.
 */
export function peopleIn(visibility: string): SpaceAction {
  return visibility === "private" ? "space_read" : "space_people";
}

export type WriteAnswer =
  | { status: "done"; seq: number }
  | { status: "already_done" }
  | { status: "refused"; reason: RefusalReason; current?: VersionRow; retryAfter?: number };

/** What a person over a rate limit is told: "a minute" for a wait of a minute or less, else the minutes, rounded up. */
export function tooManyMessage(seconds: number): string {
  const minutes = Math.ceil(seconds / 60);
  return `You’ve done that too many times in a row. Try again in ${minutes <= 1 ? "a minute" : `${minutes} minutes`}.`;
}
