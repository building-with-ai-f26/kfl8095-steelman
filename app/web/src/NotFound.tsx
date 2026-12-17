// A link to a board that doesn't exist (M-06), as the prototype draws it
// (notFoundMarkup in docs/prototype/source/steelman-refined.html), except
// that it leads to New steelman, as it did before the list (E-03) came.

import { useEffect, useRef } from "react";
import { NEW_PATH } from "./links.ts";
import { AuthCard } from "./signIn/AuthCard.tsx";

export function NotFound() {
  return (
    <AuthCard label="Not found">
      <h1 className="sm-auth-title sm-auth-signin">This steelman doesn’t exist</h1>
      <p className="sm-auth-text">It may have been deleted, or the link is incomplete.</p>
      <a className="sm-button sm-solid cursor-interaction" href={NEW_PATH}>
        New steelman
      </a>
      <a className="sm-link-button cursor-interaction" href="/">
        Go to Your steelmen
      </a>
    </AuthCard>
  );
}

/**
 * A steelman its Owner deleted (I-08), for someone who could open it: one sentence, and the way to their own. It takes
 * the place of an open board, so the focus goes to what it says, as the no-access page's does.
 */
export function Deleted() {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  return (
    <AuthCard label="Deleted">
      <h1 ref={title} tabIndex={-1} className="sm-auth-title sm-auth-signin sm-quiet-focus">
        This steelman was deleted.
      </h1>
      <a className="sm-button sm-solid cursor-interaction" href="/">
        Go to Your steelmen
      </a>
    </AuthCard>
  );
}
