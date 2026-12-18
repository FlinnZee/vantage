// The privacy section on capable desktops: a scroll-scrubbed 3D drawing of what
// runs where. The scene is a lazy chunk, fetched while the section is still a
// couple of screens away and built in short phases while the page is idle, so
// building it never holds up a scroll. Once built it stays. You can turn it with
// the pointer, or drag it round. Everything it shows is also in the steps.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { smoothDamp } from "@app/three/damp";
import { cn } from "@app/lib/cn";
import { getState, setState, useStore } from "../lib/store";
import { Segmented } from "../ui/Segmented";
import type { ArchHandle, LabelId, LabelPos } from "../three/arch";
import { Ln } from "../motion/Ln";
import { useReveal } from "../motion/reveal";
import { useDocBox } from "../motion/scrub";
import { LABELS, PRIVACY_LEAD, STEPS } from "./privacyCopy";

type Arch = typeof import("../three/arch");
const idle = (fn: () => void): (() => void) => {
  if ("requestIdleCallback" in window) {
    const id = window.requestIdleCallback(fn, { timeout: 1000 });
    return () => window.cancelIdleCallback(id);
  }
  const t = globalThis.setTimeout(fn, 0);
  return () => globalThis.clearTimeout(t);
};


const LABEL_IDS = Object.keys(LABELS) as LabelId[];
/** how quickly each eased value settles, in seconds: the scroll, the lean, a drag's way back */
const SMOOTH = [0.12, 0.25, 0.25, 0.35, 0.35];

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
  // in the flat drawing, each step's joint answers once the step has been read to the middle of the screen
  const [read, setRead] = useState(0);
  useEffect(() => {
    const el = list.current;
    if (live || !el) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) setRead((r) => r | (1 << Number((e.target as HTMLElement).dataset.k)));
      },
      { rootMargin: "-50% 0px -49% 0px" },
    );
    el.querySelectorAll(".step").forEach((li) => io.observe(li));
    return () => io.disconnect();
  }, [live]);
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
          <li key={s.title} className="step" data-on={on || undefined} data-k={k}>
            <span className="joint step-joint" data-state={active === k || (!live && read & (1 << k)) ? "done" : undefined} aria-hidden />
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
  const text = useRef<HTMLDivElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const labels = useRef(new Map<LabelId, HTMLElement>());
  const handle = useRef<ArchHandle | null>(null);
  const vel = useRef([0, 0, 0, 0, 0]);
  const raf = useRef(0);
  const [arch, setArch] = useState<Arch | null>(null);
  const [active, setActive] = useState(0);
  const route = useStore((s) => s.route);
  /** on screen in a visible tab */
  const seen = useRef(false);
  useReveal(text);

  // fetch the scene's code while the section is still two and a half screens away
  useEffect(() => {
    const el = outer.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e.isIntersecting) return;
        io.disconnect();
        import("../three/arch").then(setArch, onFail);
      },
      { rootMargin: "250% 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [onFail]);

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

  // One loop eases everything that moves: the scroll position (critically
  // damped), the pointer's lean and a drag's way back. It stops once all of it
  // has settled. [progress, lean azimuth, lean elevation, drag azimuth, drag elevation]
  const cur = useRef([0, 0, 0, 0, 0]);
  const goal = useRef([0, 0, 0, 0, 0]);
  const held = useRef(false);
  const tick = useCallback(() => {
    let last = performance.now();
    const step = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const [x, g, v] = [cur.current, goal.current, vel.current];
      let moving = false;
      x.forEach((xi, i) => {
        // a drag in hand follows the pointer, not the spring
        if (i > 2 && held.current) return;
        x[i] = smoothDamp(xi, g[i], v, i, SMOOTH[i], dt);
        if (Math.abs(x[i] - g[i]) < 0.0004 && Math.abs(v[i]) < 0.0004) {
          x[i] = g[i];
          v[i] = 0;
        } else moving = true;
      });
      raf.current = moving ? requestAnimationFrame(step) : 0;
      handle.current?.setProgress(x[0]);
      handle.current?.setOrbit(x[1] + x[3], x[2] + x[4]);
    };
    if (!raf.current) raf.current = requestAnimationFrame(step);
  }, []);

  // scroll progress through the tall section, from its place in the document (measured, never read on scroll)
  const box = useDocBox(outer, () => measure.current());
  const measure = useRef(() => {});
  useLayoutEffect(() => {
    measure.current = () => {
      const { top: docTop, height } = box.current;
      const top = 56;
      const travel = height - (window.innerHeight - top);
      const p = Math.min(1, Math.max(0, (top - (docTop - window.scrollY)) / Math.max(1, travel)));
      goal.current[0] = p;
      setActive(Math.min(STEPS.length - 1, Math.floor(p * STEPS.length)));
      tick();
    };
    measure.current();
    const on = () => measure.current();
    window.addEventListener("scroll", on, { passive: true });
    return () => {
      window.removeEventListener("scroll", on);
      cancelAnimationFrame(raf.current);
      raf.current = 0;
    };
  }, [tick, box]);

  // Build the scene once the scroll has rested for a moment and the page is
  // idle, or at once if the section is about to arrive. It stays until it leaves the page.
  useEffect(() => {
    const c = canvas.current;
    if (!arch || !c) return;
    const ctrl = new AbortController();
    let started = false;
    let timer = 0;
    let cancelIdle = () => {};
    const lost = (e: Event) => {
      e.preventDefault();
      onFail();
    };
    c.addEventListener("webglcontextlost", lost);
    const start = () => {
      if (started) return;
      started = true;
      window.removeEventListener("scroll", settle);
      arch
        .mount(c, { onLabels: placeLabels, signal: ctrl.signal })
        .then((h) => {
          if (!h) return;
          handle.current = h;
          h.setRoute(getState().route, true);
          h.setProgress(cur.current[0]);
          h.setLive(seen.current);
        })
        .catch(onFail);
    };
    const settle = () => {
      window.clearTimeout(timer);
      cancelIdle();
      if (box.current.top - window.scrollY < window.innerHeight * 0.5) return start();
      timer = window.setTimeout(() => (cancelIdle = idle(start)), 180);
    };
    window.addEventListener("scroll", settle, { passive: true });
    settle();
    const ro = new ResizeObserver(() => handle.current?.resize());
    ro.observe(c);
    return () => {
      ctrl.abort();
      window.clearTimeout(timer);
      cancelIdle();
      window.removeEventListener("scroll", settle);
      ro.disconnect();
      c.removeEventListener("webglcontextlost", lost);
      handle.current?.dispose();
      handle.current = null;
    };
  }, [arch, onFail, placeLabels, box]);

  // it draws only while on screen in a visible tab
  useEffect(() => {
    const el = outer.current;
    if (!el) return;
    let inView = false;
    const update = () => {
      seen.current = inView && !document.hidden;
      handle.current?.setLive(seen.current);
    };
    const io = new IntersectionObserver(([e]) => {
      inView = e.isIntersecting;
      update();
    });
    io.observe(el);
    document.addEventListener("visibilitychange", update);
    return () => {
      io.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
  }, []);

  useEffect(() => {
    handle.current?.setRoute(route, false);
  }, [route]);

  // ---------------------------------------------------------------- turning it by hand
  // The pointer leans the camera a few degrees; a drag turns it further, and it
  // eases back to the scroll's own framing when let go. Mouse and pen only.
  const drag = useRef<{ id: number; x: number; y: number; az: number; el: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const lean = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse" && e.pointerType !== "pen") return;
    const d = drag.current;
    if (d && d.id === e.pointerId) {
      cur.current[3] = Math.max(-25, Math.min(25, d.az + (e.clientX - d.x) * 0.12));
      cur.current[4] = Math.max(-10, Math.min(10, d.el + (e.clientY - d.y) * 0.08));
      handle.current?.setOrbit(cur.current[1] + cur.current[3], cur.current[2] + cur.current[4]);
    } else {
      const r = e.currentTarget.getBoundingClientRect();
      goal.current[1] = ((e.clientX - r.left) / r.width - 0.5) * 6;
      goal.current[2] = ((e.clientY - r.top) / r.height - 0.5) * 4;
    }
    tick();
  };
  const unlean = () => {
    goal.current[1] = goal.current[2] = 0;
    tick();
  };
  const grab = (e: PointerEvent<HTMLDivElement>) => {
    if ((e.pointerType !== "mouse" && e.pointerType !== "pen") || e.button !== 0 || !handle.current) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, az: cur.current[3], el: cur.current[4] };
    held.current = true;
    setDragging(true);
  };
  const letGo = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== e.pointerId) return;
    drag.current = null;
    held.current = false;
    setDragging(false);
    tick();
  };

  const pick = (k: number) => {
    const { top: docTop, height } = box.current;
    const travel = height - (window.innerHeight - 56);
    window.scrollTo({ top: docTop - 56 + ((k + 0.5) / STEPS.length) * travel, behavior: "smooth" });
  };

  return (
    <div className="arch" ref={outer}>
      <div className="arch-sticky">
        <div className="arch-grid">
          <div className="arch-text" ref={text} data-rv>
            <h2 className="h2" id="privacy-title">
              <Ln>What runs where</Ln>
            </h2>
            <p className="lead arch-lead rv-in">{PRIVACY_LEAD}</p>
            <Steps active={active} onPick={pick} />
            <RouteToggle />
          </div>
          <div
            className="arch-view"
            ref={view}
            data-dragging={dragging || undefined}
            onPointerMove={lean}
            onPointerLeave={unlean}
            onPointerDown={grab}
            onPointerUp={letGo}
            onPointerCancel={letGo}
          >
            <canvas ref={canvas} className="arch-canvas" aria-hidden />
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
