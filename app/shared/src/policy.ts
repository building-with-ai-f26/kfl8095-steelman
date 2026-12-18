// Who may do what (plans/architecture.md §7). The server asks `can()` before
// every read and write; the browser uses the same table only to fade controls.
//
// The roles, least to most: Viewer (reads), Voter (also votes and assesses),
// Contributor (also writes), Editor (also takes a source off anyone's
// wording, hides and restores wordings, M2-4, and adds, renames, and deletes
// options, M3a-2), Owner (also decides
// who can get in, changes the board's settings, closes and reopens it, M3b,
// and deletes and restores it, I-08). Editing and deleting a wording stay its author's, for an
// Editor too (Q28). Anyone who can read may comment, and only a comment's
// author deletes it (M3b-8). A thread is resolved or reopened by its author,
// the author of the wording it's on, or a moderator (the class simulation,
// Dec 17).

export type Role = "viewer" | "voter" | "contributor" | "editor" | "owner";

/** Each role, least to most. A role may do everything the ones before it may. */
export const ROLES: readonly Role[] = ["viewer", "voter", "contributor", "editor", "owner"];

/** The roles a board's link can give. Editor and Owner never come by the link. */
export const LINK_ROLES = ["viewer", "voter", "contributor"] as const satisfies readonly Role[];

export type Action = "read" | "vote" | "assess" | "add" | "edit" | "delete" | "uncite" | "share" | "report" | "unreport" | "hide" | "structure" | "settings" | "close" | "trash" | "comment" | "uncomment" | "resolve" | "check";

interface Rule {
  /** The least role that may do it. */
  least: Role;
  /** Refused once the board is closed. */
  openBoard: boolean;
  /** Only the author of the item may do it. */
  authorOnly: boolean;
  /** For an author-only action: the least role that may do it to anyone's item. */
  anyoneFrom?: Role;
}

export const POLICY: Record<Action, Rule> = {
  read: { least: "viewer", openBoard: false, authorOnly: false },
  vote: { least: "voter", openBoard: true, authorOnly: false },
  assess: { least: "voter", openBoard: true, authorOnly: false },
  add: { least: "contributor", openBoard: true, authorOnly: false },
  edit: { least: "contributor", openBoard: true, authorOnly: true },
  delete: { least: "contributor", openBoard: true, authorOnly: true },
  /**
   * Taking a source off a wording (C-01): for the person who added the source
   * or the wording's author; an Editor or the Owner may take any off (the
   * builder, Nov 14; the Editor since M2-1).
   */
  uncite: { least: "contributor", openBoard: true, authorOnly: true, anyoneFrom: "editor" },
  /** Reporting a wording, or withdrawing your report (J-01, M2-3), or reporting a source that can't be opened (C-02, M3a-3): anyone who can read. */
  report: { least: "viewer", openBoard: true, authorOnly: false },
  /**
   * Clearing a source's "can't be opened" mark (C-02, M3a-3): the person who
   * reported it withdraws it, as in the prototype; an Editor or the Owner
   * clears anyone's.
   */
  unreport: { least: "viewer", openBoard: true, authorOnly: true, anyoneFrom: "editor" },
  /** Hiding a wording with a reason, and restoring it (J-02, M2-4): an Editor's power, and the Owner's. */
  hide: { least: "editor", openBoard: true, authorOnly: false },
  /**
   * Changing the board's structure: adding, renaming, and deleting options
   * (M3a-2, A-07), and later combining and separating arguments. An Editor's
   * and the Owner's, as permissions.md's matrix has it; a Contributor will
   * suggest instead (A-11).
   */
  structure: { least: "editor", openBoard: true, authorOnly: false },
  /** Changing the board's general access, its link role, and each member's role (Share's people list, M2-2b). */
  share: { least: "owner", openBoard: true, authorOnly: false },
  /** Changing the board's settings, such as renaming its question (I-01, M3b-2): the Owner's, and not once the board is closed. */
  settings: { least: "owner", openBoard: true, authorOnly: false },
  /**
   * Closing the board now or at a set time, and reopening it (I-05, M3b-3): the Owner's. Allowed on a closed board,
   * since reopening acts on one.
   */
  close: { least: "owner", openBoard: false, authorOnly: false },
  /** Deleting the steelman, restoring it, and deleting it forever (I-08): the Owner's, whether it is open or closed. */
  trash: { least: "owner", openBoard: false, authorOnly: false },
  /**
   * Adding a comment on the question, an option, or a wording (D-01, M3b-8), and replying (M3b-9): anyone who can
   * read, as permissions.md's matrix has it. Allowed on a closed board (architecture §7).
   */
  comment: { least: "viewer", openBoard: false, authorOnly: false },
  /** Deleting your own comment (D-01, M3b-8): its author only. Allowed on a closed board, so a person can always take their own words back. */
  uncomment: { least: "viewer", openBoard: false, authorOnly: true },
  /**
   * Resolving and reopening a thread (D-01, J-02; M3b-9, narrowed after the class simulation of Dec 17): the person who
   * started it and the author of the wording it's on, and an Editor or the Owner on anyone's, as GitHub lets a pull
   * request's author or someone with write access resolve a conversation. Allowed on a closed board, as commenting is.
   */
  resolve: { least: "viewer", openBoard: false, authorOnly: true, anyoneFrom: "editor" },
  /** Asking AI to check a wording's evidence (K-02, M4e-6; ai-buildout.md §13, answer 18): a Voter and every role above, not once the board is closed. */
  check: { least: "voter", openBoard: true, authorOnly: false },
};

/**
 * - signed_out: nobody is signed in.
 * - no_access: signed in, but with no role on this board.
 * - not_allowed: their role is below the one the action needs.
 */
export type Refusal = "signed_out" | "no_access" | "not_allowed" | "board_closed" | "not_author";

/**
 * @param person The account acting, or null when signed out.
 * @param role Their role on this board, or null when they have none.
 * @param board Whether the board is closed.
 * @param authors Who wrote the item acted on, for actions only its author may take: one person, or each who counts as its author.
 * @returns null when allowed, or why not.
 */
export function can(person: string | null, role: Role | null, action: Action, board: { closed: boolean }, authors?: string | readonly string[]): Refusal | null {
  const rule = POLICY[action];
  if (person === null) return "signed_out";
  if (role === null) return "no_access";
  if (ROLES.indexOf(role) < ROLES.indexOf(rule.least)) return "not_allowed";
  if (rule.openBoard && board.closed) return "board_closed";
  const isAuthor = typeof authors === "string" ? person === authors : (authors ?? []).includes(person);
  const forAnyone = rule.anyoneFrom !== undefined && ROLES.indexOf(role) >= ROLES.indexOf(rule.anyoneFrom);
  if (rule.authorOnly && !isAuthor && !forAnyone) return "not_author";
  return null;
}

// Spaces (G-03, G-04, G-07, M3d-17, M3d-20; plans/architecture.md §7, point 4).
// A space has its own three roles, apart from a board's: Member (reads the
// space, reads its member list when the space is private, and may leave),
// Admin (also reads the member list of a public space, renames the space,
// edits its about text and canvas, invites by username, removes a member,
// switches a role between Admin and Member, and puts a board in a public
// space, M3d-34), and Owner (also makes the space private or public, as only
// a board's Owner changes General access). The Owner is the one who made the
// space; no one demotes or removes the Owner, and the Owner can't leave,
// which the service refuses as "owner_keeps_role". There is no Moderator.
// A board role gives nothing in a space.

export type SpaceRole = "member" | "admin" | "owner";

/** Each space role, least to most. A role may do everything the ones before it may. */
export const SPACE_ROLES: readonly SpaceRole[] = ["member", "admin", "owner"];

export type SpaceAction = "space_read" | "space_people" | "space_leave" | "space_edit" | "space_invite" | "space_remove" | "space_role" | "space_visibility" | "space_post";

export const SPACE_POLICY: Record<SpaceAction, { least: SpaceRole }> = {
  /** Reading the space and how many members it has: its members only. In a private space, this also reads its member list (peopleIn in api.ts). */
  space_read: { least: "member" },
  /** Reading a public space's member list: its Admins and its Owner only, not its other Members (the builder, Nov 28; security review F6). */
  space_people: { least: "admin" },
  /** Leaving: any member but the Owner, whom the service refuses. */
  space_leave: { least: "member" },
  /** Renaming the space, and changing its about text and canvas. */
  space_edit: { least: "admin" },
  /** Adding a classmate by username, as Admin or Member. */
  space_invite: { least: "admin" },
  /** Removing a member, never the Owner. */
  space_remove: { least: "admin" },
  /** Switching a member's role between Admin and Member, never the Owner's. */
  space_role: { least: "admin" },
  /** Making the space private or public, which changes who can find it (M3d-20). */
  space_visibility: { least: "owner" },
  /** Putting a board in a public space, when it is made or later (M3d-34). In a private space, any member may (space_read). */
  space_post: { least: "admin" },
};

/**
 * @param person The account acting, or null when signed out.
 * @param role Their role in the space, or null when they aren't in it. The service answers that case as "not found",
 *   so a non-member can't learn that a space exists.
 * @returns null when allowed, or why not.
 */
export function canInSpace(person: string | null, role: SpaceRole | null, action: SpaceAction): Refusal | null {
  if (person === null) return "signed_out";
  if (role === null) return "no_access";
  if (SPACE_ROLES.indexOf(role) < SPACE_ROLES.indexOf(SPACE_POLICY[action].least)) return "not_allowed";
  return null;
}
