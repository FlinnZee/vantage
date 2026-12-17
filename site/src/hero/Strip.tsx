// The readout along the bottom of the hero, like the app's run strip: the
// result count, one joint per source that answered, and what is going on.

import { cn } from "@app/lib/cn";
import { FINDINGS, RESULTS } from "../data/demo";
import { RUN_PHOTO, RUN_SOURCES } from "../data/script";
import type { RunState } from "./run";

function Rolling({ value, instant }: { value: number; instant: boolean }) {
  const digits = String(value).padStart(2, "0").split("");
  return (
    <span className={cn("roll", instant && "roll-still")} aria-hidden>
      {digits.map((d, i) => (
        <span key={i} className="roll-col">
          <span key={d} className="roll-digit">
            {d}
          </span>
        </span>
      ))}
    </span>
  );
}

const SOURCES_SENTENCE = `The sources that answered for the demo case: ${RUN_SOURCES.map((x) => `${x.name}, ${x.answer}`).join("; ")}; and ${RUN_PHOTO.name.charAt(0).toLowerCase()}${RUN_PHOTO.name.slice(1)}, ${RUN_PHOTO.answer}.`;
const FINAL = `${RESULTS} results, ${FINDINGS} findings, from ${RUN_SOURCES.length} sources and one photo.`;

interface Props {
  s: RunState;
  replayable: boolean;
  onReplay: () => void;
}

export function Strip({ s, replayable, onReplay }: Props) {
  const running = s.phase === "launch" || s.phase === "board";
  const done = s.phase === "done";
  const answered = s.joints.slice(0, RUN_SOURCES.length).filter((j) => j === "done").length;
  const photo = s.joints[RUN_SOURCES.length];
  const status = done
    ? FINAL
    : running
      ? photo === "idle"
        ? `${answered} of ${RUN_SOURCES.length} sources answered`
        : `${answered} of ${RUN_SOURCES.length} sources answered, and a photo`
      : "Ready to replay";

  return (
    <div className="hs-in wrap" data-phase={s.phase}>
      <div className="hs-count" data-running={running || undefined}>
        <span className="hs-label">Results</span>
        <Rolling value={s.landed} instant={s.instant} />
        <span className="sr-only">{done ? `${RESULTS} results` : ""}</span>
      </div>
      <div className="hs-joints" aria-hidden>
        {RUN_SOURCES.map((src, i) => (
          <span key={src.name} className="hs-j" data-tip={`${src.name}: ${src.answer}`}>
            <span className="joint" data-state={s.joints[i] === "idle" ? undefined : s.joints[i]} />
          </span>
        ))}
        <span className="hs-j hs-j-photo" data-tip={`${RUN_PHOTO.name}: ${RUN_PHOTO.answer}`}>
          <span className="joint joint-local" data-state={photo === "idle" ? undefined : photo} />
        </span>
      </div>
      <p className="sr-only">{SOURCES_SENTENCE}</p>
      <div className="hs-status">{status}</div>
      <p className="hs-caption small">
        The demo case that ships with Vantage, replayed in your browser. Every name and address in it is made up.
        <span className="hs-tap"> Tap a tile to see what it is and how it was found.</span>
      </p>
      {replayable && (
        <button type="button" className="tbtn hs-replay" data-on={done || undefined} disabled={!done} onClick={onReplay}>
          Replay the run
        </button>
      )}
      <span className="sr-only" aria-live="polite">
        {done && !s.instant ? `Replay finished: ${FINAL}` : ""}
      </span>
    </div>
  );
}
