// Writing in place, as the prototype does: a dashed card at the end of an
// unfolded row opens a draft wording, and one at the foot of each column
// opens a draft argument. Closing a form keeps its draft for later. The
// author's edit (A-06) uses the same card in the wording's place.

import { useEffect, useId, useRef } from "react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { LIMITS, contextInput, wordingInput } from "@steelman/shared";
import { InfoHint } from "../AiHeading.tsx";
import { Icon } from "../icons.tsx";
import { blockedProps } from "./display.ts";
import type { Blocked } from "./display.ts";

export interface DraftText {
  wording: string;
  context: string;
}

export const EMPTY_DRAFT: DraftText = { wording: "", context: "" };

/** The draft as the API takes it, or null while it has no wording yet. */
export function cleanDraft(draft: DraftText): DraftText | null {
  const wording = wordingInput.safeParse(draft.wording);
  const context = contextInput.safeParse(draft.context);
  return wording.success && context.success ? { wording: wording.data, context: context.data } : null;
}

interface DraftShellProps {
  label: string;
  /** Classes the card adds: a wording in an unfolded row's, or the AI's tint (sm-ai). */
  className?: string;
  /** What sits above the field: the pen and the robot, where AI drafts are on (M4f-4). */
  top?: ReactNode;
  /** The field or fields. */
  children: ReactNode;
  /** What sits at the footer's left: the "?" for a written draft's note, or Search and the price for an AI draft (M7-1). */
  footStart?: ReactNode;
  closeLabel: string;
  closeTooltip?: string;
  /** The ✓ at the footer's right (DraftCheck). */
  check: ReactNode;
  onSubmit?(): void;
  onClose(): void;
}

/**
 * The card every draft is drawn in (the prototype's sm-compose-card): the toggle at its top, its fields, and a footer
 * with something at its left and ✕ and ✓ at its right. A written draft and an AI draft both use it, so switching from
 * the pen to the robot keeps the toggle, the footer, and ✕ and ✓ where they are (the builder's note of Dec 16, M7-1).
 */
export function DraftShell({ label, className, top, children, footStart, closeLabel, closeTooltip, check, onSubmit, onClose }: DraftShellProps) {
  return (
    <form
      className={`sm-card sm-compose-card${className ? ` ${className}` : ""}`}
      aria-label={label}
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit?.();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
      }}
    >
      {top}
      {children}
      <div className="sm-card-meta sm-draft-foot">
        <div className="sm-draft-foot-start">{footStart}</div>
        <button type="button" className="sm-icon-button cursor-interaction" aria-label={closeLabel} data-tooltip={closeTooltip ?? "Close"} onClick={onClose}>
          <Icon name="x" />
        </button>
        {check}
      </div>
    </form>
  );
}

/** The ✓ in a draft's footer, filled black. Extra attributes are passed on, such as the AI draft's lock. */
export function DraftCheck(props: ButtonHTMLAttributes<HTMLButtonElement> & { "data-tooltip"?: string; "data-locked"?: string }) {
  const { className, ...rest } = props;
  return (
    <button type="submit" className={`sm-icon-button sm-primary cursor-interaction${className ? ` ${className}` : ""}`} {...rest}>
      <Icon name="check" />
    </button>
  );
}

interface DraftCardProps {
  label: string;
  wordingLabel: string;
  wordingPlaceholder?: string;
  contextLabel: string;
  contextPlaceholder: string;
  closeLabel: string;
  addLabel: string;
  closeTooltip?: string;
  addTooltip?: string;
  /** Classes the card adds, as a wording in an unfolded row does. */
  className?: string;
  /** A warning above the buttons. */
  note?: ReactNode;
  /** A sentence behind the "?" at the footer's left, which ✓ is also described by (M7-1, A-03). */
  hint?: string;
  /** What sits above the fields: the toggle to an AI draft, where drafts are on (M4f-4). */
  top?: ReactNode;
  draft: DraftText;
  onChange(draft: DraftText): void;
  onClose(): void;
  onAdd(draft: DraftText): void;
}

/** The written draft both forms use (the prototype's sm-compose-card). */
export function DraftCard(props: DraftCardProps) {
  const { draft, onChange, onClose, onAdd } = props;
  const wording = useRef<HTMLTextAreaElement>(null);
  useEffect(() => wording.current?.focus(), []);
  const ready = cleanDraft(draft);
  const noteId = useId();
  const hintId = useId();
  const describedBy = [props.note ? noteId : null, props.hint ? hintId : null].filter((id) => id !== null).join(" ") || undefined;
  return (
    <DraftShell
      label={props.label}
      className={props.className}
      top={props.top}
      footStart={props.hint ? <InfoHint id={hintId} about="source links" text={props.hint} icon="circle-help" /> : null}
      closeLabel={props.closeLabel}
      closeTooltip={props.closeTooltip}
      check={<DraftCheck aria-label={props.addLabel} data-tooltip={props.addTooltip ?? "Add"} aria-describedby={describedBy} disabled={!ready} />}
      onSubmit={() => ready && onAdd(ready)}
      onClose={onClose}
    >
      <textarea
        ref={wording}
        className="sm-draft-claim"
        maxLength={LIMITS.wording}
        placeholder={props.wordingPlaceholder}
        aria-label={props.wordingLabel}
        value={draft.wording}
        onChange={(event) => onChange({ ...draft, wording: event.target.value })}
      />
      <textarea
        className="sm-draft-reason"
        maxLength={LIMITS.context}
        placeholder={props.contextPlaceholder}
        aria-label={props.contextLabel}
        value={draft.context}
        onChange={(event) => onChange({ ...draft, context: event.target.value })}
      />
      {props.note ? <div id={noteId}>{props.note}</div> : null}
    </DraftShell>
  );
}

interface SlotProps {
  open: boolean;
  draft: DraftText;
  onOpen(): void;
  onChange(draft: DraftText): void;
  onClose(): void;
  onAdd(draft: DraftText): void;
}

/**
 * A new card takes its sources only once it exists, so its draft says so (the builder, Nov 29): since Dec 16 behind a
 * "?" at the footer's left, on hover, focus, and a press, and read out with ✓, as GOV.UK ties a hint to its control
 * (M7-1).
 */
export const AFTER_SAVE = "You can add source links after you save.";

/** The words of a row's form to write a better version, which the AI draft's toggle shares (M4f-4). */
export const WORDING_CARD = {
  label: "Suggest a version",
  wordingLabel: "Your version",
  wordingPlaceholder: "A better version of this argument",
  contextLabel: "What your version improves",
  contextPlaceholder: "What it improves",
  closeLabel: "Close draft",
  addLabel: "Add your version",
  hint: AFTER_SAVE,
} as const;

/** The last place in an unfolded row: a better version of this argument. */
export function WordingSlot({ open, draft, onOpen, onChange, onClose, onAdd }: SlotProps) {
  return (
    <>
      <span aria-hidden="true" />
      {open ? (
        <DraftCard
          {...WORDING_CARD}
          draft={draft}
          onChange={onChange}
          onClose={onClose}
          onAdd={onAdd}
        />
      ) : (
        <button type="button" className="sm-add-card cursor-interaction" aria-label="Suggest a better version" data-tooltip="Suggest a version" onClick={onOpen}>
          <Icon name="plus" />
        </button>
      )}
    </>
  );
}

/** The last row of a column: a new argument for this option. */
/** @param dropLabel While a wording is dragged that may become its own argument here (M3a-7), what a drop does. */
/** @param top What sits above the fields: the toggle to an AI draft, where drafts are on (M4g-5). */
export function ArgumentSlot({ optionName, open, draft, onOpen, onChange, onClose, onAdd, blocked, dropLabel, top }: SlotProps & { optionName: string; blocked: Blocked | null; dropLabel?: string; top?: ReactNode }) {
  return (
    <div className={`sm-new-idea${dropLabel ? " sm-drop-target sm-drop-split" : ""}`} data-drop-label={dropLabel}>
      <span aria-hidden="true" />
      {open ? (
        <DraftCard
          label={`New argument for ${optionName}`}
          wordingLabel="Your argument"
          wordingPlaceholder={`A new argument for “${optionName}”`}
          contextLabel="Context for your argument (optional)"
          contextPlaceholder="Context: why it matters (optional)"
          closeLabel="Close draft"
          addLabel="Add your argument"
          hint={AFTER_SAVE}
          top={top}
          draft={draft}
          onChange={onChange}
          onClose={onClose}
          onAdd={onAdd}
        />
      ) : (
        // The plus alone, as a row's plus for a wording is: its name and hover say what it adds (M7-1).
        <button type="button" className="sm-add-card sm-add-idea cursor-interaction" aria-label={`Add an argument for ${optionName}`} data-tooltip="Add an argument" {...blockedProps(blocked)} onClick={() => blocked || onOpen()}>
          <Icon name="plus" />
        </button>
      )}
    </div>
  );
}
