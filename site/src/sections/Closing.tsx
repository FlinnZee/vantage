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
import { Ln } from "../motion/Ln";
import { onReveal, useReveal } from "../motion/reveal";
import { useScrollProgress } from "../motion/scrub";
import type { Pt } from "../motion/travel";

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

type Seg = [Pt, Pt];

/** A sightline from a to b as its visible stretches: the one behind the text is left out. */
function sightline(ax: number, ay: number, bx: number, by: number, text: Box | null): Seg[] {
  const at = (t: number): Pt => [ax + (bx - ax) * t, ay + (by - ay) * t];
  const hit = text ? inside(ax, ay, bx, by, text) : null;
  if (!hit) return [[at(0), at(1)]];
  const [t0, t1] = hit;
  const out: Seg[] = [];
  if (t0 > 0.001) out.push([at(0), at(t0)]);
  if (t1 < 0.999) out.push([at(t1), at(1)]);
  return out;
}

const segD = (s?: Seg) => (s ? `M${s[0][0].toFixed(1)} ${s[0][1].toFixed(1)} L${s[1][0].toFixed(1)} ${s[1][1].toFixed(1)}` : "");

/** The room the sightlines keep around the type. */
const CLEAR = 18;

export function Closing() {
  const section = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const plane = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLDivElement>(null);
  const jl = useRef<HTMLSpanElement>(null);
  const jr = useRef<HTMLSpanElement>(null);
  const words = useRef<HTMLDivElement>(null);
  // each sightline is drawn as up to two stretches, either side of the text; [left a, left b, right a, right b]
  const lines = useRef<(SVGPathElement | null)[]>([]);
  const traces = useRef<(SVGPathElement | null)[]>([]);
  const segs = useRef<{ l: Seg[]; r: Seg[] }>({ l: [], r: [] });
  const [ready, setReady] = useState(false);
  const release = useStore((s) => s.release);
  const desktop = useMedia("(min-width: 1024px)");
  const reduced = useReducedMotion();
  const scrub = desktop && !reduced;
  useReveal(words, { rootMargin: "0px", threshold: 0.5 });

  // The sightlines are drawn on the screen, from where each joint is drawn to the
  // button's top corners, so they stay joined to both while the plane turns.
  const drawLines = useRef(() => {});
  useLayoutEffect(() => {
    drawLines.current = () => {
      const st = stage.current;
      const b = button.current;
      if (!st || !b || !jl.current || !jr.current) return;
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
      const l = sightline(ax, ay, B.left - o.left + 5, B.top - o.top + 5, text);
      const r = sightline(cx, cy, B.right - o.left - 5, B.top - o.top + 5, text);
      segs.current = { l, r };
      [l[0], l[1], r[0], r[1]].forEach((sg, k) => {
        const d = segD(sg);
        lines.current[k]?.setAttribute("d", d);
        traces.current[k]?.setAttribute("d", d);
      });
    };
    drawLines.current();
    setReady(true);
    const ro = new ResizeObserver(() => drawLines.current());
    if (stage.current) ro.observe(stage.current);
    void document.fonts.ready.then(() => drawLines.current());
    return () => ro.disconnect();
  }, []);

  // the plane squares up as the section rises into view; the lines are redrawn only while it turns
  const last = useRef(-1);
  const [squared, setSquared] = useState(false);
  useScrollProgress(
    section,
    1,
    0.9,
    (p) => {
      const pl = plane.current;
      if (!pl || p === last.current) return;
      last.current = p;
      pl.style.setProperty("--p", smoothstep(0, 1, p).toFixed(4));
      drawLines.current();
      if (p >= 1) setSquared(true);
    },
    scrub,
  );
  useEffect(() => {
    const pl = plane.current;
    if (!pl || scrub) return;
    pl.style.setProperty("--p", "1");
    drawLines.current();
    return () => {
      pl.style.removeProperty("--p");
    };
  }, [scrub]);

  // A signal along each sightline into the button's top corners, as the pointer reaches it.
  const signal = () => {
    if (!reduced) void import("./choreo").then(({ signalAlong }) => signalAlong(svg.current, [segs.current.l, segs.current.r], 440));
  };

  // Once: the lines draw in mint from the joints to the button, a signal runs
  // down each into its top corners, and the button blooms. The vantage point.
  const converged = useRef(false);
  const converge = () => {
    const st = stage.current;
    if (converged.current || !st || reduced) return;
    converged.current = true;
    void import("./choreo").then(({ converge }) => {
      st.setAttribute("data-converge", "");
      // on phones the grey lines were not there yet: they draw with it
      const at = converge(svg.current, [segs.current.l, segs.current.r], traces.current, scrub ? null : lines.current, button.current);
      st.removeAttribute("data-armed");
      window.setTimeout(() => {
        st.setAttribute("data-arrived", "");
        window.setTimeout(() => {
          st.removeAttribute("data-arrived");
          st.removeAttribute("data-converge");
        }, 900);
      }, at);
    });
  };
  useEffect(() => {
    if (squared) converge();
  }, [squared]);
  // phones: no scrub, so the lines draw and converge once the plane is well in view
  useEffect(() => {
    const st = stage.current;
    if (scrub || reduced || !st) return;
    st.setAttribute("data-armed", "");
    return onReveal(st, { rootMargin: "0px", threshold: 0.4, dwell: 150 }, () => {
      drawLines.current();
      converge();
    });
  }, [scrub, reduced]);

  return (
    <section className="sec closing" id="download" aria-labelledby="download-title" ref={section}>
      <div className="wrap closing-in">
        <div className="vp" ref={stage}>
          <svg className="vp-lines" data-ready={ready || undefined} aria-hidden ref={svg}>
            {[0, 1, 2, 3].map((k) => (
              <path
                key={k}
                className="draw"
                pathLength={1}
                ref={(el) => {
                  lines.current[k] = el;
                }}
              />
            ))}
            {[0, 1, 2, 3].map((k) => (
              <path
                key={`t${k}`}
                className="vp-trace draw"
                pathLength={1}
                ref={(el) => {
                  traces.current[k] = el;
                }}
              />
            ))}
          </svg>
          <div className="vp-plane" ref={plane} data-scrub={scrub || undefined}>
            <span className="vp-joint vp-joint-l" ref={jl} aria-hidden />
            <span className="vp-joint vp-joint-r" ref={jr} aria-hidden />
            <div className="closing-words" ref={words} data-rv>
              <h2 className="closing-h" id="download-title">
                <Ln>Start with one thing you know.</Ln>
              </h2>
              <p className="lead closing-lead rv-in">Vantage for Windows 10 and 11, and for Linux. Free and open source, with nothing to sign up for.</p>
            </div>
            <div className="vp-node" ref={button} onPointerEnter={(e) => e.pointerType === "mouse" && signal()} onFocus={signal}>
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
