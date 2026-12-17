// The close: the logo's own geometry at the size of the section. Two joints and
// two sightlines converge on the Download now button, the mint node. On
// desktops the drawing starts askew and lines up as you scroll to it: the
// vantage point.

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { releaseSentence } from "../lib/release";
import { smoothstep, useMedia, useReducedMotion } from "../lib/motion";
import { useStore } from "../lib/store";
import { REPO } from "../lib/links";
import { DownloadButton } from "../ui/Button";

interface Lines {
  w: number;
  h: number;
  l: [number, number, number, number];
  r: [number, number, number, number];
}

export function Closing() {
  const section = useRef<HTMLElement>(null);
  const plane = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLDivElement>(null);
  const jl = useRef<HTMLSpanElement>(null);
  const jr = useRef<HTMLSpanElement>(null);
  const [lines, setLines] = useState<Lines | null>(null);
  const release = useStore((s) => s.release);
  const desktop = useMedia("(min-width: 1024px)");
  const reduced = useReducedMotion();
  const scrub = desktop && !reduced;

  // sightlines from the joints to the top corners of the button, measured in the flat plane
  useLayoutEffect(() => {
    const root = plane.current;
    if (!root) return;
    const measure = () => {
      const b = button.current;
      const a = jl.current;
      const c = jr.current;
      if (!b || !a || !c) return;
      const at = (el: HTMLElement) => {
        let x = 0;
        let y = 0;
        let n: HTMLElement | null = el;
        while (n && n !== root) {
          x += n.offsetLeft;
          y += n.offsetTop;
          n = n.offsetParent as HTMLElement | null;
        }
        return { x, y, w: el.offsetWidth, h: el.offsetHeight };
      };
      const B = at(b);
      const A = at(a);
      const C = at(c);
      setLines({
        w: root.offsetWidth,
        h: root.offsetHeight,
        l: [A.x + A.w / 2, A.y + A.h / 2, B.x + 4, B.y + 4],
        r: [C.x + C.w / 2, C.y + C.h / 2, B.x + B.w - 4, B.y + 4],
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    void document.fonts.ready.then(measure);
    return () => ro.disconnect();
  }, []);

  // the plane lines up as the section rises into view
  useEffect(() => {
    const el = section.current;
    const pl = plane.current;
    if (!el || !pl) return;
    if (!scrub) {
      pl.style.setProperty("--p", "1");
      return;
    }
    let raf = 0;
    const update = () => {
      raf = 0;
      const top = el.getBoundingClientRect().top;
      const vh = window.innerHeight;
      const p = Math.min(1, Math.max(0, (vh - top) / (vh * 0.65)));
      pl.style.setProperty("--p", smoothstep(0, 1, p).toFixed(4));
      pl.style.setProperty("--draw", smoothstep(0.85, 1, p).toFixed(4));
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
      pl.style.removeProperty("--draw");
    };
  }, [scrub]);

  return (
    <section className="sec closing" id="download" aria-labelledby="download-title" ref={section}>
      <div className="wrap closing-in">
        <div className="vp">
          <div className="vp-plane" ref={plane} data-scrub={scrub || undefined} style={{ "--draw": scrub ? 0 : 1 } as CSSProperties}>
            {lines && (
              <svg className="vp-lines" width={lines.w} height={lines.h} aria-hidden>
                <line x1={lines.l[0]} y1={lines.l[1]} x2={lines.l[2]} y2={lines.l[3]} pathLength={1} />
                <line x1={lines.r[0]} y1={lines.r[1]} x2={lines.r[2]} y2={lines.r[3]} pathLength={1} />
              </svg>
            )}
            <span className="vp-joint vp-joint-l" ref={jl} aria-hidden />
            <span className="vp-joint vp-joint-r" ref={jr} aria-hidden />
            <h2 className="closing-h" id="download-title">
              Start with one thing you know.
            </h2>
            <p className="lead closing-lead">Vantage 2.0 for Windows 10 and 11. Free and open source, with nothing to sign up for.</p>
            <div className="vp-node" ref={button}>
              <DownloadButton size="xl" />
            </div>
            <a className="tbtn closing-src" href={REPO} target="_blank" rel="noopener">
              View the source
            </a>
            <p className="small closing-small">
              Download now opens the release page on GitHub, where the installer and the <span className="ident">.msi</span> are attached.
              <span className="closing-release">{release ? ` ${releaseSentence(release)}` : ""}</span>
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
