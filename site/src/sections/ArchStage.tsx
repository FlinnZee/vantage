// The privacy section on capable desktops: a scroll-scrubbed 3D drawing of what
// runs where. The scene is a lazy chunk, loaded when the section comes near
// and released when it is far away. Everything it shows is also in the steps.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { smoothDamp } from "@app/three/damp";
import { cn } from "@app/lib/cn";
import { getState, setState, useStore } from "../lib/store";
import { Segmented } from "../ui/Segmented";
import type { ArchHandle, LabelId, LabelPos } from "../three/arch";
import { LABELS, PRIVACY_LEAD, STEPS } from "./privacyCopy";


const LABEL_IDS = Object.keys(LABELS) as LabelId[];

export function RouteToggle() {
  const route = useStore((s) => s.route);
  return (
    <div className="route">
      <span className="small" id="route-label">
        Route for lookups
      </span>
      <Segmented
        role="radiogroup"
        label="Route for lookups"
        size="sm"
        value={route}
        onChange={(r) => setState({ route: r })}
        options={[
          { value: "direct", label: "Direct" },
          { value: "tor", label: "Through Tor" },
        ]}
      />
    </div>
  );
}

/**
 * The four steps. Beside the 3D stage (live) the titles form a list and the
 * active step's body shows in one slot under it, as tall as the tallest body,
 * so nothing moves as the steps change; the flat drawing shows every body.
 */
export function Steps({ active, onPick }: { active?: number; onPick?: (k: number) => void }) {
  const list = useRef<HTMLOListElement>(null);
  const live = active != null;
  useLayoutEffect(() => {
    const el = list.current;
    if (!live || !el) return;
    const fit = () => {
      const tallest = Math.max(0, ...[...el.querySelectorAll<HTMLElement>(".step-body")].map((b) => b.offsetHeight));
      el.style.setProperty("--slot", `${tallest}px`);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    void document.fonts.ready.then(fit);
    return () => ro.disconnect();
  }, [live]);
  return (
    <ol className="steps" data-live={live || undefined} ref={list}>
      {STEPS.map((s, k) => {
        const on = active == null || active === k;
        return (
          <li key={s.title} className="step" data-on={on || undefined}>
            <span className="joint step-joint" data-state={active === k ? "done" : undefined} aria-hidden />
            <div>
              {onPick ? (
                <button type="button" className="step-title" onClick={() => onPick(k)} aria-current={active === k ? "step" : undefined}>
                  {s.title}
                </button>
              ) : (
                <p className="step-title">{s.title}</p>
              )}
              <p className="step-body">{s.body}</p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function ArchStage({ onFail }: { onFail: () => void }) {
  const outer = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const labels = useRef(new Map<LabelId, HTMLElement>());
  const handle = useRef<ArchHandle | null>(null);
  const target = useRef(0);
  const shown = useRef(0);
  const vel = useRef([0]);
  const raf = useRef(0);
  // 0 while the section is far away; otherwise which visit this is. Each visit gets
  // a fresh canvas: the last one's context was released when the scene was dropped.
  const [live, setLive] = useState(0);
  const visits = useRef(0);
  const [active, setActive] = useState(0);
  const route = useStore((s) => s.route);

  // load the scene when the section is within one and a half screens; drop it when it is three away
  useEffect(() => {
    const el = outer.current;
    if (!el) return;
    let on = false;
    const load = new IntersectionObserver(
      ([e]) => {
        if (!e.isIntersecting || on) return;
        on = true;
        setLive(++visits.current);
      },
      { rootMargin: "150% 0px" },
    );
    const drop = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting || !on) return;
        on = false;
        setLive(0);
      },
      { rootMargin: "300% 0px" },
    );
    load.observe(el);
    drop.observe(el);
    return () => {
      load.disconnect();
      drop.disconnect();
    };
  }, []);

  const placeLabels = useCallback((pos: Record<LabelId, LabelPos>) => {
    for (const id of LABEL_IDS) {
      const el = labels.current.get(id);
      const p = pos[id];
      if (!el || !p) continue;
      el.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0)`;
      el.toggleAttribute("data-on", p.on);
      el.dataset.place = p.place;
      if (p.align) el.dataset.align = p.align;
      else delete el.dataset.align;
    }
  }, []);

  // chase the scroll position with a critically damped spring, then stop
  const tick = useCallback(() => {
    let last = performance.now();
    const step = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      shown.current = smoothDamp(shown.current, target.current, vel.current, 0, 0.12, dt);
      if (Math.abs(shown.current - target.current) < 0.0004 && Math.abs(vel.current[0]) < 0.0004) {
        shown.current = target.current;
        vel.current[0] = 0;
        raf.current = 0;
      } else raf.current = requestAnimationFrame(step);
      handle.current?.setProgress(shown.current);
    };
    if (!raf.current) raf.current = requestAnimationFrame(step);
  }, []);

  // scroll progress through the tall section
  useLayoutEffect(() => {
    const el = outer.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const top = 56;
      const travel = r.height - (window.innerHeight - top);
      const p = Math.min(1, Math.max(0, (top - r.top) / Math.max(1, travel)));
      target.current = p;
      setActive(Math.min(STEPS.length - 1, Math.floor(p * STEPS.length)));
      tick();
    };
    measure();
    window.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
      cancelAnimationFrame(raf.current);
      raf.current = 0;
    };
  }, [tick]);

  useEffect(() => {
    const c = canvas.current;
    if (!live || !c) return;
    let dead = false;
    let local: ArchHandle | null = null;
    const lost = (e: Event) => {
      e.preventDefault();
      onFail();
    };
    c.addEventListener("webglcontextlost", lost);
    import("../three/arch")
      .then(({ mount }) => {
        if (dead) return;
        local = mount(c, { onLabels: placeLabels });
        handle.current = local;
        local.setRoute(getState().route, true);
        local.setProgress(shown.current);
      })
      .catch(onFail);
    const ro = new ResizeObserver(() => local?.resize());
    ro.observe(c);
    return () => {
      dead = true;
      ro.disconnect();
      c.removeEventListener("webglcontextlost", lost);
      local?.dispose();
      handle.current = null;
    };
  }, [live, onFail, placeLabels]);

  useEffect(() => {
    handle.current?.setRoute(route, false);
  }, [route]);

  const pick = (k: number) => {
    const el = outer.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const travel = r.height - (window.innerHeight - 56);
    const y = window.scrollY + r.top - 56 + ((k + 0.5) / STEPS.length) * travel;
    window.scrollTo({ top: y, behavior: "smooth" });
  };

  return (
    <div className="arch" ref={outer}>
      <div className="arch-sticky">
        <div className="arch-grid">
          <div className="arch-text">
            <h2 className="h2" id="privacy-title">
              What runs where
            </h2>
            <p className="lead arch-lead">{PRIVACY_LEAD}</p>
            <Steps active={active} onPick={pick} />
            <RouteToggle />
          </div>
          <div className="arch-view">
            <canvas key={live || "far"} ref={canvas} className="arch-canvas" aria-hidden />
            <div className="arch-labels" aria-hidden>
              {LABEL_IDS.map((id) => (
                <div
                  key={id}
                  data-id={id}
                  className={cn("arch-label", id === "boundary" && "arch-label-plain")}
                  ref={(el) => {
                    if (el) labels.current.set(id, el);
                  }}
                >
                  <p className="anno">{LABELS[id](route === "tor")}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
