// The keyboard of the account page's modal dialogs (M4d-7, M4d-10): the
// refund question and Buy credits. As WAI-ARIA's dialog pattern has it, the
// keyboard starts on one chosen button, Tab and Shift+Tab stay inside, and
// Escape closes it before anything behind it hears the key. The board's
// combine dialog (board/Restructure.tsx) works the same way.

import { useEffect, useRef } from "react";
import type { RefObject } from "react";

/** While the dialog is open: the keyboard starts on the button `start` matches, and Escape calls `onClose`. */
export function useModalKeys(box: RefObject<HTMLElement | null>, start: string, onClose: () => void): void {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    box.current?.querySelector<HTMLElement>(start)?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close.current();
        return;
      }
      if (event.key !== "Tab") return;
      const buttons = [...(box.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])];
      const [first, last] = [buttons[0], buttons.at(-1)];
      const here = document.activeElement;
      if (event.shiftKey ? here === first || !box.current?.contains(here) : here === last || !box.current?.contains(here)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    };
    // Capture, so Escape closes the dialog before anything behind it hears it.
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, []);
}
