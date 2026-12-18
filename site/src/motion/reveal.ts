// One-shot triggers. An element is revealed once, when it enters its zone, and
// then forgotten. Elements that start a longer piece also need to stay in the
// zone for a moment (the dwell), so a fast flick or an anchor glide passing
// through does not spend them on frames nobody sees.

import { useLayoutEffect, useState, type RefObject } from "react";
import { reduced } from "./play";

export interface RevealOptions {
  /** default: the element's top has passed 88% of the screen */
  rootMargin?: string;
  /** share of the element on screen; 0 means any of it */
  threshold?: number;
  /** ms it must stay in the zone before it counts */
  dwell?: number;
}

const ZONE = "0px 0px -12% 0px";

interface Pool {
  io: IntersectionObserver;
  subs: Map<Element, (e: IntersectionObserverEntry) => void>;
}
const pools = new Map<string, Pool>();

function pool(rootMargin: string, threshold: number): Pool {
  const key = `${rootMargin}|${threshold}`;
  let p = pools.get(key);
  if (!p) {
    const subs = new Map<Element, (e: IntersectionObserverEntry) => void>();
    // a tall element is judged by the share of the screen it fills, so it needs the steps in between
    const steps = threshold > 0 ? [0, ...Array.from({ length: 10 }, (_, i) => ((i + 1) / 10) * threshold), 1] : [0];
    const io = new IntersectionObserver((entries) => entries.forEach((e) => subs.get(e.target)?.(e)), { rootMargin, threshold: steps });
    p = { io, subs };
    pools.set(key, p);
  }
  return p;
}

/** Calls `onIn` once, when the element is in its zone (and still is `dwell` ms later). Returns a function that stops watching. */
export function onReveal(el: Element, { rootMargin = ZONE, threshold = 0, dwell = 0 }: RevealOptions, onIn: () => void): () => void {
  const p = pool(rootMargin, threshold);
  let timer = 0;
  let inside = false;
  const stop = () => {
    window.clearTimeout(timer);
    p.subs.delete(el);
    p.io.unobserve(el);
  };
  const fire = () => {
    stop();
    onIn();
  };
  p.subs.set(el, (e) => {
    const room = e.rootBounds?.height ?? window.innerHeight;
    inside = e.isIntersecting && (threshold === 0 || e.intersectionRatio >= threshold * 0.999 || e.intersectionRect.height >= room * threshold);
    window.clearTimeout(timer);
    if (!inside) return;
    if (dwell > 0) timer = window.setTimeout(() => inside && fire(), dwell);
    else fire();
  });
  p.io.observe(el);
  return stop;
}

/**
 * Marks the element with data-in once it is revealed, and returns whether it
 * has been. The start states in CSS hang off [data-rv]:not([data-in]).
 */
export function useReveal(ref: RefObject<Element | null>, { rootMargin, threshold, dwell }: RevealOptions = {}): boolean {
  const [shown, setShown] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const show = () => {
      el.setAttribute("data-in", "");
      setShown(true);
    };
    if (el.hasAttribute("data-in") || reduced()) return show();
    return onReveal(el, { rootMargin, threshold, dwell }, show);
  }, [ref, rootMargin, threshold, dwell]);
  return shown;
}
