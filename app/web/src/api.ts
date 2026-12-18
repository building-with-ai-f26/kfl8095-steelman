// The web app's way to the board's API. Each call goes as the person signed
// in (the browser sends their session cookie), or says which test account the
// tab is acting as (testUser.ts), and answers in the shared API types.

import { SPACE_ADMINS_POST, tooManyMessage } from "@steelman/shared";
import type { EmailNotifications, EmailInviteDone, PendingInvite, AccountCredits, AccountJobs, CheckDetails, CheckStartAnswer, DraftStartAnswer, SideDraftStartAnswer, AccountPurchases, AccountStatistics, Access, BoardChanges, BoardList, DeletedSteelman, BoardSnapshot, CombinePreview, CommentLinkState, FoundSpace, HideReason, FoundSpaces, HistoryEntry, MakePublicCounts, NewBoard, Person, Profile, PublicConfig, QueuedAction, ReportReason, SpaceAi, SpaceCanvas, SpaceMember, SpaceSummary, SpaceWriteAnswer, Standing, RefundPurchaseAnswer, StartPurchaseAnswer, StopJobAnswer, TestJobAnswer, UsernameChangeAnswer, WriteAnswer } from "@steelman/shared";
import { analyticsOn } from "./analyticsChoice.ts";
import { chosenTestUser } from "./testUser.ts";
import { noteWrite } from "./opening.ts";

/** The request never reached the service: the browser is offline, or the service is down. */
export class Unreachable extends Error {}

export type Answer = WriteAnswer | { status: "not_found" } | { status: "invalid" };

/** @param keepalive Lets the request finish after the tab closes. */
async function call(method: string, path: string, body?: unknown, keepalive = false): Promise<Response> {
  const person = chosenTestUser();
  const headers: Record<string, string> = person ? { "x-steelman-test-user": person } : {};
  // A write says when this browser's analytics are on, so the service may send its event (M2-12). Never on a read.
  if (method !== "GET" && analyticsOn()) headers["x-steelman-analytics"] = "on";
  if (body !== undefined) headers["content-type"] = "application/json";
  let response: Response;
  try {
    response = await fetch(`/api/${path}`, { method, headers, keepalive, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  } catch (error) {
    throw new Unreachable(String(error));
  }
  // A write the service took changes when its board last changed, which orders the list (M3d-9, opening.ts).
  const board = /^boards\/([^/?]+)/.exec(path)?.[1];
  if (method !== "GET" && response.ok && board) noteWrite(board);
  return response;
}

/** What the service says the web app should know when it starts, or null when it couldn't be read. */
export async function readConfig(): Promise<PublicConfig | null> {
  try {
    const response = await call("GET", "config");
    return response.ok ? ((await response.json()) as PublicConfig) : null;
  } catch {
    return null;
  }
}

/** Why a board can't be read: there's no such board, its Owner deleted it and this person could open it (I-08), or they may not open it. */
export type Closed = "missing" | "deleted" | "no_access" | "signed_out";

/** The answer to a read the service refused, as a Closed, or null when it didn't refuse. */
async function closedBy(response: Response): Promise<Closed | null> {
  if (response.status === 404) return ((await response.json().catch(() => null)) as { reason?: string } | null)?.reason === "deleted" ? "deleted" : "missing";
  if (response.status === 403) return "no_access";
  if (response.status === 401) return "signed_out";
  return null;
}

export async function readBoard(board: string): Promise<(BoardSnapshot & Standing) | Closed> {
  const response = await call("GET", `boards/${board}`);
  const closed = await closedBy(response);
  if (closed) return closed;
  if (!response.ok) throw new Error(`Reading the board failed: ${response.status}`);
  return (await response.json()) as BoardSnapshot & Standing;
}

export async function readChanges(board: string, after: number): Promise<(BoardChanges & Standing) | Closed> {
  const response = await call("GET", `boards/${board}/changes?after=${after}`);
  const closed = await closedBy(response);
  if (closed) return closed;
  if (!response.ok) throw new Error(`Asking for changes failed: ${response.status}`);
  return (await response.json()) as BoardChanges & Standing;
}

/** Makes a board (F-01). Answers its ID, or what to tell the person. */
/** The boards this person is on (E-03), or why not: signed out, or the service can't be reached. */
export async function listBoards(): Promise<BoardList | "signed_out" | "failed"> {
  try {
    const response = await call("GET", "boards");
    if (response.status === 401) return "signed_out";
    return response.ok ? ((await response.json()) as BoardList) : "failed";
  } catch {
    return "failed";
  }
}

export async function createBoard(board: NewBoard): Promise<string | { problem: string }> {
  let response: Response;
  try {
    response = await call("POST", "boards", board);
  } catch (error) {
    if (!(error instanceof Unreachable)) throw error;
    return { problem: "Your browser couldn’t reach Steelman. Try again." };
  }
  if (response.status === 401) return { problem: "You’ve been signed out. Reload the page to sign in." };
  if (response.status === 429) return { problem: tooManyMessage(((await response.json()) as { retryAfter: number }).retryAfter) };
  // The space was deleted, or they were taken out of it, since the sheet opened (M3d-19).
  if (response.status === 409) return { problem: "You aren’t in that space any more. Choose another space, or none." };
  // They were made a Member of a public space since the sheet opened, and only its Admins start a board there (M3d-34).
  if (response.status === 403 && (await response.json().catch(() => null))?.reason === "space_admins_post") return { problem: SPACE_ADMINS_POST };
  if (!response.ok) return { problem: "Steelman couldn’t make that board. Try again." };
  return ((await response.json()) as { board: string }).board;
}

/** The owner changes who can get in. Not queued: it needs the service there to answer. */
export async function setAccess(board: string, access: Access): Promise<Answer> {
  const response = await call("PUT", `boards/${board}/access`, access);
  if (response.status === 404) return { status: "not_found" };
  if (response.status === 400) return { status: "invalid" };
  if (response.status >= 500) throw new Unreachable(`The service answered ${response.status}`);
  return (await response.json()) as Answer;
}

/** Reports a wording (M2-3), or with `null` withdraws the reader's report. Not queued, like setAccess. */
export async function setReport(board: string, version: string, report: { reason: ReportReason; note: string } | null): Promise<Answer> {
  const path = `boards/${board}/versions/${encodeURIComponent(version)}/report`;
  const response = report ? await call("PUT", path, report) : await call("DELETE", path);
  if (response.status === 404) return { status: "not_found" };
  if (response.status === 400) return { status: "invalid" };
  if (response.status >= 500) throw new Unreachable(`The service answered ${response.status}`);
  return (await response.json()) as Answer;
}

/** An Editor or the Owner hides a wording with a reason (M2-4; "AI draft" on a marked wording, M4f-5), or with `null` restores it. Not queued. */
export async function setHidden(board: string, version: string, reason: HideReason | null): Promise<Answer> {
  const path = `boards/${board}/versions/${encodeURIComponent(version)}/hidden`;
  const response = reason ? await call("PUT", path, { reason }) : await call("DELETE", path);
  if (response.status === 404) return { status: "not_found" };
  if (response.status === 400) return { status: "invalid" };
  if (response.status >= 500) throw new Unreachable(`The service answered ${response.status}`);
  return (await response.json()) as Answer;
}

/** Options (M3a-2, A-07): an Editor or the Owner adds one with the ID the browser made, renames one, or deletes an empty one. Not queued. */
export async function addOption(board: string, option: { id: string; name: string }): Promise<Answer> {
  return answerOf(await call("POST", `boards/${board}/options`, option));
}

export async function renameOption(board: string, option: string, name: string): Promise<Answer> {
  return answerOf(await call("PUT", `boards/${board}/options/${encodeURIComponent(option)}`, { name }));
}

/** Renames the board's question (M3b-2, I-01): the Owner's, in Settings. */
export async function renameQuestion(board: string, question: string): Promise<Answer> {
  return answerOf(await call("PUT", `boards/${board}/question`, { question }));
}

/** Writes the steelman's context (I-09, M7-2), or removes it with "": the Owner's, in Settings. */
export async function setQuestionContext(board: string, context: string): Promise<Answer> {
  return answerOf(await call("PUT", `boards/${board}/context`, { context }));
}

/** Closes the board now, or reopens it (M3b-6, I-05): the Owner's, in Settings. */
export async function setClosed(board: string, closed: boolean): Promise<Answer> {
  return answerOf(await call(closed ? "PUT" : "DELETE", `boards/${board}/closed`));
}

/** Deletes the steelman, for 30 days (I-08): the Owner's. */
export async function deleteSteelman(board: string): Promise<Answer> {
  return answerOf(await call("DELETE", `boards/${board}`));
}

/** Restores a deleted steelman (I-08). One whose days are up isn't found. */
export async function restoreSteelman(board: string): Promise<Answer> {
  return answerOf(await call("PUT", `boards/${board}/restore`));
}

/** Erases a deleted steelman now, for good (I-08). */
export async function eraseSteelman(board: string): Promise<Answer> {
  return answerOf(await call("DELETE", `boards/deleted/${board}`));
}

/** The steelmen this person deleted and can still restore (I-08), or null when they can't be read. */
export async function listDeletedSteelmen(): Promise<DeletedSteelman[] | null> {
  try {
    const response = await call("GET", "boards/deleted");
    return response.ok ? ((await response.json()) as { boards: DeletedSteelman[] }).boards : null;
  } catch {
    return null;
  }
}

/** Turns the steelman's AI on or off (K-04, M4b-2): the Owner's. */
export async function setBoardAi(board: string, on: boolean): Promise<Answer> {
  return answerOf(await call("PUT", `boards/${board}/ai`, { on }));
}

/** Sets the moment the board closes, or clears it with null. A moment that has passed is answered as invalid. */
export async function setClosingTime(board: string, closesAt: string | null): Promise<Answer> {
  return answerOf(await call("PUT", `boards/${board}/closing`, { closesAt }));
}

/** `keepalive`, when the tab is closing and the request must finish after the page is gone. */
export async function deleteOption(board: string, option: string, keepalive = false): Promise<Answer> {
  return answerOf(await call("DELETE", `boards/${board}/options/${encodeURIComponent(option)}`, undefined, keepalive));
}

/** Reports that a source can't be opened (M3a-3, C-02), or with `false` withdraws or clears the report. Not queued. */
export async function setUnavailable(board: string, source: string, unavailable: boolean): Promise<Answer> {
  return answerOf(await call(unavailable ? "PUT" : "DELETE", `boards/${board}/sources/${encodeURIComponent(source)}/unavailable`));
}

async function answerOf(response: Response): Promise<Answer> {
  if (response.status === 404) return { status: "not_found" };
  if (response.status === 400) return { status: "invalid" };
  if (response.status >= 500) throw new Unreachable(`The service answered ${response.status}`);
  return (await response.json()) as Answer;
}

/** Everyone on the board, for Share's people list (M2-2b), or null when it can't be read now. */
export async function readPeople(board: string): Promise<Person[] | null> {
  return (await readSharing(board))?.people ?? null;
}

/**
 * Everyone on the board, and, for its Owner alone, the invitations by email nobody has taken up yet (M3e-4), or null
 * when they can't be read now.
 */
export async function readSharing(board: string): Promise<{ people: Person[]; invites?: PendingInvite[] } | null> {
  try {
    const response = await call("GET", `boards/${board}/people`);
    return response.ok ? ((await response.json()) as { people: Person[]; invites?: PendingInvite[] }) : null;
  } catch (error) {
    if (error instanceof Unreachable) return null;
    throw error;
  }
}

/** The Owner invites an email address at a role (M3e-4, H-01). Not queued: it's sent now. */
export async function inviteByEmail(board: string, email: string, role: Exclude<Person["role"], "owner">): Promise<Answer | EmailInviteDone> {
  return answerOf(await call("POST", `boards/${board}/invites`, { email, role }));
}

/** The Owner changes a pending invitation's role (M3e-4). Not queued, like setRole. */
export async function setInviteRole(board: string, invite: string, role: Exclude<Person["role"], "owner">): Promise<Answer> {
  return answerOf(await call("PUT", `boards/${board}/invites/${encodeURIComponent(invite)}`, { role }));
}

/** The Owner cancels a pending invitation (M3e-4). Not queued, like Remove. */
export async function cancelInvite(board: string, invite: string): Promise<Answer> {
  return answerOf(await call("DELETE", `boards/${board}/invites/${encodeURIComponent(invite)}`));
}

/** The board's History (M3a-4, J-03), newest first, or null when it can't be read now. */
export async function readHistory(board: string): Promise<HistoryEntry[] | null> {
  try {
    const response = await call("GET", `boards/${board}/history`);
    return response.ok ? ((await response.json()) as { entries: HistoryEntry[] }).entries : null;
  } catch (error) {
    if (error instanceof Unreachable) return null;
    throw error;
  }
}

/**
 * Where a comment's link leads (M3b-13, D-01, M-06), asked only when the board didn't send the comment: its state, or
 * null when it can't be read now.
 */
export async function readCommentLink(board: string, comment: string): Promise<CommentLinkState | null> {
  try {
    const response = await call("GET", `boards/${board}/comments/${encodeURIComponent(comment)}`);
    return response.ok ? ((await response.json()) as { comment: CommentLinkState }).comment : null;
  } catch (error) {
    if (error instanceof Unreachable) return null;
    throw error;
  }
}

/** Restores a deleted option from History (M3a-4). Not queued. */
export async function restoreOption(board: string, option: string): Promise<Answer> {
  return answerOf(await call("PUT", `boards/${board}/options/${encodeURIComponent(option)}/restore`));
}

/** Cites a source already on the board on a wording: from History, putting back one taken off (M3a-4). Not queued. */
export async function citeSource(board: string, version: string, source: string): Promise<Answer> {
  return answerOf(await call("PUT", `boards/${board}/versions/${encodeURIComponent(version)}/sources/${encodeURIComponent(source)}`));
}

/** Combines a wording into another argument in its option (M3a-7, A-10). Not queued, like a moderator's action. */
export async function combineWording(board: string, version: string, into: string): Promise<Answer> {
  return answerOf(await call("POST", `boards/${board}/versions/${encodeURIComponent(version)}/combine`, { into }));
}

/** Makes a wording its own argument, with the ID the browser made for it (M3a-7). Not queued. */
export async function separateWording(board: string, version: string, argumentId: string): Promise<Answer> {
  return answerOf(await call("POST", `boards/${board}/versions/${encodeURIComponent(version)}/separate`, { argumentId }));
}

/** Undoes a combine or a separation by its change number (M3a-7, J-04). Not queued. */
export async function undoChange(board: string, seq: number): Promise<Answer> {
  return answerOf(await call("PUT", `boards/${board}/changes/${seq}/undo`));
}

/** What combining a wording into an argument would do (M3a-7): whether the arguments become one, and who'd be asked to vote again. Null when it can't be read now. */
export async function readCombinePreview(board: string, version: string, into: string): Promise<CombinePreview | null> {
  try {
    const response = await call("GET", `boards/${board}/versions/${encodeURIComponent(version)}/combine?into=${encodeURIComponent(into)}`);
    return response.ok ? ((await response.json()) as CombinePreview) : null;
  } catch (error) {
    if (error instanceof Unreachable) return null;
    throw error;
  }
}

/** Adds someone to the board by their username, at a role (M3b-7, H-01): the Owner's. */
export async function invite(board: string, username: string, role: Exclude<Person["role"], "owner">): Promise<Answer> {
  return answerOf(await call("POST", `boards/${board}/invites`, { username, role }));
}

/**
 * Adds a comment (M3b-11, D-01) on the question, an option, or a wording, or with `parentId` a reply to a thread
 * (M3b-12), which names its thread's own subject too: sent at once, never queued.
 */
export async function addComment(board: string, comment: { id: string; optionId?: string; versionId?: string; parentId?: string; body: string }): Promise<Answer> {
  return answerOf(await call("POST", `boards/${board}/comments`, comment));
}

/** Resolves a thread by its first comment (M3b-12, D-01), or with `false` reopens it. Not queued. */
export async function setResolved(board: string, comment: string, resolved: boolean): Promise<Answer> {
  return answerOf(await call(resolved ? "PUT" : "DELETE", `boards/${board}/comments/${encodeURIComponent(comment)}/resolved`));
}

/** Deletes the reader's own comment (M3b-12, D-01): its text is erased and its place kept. Not queued. */
export async function deleteComment(board: string, comment: string): Promise<Answer> {
  return answerOf(await call("DELETE", `boards/${board}/comments/${encodeURIComponent(comment)}`));
}

/** An Editor or the Owner hides someone else's comment with a reason (M3b-14, D-01, J-02), or with `null` restores it. Not queued. */
export async function setCommentHidden(board: string, comment: string, reason: ReportReason | null): Promise<Answer> {
  const path = `boards/${board}/comments/${encodeURIComponent(comment)}/hidden`;
  return answerOf(reason ? await call("PUT", path, { reason }) : await call("DELETE", path));
}

/** Reports someone else's comment with a reason (J-01, D-01), or with `null` withdraws the reader's report. Not queued. */
export async function setCommentReport(board: string, comment: string, reason: ReportReason | null): Promise<Answer> {
  const path = `boards/${board}/comments/${encodeURIComponent(comment)}/report`;
  return answerOf(reason ? await call("PUT", path, { reason }) : await call("DELETE", path));
}

/** Removes a member from the board (M3b-7, H-01): the Owner's. */
export async function removeMember(board: string, account: string): Promise<Answer> {
  return answerOf(await call("DELETE", `boards/${board}/people/${encodeURIComponent(account)}`));
}

/** The owner sets someone's role. Not queued, like setAccess. */
export async function setRole(board: string, account: string, role: Exclude<Person["role"], "owner">): Promise<Answer> {
  const response = await call("PUT", `boards/${board}/people/${encodeURIComponent(account)}`, { role });
  if (response.status === 404) return { status: "not_found" };
  if (response.status === 400) return { status: "invalid" };
  if (response.status >= 500) throw new Unreachable(`The service answered ${response.status}`);
  return (await response.json()) as Answer;
}

/**
 * Sends one queued action. Every write says what the result should be, so sending one twice is safe.
 * @param keepalive For a removal sent as the tab closes, which has to arrive after the page is gone.
 */
export async function send(board: string, action: QueuedAction, keepalive = false): Promise<Answer> {
  const at = `boards/${board}`;
  const response = await (() => {
    switch (action.kind) {
      case "importance":
        return call("PUT", `${at}/arguments/${action.argumentId}/importance`, { value: action.value });
      case "articulation":
        return call("PUT", `${at}/versions/${action.versionId}/articulation`, { value: action.value });
      case "assess":
        return call("PUT", `${at}/versions/${action.versionId}/assessment`, { rev: action.rev, supported: action.supported });
      case "agreement":
        return call("PUT", `${at}/options/${action.optionId}/agreement`, { agree: action.agree });
      case "strongest":
        return call("PUT", `${at}/options/${action.optionId}/strongest`, { strongest: action.strongest });
      case "addArgument":
        return call("POST", `${at}/arguments`, { id: action.id, optionId: action.optionId, versionId: action.versionId, wording: action.wording, context: action.context });
      case "addWording":
        return call("POST", `${at}/arguments/${action.argumentId}/versions`, { id: action.id, wording: action.wording, context: action.context });
      case "edit":
        return call("PUT", `${at}/versions/${action.versionId}`, { baseRev: action.baseRev, wording: action.wording, context: action.context });
      case "delete":
        return call("DELETE", `${at}/versions/${action.versionId}`, undefined, keepalive);
      case "addSource":
        return call("POST", `${at}/versions/${action.versionId}/sources`, { id: action.id, name: action.name, locator: action.locator, finding: action.finding, backsUp: "", limits: "" });
      case "editSource":
        return call("PUT", `${at}/sources/${action.sourceId}`, { name: action.name, locator: action.locator, finding: action.finding, backsUp: action.backsUp, limits: action.limits });
      case "uncite":
        return call("DELETE", `${at}/versions/${action.versionId}/sources/${action.sourceId}`, undefined, keepalive);
    }
  })();
  if (response.status === 404) return { status: "not_found" };
  if (response.status === 400) return { status: "invalid" };
  if (response.status >= 500) throw new Unreachable(`The service answered ${response.status}`);
  return (await response.json()) as Answer;
}

/** Whether this account has been shown the tour (L-02), or null when the service can't say, and then it doesn't show. */
export async function readTour(): Promise<boolean | null> {
  try {
    const response = await call("GET", "account/tour");
    return response.ok ? ((await response.json()) as { seen: boolean }).seen : null;
  } catch {
    return null;
  }
}

/** Tells the service the tour has been shown, so it isn't shown again on any device. If this doesn't arrive, it shows once more. */
export async function markTourSeen(): Promise<void> {
  try {
    await call("PUT", "account/tour");
  } catch {
    // Nothing to tell the reader: at worst the tour opens again on their next board.
  }
}

/** Your account (M-07): who you are and how you sign in. */
export interface MyAccount {
  username: string | null;
  email: string | null;
  signIn: string[];
}

export async function readMyAccount(): Promise<MyAccount | "signed_out"> {
  const response = await call("GET", "account");
  if (response.status === 401) return "signed_out";
  if (!response.ok) throw new Error(`Reading your account failed: ${response.status}`);
  return (await response.json()) as MyAccount;
}

/** Your two email choices (L-07, M3e-5), or null when they can't be read now. */
export async function readEmailNotifications(): Promise<EmailNotifications | null> {
  try {
    const response = await call("GET", "account/notifications");
    return response.ok ? ((await response.json()) as EmailNotifications) : null;
  } catch (error) {
    if (error instanceof Unreachable) return null;
    throw error;
  }
}

/** Changes one email choice (M3e-5). Answers both as they now are, or null when it wasn't saved. */
export async function setEmailNotifications(choice: Partial<EmailNotifications>): Promise<EmailNotifications | null> {
  try {
    const response = await call("PUT", "account/notifications", choice);
    return response.ok ? ((await response.json()) as EmailNotifications) : null;
  } catch (error) {
    if (error instanceof Unreachable) return null;
    throw error;
  }
}

/** What an unsubscribe link is for (M3e-5), sent in the body so it reaches no address the service logs; null for a link that doesn't work. "unreachable" when Steelman can't be reached. */
export async function checkUnsubscribe(token: string): Promise<"replies" | "closing" | "all" | null | "unreachable"> {
  try {
    const response = await call("POST", "unsubscribe/check", { token });
    if (!response.ok) return "unreachable";
    return ((await response.json()) as { kind: "replies" | "closing" | "all" | null }).kind;
  } catch (error) {
    if (error instanceof Unreachable) return "unreachable";
    throw error;
  }
}

/** Turns off the email an unsubscribe link is for (M3e-5). Answers whether the service answered. */
export async function unsubscribe(token: string): Promise<boolean> {
  try {
    return (await call("POST", "unsubscribe", { token })).ok;
  } catch (error) {
    if (error instanceof Unreachable) return false;
    throw error;
  }
}

/** Your statistics (L-09): counts of what you wrote, worked out by the service for you alone. "failed" when they can't be read. */
export async function readMyStatistics(): Promise<AccountStatistics | "signed_out" | "failed"> {
  try {
    const response = await call("GET", "account/statistics");
    if (response.status === 401) return "signed_out";
    if (!response.ok) return "failed";
    return (await response.json()) as AccountStatistics;
  } catch {
    return "failed";
  }
}

/**
 * A person's profile (L-03, M3d-16), from the boards where you have a role. "missing" when no one has the name or
 * holds it after a change; the answer carries the current name, so a held old name gives the new one.
 */
export async function readProfile(username: string): Promise<Profile | "missing" | "signed_out" | "failed"> {
  try {
    const response = await call("GET", `people/${encodeURIComponent(username)}`);
    if (response.status === 401) return "signed_out";
    if (response.status === 404) return "missing";
    if (!response.ok) return "failed";
    return (await response.json()) as Profile;
  } catch {
    return "failed";
  }
}

/** Download your data: saves steelman-data.json. Through fetch, so a tab acting as a test account downloads that account's. */
export async function downloadMyData(): Promise<boolean> {
  try {
    const response = await call("GET", "account/data");
    if (!response.ok) return false;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(await response.blob());
    link.download = "steelman-data.json";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 2_000);
    return true;
  } catch {
    return false;
  }
}

/**
 * Changing your username (L-04): the service's answer, or "failed" when it can't be reached or answers something
 * else. A refusal names why; one for changing again too soon says when it's allowed.
 */
export async function changeMyUsername(username: string): Promise<UsernameChangeAnswer | "failed"> {
  try {
    const response = await call("PUT", "account/username", { username });
    if (response.status !== 200 && response.status !== 400 && response.status !== 409) return "failed";
    const answer = (await response.json()) as UsernameChangeAnswer | { reason: "invalid" };
    if (!("status" in answer)) return { status: "refused", reason: "invalid" };
    return answer;
  } catch {
    return "failed";
  }
}

/** Your own AI switch (K-04, M4b-2), or null when it can't be read now. */
export async function readMyAi(): Promise<{ on: boolean } | null> {
  try {
    const response = await call("GET", "account/ai");
    return response.ok ? ((await response.json()) as { on: boolean }) : null;
  } catch {
    return null;
  }
}

/** Your credits (K-04, M4b-4): the balance and a page of your ledger rows, starting before the row `before` names. Null when they can't be read now. */
export async function readMyCredits(before: string | null = null): Promise<AccountCredits | null> {
  try {
    const response = await call("GET", before === null ? "account/credits" : `account/credits?before=${encodeURIComponent(before)}`);
    return response.ok ? ((await response.json()) as AccountCredits) : null;
  } catch {
    return null;
  }
}

/** Your AI jobs (M4c-5): "signed_out" when the service says nobody is signed in, and null when it can't be reached. */
export async function readMyJobs(): Promise<AccountJobs | "signed_out" | null> {
  try {
    const response = await call("GET", "account/jobs");
    if (response.status === 401) return "signed_out";
    return response.ok ? ((await response.json()) as AccountJobs) : null;
  } catch {
    return null;
  }
}

/** Stops one of your own AI jobs (M4c-5). */
export async function stopMyJob(job: string): Promise<StopJobAnswer | "failed"> {
  try {
    const response = await call("POST", `account/jobs/${encodeURIComponent(job)}/stop`);
    return response.ok ? ((await response.json()) as StopJobAnswer) : "failed";
  } catch {
    return "failed";
  }
}

/** Starts a test job on a steelman (M4c-5): the job, or the refusal the service gave, or "unreachable". */
export async function startTestJob(board: string): Promise<TestJobAnswer | "unreachable"> {
  try {
    const response = await call("POST", `boards/${board}/test-jobs`);
    if (response.status === 404) return { status: "refused", reason: "no_access" };
    const body = (await response.json()) as TestJobAnswer;
    return body;
  } catch {
    return "unreachable";
  }
}

/**
 * Asks AI to check a wording (K-02, M4e-8): of the revision the reader saw. The job, or the refusal the service gave;
 * "not_found" when the service has no such wording or no queue, "invalid" when it couldn't read the request, and
 * "unreachable" when it couldn't be reached.
 */
export async function startCheck(board: string, version: string, rev: number, credits?: number): Promise<CheckStartAnswer | "not_found" | "invalid" | "unreachable"> {
  try {
    const response = await call("POST", `boards/${board}/versions/${encodeURIComponent(version)}/checks`, { rev, credits });
    if (response.status === 404) return "not_found";
    if (response.status === 400) return "invalid";
    // An answer that isn't the service's JSON gets the honest default: the check didn't start.
    return ((await response.json().catch(() => null)) as CheckStartAnswer | null) ?? "invalid";
  } catch {
    return "unreachable";
  }
}

/**
 * Asks AI for a clearer wording of a row (K-03, M4f-4), with the person's optional note. The job, or the refusal the
 * service gave; "not_found" when the service has no such argument or offers no drafts, "invalid" when it couldn't read
 * the request, and "unreachable" when it couldn't be reached. `credits` is the price Start showed, so a price moved since
 * is refused with price_changed and nothing spent (M4j-5).
 */
export async function startWordingDraft(board: string, argument: string, focus: string, research = true, credits?: number): Promise<DraftStartAnswer | "not_found" | "invalid" | "unreachable"> {
  try {
    const response = await call("POST", `boards/${board}/arguments/${encodeURIComponent(argument)}/drafts`, { focus, research, credits });
    if (response.status === 404) return "not_found";
    if (response.status === 400) return "invalid";
    return ((await response.json().catch(() => null)) as DraftStartAnswer | null) ?? "invalid";
  } catch {
    return "unreachable";
  }
}

/** Starts a side's argument draft (M4g-5). `credits`, as for a row's draft, is the price Start showed (M4j-5). */
export async function startSideDraft(board: string, option: string, focus: string, research = true, credits?: number): Promise<SideDraftStartAnswer | "not_found" | "invalid" | "unreachable"> {
  try {
    const response = await call("POST", `boards/${board}/options/${encodeURIComponent(option)}/drafts`, { focus, research, credits });
    if (response.status === 404) return "not_found";
    if (response.status === 400) return "invalid";
    return ((await response.json().catch(() => null)) as SideDraftStartAnswer | null) ?? "invalid";
  } catch {
    return "unreachable";
  }
}

/** A wording's newest check in full, for its panel (K-02, M4e-8), or null when it can't be read. */
export async function readCheck(board: string, version: string): Promise<CheckDetails | null> {
  try {
    const response = await call("GET", `boards/${board}/versions/${encodeURIComponent(version)}/check`);
    return response.ok ? ((await response.json()) as CheckDetails) : null;
  } catch {
    return null;
  }
}

/**
 * Your purchases of credits (K-04, M4d-7): whether buying is on, the packs, and your purchases. "signed_out" when the
 * service says nobody is signed in, and null when they can't be read.
 */
export async function readMyPurchases(): Promise<AccountPurchases | "signed_out" | null> {
  try {
    const response = await call("GET", "account/purchases");
    if (response.status === 401) return "signed_out";
    return response.ok ? ((await response.json()) as AccountPurchases) : null;
  } catch {
    return null;
  }
}

/** A response's JSON body, or null when it has none. */
async function bodyOf(response: Response): Promise<Record<string, unknown> | null> {
  const body: unknown = await response.json().catch(() => null);
  return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : null;
}

/**
 * Starts buying a pack (M4d-7): Stripe's page's address, the service's refusal, or why it couldn't be asked. Only the
 * answers the route gives are read as such; anything else (a 500, a 403 from the origin check) is "failed".
 */
export async function buyPack(pack: string): Promise<StartPurchaseAnswer | "off" | "signed_out" | "unreachable" | "failed"> {
  try {
    const response = await call("POST", "account/purchases", { pack });
    if (response.status === 404) return "off";
    if (response.status === 401) return "signed_out";
    if (response.status === 400) return { status: "refused", reason: "unknown_pack" };
    const body = await bodyOf(response);
    if (response.status === 200 && body?.status === "started" && typeof body.url === "string" && typeof body.purchase === "string") return { status: "started", purchase: body.purchase, url: body.url };
    if (response.status === 429 && body?.reason === "hourly_limit" && typeof body.limit === "number") return { status: "refused", reason: "hourly_limit", limit: body.limit };
    if (response.status === 502 && body?.status === "failed" && body.reason === "stripe_failed" && typeof body.purchase === "string") return { status: "failed", reason: "stripe_failed", purchase: body.purchase };
    return "failed";
  } catch {
    return "unreachable";
  }
}

const REFUSED_REFUNDS = new Set(["not_paid", "disputed", "too_late", "nothing_unused"]);

/**
 * Refunds what is unused of one of your purchases (M4d-7): the service's answer, or why it couldn't be asked. Only the
 * answers the route gives are read as such; anything else (a 500, a 403 from the origin check) is "failed", and then
 * nobody knows here whether the refund went through.
 */
export async function refundMyPurchase(purchase: string): Promise<RefundPurchaseAnswer | "not_found" | "signed_out" | "unreachable" | "failed"> {
  try {
    const response = await call("POST", `account/purchases/${encodeURIComponent(purchase)}/refund`);
    if (response.status === 404) return "not_found";
    if (response.status === 401) return "signed_out";
    const body = await bodyOf(response);
    if (response.status === 200 && body?.status === "refunded" && typeof body.credits === "number" && typeof body.cents === "number") return { status: "refunded", credits: body.credits, cents: body.cents };
    if (response.status === 409 && body?.status === "refused" && REFUSED_REFUNDS.has(String(body.reason))) return { status: "refused", reason: body.reason as "not_paid" | "disputed" | "too_late" | "nothing_unused" };
    if (response.status === 429 && (body?.reason === "hourly_limit" || body?.reason === "monthly_limit") && typeof body.limit === "number") return { status: "refused", reason: body.reason, limit: body.limit };
    if (response.status === 502 && body?.status === "failed" && (body.reason === "stripe_failed" || body.reason === "stripe_unanswered") && typeof body.credits === "number") return { status: "failed", reason: body.reason, credits: body.credits };
    return "failed";
  } catch {
    return "unreachable";
  }
}

/** Turns your own AI on or off (K-04, M4b-2). False when the service didn't take it. */
export async function setMyAi(on: boolean): Promise<boolean> {
  try {
    return (await call("PUT", "account/ai", { on })).ok;
  } catch {
    return false;
  }
}

/** Delete account, confirmed by the username they typed. */
export async function deleteMyAccount(username: string): Promise<"done" | "wrong_username" | "failed"> {
  try {
    const response = await call("POST", "account/delete", { username });
    if (response.ok) return "done";
    return response.status === 400 ? "wrong_username" : "failed";
  } catch {
    return "failed";
  }
}

// Spaces (M3d-19; G-01, G-02, G-05): the screens' way to M3d-17's routes. A space's writes aren't queued, as a board
// Owner's settings aren't (architecture §3): each needs the service there to answer, and a form keeps what was typed
// when it can't be sent.

/** What a space's write answers: the service's answer, not found, invalid, or unreachable. */
export type SpaceAnswer = SpaceWriteAnswer | { status: "not_found" } | { status: "invalid" } | { status: "unreachable" };

async function spaceAnswerOf(send: () => Promise<Response>): Promise<SpaceAnswer> {
  try {
    const response = await send();
    if (response.status === 404) return { status: "not_found" };
    if (response.status === 400) return { status: "invalid" };
    if (response.status >= 500) return { status: "unreachable" };
    return (await response.json()) as SpaceAnswer;
  } catch {
    return { status: "unreachable" };
  }
}

/** Your spaces, by name, or null when they can't be read now. Only members learn that a space exists. */
export async function listSpaces(): Promise<SpaceSummary[] | null> {
  try {
    const response = await call("GET", "spaces");
    return response.ok ? ((await response.json()) as { spaces: SpaceSummary[] }).spaces : null;
  } catch {
    return null;
  }
}

/** Makes a space with the ID the browser made, so sending it twice makes one space. */
export function createSpace(space: { id: string; name: string; about: string; canvas: SpaceCanvas }): Promise<SpaceAnswer> {
  return spaceAnswerOf(() => call("POST", "spaces", space));
}

/** A space's name, about text, and canvas, always sent together: an Admin's or the Owner's. */
/** @param keepalive Lets the save finish after the page goes, for a canvas the arrow keys left waiting (SpaceSettings). */
export function updateSpace(space: string, settings: { name: string; about: string; canvas: SpaceCanvas }, keepalive = false): Promise<SpaceAnswer> {
  return spaceAnswerOf(() => call("PUT", `spaces/${encodeURIComponent(space)}`, settings, keepalive));
}

/** A space's AI switches (K-04, M4b-2), which only its Owner and Admins read, or null when they can't be read now. */
export async function readSpaceAi(space: string): Promise<SpaceAi | null> {
  try {
    const response = await call("GET", `spaces/${encodeURIComponent(space)}/ai`);
    return response.ok ? ((await response.json()) as SpaceAi) : null;
  } catch {
    return null;
  }
}

/** Turns a space's AI, or one AI feature it allows, on or off (K-04, M4b-2): an Admin's or the Owner's. */
export function setSpaceAi(space: string, change: Partial<SpaceAi>): Promise<SpaceAnswer> {
  return spaceAnswerOf(() => call("PUT", `spaces/${encodeURIComponent(space)}/ai`, change));
}

/**
 * A space's members, Owner first, or null when they can't be read now. In a public space only its Admins and its Owner
 * may read them (M3d-20), so the page doesn't ask for anyone else.
 */
export async function readSpacePeople(space: string): Promise<SpaceMember[] | null> {
  try {
    const response = await call("GET", `spaces/${encodeURIComponent(space)}/people`);
    return response.ok ? ((await response.json()) as { people: SpaceMember[] }).people : null;
  } catch {
    return null;
  }
}

// Public spaces (M3d-20, G-07): Find spaces, Join, and the Owner's visibility, with Make public's counts. Find spaces
// sends no search text: the page filters its answer in the browser.

/** The public spaces you aren't in, most members first, or null when they can't be read now. */
export async function findSpaces(): Promise<FoundSpace[] | null> {
  try {
    const response = await call("GET", "spaces/public");
    return response.ok ? ((await response.json()) as FoundSpaces).spaces : null;
  } catch {
    return null;
  }
}

/** Joins a public space as a Member. A space that isn't public, or that an Admin removed you from, isn't found. */
export function joinSpace(space: string): Promise<SpaceAnswer> {
  return spaceAnswerOf(() => call("POST", `spaces/${encodeURIComponent(space)}/join`, {}));
}

/** The Owner's choice of who can find the space. */
export function setSpaceVisibility(space: string, visibility: "private" | "public"): Promise<SpaceAnswer> {
  return spaceAnswerOf(() => call("PUT", `spaces/${encodeURIComponent(space)}/visibility`, { visibility }));
}

/** What Make public's question counts, for the space's Owner, or null when it can't be read now. */
export async function readMakePublicCounts(space: string): Promise<MakePublicCounts | null> {
  try {
    const response = await call("GET", `spaces/${encodeURIComponent(space)}/visibility`);
    return response.ok ? ((await response.json()) as MakePublicCounts) : null;
  } catch {
    return null;
  }
}

/** Adds someone to a space by their username, as an Admin or a Member. Someone already in it gets the new role. */
export function inviteToSpace(space: string, username: string, role: "admin" | "member"): Promise<SpaceAnswer> {
  return spaceAnswerOf(() => call("POST", `spaces/${encodeURIComponent(space)}/invites`, { username, role }));
}

export function setSpaceRole(space: string, account: string, role: "admin" | "member"): Promise<SpaceAnswer> {
  return spaceAnswerOf(() => call("PUT", `spaces/${encodeURIComponent(space)}/people/${encodeURIComponent(account)}`, { role }));
}

export function removeFromSpace(space: string, account: string): Promise<SpaceAnswer> {
  return spaceAnswerOf(() => call("DELETE", `spaces/${encodeURIComponent(space)}/people/${encodeURIComponent(account)}`));
}
