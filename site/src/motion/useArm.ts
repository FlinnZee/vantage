// The start state of a choreography that plays once.

import { useLayoutEffect, useState, type RefObject } from "react";
import { reduced } from "./play";

/**
 * Sets data-armed before the first paint, so the start state never flashes the
 * finished one first. Never arms under reduced motion. Returns whether it armed.
 */
export function useArm(ref: RefObject<Element | null>): boolean {
  const [armed] = useState(() => !reduced());
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && armed && !el.hasAttribute("data-played")) el.setAttribute("data-armed", "");
  }, [ref, armed]);
  return armed;
}

/** Ends the armed state: from here on the piece is in its final state, or animating to it. */
export function disarm(el: Element | null | undefined): void {
  el?.removeAttribute("data-armed");
  el?.setAttribute("data-played", "");
}
