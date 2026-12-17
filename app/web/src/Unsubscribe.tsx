// The unsubscribe page (L-07, M3e-5): where an email's unsubscribe link lands.
// Readable signed out, as Gmail's sender guidelines ask of a one-click link.
// It changes nothing until its button is pressed, because mail scanners open
// links. The sealed value rides in the address's fragment, which no server
// sees, and the page takes it out of the address as soon as it reads it.
// main.tsx draws this page alone, without the app and its analytics notice,
// so PostHog never starts here and no page view can tie a visitor to an
// account. It asks the service what the link is for before saying anything.

import { useEffect, useRef, useState } from "react";
import { checkUnsubscribe, unsubscribe } from "./api.ts";
import { AuthCard } from "./signIn/AuthCard.tsx";
import { busyButton } from "./busy.ts";
import { Logo } from "./icons.tsx";

const ASK = {
  replies: { title: "Stop reply emails?", text: "Steelman stops emailing you about replies to your comments.", done: "Reply emails are off." },
  all: { title: "Stop daily emails?", text: "Steelman stops emailing you about replies and steelmen that close soon.", done: "Daily emails are off." },
  closing: { title: "Stop closing-soon emails?", text: "Steelman stops emailing you the day before a steelman you took part in closes.", done: "Closing-soon emails are off." },
} as const;

type Shown = { step: "reading" } | { step: "ask" | "done"; kind: "replies" | "closing" | "all" } | { step: "bad" } | { step: "unreachable" };

/** The sealed value, read from the address once per page and kept here, since the address no longer holds it. */
let taken: string | null = null;

/** Reads the sealed value from the address once, and takes it out of the address and the history. */
function tokenOnce(): string {
  if (taken === null) {
    taken = window.location.hash.slice(1);
    if (taken) window.history.replaceState(null, "", window.location.pathname);
  }
  return taken;
}

export function Unsubscribe() {
  const [shown, setShown] = useState<Shown>({ step: "reading" });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const value = tokenOnce();
    if (!value) return setShown({ step: "bad" });
    void checkUnsubscribe(value).then((kind) => setShown(kind === "unreachable" ? { step: "unreachable" } : kind ? { step: "ask", kind } : { step: "bad" }));
  }, []);
  // Each new step takes the keyboard's place, as a new page does, so a screen reader reads its title.
  useEffect(() => title.current?.focus(), [shown.step]);

  const stop = async (kind: "replies" | "closing" | "all") => {
    setBusy(true);
    const answered = await unsubscribe(tokenOnce());
    setBusy(false);
    setFailed(!answered);
    if (answered) setShown({ step: "done", kind });
  };

  const yourAccount = (
    <a className="sm-link-button cursor-interaction" href="/account">
      Your account
    </a>
  );
  return (
    <div id="steelman-study" data-indicator="dossier" data-density="comfortable">
      <header className="sm-site">
        <a className="sm-wordmark" href="/" aria-label="steelman. Your steelmen">
          <Logo />
          <span className="sm-wordmark-text">steelman.</span>
        </a>
      </header>
      <AuthCard label="Email settings">
        {shown.step === "reading" ? null : shown.step === "ask" ? (
          <>
            <h1 ref={title} tabIndex={-1} className="sm-auth-title sm-auth-signin sm-quiet-focus">
              {ASK[shown.kind].title}
            </h1>
            <p className="sm-auth-text">{ASK[shown.kind].text}</p>
            <button type="button" className="sm-button sm-solid cursor-interaction" {...busyButton(busy)} onClick={() => void stop(shown.kind)}>
              Stop emails
            </button>
            {failed ? (
              <p className="sm-field-error" role="alert">
                Steelman couldn’t be reached, so nothing changed. Try again.
              </p>
            ) : null}
          </>
        ) : shown.step === "done" ? (
          <>
            <h1 ref={title} tabIndex={-1} className="sm-auth-title sm-auth-signin sm-quiet-focus">
              {ASK[shown.kind].done}
            </h1>
            {yourAccount}
          </>
        ) : (
          <>
            <h1 ref={title} tabIndex={-1} className="sm-auth-title sm-auth-signin sm-quiet-focus">
              {shown.step === "bad" ? "This link doesn’t work" : "Steelman can’t be reached"}
            </h1>
            <p className="sm-auth-text">
              {shown.step === "bad" ? "You can change your email settings in Your account." : "Nothing changed. Reload the page to try again."}
            </p>
            {yourAccount}
          </>
        )}
      </AuthCard>
    </div>
  );
}
