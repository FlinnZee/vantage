// Single-key shortcuts that work on the page itself: 1 to 5 switch the views,
// and the Keyboard section lights the keycap you pressed. Keys only count while
// the section that owns them is on screen, nothing is typed into a field, no
// dialog is open and no modifier is held. Modifier combinations are never
// captured or prevented.

import { useEffect, useRef, type RefObject } from "react";

function typing(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !(el instanceof HTMLElement)) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

/** Calls `onKey` for plain key presses while at least `ratio` of the element is visible. */
export function useSectionKeys(ref: RefObject<Element | null>, ratio: number, onKey: (e: KeyboardEvent) => void): void {
  const handler = useRef(onKey);
  handler.current = onKey;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let visible = false;
    const io = new IntersectionObserver(
      ([entry]) => {
        // tall sections can never be 30% visible, so a section that fills the screen counts too
        const fills = entry.intersectionRect.height >= window.innerHeight * ratio;
        visible = entry.isIntersecting && (entry.intersectionRatio >= ratio || fills);
      },
      { threshold: [0, 0.1, 0.2, ratio, 0.5, 0.75, 1] },
    );
    io.observe(el);
    const down = (e: KeyboardEvent) => {
      if (!visible || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      if (typing(e.target) || document.querySelector("dialog[open]")) return;
      handler.current(e);
    };
    window.addEventListener("keydown", down);
    return () => {
      io.disconnect();
      window.removeEventListener("keydown", down);
    };
  }, [ref, ratio]);
}
