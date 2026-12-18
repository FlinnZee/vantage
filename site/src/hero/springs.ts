// The page's spring curves for element.animate, the same ones base.css keeps as
// tokens. Each list is a damped spring sampled into a CSS linear() easing, so a
// tile lands the same way whether CSS or script moves it.

// animate() throws on an easing it cannot parse, so pick once
const LINEAR = typeof CSS !== "undefined" && CSS.supports("transition-timing-function", "linear(0, 1)");
const curve = (lin: string, bezier: string) => (LINEAR ? lin : bezier);

export interface Spring {
  duration: number;
  easing: string;
}

export const SPRING: Record<"pop" | "land" | "drag" | "soft", Spring> = {
  // k 380, c 22: a light overshoot, for joints and small tiles
  pop: {
    duration: 560,
    easing: curve(
      "linear(0, 0.067, 0.224, 0.419, 0.616, 0.789, 0.926, 1.023, 1.082, 1.111, 1.115, 1.104, 1.084, 1.061, 1.04, 1.02, 1.006, 0.995, 0.989, 0.987, 0.987, 0.988, 0.991, 0.994, 0.996, 0.998, 1, 1.001, 1)",
      "cubic-bezier(0.34, 1.56, 0.64, 1)",
    ),
  },
  // k 220, c 24: almost no overshoot, for things settling onto the board
  land: {
    duration: 600,
    easing: curve(
      "linear(0, 0.042, 0.14, 0.265, 0.395, 0.52, 0.632, 0.725, 0.803, 0.865, 0.913, 0.948, 0.974, 0.991, 1.002, 1.008, 1.012, 1.013, 1.012, 1.011, 1.01, 1.008, 1.007, 1.005, 1.004, 1.003, 1.002, 1.001, 1)",
      "cubic-bezier(0.16, 1, 0.3, 1)",
    ),
  },
  // k 170, c 16: a dropped tile
  drag: {
    duration: 820,
    easing: curve(
      "linear(0, 0.064, 0.21, 0.392, 0.577, 0.74, 0.871, 0.97, 1.034, 1.07, 1.085, 1.085, 1.075, 1.06, 1.044, 1.029, 1.016, 1.006, 0.999, 0.995, 0.993, 0.993, 0.993, 0.994, 0.996, 0.997, 0.998, 0.999, 1)",
      "cubic-bezier(0.34, 1.4, 0.64, 1)",
    ),
  },
  // k 120, c 20: no overshoot
  soft: {
    duration: 620,
    easing: curve(
      "linear(0, 0.027, 0.09, 0.175, 0.267, 0.363, 0.453, 0.537, 0.614, 0.68, 0.739, 0.789, 0.831, 0.866, 0.894, 0.918, 0.937, 0.952, 0.964, 0.973, 0.98, 0.986, 0.99, 0.993, 0.996, 0.998, 0.999, 1, 1)",
      "cubic-bezier(0.16, 1, 0.3, 1)",
    ),
  },
};

export const EASE_OUT = "cubic-bezier(0.16, 1, 0.3, 1)";
export const EASE_EXIT = "cubic-bezier(0.5, 0, 0.75, 0)";

export function reduced(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** element.animate, or nothing when there is no element or the visitor asked for less motion. Holds its first frame through any delay. */
export function play(el: Element | null | undefined, keyframes: Keyframe[], opts: KeyframeAnimationOptions): Animation | null {
  if (!el || reduced()) return null;
  return el.animate(keyframes, { fill: "backwards", ...opts });
}

// The hub's assembly is kept here, so that jumping to the end of the run (a
// focus, the board scrolled away) can finish it at once: nothing focusable is
// ever left waiting at opacity 0.
const held = new Set<Animation>();

export function hold(a: Animation | null): Animation | null {
  if (!a) return a;
  held.add(a);
  const drop = () => held.delete(a);
  a.finished.then(drop, drop);
  return a;
}

/** Finishes every held animation now. */
export function settle(): void {
  for (const a of [...held]) a.finish();
  held.clear();
}
