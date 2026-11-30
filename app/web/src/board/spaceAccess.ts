// The words for who can get in (H-02, G-05, M3d-18), in one place, for the
// pill, Share's General access and its hint, and what is read out after a
// change. A board shared with everyone in its space names the space only for
// a reader who is in it (the service sends the name to members alone);
// anyone else reads "the space". As Google Drive's General access names the
// organisation ("Anyone in <organisation>"), Notion's "Everyone at
// <workspace>", and Figma's "Anyone at <team>" (from memory), the choice
// names the group, and the role follows the link's. On a board in a public
// space (M3d-20, security review F5), the hint says that anyone with an
// account can join the space and then get in, so its Owner knows how far it
// reaches. When the board's Owner isn't in its space (M3d-40), the hint
// tells them that no one can open it through the space, under General access,
// where Google Drive says who can open a file (checked live on Nov 29).

import type { Access } from "@steelman/shared";

type LinkRole = Access["linkRole"];

/** What each role a link or a space may give lets people do, as the hint's sentence says it. */
const MAY: Record<LinkRole, string> = { viewer: "read", voter: "read and vote", contributor: "read, vote, and write" };
/** The same for everyone in a space, who find the board in their list: "Everyone in POD 6 can find this steelman and vote." */
const SPACE_MAY: Record<LinkRole, string> = { viewer: "find this steelman and read it", voter: "find this steelman and vote", contributor: "find this steelman, vote, and write" };
/** The verb after a change is read out, and in History: "Anyone with the link can vote." */
export const LINK_CAN: Record<LinkRole, string> = { viewer: "view", voter: "vote", contributor: "contribute" };

/** The space's name for this reader, or "the space" when they aren't in it. */
const called = (spaceName: string | null) => spaceName ?? "the space";

/** The pill's text and the General access choice. */
export function generalLabel(general: Access["general"], spaceName: string | null): string {
  if (general === "link") return "Anyone with the link";
  if (general === "space") return `Everyone in ${called(spaceName)}`;
  return "Invited only";
}

/** The General access choice on a board that isn't in a space, which can't be chosen until it is. */
export const NO_SPACE_LABEL = "Everyone in a space";

/** What the Owner reads when the board is shared with a space they aren't in (M3d-40), so no one gets in through it. */
const SPACE_CLOSED = "You aren’t in this steelman’s space, so no one can open it through the space. Only invited people can open it now.";

/**
 * The first sentence under General access. `visibility` is the space's, when the reader is told it's public.
 * `spaceClosed` is true when the service says the Owner isn't in the board's space (M3d-40): then the saved setting
 * reaches no one, and the hint says so, unless the Owner has just chosen the link.
 */
export function accessHint(access: Access, spaceName: string | null, visibility?: "public", spaceClosed = false): string {
  if (access.general === "link") return `Anyone with the link can ${MAY[access.linkRole]}.`;
  if (spaceClosed) return SPACE_CLOSED;
  if (access.general === "space" && visibility === "public") return `Anyone with a Steelman account can join ${called(spaceName)} and then ${SPACE_MAY[access.linkRole]}.`;
  if (access.general === "space") return `Everyone in ${called(spaceName)} can ${SPACE_MAY[access.linkRole]}.`;
  return "Only invited people can open it.";
}

/** What is read out once a change of General access is saved. */
export function accessAnnouncement(access: Access, spaceName: string | null): string {
  if (access.general === "link") return `Anyone with the link can ${LINK_CAN[access.linkRole]}.`;
  if (access.general === "space") return `Everyone in ${called(spaceName)} can ${LINK_CAN[access.linkRole]}.`;
  return "Only invited people can open it.";
}
