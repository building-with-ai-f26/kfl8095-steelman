// One wording on its card, as the prototype draws it (cardFace in
// docs/prototype/source/steelman-refined.html): the claim, who wrote it, and
// the credibility meter. A wording someone deleted keeps its place, marked.
// The wording opens the card, which is what a version's link points at
// (M-06). Its ⋯ menu (A-12) offers what the reader's role allows: the author
// edits in place and deletes; anyone else who may write suggests a revised
// version; everyone copies the link. An open card shows its context, its
// evidence, and the assessment (Evidence.tsx). The card shows the reader's
// own edit and assessment as soon as they're made.
//
// A wording AI wrote (K-01, M4f-5) has the prototype's warm-gray card
// (.sm-card.sm-ai) and its byline, "lin.zhao’s AI" beside the robot, whose
// hint code writes from the job (ai-words.ts). As GitHub names the person a
// bot acted for, the byline names the person who asked, and as Gmail's "Help
// me write" warns that AI can be wrong, the hint ends with a caution. Its Hide
// menu adds "AI draft" with the robot.

import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { useExit } from "./drawer.ts";
import { createPortal } from "react-dom";
import { REPORT_REASONS, credibility, credibilityLabel } from "@steelman/shared";
import type { HideReason, ReportReason, VersionAi, VersionRow } from "@steelman/shared";
import { Icon } from "../icons.tsx";
import type { IconName } from "../icons.tsx";
import { assessmentShown, editShown, isLiveVersion } from "./display.ts";
import type { MenuItem } from "./display.ts";
import { DraftCard, cleanDraft } from "./Forms.tsx";
import type { DraftText } from "./Forms.tsx";
import { Evidence, SourceCount } from "./Evidence.tsx";
import { CommentBubble } from "./Comments.tsx";
import { FaceCheck } from "./Check.tsx";
import type { CommentBubbles } from "./Comments.tsx";
import type { EvidenceBoard } from "./Evidence.tsx";
import { UserLink } from "../UserLink.tsx";
import { AI_DRAFT_REASON, aiByline, aiHint, hideReasonsFor } from "./ai-words.ts";

/** Which version is open, which one a link just brought into view, what its evidence needs, and what a card can ask of the board. */
export interface Opening {
  open: string | null;
  arrived: string | null;
  evidence: EvidenceBoard;
  toggle(versionId: string): void;
  copyLink(versionId: string): void;
  menu: CardMenu;
  /** The speech bubble on each card (M3b-11, D-01). */
  comments: CommentBubbles;
}

/** What a card's ⋯ menu does (A-12), and which wording its author is editing. */
export interface CardMenu {
  items(version: VersionRow): MenuItem[];
  editing: string | null;
  edit(versionId: string): void;
  /** The text of the edit open on this wording, as last typed, kept while its column is hidden (M3d-6); none for a fresh edit. */
  editDraft(versionId: string): DraftText | undefined;
  editChange(versionId: string, draft: DraftText): void;
  save(version: VersionRow, draft: DraftText): void;
  cancel(versionId: string): void;
  suggest(version: VersionRow): void;
  remove(version: VersionRow): void;
  /** Report someone else's wording (M2-3), or withdraw the reader's report. */
  report(version: VersionRow, reason: ReportReason, note: string): void;
  withdrawReport(version: VersionRow): void;
  /** An Editor's or the Owner's (M2-4): hide a wording with a reason, or restore it. */
  hide(version: VersionRow, reason: HideReason): void;
  restore(version: VersionRow): void;
  /** An Editor's or the Owner's (M3a-7): pick the argument to combine it with, or drag it there; or separate it. */
  combine(version: VersionRow, via: "menu" | "handle"): void;
  separate(version: VersionRow): void;
  /** Brings an argument into view: from a row or a wording combined into it. */
  goTo(argumentId: string): void;
  dragStart(version: VersionRow): void;
  dragEnd(): void;
  /** What a wording someone else moved says in its old place, until Update, or null when it hasn't moved. */
  moved(version: VersionRow, row: string): ReactNode;
}

/** @param row The argument the card is drawn in: a wording someone else moved stays there, marked, until Update (M3a-7). */
export function Card({ version, opening, inTrack = false, row }: { version: VersionRow; opening: Opening; inTrack?: boolean; row?: string }) {
  const face = inTrack ? " sm-version-face" : "";
  const [menu, setMenu] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  /** The flag opens the menu at Hide's reasons (M2-4), when the reader may hide. */
  const [startAt, setStartAt] = useState<"items" | "hideReasons">("items");
  /** Whether an Editor or the Owner has asked to see what a hidden wording said (J-02). */
  const [showClaim, setShowClaim] = useState(false);
  if (version.hidden && !version.deleted) {
    // Hidden by a moderator (M2-4), in the prototype's words. An Editor or the Owner also has Restore, and sees what it
    // said only when they press the note, since their screen is often the class's projector (J-02; the class
    // simulation, Dec 17), as GitHub folds a hidden comment under "Show comment".
    const items = opening.menu.items(version);
    const claimId = `sm-removed-claim-${version.id}`;
    return (
      <article className={`sm-card sm-removed${face}`} data-card={version.id}>
        {items.includes("restore") ? (
          <>
            <button
              ref={menuButton}
              type="button"
              className="sm-card-menu-button cursor-interaction"
              aria-haspopup="menu"
              aria-expanded={menu}
              aria-label="Options for this version"
              data-tooltip="Options"
              onClick={() => setMenu(!menu)}
            >
              <Icon name="ellipsis" />
            </button>
            {menu ? (
              <VersionMenu
                trigger={menuButton}
                items={items}
                onClose={() => setMenu(false)}
                onChoose={(item) => {
                  setMenu(false);
                  menuButton.current?.focus();
                  if (item === "restore") opening.menu.restore(version);
                  else if (item === "copyLink") opening.copyLink(version.id);
                }}
                onReport={() => undefined}
                onHide={() => undefined}
              />
            ) : null}
          </>
        ) : null}
        {version.wording !== null ? (
          <>
            <p className="sm-removed-note">
              <button
                type="button"
                className="sm-removed-show cursor-interaction"
                aria-expanded={showClaim}
                aria-controls={showClaim ? claimId : undefined}
                aria-describedby={`${claimId}-hint`}
                data-tooltip={showClaim ? "Hide what it said" : "Show what it said"}
                onClick={() => setShowClaim(!showClaim)}
              >
                <Icon name="eye-off" />
                {removedNote(version.hiddenReason)}
                <Icon name={showClaim ? "chevron-up" : "chevron-down"} />
              </button>
            </p>
            {/* What pressing does, in a sentence, for a screen reader (rule 13; the second reader, Dec 17). */}
            <p className="sm-sr" id={`${claimId}-hint`}>
              {showClaim ? "Press to hide what it said." : "Press to show what it said."}
            </p>
          </>
        ) : (
          <p className="sm-removed-note">
            <Icon name="eye-off" />
            {removedNote(version.hiddenReason)}
          </p>
        )}
        {/* ph-no-capture: PostHog's autocapture would send this text, which someone wrote. */}
        {version.wording !== null && showClaim ? (
          <p className="sm-removed-claim ph-no-capture" id={claimId}>
            {version.wording}
          </p>
        ) : null}
      </article>
    );
  }
  if (!isLiveVersion(version)) {
    return (
      <article className={`sm-card sm-removed sm-gone${face}`} data-card={version.id}>
        <p className="sm-removed-note">
          <Icon name="trash-2" />
          {`Deleted by ${version.authorName}`}
        </p>
      </article>
    );
  }
  // An edit in progress stays open when a poll brings someone else's move of this wording: what's typed isn't lost.
  const moved = row !== undefined && opening.menu.editing !== version.id ? opening.menu.moved(version, row) : null;
  if (moved) {
    return (
      <article className={`sm-card sm-removed sm-gone${face}`} data-card={version.id}>
        {moved}
      </article>
    );
  }
  const open = opening.open === version.id;
  const reveal = `sm-reveal-${version.id}`;
  const edited = editShown(version, opening.evidence.mine);
  const assessment = assessmentShown(edited, opening.evidence.mine);
  // A source the reader removed is off the card already: held for Undo, or on its way and not yet back.
  const removed = new Set(opening.evidence.mine.flatMap((action) => (action.kind === "uncite" && action.versionId === version.id ? [action.sourceId] : [])));
  if (opening.evidence.removing?.versionId === version.id) removed.add(opening.evidence.removing.sourceId);
  const sourceIds = removed.size > 0 ? edited.sourceIds.filter((id) => !removed.has(id)) : edited.sourceIds;
  const shown: VersionRow = { ...edited, sourceIds, yes: assessment.yes, no: assessment.no, myAssessment: assessment.mine };
  const mayCombine = opening.menu.items(shown).includes("combine");
  if (opening.menu.editing === version.id) return <EditCard version={shown} className={face.trim()} menu={opening.menu} />;
  const choose = (item: MenuItem) => {
    setMenu(false);
    if (item === "copyLink") {
      menuButton.current?.focus();
      opening.copyLink(version.id);
    } else if (item === "edit") opening.menu.edit(version.id);
    else if (item === "suggest") opening.menu.suggest(shown);
    else if (item === "combine") opening.menu.combine(shown, "menu");
    else if (item === "separate") opening.menu.separate(shown);
    else if (item === "withdrawReport") {
      menuButton.current?.focus();
      opening.menu.withdrawReport(shown);
    } else opening.menu.remove(shown);
  };
  const report = (reason: ReportReason, note: string) => {
    setMenu(false);
    menuButton.current?.focus();
    opening.menu.report(shown, reason, note);
  };
  const hide = (reason: HideReason) => {
    setMenu(false);
    menuButton.current?.focus();
    opening.menu.hide(shown, reason);
  };

  return (
    <article className={`sm-card${shown.ai ? " sm-ai" : ""}${face}${open ? " sm-expanded" : ""}${opening.arrived === version.id ? " sm-arrived" : ""}${opening.comments.on === `v:${version.id}` ? " sm-commenting" : ""}`} data-card={version.id}>
      {shown.reports ? (
        <ReportFlag
          reports={shown.reports}
          onOpen={
            opening.menu.items(shown).includes("hide")
              ? () => {
                  setStartAt("hideReasons");
                  setMenu(true);
                }
              : null
          }
        />
      ) : shown.myReport ? (
        // The reporter's own confirmation, as the prototype's "Reported · Undo" on a comment: Withdraw is in the menu (the builder, Nov 20).
        <span className="sm-reported-tag">
          <Icon name="flag" />
          You reported this
        </span>
      ) : null}
      <button
        ref={menuButton}
        type="button"
        className="sm-card-menu-button cursor-interaction"
        aria-haspopup="menu"
        aria-expanded={menu}
        aria-label="Options for this version"
        data-tooltip="Options"
        onClick={() => {
          setStartAt("items");
          setMenu(!menu);
        }}
      >
        <Icon name="ellipsis" />
      </button>
      {menu ? (
        <VersionMenu
          trigger={menuButton}
          items={opening.menu.items(shown)}
          onClose={() => setMenu(false)}
          onChoose={choose}
          onReport={report}
          onHide={hide}
          hideReasons={hideReasonsFor(shown)}
          startAt={startAt}
        />
      ) : null}
      {/* ph-no-capture: PostHog's autocapture sends a clicked button's text, and this text is what someone wrote. */}
      <button type="button" className="sm-claim-button cursor-interaction ph-no-capture" aria-expanded={open} aria-controls={reveal} onClick={() => opening.toggle(version.id)}>
        <span className="sm-claim">{shown.wording}</span>
      </button>
      <Byline version={shown} />
      <div className="sm-card-meta">
        <span className="sm-cred-group">
          <Meter yes={shown.yes} no={shown.no} />
          {/* The evidence check's robot and verdict (M4e-8): it opens the card, as the chevron does. */}
          <FaceCheck version={shown} checks={opening.evidence.checks} expanded={open} controls={reveal} onOpen={() => opening.toggle(version.id)} />
        </span>
        {/* Always drawn: the chevron at its right end opens and closes the card (the builder, Nov 22). */}
        <div className="sm-card-tools">
          {mayCombine ? (
            // The prototype's merge handle: drag it onto the argument this one repeats, or press it to pick one (M3a-7).
            <button
              type="button"
              className="sm-source-button sm-merge-handle cursor-interaction"
              draggable
              aria-label="Combine with another argument"
              data-tooltip="Combine"
              onClick={() => opening.menu.combine(shown, "handle")}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", version.id);
                const face = event.currentTarget.closest(".sm-card");
                if (face) event.dataTransfer.setDragImage(face, 30, 20);
                opening.menu.dragStart(shown);
              }}
              onDragEnd={() => opening.menu.dragEnd()}
            >
              <Icon name="merge" />
            </button>
          ) : null}
          {/* Its own class, not the sources' (sm-source-button), so a card with no sources still shows no source count. */}
          <CommentBubble target={{ versionId: version.id }} noun="version" className="sm-card-comment" bubbles={opening.comments} />
          {shown.sourceIds.length > 0 ? <SourceCount count={shown.sourceIds.length} /> : null}
          {/* The prototype's expand chevron, last at the footer's right: the same as pressing the wording (the builder, Nov 22). */}
          <button
            type="button"
            className="sm-expand cursor-interaction"
            aria-expanded={open}
            aria-controls={reveal}
            aria-label={open ? "Collapse card" : "Expand card"}
            data-tooltip={open ? "Collapse" : "Expand"}
            onClick={() => opening.toggle(version.id)}
          >
            <Icon name={open ? "chevron-up" : "chevron-down"} />
          </button>
        </div>
      </div>
      <div className="sm-card-reveal" id={reveal} hidden={!open}>
        {open ? (
          <>
            <section className="sm-card-context" aria-label="Context">
              <h3>Context</h3>
              {shown.context ? <p className="sm-brief">{shown.context}</p> : <p className="sm-meta">No context yet.</p>}
            </section>
            <Evidence version={shown} board={opening.evidence} />
          </>
        ) : null}
      </div>
    </article>
  );
}

/**
 * The author's edit, in the wording's place (A-06), as the prototype draws it.
 * Votes stay; an assessed wording's credibility score resets, so once the
 * text changes the form says so.
 */
function EditCard({ version, className, menu }: { version: VersionRow; className: string; menu: CardMenu }) {
  const [draft, setDraft] = useState<DraftText>(() => menu.editDraft(version.id) ?? { wording: version.wording ?? "", context: version.context ?? "" });
  const clean = cleanDraft(draft);
  const changes = clean !== null && (clean.wording !== version.wording || clean.context !== (version.context ?? ""));
  const note: ReactNode =
    changes && version.yes + version.no > 0 ? (
      <p className="sm-source-warn sm-edit-warn" role="note">
        <Icon name="triangle-alert" />
        The credibility score resets when you save.
      </p>
    ) : null;
  return (
    <DraftCard
      className={className}
      label="Edit your version"
      wordingLabel="Your version"
      contextLabel="Context (optional)"
      contextPlaceholder="Context (optional)"
      closeLabel="Cancel editing"
      addLabel="Save changes"
      closeTooltip="Cancel"
      addTooltip="Save"
      note={note}
      draft={draft}
      onChange={(next) => {
        setDraft(next);
        menu.editChange(version.id, next);
      }}
      onClose={() => menu.cancel(version.id)}
      onAdd={(ready) => menu.save(version, ready)}
    />
  );
}

const MENU_ITEMS: Record<MenuItem, { icon: IconName; label: string }> = {
  edit: { icon: "pencil", label: "Edit wording and context" },
  suggest: { icon: "pen-line", label: "Suggest a revised version" },
  copyLink: { icon: "link", label: "Copy link" },
  combine: { icon: "merge", label: "Combine…" },
  separate: { icon: "split", label: "Separate…" },
  deleteVersion: { icon: "trash-2", label: "Delete version" },
  deleteArgument: { icon: "trash-2", label: "Delete argument" },
  report: { icon: "flag", label: "Report" },
  withdrawReport: { icon: "flag-off", label: "Withdraw your report" },
  hide: { icon: "eye-off", label: "Hide" },
  restore: { icon: "eye", label: "Restore" },
};

/** The report reasons, in the prototype's words and icons (REASONS in docs/prototype/source/steelman-refined.html). */
export const REASONS: Record<ReportReason, { icon: IconName; label: string }> = {
  spam: { icon: "ban", label: "Spam" },
  abuse: { icon: "shield-alert", label: "Abusive" },
  offtopic: { icon: "move-right", label: "Off-topic" },
  other: { icon: "circle-help", label: "Something else" },
};

/** Each hide reason's words and icon: the report reasons, and "AI draft" (M4f-5). */
const HIDE_REASON_SHOWN: Record<HideReason, { icon: IconName; label: string }> = { ...REASONS, ai_draft: AI_DRAFT_REASON };

/**
 * The note on a hidden wording. A reason this page doesn't know, which a newer service may send to a tab opened before
 * it, gets the generic line, as no reason does, instead of breaking the card (M4f-5).
 */
export function removedNote(reason: string | null): string {
  const known = reason !== null && Object.hasOwn(HIDE_REASON_SHOWN, reason) ? HIDE_REASON_SHOWN[reason as HideReason].label : "Removed";
  return `Removed by a moderator · ${known}`;
}

/** "Spam ×2, Something else: “It names a student.”", as the prototype's reasonsOf says them, with what was written for Something else. */
export function reasonsSaid(reasons: Partial<Record<ReportReason, number>>, notes: string[] = []): string {
  return (Object.keys(REASONS) as ReportReason[])
    .filter((reason) => (reasons[reason] ?? 0) > 0)
    .map((reason) => {
      const said = REASONS[reason].label + (reasons[reason]! > 1 ? ` ×${reasons[reason]}` : "");
      return reason === "other" && notes.length > 0 ? `${said}: ${notes.map((note) => `“${note}”`).join(" ")}` : said;
    })
    .join(", ");
}

/**
 * For an Editor or the Owner: a red flag with how many open reports a wording has; its reasons on hover or focus.
 * Never who. Pressing it opens the menu at Hide's reasons (M2-4).
 */
function ReportFlag({ reports, onOpen }: { reports: NonNullable<VersionRow["reports"]>; onOpen: (() => void) | null }) {
  const why = reasonsSaid(reports.reasons, reports.notes);
  const said = `${reports.count} ${reports.count === 1 ? "report" : "reports"}: ${why}`;
  if (!onOpen) {
    return (
      <span className="sm-flag-tag" role="img" tabIndex={0} aria-label={said} data-tooltip={why}>
        <Icon name="flag" />
        {reports.count}
      </span>
    );
  }
  return (
    <button type="button" className="sm-flag-tag cursor-interaction" aria-label={said} aria-haspopup="menu" data-tooltip={why} onClick={onOpen}>
      <Icon name="flag" />
      {reports.count}
    </button>
  );
}

/**
 * A version's ⋯ menu. It hangs from the board's main region, under its
 * button, so a row that scrolls sideways can't clip it (the prototype's
 * positionMenu, which hangs it from the page's root, outside any landmark).
 * The arrow keys, Home, and End move between its items. Escape closes it
 * and puts the cursor back on ⋯; Tab leaves and closes it, moving on from ⋯;
 * a click elsewhere closes it. It's placed once, so a row
 * scrolling sideways or the window changing size closes it too.
 */
interface VersionMenuProps {
  trigger: RefObject<HTMLButtonElement | null>;
  items: MenuItem[];
  onClose(): void;
  onChoose(item: MenuItem): void;
  onReport(reason: ReportReason, note: string): void;
  onHide(reason: HideReason): void;
  /** The reasons Hide lists: the report reasons, and "AI draft" on a wording with the AI mark (M4f-5). */
  hideReasons?: HideReason[];
  /** Where it opens: its items, or Hide's reasons (from the flag). */
  startAt?: "items" | "hideReasons";
}

function VersionMenu({ trigger, items, onClose, onChoose, onReport, onHide, hideReasons = [...REPORT_REASONS], startAt = "items" }: VersionMenuProps) {
  const menu = useRef<HTMLDivElement>(null);
  /** Where ⋯ was when the menu was placed under it. */
  const placed = useRef<DOMRect | null>(null);
  // It fades out as it closes, as every panel and menu does (M3d-10).
  useExit(menu);
  const root = document.getElementById("sm-content");
  /** Report switches the menu to its reasons, as the prototype's does; Something else then asks what's wrong. */
  const [view, setView] = useState<"items" | "reasons" | "hideReasons" | "note">(startAt);
  const [note, setNote] = useState("");

  // Each view starts with the cursor on its first control.
  useEffect(() => {
    if (view === "items") return;
    menu.current?.querySelector<HTMLElement>(view === "note" ? "textarea" : '[role="menuitem"]')?.focus();
  }, [view]);

  useLayoutEffect(() => {
    const element = menu.current;
    const button = trigger.current;
    if (!element || !button || !root) return;
    const rootBox = (element.offsetParent ?? document.body).getBoundingClientRect();
    const box = button.getBoundingClientRect();
    placed.current = box;
    element.style.left = `${Math.max(8, Math.round(box.right - rootBox.left - element.offsetWidth))}px`;
    element.style.top = `${Math.round(box.bottom - rootBox.top + 4)}px`;
    element.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [trigger, root]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const here = document.activeElement;
      if (event.key === "Escape" && (menu.current?.contains(here) || trigger.current === here)) {
        onClose();
        trigger.current?.focus();
      }
      // The browser then moves the cursor on from ⋯, so Tab goes where it would without the menu.
      // In the note form, Tab moves between its fields, and closes it only from the last one (or Shift+Tab from the first).
      const fields = [...(menu.current?.querySelectorAll<HTMLElement>("textarea, button:not(:disabled)") ?? [])];
      const leaving = menu.current?.dataset.view !== "note" || here === (event.shiftKey ? fields[0] : fields.at(-1));
      if (event.key === "Tab" && menu.current?.contains(here) && leaving) {
        onClose();
        trigger.current?.focus();
      }
      const all = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
      const at = all.indexOf(here as HTMLElement);
      const to = at < 0 ? undefined : { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[event.key];
      if (to !== undefined) {
        event.preventDefault();
        all[(to + all.length) % all.length]?.focus();
      }
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !trigger.current?.contains(target)) onClose();
    };
    // A scroll of anything holding ⋯, other than the page itself, closes the menu once it has moved ⋯ out from under it.
    // The browser reports a scroll on the next frame, so a scroll that ended before ⋯ was pressed has moved nothing.
    const onScroll = (event: Event) => {
      const scrolled = event.target;
      if (!(scrolled instanceof Element) || !scrolled.contains(trigger.current)) return;
      const now = trigger.current?.getBoundingClientRect();
      const at = placed.current;
      if (!now || !at || Math.abs(now.left - at.left) >= 1 || Math.abs(now.top - at.top) >= 1) onClose();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onClose);
    };
  }, [trigger, onClose]);

  if (!root) return null;
  const ready = note.trim().length > 0;
  return createPortal(
    <div
      ref={menu}
      className="sm-menu"
      role={view === "note" ? "dialog" : "menu"}
      aria-label={view === "note" ? "Report it as something else" : view === "reasons" ? "Report it as" : view === "hideReasons" ? "Hide it as" : "Version options"}
      data-view={view}
    >
      {view === "note" ? (
        <form
          className="sm-report-note"
          onSubmit={(event) => {
            event.preventDefault();
            if (ready) onReport("other", note.trim());
          }}
        >
          <label className="sm-menu-note" htmlFor="sm-report-note">
            What’s wrong with it?
          </label>
          <textarea id="sm-report-note" className="ph-no-capture" rows={3} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} />
          <div className="sm-report-actions">
            <button type="button" className="sm-link-button cursor-interaction" onClick={() => setView("reasons")}>
              Back
            </button>
            <button type="submit" className="sm-button sm-solid cursor-interaction" disabled={!ready}>
              Report
            </button>
          </div>
        </form>
      ) : view === "reasons" || view === "hideReasons" ? (
        <>
          <p className="sm-menu-note" aria-hidden="true">
            {view === "reasons" ? "Report it as" : "Hide it as"}
          </p>
          {view === "hideReasons"
            ? hideReasons.map((reason) => (
                <button key={reason} type="button" role="menuitem" className="sm-menu-item cursor-interaction" onClick={() => onHide(reason)}>
                  <Icon name={HIDE_REASON_SHOWN[reason].icon} />
                  <span>{HIDE_REASON_SHOWN[reason].label}</span>
                </button>
              ))
            : (Object.keys(REASONS) as ReportReason[]).map((reason) => (
                <button
                  key={reason}
                  type="button"
                  role="menuitem"
                  className="sm-menu-item cursor-interaction"
                  onClick={() => (reason === "other" ? setView("note") : onReport(reason, ""))}
                >
                  <Icon name={REASONS[reason].icon} />
                  <span>{REASONS[reason].label}</span>
                </button>
              ))}
        </>
      ) : (
        items.map((item) => (
          <Fragment key={item}>
            {/* Report sits below a rule, as the prototype's moderation items do. */}
            {(item === "report" || item === "withdrawReport" || item === "hide" || item === "restore") && !["report", "withdrawReport"].includes(items[items.indexOf(item) - 1] ?? "") ? (
              <div className="sm-menu-rule" role="separator" />
            ) : null}
            <button
              type="button"
              role="menuitem"
              className="sm-menu-item cursor-interaction"
              // The prototype colours a delete's icon by this.
              data-action={item === "deleteVersion" || item === "deleteArgument" ? "delete-card" : undefined}
              onClick={() => (item === "report" ? setView("reasons") : item === "hide" ? setView("hideReasons") : onChoose(item))}
            >
              <Icon name={MENU_ITEMS[item].icon} />
              <span>{MENU_ITEMS[item].label}</span>
            </button>
          </Fragment>
        ))
      )}
    </div>,
    root,
  );
}

/**
 * Who wrote it. An edited wording says so; "edited" shows the wording it
 * replaced and how many importance and articulation votes it had just before
 * the edit (Q22): on hover with a mouse, and a press (a tap, on a phone)
 * keeps it open until pressed again.
 */
function Byline({ version }: { version: VersionRow }) {
  if (version.ai) return <AiByline version={version} ai={version.ai} />;
  return <PersonByline version={version} />;
}

/**
 * The prototype's aiByline: the robot, then the person's name with "’s AI", which links to their profile as every
 * byline does. The robot's hint says who asked, what the model read, and to read the sources. It opens under the
 * byline as "edited" opens what it replaced (M4f-5's second reader), so on a phone it never covers the wording it
 * asks the reader to read: on hover with a mouse, and a press (a tap, on a phone) keeps it open until pressed again.
 */
function AiByline({ version, ai }: { version: VersionRow; ai: VersionAi }) {
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const shown = pinned || hovered;
  const about = `sm-ai-about-${version.id}`;
  const hint = aiHint(version.authorName, ai);
  // Escape hides it without moving the pointer (WCAG 1.4.13).
  useEffect(() => {
    if (!shown) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setHovered(false);
      setPinned(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shown]);
  return (
    // The pointer can move from the robot onto what it shows without it going (WCAG 1.4.13).
    <div className="sm-byline-wrap" onPointerLeave={(event) => event.pointerType === "mouse" && setHovered(false)}>
      <p className="sm-byline sm-ai-byline">
        <button
          type="button"
          className="sm-ai-glyph cursor-interaction"
          aria-label="How AI wrote this"
          aria-expanded={shown}
          aria-controls={about}
          onClick={() => {
            setPinned(!pinned);
            setHovered(false);
          }}
          onPointerEnter={(event) => event.pointerType === "mouse" && setHovered(true)}
        >
          <Icon name="bot" />
        </button>
        <UserLink name={version.authorName}>{aiByline(version.authorName)}</UserLink>
      </p>
      {shown ? (
        <p id={about} className="sm-ai-about">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function PersonByline({ version }: { version: VersionRow }) {
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const shown = pinned || hovered;
  const before = version.votesBefore;
  // Escape hides it without moving the pointer (WCAG 1.4.13).
  useEffect(() => {
    if (!shown) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setHovered(false);
      setPinned(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shown]);
  return (
    // The pointer can move from "edited" onto what it shows without it going (WCAG 1.4.13).
    <div className="sm-byline-wrap" onPointerLeave={(event) => event.pointerType === "mouse" && setHovered(false)}>
      <p className="sm-byline">
        {/* A link to the author's profile (L-03), which looks as the name did. */}
        <UserLink name={version.authorName} />
        {version.previousWording !== null && (
          <>
            {" · "}
            <button
              type="button"
              className="sm-link-button sm-edited cursor-interaction"
              aria-expanded={shown}
              // A press keeps open what hovering showed (or opens it, on a phone), and a second press closes it.
              // It goes by the pin alone: hovering has already shown it by the time a mouse clicks.
              onClick={() => {
                setPinned(!pinned);
                setHovered(false);
              }}
              // A touch sends pointer events too; only a mouse hovers.
              onPointerEnter={(event) => event.pointerType === "mouse" && setHovered(true)}
            >
              edited
            </button>
          </>
        )}
      </p>
      {shown && version.previousWording !== null && (
        // The past, set apart in its own panel (the builder, Nov 20): the wording struck through, and its counts in the serif.
        <div className="sm-prev">
          <p className="sm-prev-label">Before this edit</p>
          <del>{version.previousWording}</del>
          {before ? (
            <p className="sm-prev-votes">
              <Count n={before.importance} kind="importance" /> <Count n={before.articulation} kind="articulation" />
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

function Count({ n, kind }: { n: number; kind: string }) {
  return (
    <span>
      <b>{n}</b> {kind} {n === 1 ? "vote" : "votes"}
    </span>
  );
}

/** Four segments, one filled per quarter of assessments that support the wording; dashed under five; empty gray when unreviewed. */
export function Meter(counts: { yes: number; no: number }) {
  const c = credibility(counts);
  const label = credibilityLabel(c);
  const color = c.percent === null ? "#9a9a9a" : c.percent <= 50 ? mix("--sm-cred-weak", "--sm-cred-mid", c.percent / 50) : mix("--sm-cred-mid", "--sm-cred-strong", (c.percent - 50) / 50);
  const width = 22;
  const gap = 1.5;
  const cell = (width - gap * 3) / 4;
  return (
    <span className="sm-cred" role="img" aria-label={label} title={label}>
      <span className="sm-meter">
        <svg width={width} height="8" viewBox={`0 0 ${width} 8`} aria-hidden="true">
          {[0, 1, 2, 3].map((i) => {
            const lit = i < c.segments;
            return (
              <rect
                key={i}
                x={(i * (cell + gap)).toFixed(2)}
                y="0"
                width={cell.toFixed(2)}
                height="8"
                rx="1.5"
                style={lit ? { fill: color } : { fill: "none", stroke: color }}
                strokeWidth={lit ? undefined : 1}
                strokeDasharray={lit || c.total >= 5 ? undefined : "1.6 1.4"}
              />
            );
          })}
        </svg>
      </span>
      <span className="sm-cred-copy">
        <span className={`sm-percentage${c.percent === null ? " sm-unreviewed-copy" : ""}`}>{c.percent === null ? "Unreviewed" : `${c.percent}%`}</span>
        {c.percent !== null && <span className={`sm-count${c.few ? " sm-few" : ""}`}>{`· ${c.total}${c.few ? " · few" : ""}`}</span>}
      </span>
    </span>
  );
}

function mix(from: string, to: string, share: number): string {
  return `color-mix(in srgb, var(${from}), var(${to}) ${Math.round(share * 100)}%)`;
}
