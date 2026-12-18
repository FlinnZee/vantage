// Scroll progress without layout reads in the scroll handler: an element's
// place in the document is measured on resize, when its size or the page's
// changes, and once the fonts are in; scrolling then only reads scrollY.

import { useLayoutEffect, useRef, type RefObject } from "react";

export interface DocBox {
  top: number;
  height: number;
}

/** An element's top and height in the document, kept current; `onChange` runs after each measure. */
export function useDocBox(ref: RefObject<Element | null>, onChange?: () => void): RefObject<DocBox> {
  const box = useRef<DocBox>({ top: 0, height: 0 });
  const fn = useRef(onChange);
  fn.current = onChange;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      box.current = { top: r.top + window.scrollY, height: r.height };
      fn.current?.();
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    ro.observe(document.body);
    void document.fonts.ready.then(measure);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [ref]);
  return box;
}

/**
 * Calls `cb(p)` at most once a frame while scrolling, with p from 0 to 1: 0
 * when the element's top is `startVh` screens down the screen, 1 after a
 * further `lengthVh` screens of scrolling. Off while `enabled` is false.
 */
export function useScrollProgress(ref: RefObject<Element | null>, startVh: number, lengthVh: number, cb: (p: number) => void, enabled = true): void {
  const fn = useRef(cb);
  fn.current = cb;
  const update = useRef(() => {});
  const box = useDocBox(ref, () => update.current());
  useLayoutEffect(() => {
    if (!enabled) return;
    let raf = 0;
    update.current = () => {
      raf = 0;
      const vh = window.innerHeight;
      const p = (window.scrollY + vh * startVh - box.current.top) / (vh * lengthVh);
      fn.current(p < 0 ? 0 : p > 1 ? 1 : p);
    };
    update.current();
    const on = () => {
      raf ||= requestAnimationFrame(update.current);
    };
    window.addEventListener("scroll", on, { passive: true });
    return () => {
      update.current = () => {};
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", on);
    };
  }, [box, startVh, lengthVh, enabled]);
}
