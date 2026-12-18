// Ambient work on the board runs only while someone can see it.

/** Calls back with whether at least a fifth of the element is on screen and the tab is showing. */
export function watchSeen(el: Element, on: (seen: boolean) => void): () => void {
  let inView = false;
  const update = () => on(inView && !document.hidden);
  const io = new IntersectionObserver(
    ([e]) => {
      inView = e.intersectionRatio >= 0.2;
      update();
    },
    { threshold: [0, 0.2, 1] },
  );
  io.observe(el);
  document.addEventListener("visibilitychange", update);
  return () => {
    io.disconnect();
    document.removeEventListener("visibilitychange", update);
  };
}
