// On a phone the finished board leans as the phone tilts, through the same
// spring as the mouse lean. Only where the browser hands out orientation without
// asking: no permission prompt is ever shown for a few degrees of lean.

import type { AfterContext } from "./after";
import { reduced } from "./springs";
import { watchSeen } from "./seen";

/** The rest position follows the way the phone is held, with this time constant. */
const BASELINE_S = 2;
const DEAD_DEG = 1.5;
const RANGE_DEG = 18;

export function startTilt({ host, aim }: AfterContext): () => void {
  if (!window.matchMedia("(pointer: coarse)").matches || reduced() || typeof DeviceOrientationEvent === "undefined") return () => {};

  let g0: number | null = null;
  let b0: number | null = null;
  let lastT = 0;
  let frame = 0;
  let target = { x: 0, y: 0 };
  let listening = false;
  let heard = false;
  let quiet = 0;
  let dead = false;

  const toward = (d: number) => {
    if (Math.abs(d) <= DEAD_DEG) return 0;
    return Math.max(-1, Math.min(1, (d - Math.sign(d) * DEAD_DEG) / RANGE_DEG));
  };

  const read = (e: DeviceOrientationEvent) => {
    if (e.gamma == null || e.beta == null) {
      // a desktop browser that fires one empty event: nothing to follow
      stopListening();
      dead = true;
      return;
    }
    heard = true;
    const now = e.timeStamp / 1000;
    if (g0 == null || b0 == null) {
      g0 = e.gamma;
      b0 = e.beta;
    } else {
      const k = 1 - Math.exp(-Math.max(0, now - lastT) / BASELINE_S);
      g0 += (e.gamma - g0) * k;
      b0 += (e.beta - b0) * k;
    }
    lastT = now;
    target = { x: toward(e.gamma - g0), y: toward(e.beta - b0) };
    // the spring gets at most one reading a frame
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        aim(target.x, target.y, 3, 4);
      });
  };

  const startListening = () => {
    if (listening || dead) return;
    listening = true;
    window.addEventListener("deviceorientation", read);
    if (!heard)
      quiet = window.setTimeout(() => {
        if (heard) return;
        stopListening();
        dead = true;
      }, 1000);
  };
  const stopListening = () => {
    if (!listening) return;
    listening = false;
    window.removeEventListener("deviceorientation", read);
    window.clearTimeout(quiet);
    cancelAnimationFrame(frame);
    frame = 0;
    aim(0, 0, 3, 4);
  };

  const unwatch = watchSeen(host, (on) => (on ? startListening() : stopListening()));
  return () => {
    unwatch();
    stopListening();
  };
}
