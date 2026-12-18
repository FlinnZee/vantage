// The margin column of a manual-style section: the heading, the lead and any
// notes. It stays in view while the instrument beside it scrolls, as long as it
// fits on the screen.

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Ln } from "../motion/Ln";
import { useReveal } from "../motion/reveal";

/** `title` is plain text for one line, or Ln lines of its own. */
export function Margin({ id, title, lead, children }: { id: string; title: ReactNode; lead: ReactNode; children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [fits, setFits] = useState(false);
  useReveal(ref);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setFits(window.innerWidth >= 1024 && el.offsetHeight <= window.innerHeight - 140);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    window.addEventListener("resize", check);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", check);
    };
  }, []);
  return (
    <div className="split-margin">
      <div ref={ref} className="margin-in" data-sticky={fits || undefined} data-rv>
        <h2 className="h2" id={`${id}-title`}>
          {typeof title === "string" ? <Ln>{title}</Ln> : title}
        </h2>
        <p className="lead margin-lead rv-in">{lead}</p>
        {children}
      </div>
    </div>
  );
}
