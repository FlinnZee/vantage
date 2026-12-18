// Motion helpers shared by the hero, the views and the scroll-scrubbed pieces.

import { useEffect, useState, type RefObject } from "react";

const REDUCE = "(prefers-reduced-motion: reduce)";

function reducedMotion(): boolean {
  return window.matchMedia(REDUCE).matches;
}

/** True while the visitor asks for reduced motion; follows changes live. */
export function useReducedMotion(): boolean {
  const [reduce, setReduce] = useState(reducedMotion);
  useEffect(() => {
    const mq = window.matchMedia(REDUCE);
    const on = () => setReduce(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduce;
}

/** The visitor asked the browser to save data. */
export function saveData(): boolean {
  const c = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  return !!c?.saveData;
}

/** True while the media query matches. */
export function useMedia(query: string): boolean {
  const [match, setMatch] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return match;
}

/** True while at least `ratio` of the element is on screen. */
export function useInView(ref: RefObject<Element | null>, ratio: number, rootMargin = "0px"): boolean {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting && e.intersectionRatio >= ratio), {
      threshold: [0, ratio, 1],
      rootMargin,
    });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, ratio, rootMargin]);
  return inView;
}

export const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Hermite ease between edges a and b. */
export function smoothstep(a: number, b: number, v: number): number {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
}

/** Scroll smoothly unless the visitor asked for less motion. */
export function scrollToId(id: string): void {
  document.getElementById(id)?.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" });
}
