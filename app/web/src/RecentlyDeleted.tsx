// Recently deleted (I-08): the steelmen you deleted in the last 30 days, the
// latest first, each with how long it has left, Restore, and Delete forever.
// It is named as iOS Photos names its own (from memory), and it sits last in
// the sidebar, where Notion's and Figma's Trash are, only while something is
// in it. GitHub's "Deleted repositories" lists each with Restore the same way.

import { useCallback, useEffect, useRef, useState } from "react";
import { DELETED_STEELMAN_KEPT_DAYS } from "@steelman/shared";
import type { DeletedSteelman } from "@steelman/shared";
import { listBoards, listDeletedSteelmen, listSpaces, readBoard, restoreSteelman } from "./api.ts";
import { busyButton } from "./busy.ts";
import { DeleteQuestion, daysLeft } from "./DeleteSteelman.tsx";
import { Icon } from "./icons.tsx";
import { boardPath } from "./links.ts";
import { Sidebar } from "./Spaces.tsx";
import type { Spaces } from "./Spaces.tsx";
import { countsBySpace } from "./spaces.ts";
import { browserNow } from "./system.ts";
import { fullDate } from "./when.ts";

export function RecentlyDeleted() {
  const [spaces, setSpaces] = useState<Spaces>(null);
  const [counts, setCounts] = useState<Map<string, number> | null>(null);
  /** The service's own time, which the days left are counted from. */
  const [now, setNow] = useState(() => browserNow().toISOString());
  const [deleted, setDeleted] = useState<DeletedSteelman[] | "failed" | null>(null);
  const [restored, setRestored] = useState<ReadonlySet<string>>(new Set());
  const [justRestored, setJustRestored] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [asking, setAsking] = useState<DeletedSteelman | null>(null);
  const [problem, setProblem] = useState(false);
  const [said, setSaid] = useState("");
  const title = useRef<HTMLHeadingElement>(null);

  const loadYours = useCallback(() => {
    void listSpaces().then((answer) => setSpaces(answer ?? "failed"));
    void listBoards().then((answer) => {
      if (typeof answer !== "object") return;
      setCounts(countsBySpace(answer.boards));
      setNow(answer.now);
    });
  }, []);
  const load = useCallback(() => void listDeletedSteelmen().then((answer) => setDeleted(answer ?? "failed")), []);
  useEffect(() => {
    loadYours();
    load();
  }, [loadYours, load]);

  async function restore({ id }: DeletedSteelman) {
    if (restoring) return;
    setRestoring(id);
    setProblem(false);
    const back = await restoreSteelman(id).then((answer) => answer.status === "done" || answer.status === "already_done", () => false);
    setRestoring(null);
    if (!back) return setProblem(true);
    isBack(id, "The steelman is back.");
  }

  function isBack(id: string, words: string) {
    setRestored((was) => new Set(was).add(id));
    setJustRestored(id);
    setSaid(words);
    loadYours();
  }

  function leaves(id: string, words: string) {
    setDeleted(left.filter((each) => each.id !== id));
    setAsking(null);
    setSaid(words);
    title.current?.focus();
  }

  /**
   * Delete forever found nothing to delete (I-08): in another tab, or from somewhere else, the Owner restored it or
   * erased it first. The service is asked what is true of it now, and the page says that. False when it can't be asked.
   */
  async function readAgain({ id }: DeletedSteelman): Promise<boolean> {
    const [now, opens] = await Promise.all([listDeletedSteelmen(), readBoard(id).catch(() => null)]);
    if (now === null || opens === null || opens === "signed_out" || now.some((each) => each.id === id)) return false;
    if (typeof opens === "object") {
      setAsking(null);
      isBack(id, "The steelman was restored, so it wasn’t deleted.");
    } else if (opens === "no_access") leaves(id, "The steelman was restored, so it wasn’t deleted.");
    else leaves(id, opens === "deleted" ? `The steelman’s ${DELETED_STEELMAN_KEPT_DAYS} days are up, and it is erased within a day.` : "The steelman is deleted forever.");
    return true;
  }

  const left = Array.isArray(deleted) ? deleted : [];
  return (
    <div className="sm-home sm-home-alone">
      <Sidebar spaces={spaces} counts={counts} at={{ kind: "deleted" }} />
      <main className="sm-feed sm-find" aria-labelledby="sm-deleted-title" aria-busy={deleted === null ? "true" : undefined}>
        <h1 ref={title} id="sm-deleted-title" tabIndex={-1} className="sm-quiet-focus">
          Recently deleted
        </h1>
        {deleted === null ? null : deleted === "failed" ? (
          <div className="sm-feed-empty" role="alert">
            <p>Steelman couldn’t load your deleted steelmen.</p>
            <button type="button" className="sm-button cursor-interaction" onClick={() => (setDeleted(null), load())}>
              Try again
            </button>
          </div>
        ) : left.length === 0 ? (
          <div className="sm-feed-empty">
            <p>You have no recently deleted steelmen.</p>
          </div>
        ) : (
          <>
            <p className="sm-deleted-note">A deleted steelman is erased after {DELETED_STEELMAN_KEPT_DAYS} days.</p>
            {/* Its buttons' names hold each steelman's question, so analytics don't record them (M-08). */}
            <ul className="sm-deleted-list ph-no-capture" aria-label="Recently deleted">
              {left.map((steelman) => (
                <li key={steelman.id}>
                  <div>
                    <h2>{steelman.question}</h2>
                    {restored.has(steelman.id) ? null : <small title={fullDate(steelman.erasedAt)}>{daysLeft(steelman.erasedAt, now)}</small>}
                  </div>
                  {restored.has(steelman.id) ? (
                    <OpenLink steelman={steelman} focused={justRestored === steelman.id} />
                  ) : (
                    <>
                      <button type="button" className="sm-button cursor-interaction" aria-label={`Restore ${steelman.question}`} {...busyButton(restoring === steelman.id)} onClick={() => void restore(steelman)}>
                        Restore
                      </button>
                      <button
                        type="button"
                        className="sm-icon-button cursor-interaction"
                        data-erase={steelman.id}
                        aria-label={`Delete ${steelman.question} forever`}
                        data-tooltip="Delete forever"
                        onClick={() => setAsking(steelman)}
                      >
                        <Icon name="trash-2" />
                      </button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
        {problem ? (
          <p className="sm-field-error" role="alert">
            Steelman couldn’t restore it. Try again.
          </p>
        ) : null}
        <p className="sm-live" role="status">
          {said}
        </p>
        {asking ? (
          <DeleteQuestion
            forever
            steelman={asking}
            onCancel={() => {
              const id = asking.id;
              setAsking(null);
              document.querySelector<HTMLElement>(`[data-erase="${id}"]`)?.focus();
            }}
            onDeleted={() => leaves(asking.id, "The steelman is deleted forever.")}
            onMissing={() => readAgain(asking)}
          />
        ) : null}
      </main>
    </div>
  );
}

/** A restored steelman's way in, which takes the focus its Restore had. */
function OpenLink({ steelman, focused }: { steelman: DeletedSteelman; focused: boolean }) {
  const link = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (focused) link.current?.focus();
  }, [focused]);
  return (
    <a ref={link} className="sm-button cursor-interaction" href={boardPath(steelman.id)} aria-label={`Open ${steelman.question}`}>
      Open
    </a>
  );
}
