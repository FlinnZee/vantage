// element.animate behind one door: nothing moves for a visitor who asked for
// less motion, and a missing element is not an error.

import { EASE_OUT, SPRING } from "./springs";

const REDUCE = "(prefers-reduced-motion: reduce)";

/** The visitor asks for reduced motion right now. */
export function reduced(): boolean {
  return window.matchMedia(REDUCE).matches;
}

/**
 * Runs keyframes on an element, holding the first frame through any delay.
 * Returns null under reduced motion or without an element.
 */
export function play(el: Element | null | undefined, keyframes: Keyframe[] | PropertyIndexedKeyframes, opts: KeyframeAnimationOptions): Animation | null {
  if (!el || reduced()) return null;
  return el.animate(keyframes, { fill: "backwards", ...opts });
}

// ---------------------------------------------------------------- the verbs

/** A joint or a small tile springs from `from` to its full size, fading in over the first third. */
export function pop(el: Element | null | undefined, delay = 0, from = 0): Animation | null {
  play(el, [{ opacity: 0 }, { opacity: 1 }], { duration: Math.round(SPRING.pop.duration * 0.35), delay, easing: EASE_OUT });
  return play(el, [{ scale: String(from) }, { scale: "1" }], { ...SPRING.pop, delay });
}

/** A line drawn from its start (pathLength="1" and class "draw" on the element), or from its end. */
export function draw(el: Element | null | undefined, delay = 0, duration = 340, fromEnd = false): Animation | null {
  return play(el, [{ strokeDashoffset: fromEnd ? -1 : 1 }, { strokeDashoffset: 0 }], { duration, delay, easing: EASE_OUT });
}

/** Fades in where it stands. */
export function fadeIn(el: Element | null | undefined, delay = 0, duration = 360): Animation | null {
  return play(el, [{ opacity: 0 }, { opacity: 1 }], { duration, delay, easing: EASE_OUT });
}
