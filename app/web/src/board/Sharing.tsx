// Who can get in (H-02): the pill under the question, and the Share panel it
// opens, in the prototype's markup (shareMarkup in
// docs/prototype/source/steelman-refined.html): People with access, General
// access, and the link. The Owner adds people by username and removes them
// (H-01, M3b-7), and invites an email address (M3e-4): a pending invitation
// is the prototype's row, a mail icon in a dashed avatar, the address, and
// "Invited", as Notion labels one, with its role menu and Cancel invitation at
// the row's end, as Remove is. The whole row is kept out of analytics and
// replays, and no sentence names an address. Preview (H-05) isn't built. Everyone
// sees the panel; only the owner can change it, and in the people list the
// owner sets each member's role, from Viewer to Editor
// (M2-2b, Q27), with a menu by each name, as Google Drive and Figma do.
//
// A board in a space (G-05, M3d-18) may be shared with everyone in it, the
// prototype's "Everyone in POD 6" between Invited only and Anyone with the
// link, as Google Drive lists "Anyone in <organisation>" between Restricted
// and Anyone with the link (from memory). It gives the link's role, so the
// role menu shows beside it too. On a board in no space it can't be chosen,
// as the prototype greys it. The space's name is sent only to its members;
// anyone else reads "the space" (spaceAccess.ts).
//
// When the board is shared with a space its Owner isn't in (M3d-40), no one
// can open it through the space. The service tells the Owner alone, and
// General access keeps "Everyone in the space" selected, because that is the
// saved setting, with the hint saying that only invited people can open it
// now. The space role's menu is left out, since it gives no one anything, and
// the pill says who can get in now: Invited only.

import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";
import { useExit } from "./drawer.ts";
import { MEMBER_ROLES, can } from "@steelman/shared";
import type { Access, BoardSpace, Closing, PendingInvite, Person, Role } from "@steelman/shared";
import { ExampleTag } from "../ExampleTag.tsx";
import { Icon } from "../icons.tsx";
import { closedDay, momentWithZone } from "../when.ts";
import { WHY, blockedProps } from "./display.ts";
import type { Blocked } from "./display.ts";
import type { BoardSession } from "./session.ts";
import { UserLink } from "../UserLink.tsx";
import { NO_SPACE_LABEL, accessHint, generalLabel } from "./spaceAccess.ts";
import { shareLink } from "./qr.ts";
import { ShareQr } from "./ShareQr.tsx";

const LINK_ROLE = { viewer: "can view", voter: "can vote", contributor: "can contribute" } as const;
const MEMBER_ROLE = { ...LINK_ROLE, editor: "can edit" } as const;
const GENERAL_ICON = { invited: "lock", link: "globe", space: "users" } as const;

/** Initials from a username's words, ignoring numbers, as the prototype makes them: maya.chen → MC, samr_92 → SA. */
export function initials(name: string): string {
  const words = name.split(/[\s_.@]+/).filter((word) => /^[a-z]/i.test(word));
  return (words.length > 1 ? words[0]![0]! + words[1]![0]! : (words[0] ?? name).slice(0, 2)).toUpperCase();
}

interface SharingProps {
  access: Access;
  role: Role;
  /** The board's space, when the reader is in it (M3d-18), with its visibility when it's public (M3d-20); null otherwise. */
  space?: BoardSpace | null;
  me: string | null;
  session: BoardSession;
  /** Counts the times Settings' "Sharing and access" asked for the panel (M3b-2): each new count opens it. */
  asked?: number;
  /** Whether the board is closed and when (M3b-5): the pill beside this one says so. */
  closing?: Closing | null;
  /** Opens Settings, from the closing pill: the Owner's. */
  onSettings?: () => void;
  /** Whether Settings is open, which the Owner's closing pill says, as the Settings button does. */
  settingsOpen?: boolean;
  /** True when the service told the Owner that the board is shared with a space they aren't in (M3d-40). */
  spaceClosed?: boolean;
  /** Whether it is a starter steelman (M-09), which a pill beside these says. */
  example?: boolean;
}

export function Sharing({ access, role, space = null, me, session, asked = 0, closing = null, onSettings, settingsOpen = false, spaceClosed = false, example = false }: SharingProps) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (asked > 0) setOpen(true);
  }, [asked]);
  /** Everyone on the board; undefined while it's first read, null if it couldn't be. */
  const [people, setPeople] = useState<Person[] | null | undefined>(undefined);
  /** The pending invitations by email, which only the Owner is sent (M3e-4). */
  const [invites, setInvites] = useState<PendingInvite[]>([]);
  /** What the last invitation by email, or a change to one, did, said under the field (M3e-4); n makes a repeat a new note. */
  const [note, setNote] = useState<{ text: string; n: number } | null>(null);
  const say = (text: string) => setNote((last) => ({ text, n: (last?.n ?? 0) + 1 }));
  /** Each read of the list is numbered, so an older answer can't replace a newer one. */
  const reads = useRef(0);
  const readPeople = async () => {
    const read = ++reads.current;
    const list = await session.peopleAndInvites();
    if (read !== reads.current) return;
    setPeople((shown) => list?.people ?? shown ?? null);
    if (list) setInvites(list.invites ?? []);
  };
  const [copied, setCopied] = useState(false);
  const pill = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  // It fades out as it closes, as every panel and menu does (M3d-10).
  useExit(panel, open);
  const owner = role === "owner";
  // The shared rule decides (M3b-5): someone who isn't the Owner sees the settings off; on a closed board the Owner
  // sees them faded, saying why, as the service would refuse them.
  const refusal = can(me, role, "share", { closed: closing?.closed ?? false });
  const lockedBy = refusal === "board_closed" ? WHY.closed : null;
  const locked = lockedBy ? { ...blockedProps(lockedBy), onMouseDown: stopOpening, onKeyDown: stopChoosing } : {};
  // Copy link and the QR code under it share this one link (M3d-47).
  const link = shareLink(window.location.origin, window.location.pathname);

  const close = () => {
    setOpen(false);
    pill.current?.focus();
  };

  // Escape, or a click anywhere else, closes it.
  useEffect(() => {
    if (!open) return;
    // The cursor goes to the panel itself, not its first setting: a setting focused on opening shows the
    // browser's focus outline even after a click (the builder, Nov 17). Tab reaches the settings from here.
    panel.current?.focus();
    // Only while the cursor is in the panel or on the pill: Escape elsewhere belongs to whatever has the cursor.
    const onKey = (event: KeyboardEvent) => {
      const here = document.activeElement;
      if (event.key === "Escape" && (panel.current?.contains(here) || pill.current === here)) close();
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !pill.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  // The list is read with the board, so the panel opens with it drawn, and again each time the panel opens and
  // after the owner changes a role.
  useEffect(() => {
    void readPeople();
  }, [session]);
  useEffect(() => {
    if (open) void readPeople();
  }, [open]);

  /** Removes someone, at once (M3b-7): off the list, and the keyboard back in Add people, as the prototype does. */
  async function remove(person: Person) {
    if (lockedBy) return;
    if (await session.removeMember(person)) {
      setPeople((list) => list?.filter((each) => each.id !== person.id));
      void readPeople();
    }
    panel.current?.querySelector<HTMLInputElement>("#sm-invite-field")?.focus();
  }

  /** The keyboard goes back to Add people, as after Remove. */
  const toField = () => panel.current?.querySelector<HTMLInputElement>("#sm-invite-field")?.focus();

  /** Cancels a pending invitation at once (M3e-4), as Remove takes someone off. */
  async function cancel(invite: PendingInvite) {
    if (lockedBy) return;
    const answer = await session.cancelInvite(invite);
    if ("said" in answer) setInvites((list) => list.filter((each) => each.id !== invite.id));
    say("said" in answer ? answer.said : answer.problem);
    void readPeople();
    toField();
  }

  async function setInviteRole(invite: PendingInvite, next: Exclude<Role, "owner">) {
    if (lockedBy) return;
    const shown = (role: Exclude<Role, "owner">) => setInvites((list) => list.map((each) => (each.id === invite.id ? { ...each, role } : each)));
    shown(next);
    const answer = await session.setInviteRole(invite, next);
    if (answer && "problem" in answer) shown(invite.role);
    if (answer) say("said" in answer ? answer.said : answer.problem);
    await readPeople();
  }

  async function setRole(person: Person, next: Exclude<Role, "owner">) {
    const shown = (role: Role) => setPeople((list) => list?.map((each) => (each.id === person.id ? { ...each, role } : each)));
    shown(next);
    // Not saved: the menu goes back to the role they have.
    if (!(await session.setRole(person, next))) shown(person.role);
    await readPeople();
  }

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2_000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      session.announce("Link copied.");
    } catch {
      // No clipboard (an insecure page, or permission refused): select the link so it can be copied by hand.
      panel.current?.querySelector<HTMLInputElement>("footer input")?.select();
    }
  }

  // What General access shows: the saved setting, which is the space's even while the space lets no one in (M3d-40).
  const saved: Access = spaceClosed && access.general === "invited" ? { ...access, general: "space" } : access;
  // The space lets no one in only while the space is the setting shown; the link still gives its role.
  const closed = spaceClosed && saved.general === "space";
  const change = (next: Partial<Access>) => {
    if (!lockedBy) void session.share({ ...saved, ...next });
  };
  const spaceName = space?.name ?? null;
  const hint = accessHint(saved, spaceName, space?.visibility, closed);
  // Everyone in a space can be chosen once the board is in one: the reader is in it, or it's shared with it already.
  const inSpace = space !== null || saved.general === "space";
  // The space's name stays out of analytics and screen replays, as usernames do (M-08).
  const named = spaceName !== null && access.general === "space";
  const label = (general: Access["general"]) =>
    general === "space" && spaceName !== null ? (
      <>
        Everyone in <span className="ph-no-capture">{spaceName}</span>
      </>
    ) : (
      generalLabel(general, spaceName)
    );

  return (
    <ul className="sm-question-meta" aria-label="About this question">
      <li className="sm-meta-vis">
        <button
          ref={pill}
          type="button"
          className="sm-meta-pill cursor-interaction"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls="sm-share"
          onClick={() => (open ? close() : setOpen(true))}
        >
          <Icon name={GENERAL_ICON[access.general]} size={13} />
          {label(access.general)}
        </button>
        {open ? (
          <section ref={panel} id="sm-share" className="sm-share" role="dialog" aria-modal="false" aria-labelledby="sm-share-title" tabIndex={-1}>
            <div className="sm-share-head">
              <h2 id="sm-share-title">Share</h2>
              <button type="button" className="sm-icon-button cursor-interaction" aria-label="Close sharing" onClick={close}>
                <Icon name="x" />
              </button>
            </div>
            <div className="sm-share-body">
              {owner ? <InviteRow session={session} lockedBy={lockedBy} note={note} onNote={(text) => (text === null ? setNote(null) : say(text))} onAdded={() => void readPeople()} /> : null}
              <section aria-labelledby="sm-people-title">
                <h3 id="sm-people-title">People with access</h3>
                {people ? (
                  <ul className="sm-people">
                    {people.map((person) => (
                      <PersonRow
                        key={person.id}
                        person={person}
                        you={person.id === me}
                        owner={owner}
                        locked={locked}
                        lockedBy={lockedBy}
                        onRole={(next) => lockedBy || void setRole(person, next)}
                        onRemove={() => void remove(person)}
                      />
                    ))}
                    {owner
                      ? invites.map((invite) => (
                          <PendingRow
                            key={invite.id}
                            invite={invite}
                            locked={locked}
                            lockedBy={lockedBy}
                            onRole={(next) => lockedBy || void setInviteRole(invite, next)}
                            onCancel={() => void cancel(invite)}
                          />
                        ))
                      : null}
                  </ul>
                ) : (
                  <p className="sm-access-hint">{people === null ? "Couldn’t load who has access. Close and open Share to try again." : "Loading…"}</p>
                )}
              </section>
              <section aria-labelledby="sm-general-title">
                <h3 id="sm-general-title">General access</h3>
                <div className="sm-person">
                  <span className="sm-avatar sm-access" aria-hidden="true">
                    <Icon name={GENERAL_ICON[saved.general]} />
                  </span>
                  <span>
                    <select
                      aria-label="General access"
                      className={spaceName !== null ? "ph-no-capture" : undefined}
                      value={saved.general}
                      disabled={refusal === "not_allowed"}
                      {...locked}
                      onChange={(event) => change({ general: event.target.value as Access["general"] })}
                    >
                      <option value="invited">{generalLabel("invited", spaceName)}</option>
                      <option value="space" disabled={!inSpace}>
                        {inSpace ? generalLabel("space", spaceName) : NO_SPACE_LABEL}
                      </option>
                      <option value="link">{generalLabel("link", spaceName)}</option>
                    </select>
                  </span>
                  {saved.general !== "invited" && !closed ? (
                    <select
                      aria-label={saved.general === "space" ? "Space role" : "Link role"}
                      value={access.linkRole}
                      disabled={refusal === "not_allowed"}
                      {...locked}
                      onChange={(event) => change({ linkRole: event.target.value as Access["linkRole"] })}
                    >
                      <option value="viewer">{LINK_ROLE.viewer}</option>
                      <option value="voter">{LINK_ROLE.voter}</option>
                      <option value="contributor">{LINK_ROLE.contributor}</option>
                    </select>
                  ) : null}
                </div>
                {/* A second sentence, so the first stays as it was (M3b-11): commenting needs only a way in. */}
                <p className={`sm-access-hint${named ? " ph-no-capture" : ""}`}>{`${hint} Anyone who can open it can comment.`}</p>
                {owner ? null : <p className="sm-access-hint">Only the owner can change who can get in.</p>}
              </section>
            </div>
            {/* While the link lets people in, its QR code shows under Copy link, so a room can scan it (M3d-47). It
                follows the setting shown, so it goes for invited-only and space access, and comes back with the link. */}
            <ShareLink
              link={link}
              copied={copied}
              onCopy={() => void copy()}
              qr={saved.general === "link"}
              announce={(status) => session.announce(status)}
            />
          </section>
        ) : null}
      </li>
      {closing ? <ClosingPill closing={closing} onSettings={owner ? onSettings : undefined} settingsOpen={settingsOpen} /> : null}
      {example ? (
        <li>
          <ExampleTag className="sm-meta-pill" />
        </li>
      ) : null}
    </ul>
  );
}

/**
 * The Share panel's foot: the link with Copy link, and, when qr is true, the QR code of that same link under it
 * (M3d-47). Both read the one link given here, so the code always says what Copy link copies.
 */
export function ShareLink({ link, copied, onCopy, qr, announce }: { link: string; copied: boolean; onCopy(): void; qr: boolean; announce(status: string): void }) {
  return (
    <>
      <footer>
        <input type="text" readOnly value={link} aria-label="Link to this steelman" />
        <button type="button" className="sm-button cursor-interaction" onClick={onCopy}>
          <Icon name={copied ? "check" : "link"} size={14} />
          {copied ? "Copied" : "Copy link"}
        </button>
      </footer>
      {qr ? <ShareQr link={link} announce={announce} /> : null}
    </>
  );
}

/** A select that's faded doesn't open: a press on it says why instead (Hints.tsx shows its tooltip). */
const stopOpening = (event: ReactMouseEvent) => event.preventDefault();
/** Nor does the keyboard choose in it, though Tab still moves on and the browser's own shortcuts still work. */
const CHOOSING_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown", " ", "Enter"]);
const stopChoosing = (event: ReactKeyboardEvent) => {
  const typed = event.key.length === 1 && !event.ctrlKey && !event.metaKey;
  if (CHOOSING_KEYS.has(event.key) || typed) event.preventDefault();
};

/**
 * Beside the sharing pill, with a lock (M3b-5, I-05): "Closed Nov 7", or "Closes Nov 30 at 5 PM EST" while a time is
 * ahead, in the reader's own zone. The time is in its text, not a title, so it can be read on a phone and from the
 * keyboard. For the Owner it is a button that opens Settings, as the prototype's pill opens its settings.
 */
function ClosingPill({ closing, onSettings, settingsOpen }: { closing: Closing; onSettings?: () => void; settingsOpen: boolean }) {
  const text = closing.closed ? `Closed ${closedDay(closing)}` : closing.closesAt ? `Closes ${momentWithZone(closing.closesAt, closing.closesAt)}` : null;
  if (!text) return null;
  const inner = (
    <>
      <Icon name="lock" size={13} />
      {text}
    </>
  );
  return (
    <li className="sm-meta-closing">
      {onSettings ? (
        <button
          type="button"
          className="sm-meta-pill sm-closing-pill cursor-interaction"
          aria-haspopup="dialog"
          aria-expanded={settingsOpen}
          aria-controls={settingsOpen ? "sm-settings" : undefined}
          onClick={onSettings}
        >
          {inner}
        </button>
      ) : (
        <span className="sm-meta-pill sm-closing-pill">{inner}</span>
      )}
    </li>
  );
}

/** One person on the board: the owner sees a menu of roles by each name but their own; everyone else sees the role. */
interface PersonRowProps {
  person: Person;
  you: boolean;
  owner: boolean;
  locked: object;
  lockedBy: Blocked | null;
  onRole(role: Exclude<Role, "owner">): void;
  onRemove(): void;
}

function PersonRow({ person, you, owner, locked, lockedBy, onRole, onRemove }: PersonRowProps) {
  const name = person.name ?? "No username yet";
  return (
    <li className="sm-person">
      <span className={`sm-avatar${you ? " sm-you" : ""}`} aria-hidden="true">
        {person.name ? initials(person.name) : "?"}
      </span>
      <span>
        {/* A link to their profile (L-03), inside the span the prototype styles, so the row looks as it did. */}
        <UserLink name={person.name}>{name}</UserLink>
        {you ? <small> (you)</small> : null}
      </span>
      {person.role === "owner" ? (
        <span className="sm-person-role">Owner</span>
      ) : owner ? (
        <select aria-label={`Access level for ${name}`} value={person.role} {...locked} onChange={(event) => onRole(event.target.value as Exclude<Role, "owner">)}>
          {MEMBER_ROLES.map((each) => (
            <option key={each} value={each}>
              {MEMBER_ROLE[each]}
            </option>
          ))}
        </select>
      ) : (
        <span className="sm-person-role">{MEMBER_ROLE[person.role]}</span>
      )}
      {/* A button of its own at the row's end, as GitHub's collaborator rows have and as the prototype's × is: not an
          entry in the role menu, which saves on every change, so an arrow key could remove someone (M3b-7). */}
      {owner && person.role !== "owner" ? (
        <button
          type="button"
          className="sm-person-remove cursor-interaction"
          aria-label={`Remove ${person.name ?? "someone without a username"}`}
          data-tooltip={lockedBy?.why ?? "Remove"}
          {...(lockedBy ? { "aria-disabled": true, "data-blocked": "", "aria-describedby": lockedBy.noteId } : {})}
          onClick={() => lockedBy || onRemove()}
        >
          <Icon name="x" />
        </button>
      ) : null}
    </li>
  );
}

/**
 * A pending invitation by email (M3e-4, H-01), the prototype's row: a mail icon in a dashed avatar, the address, and
 * "Invited", as Notion labels one, with the role menu and a button to cancel it at the row's end, as Remove is. The
 * whole row carries ph-no-capture, so the address never reaches PostHog's replays or its clicks.
 */
function PendingRow({ invite, locked, lockedBy, onRole, onCancel }: { invite: PendingInvite; locked: object; lockedBy: Blocked | null; onRole(role: Exclude<Role, "owner">): void; onCancel(): void }) {
  return (
    <li className="sm-person sm-invited ph-no-capture">
      <span className="sm-avatar sm-pending" aria-hidden="true">
        <Icon name="mail" />
      </span>
      {/* A long address is cut short with "…" on one line, as Google Drive and GitHub cut long names, and is whole in
          its hover title and in the menu's and the button's names. */}
      <span className="sm-invite-who">
        <span className="sm-invite-address" title={invite.email}>
          {invite.email}
        </span>{" "}
        <small>Invited</small>
      </span>
      <select aria-label={`Access level for ${invite.email}`} value={invite.role} {...locked} onChange={(event) => onRole(event.target.value as Exclude<Role, "owner">)}>
        {MEMBER_ROLES.map((each) => (
          <option key={each} value={each}>
            {MEMBER_ROLE[each]}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="sm-person-remove cursor-interaction"
        aria-label={`Cancel invitation to ${invite.email}`}
        data-tooltip={lockedBy?.why ?? "Cancel invitation"}
        {...(lockedBy ? { "aria-disabled": true, "data-blocked": "", "aria-describedby": lockedBy.noteId } : {})}
        onClick={() => lockedBy || onCancel()}
      >
        <Icon name="x" />
      </button>
    </li>
  );
}

/** Whether what was typed in Add people is an email address rather than a username: an @ after its first character. */
const looksLikeEmail = (typed: string) => /.@/.test(typed.trim());

/**
 * The prototype's invite row, above People with access, as Google Drive's Add people is (M3b-7, H-01): a field for a
 * username, the role they'll have (it starts at "can contribute"), and Invite. Enter invites too. A problem shows
 * under the field and is read out, as GOV.UK's error message is. No names are suggested while typing: that would make
 * a directory of every account, and Google suggests only your own contacts.
 */
function InviteRow({
  session,
  lockedBy,
  note,
  onNote,
  onAdded,
}: {
  session: BoardSession;
  lockedBy: Blocked | null;
  note: { text: string; n: number } | null;
  onNote(text: string | null): void;
  onAdded(): void;
}) {
  const [typed, setTyped] = useState("");
  const [role, setRole] = useState<Exclude<Role, "owner">>("contributor");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Counts attempts, so the same problem twice is a new alert and is read out again.
  const [attempt, setAttempt] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const locked = lockedBy ? blockedProps(lockedBy) : {};

  async function send() {
    if (lockedBy || busy) return;
    setAttempt((n) => n + 1);
    if (!typed.trim()) {
      setProblem("Type who you want to add.");
      field.current?.focus();
      return;
    }
    setBusy(true);
    let refused: string | null;
    try {
      if (looksLikeEmail(typed)) {
        // An email address (M3e-4): what happened is said under the field, and never names the address.
        const answer = await session.inviteEmail(typed, role);
        refused = "problem" in answer ? answer.problem : null;
        if ("said" in answer) onNote(answer.said);
      } else {
        refused = await session.invite(typed, role);
      }
    } finally {
      setBusy(false);
    }
    setProblem(refused);
    if (refused) return field.current?.focus();
    setTyped("");
    onAdded();
    field.current?.focus();
  }

  return (
    <div className="sm-share-invite">
      <div className="sm-share-field" data-invalid={problem ? "" : undefined}>
        <input
          ref={field}
          id="sm-invite-field"
          type="text"
          autoComplete="off"
          spellCheck={false}
          placeholder="Username or email"
          aria-label="Add people"
          aria-invalid={problem ? true : undefined}
          aria-describedby={[problem ? "sm-invite-error" : "", lockedBy?.noteId ?? ""].filter(Boolean).join(" ") || undefined}
          readOnly={lockedBy !== null}
          {...(lockedBy ? { "aria-disabled": true, "data-blocked": "", "data-tooltip": lockedBy.why } : {})}
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value);
            setProblem(null);
            onNote(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void send();
            }
          }}
        />
        <select
          aria-label="Access level for new people"
          value={role}
          {...locked}
          {...(lockedBy ? { onMouseDown: stopOpening, onKeyDown: stopChoosing } : {})}
          onChange={(event) => lockedBy || setRole(event.target.value as Exclude<Role, "owner">)}
        >
          {MEMBER_ROLES.map((each) => (
            <option key={each} value={each}>
              {MEMBER_ROLE[each]}
            </option>
          ))}
        </select>
      </div>
      {/* On a phone the button shows only its icon, so Add people has room for "Username or email" (M3e-5). */}
      <button type="button" className="sm-button sm-solid sm-invite-button cursor-interaction" disabled={busy} {...locked} onClick={() => void send()}>
        <Icon name="user-plus" size={16} />
        <span>Invite</span>
      </button>
      {problem ? (
        <p key={attempt} className="sm-field-error" id="sm-invite-error" role="alert">
          {problem}
        </p>
      ) : note ? (
        <p key={`note-${note.n}`} className="sm-access-hint sm-invite-note" role="status">
          {note.text}
        </p>
      ) : null}
    </div>
  );
}
