// A signal: a small mint square running along a wire at a steady speed, fading
// in as it leaves and out as it arrives. Data in transit.

import { reduced } from "./play";

const NS = "http://www.w3.org/2000/svg";
export type Pt = [number, number];

export interface TravelOptions {
  /** px per ms; ignored when duration is given */
  speed?: number;
  duration?: number;
  delay?: number;
  size?: number;
  /** linear unless the piece says otherwise */
  easing?: string;
}

/** Runs a signal along the points, inside an SVG; it removes itself when it arrives or is cancelled. */
export function travel(parent: SVGElement | null | undefined, points: Pt[], { speed = 0.55, duration, delay = 0, size = 5, easing = "linear" }: TravelOptions = {}): Animation | null {
  if (!parent || reduced() || points.length < 2) return null;
  let total = 0;
  const at = points.map(([x, y], i) => (total += i ? Math.hypot(x - points[i - 1][0], y - points[i - 1][1]) : 0));
  const ms = duration ?? Math.min(900, Math.max(280, total / speed));
  const sig = document.createElementNS(NS, "rect");
  sig.setAttribute("class", "sig");
  sig.setAttribute("x", String(-size / 2));
  sig.setAttribute("y", String(-size / 2));
  sig.setAttribute("width", String(size));
  sig.setAttribute("height", String(size));
  sig.setAttribute("rx", "1.2");
  parent.appendChild(sig);
  const frames = points.map(([x, y], i) => ({ transform: `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`, offset: total ? at[i] / total : i / (points.length - 1) }));
  const move = sig.animate(frames, { duration: ms, delay, easing, fill: "both" });
  const fade = sig.animate([{ opacity: 0 }, { opacity: 1, offset: 0.12 }, { opacity: 1, offset: 0.86 }, { opacity: 0 }], { duration: ms, delay, fill: "both" });
  const gone = () => {
    fade.cancel();
    sig.remove();
  };
  move.finished.then(gone, gone);
  return move;
}
