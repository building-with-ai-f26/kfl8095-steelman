// Deleting a steelman (I-08; the builder, December 17, 2026: "Build deleting a
// steelman next"): its card's ⋯ menu on Your steelmen, and the question asked
// there, in its Settings, and in Recently deleted.
//
// Google Drive, Notion, Figma, GitHub, and Trello, read live on December 17:
// Drive's and Notion's ⋯ menus move a file to the trash, which keeps it for 30
// days; Figma's takes it away from everyone on it. Restore, "Delete forever",
// and the trash icon are Drive's. Drive and Notion don't ask first, since the
// trash keeps the file. This asks once, as GitHub and Trello do, because a
// steelman goes for everyone on it.

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { createPortal } from "react-dom";
import { DELETED_STEELMAN_KEPT_DAYS } from "@steelman/shared";
import { deleteSteelman, eraseSteelman } from "./api.ts";
import { useExit } from "./board/drawer.ts";
import { busyButton } from "./busy.ts";
import { Icon } from "./icons.tsx";
import { useModalKeys } from "./modal.ts";

/** What the Undo bar says after a deletion. */
export const STEELMAN_DELETED = "You deleted the steelman.";

/** How long a deleted steelman has left, as iOS Photos' Recently Deleted counts it: "27 days left". */
export function daysLeft(erasedAt: string, now: string): string {
  const days = Math.max(1, Math.ceil((Date.parse(erasedAt) - Date.parse(now)) / 86_400_000));
  return `${days} ${days === 1 ? "day" : "days"} left`;
}

interface QuestionProps {
  steelman: { id: string; question: string };
  /** Deletes it for good, from Recently deleted, rather than for 30 days. */
  forever?: boolean;
  onCancel(): void;
  /** It's deleted, by this press or by one just before it. */
  onDeleted(): void;
  /**
   * There was nothing here to delete: someone restored it, or erased it, first. Shows what is true of it now, and
   * answers false when that can't be learnt.
   */
  onMissing?(): Promise<boolean>;
}

/**
 * The question before a deletion, in the refund question's dialog (Purchases.tsx): the question as the title, the
 * steelman's own question, one sentence, Cancel, and the button with its verb. The keyboard starts on Cancel. It's
 * drawn on the page rather than where it was asked, since a drawer scrolls and clips what is inside it.
 */
export function DeleteQuestion({ steelman, forever = false, onCancel, onDeleted, onMissing }: QuestionProps) {
  const box = useRef<HTMLElement>(null);
  const titleId = useId();
  const whatId = useId();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useModalKeys(box, "[data-cancel]", onCancel);
  async function confirm() {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    const status = await (forever ? eraseSteelman : deleteSteelman)(steelman.id).then((answer) => answer.status, () => "failed");
    if (status === "done" || status === "already_done") return onDeleted();
    if (status === "not_found" && onMissing && (await onMissing())) return;
    setBusy(false);
    setProblem(status === "not_found" && !onMissing ? "This steelman was already deleted." : "Steelman couldn’t delete it. Try again.");
  }
  const page = document.getElementById("steelman-study");
  if (!page) return null;
  return createPortal(
    <>
      <div className="sm-preview-scrim" onClick={onCancel} />
      <section ref={box} className="sm-preview sm-delete-question" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={whatId}>
        <h2 id={titleId}>{forever ? "Delete this steelman forever?" : "Delete this steelman?"}</h2>
        <div className="sm-preview-pair">
          <blockquote className="ph-no-capture">{steelman.question}</blockquote>
        </div>
        <p id={whatId}>{forever ? "You can’t undo this." : `It disappears for everyone, and you can restore it for ${DELETED_STEELMAN_KEPT_DAYS} days.`}</p>
        {problem ? (
          <div className="sm-field-error" role="alert">
            {problem}
          </div>
        ) : null}
        <div className="sm-preview-actions">
          <button type="button" className="sm-button cursor-interaction" data-cancel="" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="sm-button sm-danger cursor-interaction" {...busyButton(busy)} onClick={() => void confirm()}>
            {forever ? "Delete forever" : "Delete"}
          </button>
        </div>
      </section>
    </>,
    page,
  );
}

/**
 * A card's ⋯ menu on Your steelmen, for its Owner only, as Google Drive's and Notion's cards have one. It moves and
 * closes as Sort's does (Home.tsx): Escape closes it and goes back to ⋯, and Tab or a click elsewhere closes it.
 */
export function SteelmanMenu({ steelman, onDeleted }: { steelman: { id: string; question: string }; onDeleted(): void }) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  return (
    <span className="sm-post-menu">
      <button
        ref={button}
        type="button"
        // Its name holds the steelman's question, so analytics don't record its presses (M-08).
        className="sm-icon-button cursor-interaction ph-no-capture"
        aria-label={`Options for ${steelman.question}`}
        data-tooltip="Options"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
      >
        <Icon name="ellipsis" />
      </button>
      {open ? (
        <MenuItems
          trigger={button}
          onClose={close}
          onDelete={() => {
            close();
            setAsking(true);
          }}
        />
      ) : null}
      {asking ? (
        <DeleteQuestion
          steelman={steelman}
          onCancel={() => {
            setAsking(false);
            button.current?.focus();
          }}
          onDeleted={onDeleted}
        />
      ) : null}
    </span>
  );
}

function MenuItems({ trigger, onClose, onDelete }: { trigger: RefObject<HTMLButtonElement | null>; onClose(): void; onDelete(): void }) {
  const menu = useRef<HTMLDivElement>(null);
  useExit(menu);
  useLayoutEffect(() => menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true }), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const here = document.activeElement;
      if (!menu.current?.contains(here) && trigger.current !== here) return;
      if (event.key !== "Escape" && event.key !== "Tab") return;
      onClose();
      trigger.current?.focus();
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !trigger.current?.contains(target)) onClose();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("resize", onClose);
    };
  }, [trigger, onClose]);
  return (
    <div ref={menu} className="sm-menu" role="menu" aria-label="Steelman options">
      <button type="button" role="menuitem" className="sm-menu-item cursor-interaction" data-action="delete-card" onClick={onDelete}>
        <Icon name="trash-2" />
        <span>Delete</span>
      </button>
    </div>
  );
}
