// The two votes on a side's whole case, in its header (M5-3, B-10, B-08), as the approved mock-up draws them
// (docs/design/explorations/case-votes.html): a thumbs-up for "I agree with this case", filled when pressed, and a
// hexagon whose six edges are lit by the share of Yes to "Are the strongest arguments for the case represented here?",
// in the credibility meter's colours, neutral gray under 5 answers, and solid in every state. Pressing the hexagon opens
// a small panel with the evidence assessment's question and buttons (Evidence.tsx); only a reader who agrees with the
// side answers.
//
// Nothing is written beside them (the builder: "I don't like text."): each control's meaning is in its hint and its
// name, its totals in a sentence for screen readers, and each press is announced in a sentence. A Viewer, and anyone
// on a closed steelman, sees the totals with both controls faded and the reason in the hint, as the importance arrows.

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { createPortal } from "react-dom";
import { caseVotesShown } from "@steelman/shared";
import type { CaseVotePress, CaseVotes, OptionRow, QueuedAction, ReaderView } from "@steelman/shared";
import { Icon } from "../icons.tsx";
import type { Blocked } from "./display.ts";
import { curve, duration, play } from "./motion.ts";

interface CaseVoteProps {
  option: OptionRow;
  view: ReaderView;
  /** The reader's choices not yet back, newest first (SessionState.mine). */
  mine: readonly QueuedAction[];
  /** Why the reader can't vote here: their role, or a closed steelman; null when they can. */
  blocked: Blocked | null;
  onPress(press: CaseVotePress, said: string): void;
  announce(text: string): void;
}

// ── The sentences ──
// The counts show from the first vote (the builder: "Show immediately."); only the hexagon's colour waits for 5 answers,
// which the hint doesn't say (the builder, Dec 16: the hint "needs to be much shorter").
const COLOUR_FROM = 5;
// The number is said even when it is 0, because the name must hold the count drawn on the button (label in name).
const agreeTotal = (agree: number) => (agree === 1 ? "1 person agrees with this case." : `${agree} people agree with this case.`);
/** "2 of 3 people say yes", or "None of the 3 people say yes", without its full stop. */
const ofThem = (yes: number, n: number) => (yes === 0 ? `None of the ${n} people say yes` : `${yes} of ${n} people ${yes === 1 ? "says" : "say"} yes`);
/** "2 of 3 people say yes." for everyone who answered; null when nobody has. */
function countSentence({ yes, no }: CaseVotes): string | null {
  const n = yes + no;
  if (n === 0) return null;
  if (n === 1) return yes ? "1 person says yes." : "1 person says no.";
  return `${ofThem(yes, n)}.`;
}
/**
 * What the votes mean, for a reader who hasn't voted (M7-10; the builder, Dec 17: the hint must explain the vote before
 * you vote). Only people who agree with a case vote on it, and some who agree haven't, so it counts voters. Null when
 * nobody has voted.
 */
function meaning({ yes, no }: CaseVotes): string | null {
  const n = yes + no;
  if (n === 0) return null;
  if (n === 1) return `1 voter who agrees says the strongest arguments are ${yes ? "below" : "not below yet"}.`;
  if (yes === 0) return `None of the ${n} voters who agree say the strongest arguments are below.`;
  return `${yes} of ${n} voters who agree ${yes === 1 ? "says" : "say"} the strongest arguments are below.`;
}
/**
 * The hexagon's one short hint (M7-2), the same in the hint box and for a screen reader: the reader's own answer with
 * the count; or the question, then the count, once they agree; or what the votes mean, with what stands in their way.
 */
function hexHint(votes: CaseVotes, why: string | null, question: string): string {
  const n = votes.yes + votes.no;
  if (why !== null) return [why, meaning(votes)].filter(Boolean).join(" ");
  if (!votes.myAgree) return n === 0 ? "People who agree can vote on whether the strongest arguments are below." : `${meaning(votes)} Agree first to vote.`;
  const mine = votes.myStrongest;
  if (mine === null) return [question, countSentence(votes)].filter(Boolean).join(" ");
  if (n === 1) return mine ? "You said yes." : "You said no.";
  return mine ? `${ofThem(votes.yes, n)}, including you.` : `${ofThem(votes.yes, n)}. You said no.`;
}

/** The thumbs-up and the hexagon for one side, before its comments button. */
export function CaseVoteControls({ option, view, mine, blocked, onPress, announce }: CaseVoteProps) {
  const ids = useId();
  const [open, setOpen] = useState(false);
  const hexButton = useRef<HTMLButtonElement>(null);
  const icon = useRef<HTMLSpanElement>(null);
  const options = Object.values(view.rows.options);
  const shown = caseVotesShown(options, [...mine].reverse());
  const votes = shown[option.id] ?? { agree: 0, yes: 0, no: 0, myAgree: false, myStrongest: null };
  const answers = votes.yes + votes.no;
  const name = option.name;
  const question = "Are the strongest arguments for the case represented here?";
  const hint = hexHint(votes, blocked?.why ?? null, question);
  const mineNow = votes.myAgree ? votes.myStrongest : null;
  // The panel closes when the reader no longer agrees with this side, or can no longer vote.
  const showing = open && votes.myAgree && blocked === null;
  useEffect(() => {
    if (open && !showing) setOpen(false);
  }, [open, showing]);

  const settle = () => {
    if (icon.current) play(icon.current, [{ transform: "scale(.8)" }, { transform: "none" }], { duration: duration("slow", icon.current), easing: curve("settle", icon.current) });
  };
  const agree = () => {
    if (blocked) return;
    if (votes.myAgree) {
      setOpen(false);
      onPress({ kind: "agreement", optionId: option.id, agree: false }, votes.myStrongest !== null ? `You took back your agreement and your answer for ${name}.` : `You took back your agreement with the case for ${name}.`);
      return;
    }
    // A reader agrees with one side (the builder, Dec 12): agreeing here moves their agreement from the other side.
    const other = options.find((row) => row.id !== option.id && shown[row.id]?.myAgree);
    const had = other ? shown[other.id]!.myStrongest !== null : false;
    onPress(
      { kind: "agreement", optionId: option.id, agree: true },
      !other ? `You agree with the case for ${name}.` : had ? `You now agree with the case for ${name} instead of ${other.name}, so your answer for ${other.name} was taken back.` : `You now agree with the case for ${name} instead of ${other.name}.`,
    );
    settle();
  };
  const pressHex = () => {
    if (blocked) return;
    if (!votes.myAgree) return announce(`You can answer after you agree with the case for ${name}.`);
    setOpen(!showing);
  };
  const answer = (value: boolean) => {
    settle();
    if (votes.myStrongest === value) return onPress({ kind: "strongest", optionId: option.id, strongest: null }, "You took back your answer.");
    onPress({ kind: "strongest", optionId: option.id, strongest: value }, value ? `You said that the strongest arguments for ${name} are represented here.` : `You said that the strongest arguments for ${name} are not yet represented here.`);
  };
  const close = (focusHex: boolean) => {
    setOpen(false);
    if (focusHex) hexButton.current?.focus();
  };

  const agreeTip = blocked ? blocked.why : votes.myAgree ? "You agree with this case." : "I agree with this case.";
  const hexNote = `${ids}-hex`;
  return (
    <>
      <button
        type="button"
        className="sm-head-button cv cursor-interaction"
        aria-pressed={votes.myAgree}
        aria-label={`I agree with the case for ${name}. ${agreeTotal(votes.agree)}`}
        aria-describedby={blocked?.noteId}
        data-tooltip={agreeTip}
        {...(blocked ? { "aria-disabled": true, "data-blocked": "" } : {})}
        onClick={agree}
      >
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
          <path className="thumb" d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" />
          <path className="cuff" d="M7 10v12" />
        </svg>
        <span className="sm-count" aria-hidden="true">
          {votes.agree}
        </span>
      </button>
      <button
        ref={hexButton}
        type="button"
        className="sm-head-button hx cursor-interaction"
        aria-haspopup="dialog"
        aria-expanded={showing}
        aria-label={`${question} ${answers === 1 ? "1 person has" : `${answers} people have`} answered.`}
        aria-describedby={blocked ? `${blocked.noteId} ${hexNote}` : hexNote}
        data-tooltip={hint}
        {...(mineNow !== null ? { "data-answered": mineNow ? "yes" : "no" } : {})}
        {...(blocked ? { "aria-disabled": true, "data-blocked": "" } : !votes.myAgree ? { "aria-disabled": true } : {})}
        onClick={pressHex}
      >
        <span ref={icon} className="icon">
          <Hexagon yes={votes.yes} no={votes.no} mine={mineNow} />
        </span>
        <span className="sm-count" aria-hidden="true">
          {answers}
        </span>
      </button>
      <span id={hexNote} hidden>
        {blocked ? hint.slice(blocked.why.length).trim() : hint}
      </span>
      {showing && <StrongestPanel question={question} answer={votes.myStrongest} hexButton={hexButton} onAnswer={answer} onClose={close} />}
    </>
  );
}

// ── The hexagon, point-up, as texture.ts's hexagon() and the logo draw it: corners at 30° + k·60° ──
const R = 10;
const C = 12;
const CORNERS = Array.from({ length: 6 }, (_, k) => {
  const a = Math.PI / 6 + (k * Math.PI) / 3;
  return [C + R * Math.cos(a), C + R * Math.sin(a)] as const;
});
const POINTS = CORNERS.map((p) => p.map((n) => n.toFixed(2)).join(",")).join(" ");
/** The six edges, clockwise from the top corner (corner 4 is at 270°). */
const EDGES = [4, 5, 0, 1, 2, 3].map((k) => [CORNERS[k]!, CORNERS[(k + 1) % 6]!] as const);
const UNLIT = "#5b5b5b";

/** The meter's colour for a share of Yes (Meter in Card.tsx): red through gray to green. */
function meterColor(percent: number): string {
  return percent <= 50 ? `color-mix(in srgb, var(--sm-cred-weak), var(--sm-cred-mid) ${Math.round(percent * 2)}%)` : `color-mix(in srgb, var(--sm-cred-mid), var(--sm-cred-strong) ${Math.round((percent - 50) * 2)}%)`;
}

/**
 * The share of Yes, rounded to sixths, lights that many edges clockwise from the top, in the meter's colour; under 5
 * answers they are the meter's neutral gray. Unlit edges stay a faint solid line, so the shape always shows. The
 * reader's own answer is a small check or cross inside.
 */
function Hexagon({ yes, no, mine }: { yes: number; no: number; mine: boolean | null }) {
  const n = yes + no;
  const percent = n ? Math.round((yes / n) * 100) : 0;
  const color = n < COLOUR_FROM ? "var(--sm-cred-mid)" : meterColor(percent);
  const lit = Math.round((percent / 100) * 6);
  return (
    <svg className="hex" viewBox="0 0 24 24" aria-hidden="true">
      {n === 0 ? (
        <polygon points={POINTS} fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round" />
      ) : (
        EDGES.map(([a, b], i) => <line key={i} x1={a[0].toFixed(2)} y1={a[1].toFixed(2)} x2={b[0].toFixed(2)} y2={b[1].toFixed(2)} style={{ stroke: i < lit ? color : UNLIT }} strokeWidth={i < lit ? 2.5 : 1.25} strokeLinecap="round" />)
      )}
      {mine !== null && (
        <g fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          {mine ? <path d="M8.4 12.3 10.9 14.8 15.6 9.6" /> : <path d="M9.4 9.4l5.2 5.2M14.6 9.4l-5.2 5.2" />}
        </g>
      )}
    </svg>
  );
}

/**
 * The panel under the hexagon: the app's small menu holding the evidence assessment's question and its two buttons.
 * The reader's answer is pressed; pressing it again takes it back. Escape, Tab past its last button, or Shift+Tab before
 * its first closes it and puts the cursor back on the hexagon; a press elsewhere closes it.
 */
function StrongestPanel({ question, answer, hexButton, onAnswer, onClose }: { question: string; answer: boolean | null; hexButton: RefObject<HTMLButtonElement | null>; onAnswer(value: boolean): void; onClose(focusHex: boolean): void }) {
  const panel = useRef<HTMLDivElement>(null);
  const labelId = useId();
  const root = document.getElementById("sm-content");

  useLayoutEffect(() => {
    const place = () => {
      const element = panel.current;
      const button = hexButton.current;
      if (!element || !button) return;
      const rootBox = (element.offsetParent ?? document.body).getBoundingClientRect();
      const box = button.getBoundingClientRect();
      // Centred under the hexagon, and kept 8 px inside the window.
      const width = element.offsetWidth;
      const right = Math.min(rootBox.right, window.innerWidth) - 8;
      const x = Math.max(8, Math.min(box.left + box.width / 2 - width / 2, right - width));
      element.style.left = `${Math.round(x - rootBox.left)}px`;
      element.style.top = `${Math.round(box.bottom - rootBox.top + 6)}px`;
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [hexButton]);

  // The cursor goes to the reader's answer, or to Yes, once, as the panel opens.
  const first = useRef(answer === false ? "ans-no" : "ans-yes");
  useLayoutEffect(() => {
    panel.current?.querySelector<HTMLElement>(`[data-key='${first.current}']`)?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const here = document.activeElement;
      if (!panel.current?.contains(here) && hexButton.current !== here) return;
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose(true);
        return;
      }
      if (event.key === "Tab" && panel.current?.contains(here)) {
        const buttons = [...panel.current.querySelectorAll<HTMLElement>("button")];
        const at = buttons.indexOf(here as HTMLElement);
        if ((event.shiftKey && at === 0) || (!event.shiftKey && at === buttons.length - 1)) {
          event.preventDefault();
          onClose(true);
        }
      }
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !hexButton.current?.contains(target)) onClose(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer, true);
    };
  }, [hexButton, onClose]);

  if (!root) return null;
  return createPortal(
    <div ref={panel} className="sm-menu sm-case-panel" role="dialog" aria-labelledby={labelId}>
      <p id={labelId}>{question}</p>
      <div className="sm-assess-actions" role="group" aria-labelledby={labelId}>
        <button type="button" className="sm-button cursor-interaction" data-key="ans-yes" aria-pressed={answer === true} onClick={() => onAnswer(true)}>
          <Icon name="check" />
          Yes
        </button>
        <button type="button" className="sm-button cursor-interaction" data-key="ans-no" aria-pressed={answer === false} onClick={() => onAnswer(false)}>
          <Icon name="x" />
          No
        </button>
      </div>
    </div>,
    root,
  );
}
