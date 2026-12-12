// The test job's row in a steelman's Settings drawer (K-04, K-02, M4c-5;
// plans/ai-buildout.md §5, "Before" and "Not enough credits has one sign").
// It is drawn only where the service says the test job can run (never in
// production) and only while AI is on for the Owner here. Its button's face
// carries the price ("Start · 1 credit"), since a price in a hint would be
// read only after a tap on a touch screen had already paid it.
//
// When the credits can't cover it, the button stays where it is, fades, and
// shows the prototype's lock over it (`data-locked`: on hover or keyboard
// focus, and always on a touch screen), with what's short in its hint. It stays
// reachable by keyboard and its click starts nothing. A refused start says
// why in one sentence under the label, where the person pressed. A start that
// worked closes the drawer (`onStarted`), so the progress card, which sits
// under drawers, shows at every width.

import { useId, useRef, useState } from "react";
import { startTestJob } from "../api.ts";
import { jobStore, useJobs } from "./store.ts";
import { refusalSentence, shortSentence, startFace } from "./words.ts";

export function TestJobRow({ board, onStarted }: { board: string; onStarted(): void }) {
  const jobs = useJobs();
  const [said, setSaid] = useState<string | null>(null);
  const sending = useRef(false);
  const shortId = useId();
  if (!jobs?.canTest) return null;
  const price = jobs.testPrice;
  const short = jobs.balance < price ? shortSentence(price, jobs.balance, jobs.canBuy ?? false) : null;

  const start = async () => {
    if (short || sending.current) return;
    sending.current = true;
    setSaid(null);
    const answer = await startTestJob(board);
    sending.current = false;
    await jobStore.refresh();
    if (answer !== "unreachable" && answer.status === "started") return onStarted();
    // The list as it stands after the refusal says whether buying is on.
    setSaid(refusalSentence(answer, jobStore.get()?.canBuy ?? false));
  };

  return (
    <div className="sm-rrow sm-test-job">
      <span className="sm-rrow-label">
        Test job
        <small role="status">{said}</small>
      </span>
      <span className="sm-rrow-control">
        <button
          type="button"
          className="sm-button cursor-interaction"
          // The name holds the face's own words first, so a voice command that says what it sees finds it.
          aria-label={`${startFace(price)} for the test job`}
          {...(short ? { "aria-disabled": true, "data-locked": "", "data-tooltip": short, "aria-describedby": shortId } : {})}
          onClick={() => void start()}
        >
          <span>{startFace(price)}</span>
        </button>
        {short ? (
          <span id={shortId} className="sm-sr">
            {short}
          </span>
        ) : null}
      </span>
    </div>
  );
}
