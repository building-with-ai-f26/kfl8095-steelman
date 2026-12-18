import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Account } from "./Account.tsx";
import { Hints } from "./Hints.tsx";
import { AiHereProvider, useAskedAi } from "./ai-here.ts";
import { AnalyticsNotice } from "./AnalyticsNotice.tsx";
import { JobCard } from "./jobs/JobCard.tsx";
import { Board } from "./board/Board.tsx";
import type { Zoom } from "./board/Board.tsx";
import { Icon, Logo } from "./icons.tsx";
import { Home } from "./Home.tsx";
import { NEW_PATH, SIGN_IN_PATH, boardPath, readLink, spacePath } from "./links.ts";
import { ReaderContext } from "./reader.ts";
import { NewSteelman } from "./NewSteelman.tsx";
import { NotFound } from "./NotFound.tsx";
import { Privacy } from "./Privacy.tsx";
import { Terms } from "./Terms.tsx";
import { Profile } from "./Profile.tsx";
import { whoIsSignedIn } from "./signIn/account.ts";
import type { Me } from "./signIn/account.ts";
import { AuthCard } from "./signIn/AuthCard.tsx";
import { ChooseUsername } from "./signIn/ChooseUsername.tsx";
import { SignIn } from "./signIn/SignIn.tsx";
import { chooseTestUser, chosenTestUser, listTestUsers } from "./testUser.ts";
import type { TestUser } from "./testUser.ts";
import { forgetPlaces } from "./places.ts";
import { forgetSentToStripe } from "./purchases.ts";
import { cameFromHome, cameFromList, forgetOpening, lastAddress, leavesQuietly, noteDeleted, noteReturn, plainClick } from "./opening.ts";
import { beforeZoom, holdBoard, putAway } from "./board/zoom.ts";
import { watchPageChanges } from "./paging.ts";
import { NavContext } from "./Spaces.tsx";
import { SpaceSettings } from "./SpaceSettings.tsx";
import { FindSpaces } from "./FindSpaces.tsx";
import { RecentlyDeleted } from "./RecentlyDeleted.tsx";

/**
 * The first page (M6-2, L-10), downloaded only for someone signed out at the address itself. If it can't be downloaded,
 * the sign-in card stands in for it.
 */
const FirstPage = lazy<() => React.ReactNode>(() =>
  import("./firstPage/FirstPage.tsx").then(
    (page) => ({ default: page.FirstPage }),
    () => {
      window.location.replace(SIGN_IN_PATH);
      return { default: () => null };
    },
  ),
);

/**
 * Links look like /b/<board ID>, /b/<board ID>/v/<version ID>, or /b/<board ID>/c/<comment ID> (links.ts).
 * Anything outside /b/ is the home page, the list of your steelmen (E-03),
 * except New steelman's sheet (F-01), at /new, and a person's profile (L-03), at /u/<username>.
 * A space's page, /s/<space ID>, is the list showing only that space's boards; its settings are
 * /s/<space ID>/settings, and New space is /spaces/new (M3d-19). Find spaces, the public spaces you haven't joined,
 * is /spaces/find (M3d-20); signed out, SignedIn asks for sign-in and shows none of them. Recently deleted is /deleted (I-08).
 *
 * Signed out, / is the first page (M6-2, L-10), whose Sign in leads to the card at /sign-in. Signed in, / is Home, and
 * /sign-in leads there.
 *
 * A board opened from the list by a plain click, and the way back to the list
 * from it, change the page inside this one, with the browser's history
 * (M3d-9, opening.ts), so that the board grows out of its miniature and
 * shrinks back into it. Every other way between pages loads the page, and
 * between Home, New steelman, Your account, and the privacy page the browser
 * draws the new page rising over the old (M3d-11, paging.ts).
 */
export function App({ path: first = typeof window === "undefined" ? "/" : window.location.pathname }: { path?: string }) {
  const [path, setPath] = useState(first);
  const link = readLink(path);
  const [failed] = useState(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).has("error"));
  const board = link.kind === "board" ? link.board : undefined;
  /** The board's view (E-01): the whole board, or each option's strongest case. */
  const [zoom, setZoom] = useState<Zoom>("read");
  /** The switch shows only while a board is on screen, not on its not-found or no-access page. */
  const [boardShown, setBoardShown] = useState(false);
  /** The board's space, for the top bar's breadcrumb, when the reader is in it (M3d-19). */
  const [boardSpace, setBoardSpace] = useState<{ id: string; name: string } | null>(null);
  /** Whether the reader may put a board in the space whose Home is open, as Home last said (M3d-44), with its ID. */
  const [homePosting, setHomePosting] = useState<{ space: string; posts: boolean } | null>(null);
  const onPosting = useCallback((space: string, posts: boolean) => setHomePosting({ space, posts }), []);
  /**
   * On a space's page, the top bar's New steelman starts in that space, as the prototype's draft does, unless Home has
   * said the reader can't post there (a public space's Member), when it starts outside it. Until Home says, it keeps the
   * space, which New steelman leaves out for anyone who can't post in it (M3d-34).
   */
  const startsIn = link.kind === "home" && link.space && !(homePosting?.space === link.space && !homePosting.posts) ? link.space : null;
  /** Whether the sidebar, folded behind its button under 900 px, is open (M3d-19). */
  const [navOpen, setNavOpen] = useState(false);
  const nav = useMemo(() => ({ open: navOpen, setOpen: setNavOpen }), [navOpen]);
  /** The pages with the sidebar beside them: Home, a space's page, its settings, New space, Find spaces, and Recently deleted. */
  const withSidebar = link.kind === "home" || link.kind === "space-settings" || link.kind === "new-space" || link.kind === "find-spaces" || link.kind === "deleted";
  const shownPath = useRef(path);
  shownPath.current = path;
  const zoomShown = useRef(zoom);
  zoomShown.current = zoom;
  /** Each page opens on the whole board, as a page load does. */
  const show = useCallback((next: string) => {
    setPath(next);
    setZoom("read");
    setNavOpen(false);
  }, []);
  /** Switching views scales the scene from the centred card, or from the card Strongest case opens (M3d-9). */
  const zoomTo = useCallback((level: Zoom, card: string | null = null) => {
    if (zoomShown.current === level) return;
    beforeZoom(level, card);
    setZoom(level);
  }, []);
  /** A post's question opens its board inside the page, with its own entry in the browser's history. */
  const open = useCallback(
    (next: string) => {
      putAway();
      window.history.pushState(null, "", next);
      // A board opens at its top, as a page load opens it.
      window.scrollTo(0, 0);
      show(next);
    },
    [show],
  );
  /** Deleted in its Settings (I-08): Your steelmen takes its place, with no step back to it, and offers Undo. */
  const deletedHere = useCallback(
    (board: string) => {
      noteDeleted(board);
      putAway();
      window.history.replaceState(null, "", "/");
      window.scrollTo(0, 0);
      show("/");
    },
    [show],
  );
  // The page transition between the pages outside a board (M3d-11).
  useEffect(() => watchPageChanges(), []);
  // Back and Forward between the list and a board opened from it. A board with actions waiting is left by loading
  // the page, so the browser asks first (Q20): its address goes back, and the page then loads the one asked for.
  useEffect(() => {
    const popped = () => {
      const was = readLink(shownPath.current);
      const next = window.location.pathname;
      const going = readLink(next);
      forgetOpening();
      putAway();
      if (was.kind === "board" && !(going.kind === "board" && going.board === was.board)) {
        if (!leavesQuietly()) {
          window.history.pushState(null, "", lastAddress(was.board) ?? boardPath(was.board));
          window.location.assign(next);
          return;
        }
        if (going.kind === "home" && cameFromList(was.board)) noteReturn(was.board, holdBoard(was.board));
      }
      show(next);
    };
    window.addEventListener("popstate", popped);
    return () => window.removeEventListener("popstate", popped);
  }, [show]);
  // The wordmark leads home, to the list of your steelmen (E-03), as the prototype's does. From a board opened from
  // the list it goes back there, as Back does, so that the board shrinks into its post. From a board opened from a
  // space's list, it loads Home, since that's where it says it leads.
  const wordmark = (
    <a
      className="sm-wordmark"
      href="/"
      aria-label={link.kind === "sign-in" ? "steelman. Home" : "steelman. Your steelmen"}
      onClick={(event) => {
        if (!board || !plainClick(event) || !cameFromHome(board) || !leavesQuietly()) return;
        event.preventDefault();
        window.history.back();
      }}
    >
      <Logo />
      {/* On a phone the prototype shows only the logo while a board is open, leaving room for the view switch. */}
      <span className="sm-wordmark-text">steelman.</span>
    </a>
  );
  return (
    <div id="steelman-study" data-indicator="dossier" data-density="comfortable" data-zoom={boardShown ? zoom : undefined} data-nav-open={navOpen && withSidebar ? "" : undefined}>
      <Hints />
      {link.kind === "privacy" ? (
        // Readable by anyone, signed in or not (M-07).
        <>
          <header className="sm-site">{wordmark}</header>
          <Privacy />
        </>
      ) : link.kind === "terms" ? (
        // Readable by anyone, signed in or not, as the privacy page is (M-11).
        <>
          <header className="sm-site">{wordmark}</header>
          <Terms />
        </>
      ) : (
        <SignedIn
          // Google sends someone it didn't sign in back with ?error=…, which the sign-in card explains (SignIn.tsx).
          first={path === "/" && !failed}
          header={(signedIn) => (
            <header className="sm-site">
              {/* The sidebar's button, drawn under 900 px by the prototype's CSS, on the pages that have the sidebar. */}
              {signedIn && withSidebar ? (
                <button
                  id="sm-nav-toggle"
                  type="button"
                  className="sm-nav-toggle cursor-interaction"
                  aria-expanded={navOpen}
                  aria-controls="sm-side"
                  aria-label="Spaces"
                  onClick={() => setNavOpen((open) => !open)}
                >
                  <Icon name={navOpen ? "x" : "menu"} />
                </button>
              ) : null}
              {wordmark}
              {/* The board's space, as the prototype's breadcrumb names it after the wordmark: a way to the space's page. */}
              {signedIn && board && boardSpace ? (
                <nav className="sm-crumbs ph-no-capture" aria-label="Breadcrumb">
                  <span aria-hidden="true">/</span>
                  <a className="sm-tag cursor-interaction" href={spacePath(boardSpace.id)}>
                    {boardSpace.name}
                  </a>
                </nav>
              ) : null}
              <div className="sm-site-tools">
                {signedIn && boardShown ? <ViewSwitch zoom={zoom} onZoom={zoomTo} /> : null}
                {signedIn && (board || link.kind === "home") ? (
                  <a className="sm-share-button cursor-interaction" href={startsIn ? `${NEW_PATH}?space=${startsIn}` : NEW_PATH} aria-label="New steelman">
                    <Icon name="plus" size={14} />
                    <span>New steelman</span>
                  </a>
                ) : null}
                {signedIn ? (
                  <a className="sm-me cursor-interaction" href="/account" aria-label="Your account" data-tooltip="Your account" aria-current={link.kind === "account" ? "page" : undefined}>
                    <Icon name="user" size={15} />
                  </a>
                ) : null}
                <TestUserSwitch />
              </div>
            </header>
          )}
        >
          {link.kind === "sign-in" ? (
            <ToHome show={show} />
          ) : link.kind === "board" ? (
            <Board key={link.board} boardId={link.board} version={link.version} comment={link.comment ?? null} zoom={zoom} onZoom={zoomTo} onShown={setBoardShown} onSpace={setBoardSpace} onDeleted={() => deletedHere(link.board)} />
          ) : link.kind === "account" ? (
            <Account />
          ) : link.kind === "profile" ? (
            // Signed out, SignedIn asks for sign-in and shows nothing of the profile (L-03).
            <Profile key={link.username ?? ""} username={link.username} />
          ) : link.kind === "unknown" ? (
            <NotFound />
          ) : link.kind === "new" ? (
            <NewSteelman />
          ) : link.kind === "find-spaces" ? (
            <NavContext.Provider value={nav}>
              <FindSpaces />
            </NavContext.Provider>
          ) : link.kind === "deleted" ? (
            <NavContext.Provider value={nav}>
              <RecentlyDeleted />
            </NavContext.Provider>
          ) : link.kind === "space-settings" || link.kind === "new-space" ? (
            <NavContext.Provider value={nav}>
              <SpaceSettings space={link.kind === "space-settings" ? link.space : null} />
            </NavContext.Provider>
          ) : (
            <NavContext.Provider value={nav}>
              <Home key={link.space ?? ""} space={link.space ?? null} onOpen={open} onPosting={onPosting} />
            </NavContext.Provider>
          )}
        </SignedIn>
      )}
      <AnalyticsNotice />
    </div>
  );
}

/** Board / Strongest case, as the prototype's switch: two pressed buttons, the label hidden on a phone. */
function ViewSwitch({ zoom, onZoom }: { zoom: Zoom; onZoom(zoom: Zoom): void }) {
  const choice = (level: Zoom, icon: "layout-grid" | "award", label: string) => (
    <button type="button" className="cursor-interaction" aria-pressed={zoom === level} aria-label={label} data-tooltip={label} onClick={() => onZoom(level)}>
      <Icon name={icon} />
      <span>{label}</span>
    </button>
  );
  return (
    <div className="sm-zoom" role="group" aria-label="View">
      {choice("read", "layout-grid", "Board")}
      {choice("case", "award", "Strongest case")}
    </div>
  );
}

type Who = { kind: "asking" } | { kind: "test user" } | { kind: "signed out" } | { kind: "signed in"; me: Me } | { kind: "unreachable" };

/**
 * Draws the board only for someone signed in with a username (L-01). Signed
 * out, it asks them to sign in first and shows nothing of the board; signed in
 * without a username, it asks for one. A tab acting as a test account
 * (development and tests only) skips all of that.
 *
 * With `first`, as at the address itself, someone signed out sees the first page instead (M6-2, L-10). It has its own
 * header.
 */
function SignedIn({ first, header, children }: { first: boolean; header: (signedIn: boolean) => React.ReactNode; children: React.ReactNode }) {
  const [who, setWho] = useState<Who>(() => (chosenTestUser() !== null ? { kind: "test user" } : { kind: "asking" }));
  // Asked for at the same time as who this is. The page waits for both, for at most 5 seconds for AI (ai-here.ts).
  const { ai, askAgain } = useAskedAi();
  const ask = useCallback(() => {
    void whoIsSignedIn().then((me) => setWho(me === "unreachable" ? { kind: "unreachable" } : me ? { kind: "signed in", me } : { kind: "signed out" }));
  }, []);
  useEffect(() => {
    if (who.kind === "asking") ask();
  }, [who.kind, ask]);

  // Back, after signing in, can bring up the page the browser kept in memory from before. It asks again who this is.
  const signedOut = who.kind === "signed out";
  useEffect(() => {
    if (!signedOut) return;
    const back = (event: PageTransitionEvent) => {
      if (event.persisted) ask();
    };
    window.addEventListener("pageshow", back);
    return () => window.removeEventListener("pageshow", back);
  }, [signedOut, ask]);

  if (first && signedOut) {
    return (
      <Suspense fallback={header(false)}>
        <FirstPage />
      </Suspense>
    );
  }
  const ready = who.kind === "test user" || (who.kind === "signed in" && who.me.username !== null);
  return (
    <>
      {header(ready)}
      {ready ? (
        ai ? (
          <AiHereProvider value={ai}>
            <ReaderContext.Provider value={who.kind === "signed in" ? who.me.id : chosenTestUser()}>{children}</ReaderContext.Provider>
            {/* The progress card (M4c-5): on every page a signed-in person opens, beside the analytics notice. */}
            {ai.any ? <JobCard /> : null}
          </AiHereProvider>
        ) : null
      ) : (
        <NotYet
          who={who}
          ask={ask}
          retry={() => {
            // Steelman couldn't be reached, so AI is asked about again too.
            askAgain();
            setWho({ kind: "asking" });
          }}
        />
      )}
    </>
  );
}

/** Someone signed in has nothing to do at /sign-in, so the address becomes Home's, with no step back to the card (M6-2, L-10). */
function ToHome({ show }: { show(path: string): void }) {
  useLayoutEffect(() => {
    window.history.replaceState(null, "", "/");
    show("/");
  }, [show]);
  return null;
}

/** What stands before the page: nothing while asking, then Sign in, Choose a username, or Couldn't reach Steelman. */
function NotYet({ who, ask, retry }: { who: Who; ask: () => void; retry: () => void }) {
  if (who.kind === "unreachable") {
    return (
      <AuthCard>
        <h1 className="sm-auth-title sm-auth-signin">Couldn’t reach Steelman</h1>
        <button type="button" className="sm-button sm-solid cursor-interaction" onClick={retry}>
          Try again
        </button>
      </AuthCard>
    );
  }
  if (who.kind === "signed out") return <SignIn onSignedIn={ask} />;
  if (who.kind === "signed in") return <ChooseUsername email={who.me.email} onChosen={ask} />;
  return null;
}

/** Each tab can act as a test account instead of signing in (development and tests only). */
function TestUserSwitch() {
  const [users, setUsers] = useState<TestUser[]>([]);
  useEffect(() => {
    void listTestUsers().then(setUsers);
  }, []);
  if (users.length === 0) return null;
  return (
    <label className="sm-test-user">
      <span>Acting as</span>
      <select
        value={chosenTestUser() ?? ""}
        onChange={(event) => {
          chooseTestUser(event.target.value);
          // Another person, so not the last one's way back (M3a-1), nor the purchase they sent to Stripe (M4d-7).
          forgetPlaces();
          forgetSentToStripe();
          window.location.reload();
        }}
      >
        {chosenTestUser() === null ? (
          <option value="" disabled>
            No one
          </option>
        ) : null}
        {users.map((user) => (
          <option key={user.id} value={user.id}>
            {user.username}
          </option>
        ))}
      </select>
    </label>
  );
}
