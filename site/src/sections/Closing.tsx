// The close: the logo's own geometry at the size of the section. Two joints and
// two sightlines converge on the Download now button, the mint node. On
// desktops the plane starts turned away, the joints standing off it, and
// squares up as you scroll to it: the lines visibly swing in to meet the button,
// the vantage point. Each line passes behind the type as a whole, never through
// it: it stops at the text block's edge and picks up again under it. On phones
// the joints sit beside the button, under the text.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { releaseSentence } from "../lib/release";
import { smoothstep, useMedia, useReducedMotion } from "../lib/motion";
import { useStore } from "../lib/store";
import { REPO } from "../lib/links";
import { DownloadButton } from "../ui/Button";

interface Box {
  l: number;
  t: number;
  r: number;
  b: number;
}

/** Where along a to b (0 to 1) the segment is inside the box, or null when it misses it (Liang-Barsky). */
function inside(ax: number, ay: number, bx: number, by: number, box: Box): [number, number] | null {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  const edges: [number, number][] = [
    [-dx, ax - box.l],
    [dx, box.r - ax],
    [-dy, ay - box.t],
    [dy, box.b - ay],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const t = q / p;
    if (p < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return null;
  }
  return [t0, t1];
}

/** A sightline from a to b as path data, with the stretch behind the text left out. */
function sightline(ax: number, ay: number, bx: number, by: number, text: Box | null): string {
  const at = (t: number) => `${(ax + (bx - ax) * t).toFixed(1)} ${(ay + (by - ay) * t).toFixed(1)}`;
  const hit = text ? inside(ax, ay, bx, by, text) : null;
  if (!hit) return `M${at(0)} L${at(1)}`;
  const [t0, t1] = hit;
  return `${t0 > 0.001 ? `M${at(0)} L${at(t0)} ` : ""}${t1 < 0.999 ? `M${at(t1)} L${at(1)}` : ""}`;
}

/** The room the sightlines keep around the type. */
const CLEAR = 18;

export function Closing() {
  const section = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const plane = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLDivElement>(null);
  const jl = useRef<HTMLSpanElement>(null);
  const jr = useRef<HTMLSpanElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const left = useRef<SVGPathElement>(null);
  const right = useRef<SVGPathElement>(null);
  const [ready, setReady] = useState(false);
  const release = useStore((s) => s.release);
  const desktop = useMedia("(min-width: 1024px)");
  const reduced = useReducedMotion();
  const scrub = desktop && !reduced;

  // The sightlines are drawn on the screen, from where each joint is drawn to the
  // button's top corners, so they stay joined to both while the plane turns.
  const draw = useRef(() => {});
  useLayoutEffect(() => {
    draw.current = () => {
      const st = stage.current;
      const b = button.current;
      if (!st || !b || !jl.current || !jr.current || !left.current || !right.current) return;
      const o = st.getBoundingClientRect();
      const mid = (el: Element) => {
        const r = el.getBoundingClientRect();
        return [r.left + r.width / 2 - o.left, r.top + r.height / 2 - o.top];
      };
      const B = b.getBoundingClientRect();
      const [ax, ay] = mid(jl.current);
      const [cx, cy] = mid(jr.current);
      // the headline and the lead as one block, with a margin around them
      const w = words.current?.getBoundingClientRect();
      const text = w ? { l: w.left - o.left - CLEAR, t: w.top - o.top - CLEAR, r: w.right - o.left + CLEAR, b: w.bottom - o.top + CLEAR } : null;
      left.current.setAttribute("d", sightline(ax, ay, B.left - o.left + 5, B.top - o.top + 5, text));
      right.current.setAttribute("d", sightline(cx, cy, B.right - o.left - 5, B.top - o.top + 5, text));
    };
    draw.current();
    setReady(true);
    const ro = new ResizeObserver(() => draw.current());
    if (stage.current) ro.observe(stage.current);
    void document.fonts.ready.then(() => draw.current());
    return () => ro.disconnect();
  }, []);

  // the plane squares up as the section rises into view
  useEffect(() => {
    const el = section.current;
    const pl = plane.current;
    if (!el || !pl) return;
    if (!scrub) {
      pl.style.setProperty("--p", "1");
      draw.current();
      return;
    }
    let raf = 0;
    const update = () => {
      raf = 0;
      const top = el.getBoundingClientRect().top;
      const vh = window.innerHeight;
      const p = Math.min(1, Math.max(0, (vh - top) / (vh * 0.8)));
      pl.style.setProperty("--p", smoothstep(0, 1, p).toFixed(4));
      draw.current();
    };
    const on = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", on);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", on);
      window.removeEventListener("resize", on);
      pl.style.removeProperty("--p");
    };
  }, [scrub]);

  return (
    <section className="sec closing" id="download" aria-labelledby="download-title" ref={section}>
      <div className="wrap closing-in">
        <div className="vp" ref={stage}>
          <svg className="vp-lines" data-ready={ready || undefined} aria-hidden>
            <path ref={left} />
            <path ref={right} />
          </svg>
          <div className="vp-plane" ref={plane} data-scrub={scrub || undefined}>
            <span className="vp-joint vp-joint-l" ref={jl} aria-hidden />
            <span className="vp-joint vp-joint-r" ref={jr} aria-hidden />
            <div className="closing-words" ref={words}>
              <h2 className="closing-h" id="download-title">
                Start with one thing you know.
              </h2>
              <p className="lead closing-lead">Vantage for Windows 10 and 11, and for Linux. Free and open source, with nothing to sign up for.</p>
            </div>
            <div className="vp-node" ref={button}>
              <DownloadButton size="xl" />
            </div>
            <a className="tbtn closing-src" href={REPO} target="_blank" rel="noopener">
              View the source
            </a>
            <p className="small closing-small">
              Download now opens the release page on GitHub, where the Windows installer, the <span className="ident">.msi</span> and the Linux packages are attached.
              {/* its own line, reserved whether or not GitHub answers, so nothing below it moves */}
              <span className="closing-release">{release ? releaseSentence(release) : ""}</span>
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
