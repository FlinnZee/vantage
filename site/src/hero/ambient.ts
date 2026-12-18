// Now and then, after the run, a signal runs out along a wire to one of the
// leads nobody has followed yet, and its square pulses twice: the board is
// still a live case. One every 4.5 to 7.5 seconds, never while someone is
// reading a card, holding a tile, or not looking.

import { LEADS, LINKS } from "../data/demo";
import { seeded } from "../data/script";
import type { AfterContext } from "./after";
import { EASE_OUT, play } from "./springs";
import { watchSeen } from "./seen";

const FIRST_MS = 2400;
/** a signal travels at this many design pixels per millisecond */
const SPEED = 0.55;

export function startAmbient({ host, board, busy }: AfterContext): () => void {
  const rnd = seeded(23);
  const leads = [...LEADS];
  let queue: string[] = [];
  let seen = false;
  let timer = 0;
  const running: Animation[] = [];

  // every lead once, in a shuffled order, then again
  const next = (): string => {
    if (!queue.length) {
      queue = leads.slice();
      for (let i = queue.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [queue[i], queue[j]] = [queue[j], queue[i]];
      }
    }
    return queue.shift()!;
  };

  const beat = () => {
    const rect = board.signal();
    if (seen && !busy() && rect) {
      const lead = next();
      const from = LINKS.find((l) => l.to === lead)?.from;
      const tile = host.querySelector<HTMLElement>(`.hb-tile[data-label="${CSS.escape(lead)}"]`);
      if (from && tile) {
        const w = board.wire(from, lead);
        const duration = Math.min(900, Math.max(280, Math.hypot(w.x2 - w.x1, w.y2 - w.y1) / SPEED));
        const run = play(
          rect,
          [
            { transform: `translate(${w.x1}px, ${w.y1}px)`, opacity: 0 },
            { opacity: 1, offset: 0.12 },
            { opacity: 1, offset: 0.86 },
            { transform: `translate(${w.x2}px, ${w.y2}px)`, opacity: 0 },
          ],
          { duration, easing: "linear", fill: "none" },
        );
        if (run) {
          running.push(run);
          run.finished.then(
            () => {
              const pulse = play(
                tile.querySelector(".hb-lead"),
                [
                  { boxShadow: "0 0 0 0 rgba(143, 227, 176, 0.55)", borderColor: "#4e8b5f" },
                  { boxShadow: "0 0 0 6px rgba(143, 227, 176, 0)", borderColor: "#4e8b5f" },
                ],
                { duration: 900, iterations: 2, easing: EASE_OUT, fill: "none" },
              );
              if (pulse) running.push(pulse);
            },
            () => {},
          );
        }
      }
    }
    running.splice(0, running.length, ...running.filter((a) => a.playState === "running"));
    timer = window.setTimeout(beat, 4500 + rnd() * 3000);
  };

  const unwatch = watchSeen(host, (on) => {
    seen = on;
    // nobody is looking: what is in flight stops where it is
    if (!on) for (const a of running) a.cancel();
  });
  timer = window.setTimeout(beat, FIRST_MS);

  return () => {
    window.clearTimeout(timer);
    unwatch();
    for (const a of running) a.cancel();
  };
}
