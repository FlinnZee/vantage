// The app's empty search hub, the run's first frame: a lens wired to every kind
// of thing Vantage can start from. Typing lights the kind it reads; Enter folds
// the lens into the seed tile, right where the seed lands.

import { useEffect, useLayoutEffect, useRef, type CSSProperties } from "react";
import { At, MagnifyingGlass } from "@phosphor-icons/react";
import { INPUT_TYPES } from "../data/sources";
import type { Preset } from "../data/layouts";
import { TypeTile } from "../ui/Tile";
import { wire } from "./geometry";
import type { RunState } from "./run";
import { typeInfo } from "../data/types";
import { EASE_OUT, SPRING, hold, play } from "./springs";

const POP = [{ transform: "scale(0)", opacity: 0 }, { opacity: 1, offset: 0.35 }, { transform: "scale(1)", opacity: 1 }];
/** a spoke draws in 300ms on an ease-out: these are the moments it passes its two joints */
const PASS = { 0.35: 20, 0.65: 45 } as const;

interface Props {
  p: Preset;
  s: RunState;
  /** lean toward the pointer (fine pointer, motion allowed, hub at rest) */
  tilt: boolean;
}

export function Hub({ p, s, tilt }: Props) {
  const { hub } = p;
  const seed = p.tiles["ada-quill"];
  const launched = s.phase === "launch" || s.phase === "board" || s.phase === "done";
  const core = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const signals = useRef<(SVGRectElement | null)[]>([]);

  const spokes = INPUT_TYPES.map((type) => {
    const t = hub.tiles[type];
    const w = wire({ x: hub.x, y: hub.y }, hub.core + 18, t, hub.tile + 10, 0);
    return { type, ...w };
  });
  const user = spokes.find((x) => x.type === "username")!;

  // the hub puts itself together before anything is typed: the lens rises, its
  // spokes draw outward, a tile pops at the end of each and its name fades in
  const assembling = s.phase === "assemble" && !s.instant;
  useLayoutEffect(() => {
    const el = root.current;
    if (!assembling || !el) return;
    hold(
      play(el.querySelector(".hb-core-wrap"), [{ transform: "translateY(10px) scale(.86)", opacity: 0 }, { opacity: 1, offset: 0.35 }, { transform: "none", opacity: 1 }], SPRING.land),
    );
    el.querySelectorAll(".hb-spoke").forEach((g, i) => {
      const at = 90 + i * 30;
      hold(play(g.querySelector("line"), [{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: 300, delay: at, easing: EASE_OUT }));
      g.querySelectorAll("rect").forEach((r, k) => hold(play(r, POP, { ...SPRING.pop, delay: at + (k ? PASS[0.65] : PASS[0.35]) })));
    });
    el.querySelectorAll(".hb-hubtile").forEach((t, i) => {
      hold(
        play(
          t.querySelector(".hb-hubface"),
          [{ transform: "translateY(-10px) scale(.55)", opacity: 0 }, { opacity: 1, offset: 0.35 }, { transform: "none", opacity: 1 }],
          { ...SPRING.pop, delay: 180 + i * 30 },
        ),
      );
      hold(play(t.querySelector(".hb-hublabel"), [{ opacity: 0 }, { opacity: 1 }], { duration: 240, delay: 260 + i * 30, easing: EASE_OUT }));
    });
  }, [assembling]);

  // a pair of mint joints runs down the lit spoke into the lens
  useLayoutEffect(() => {
    if (!s.lit || s.instant || launched) return;
    signals.current.forEach((el, i) => {
      play(
        el,
        [
          { transform: "translate(0, 0)", opacity: 0 },
          { opacity: 1, offset: 0.12 },
          { opacity: 1, offset: 0.86 },
          { transform: `translate(${user.x1 - user.x2}px, ${user.y1 - user.y2}px)`, opacity: 0 },
        ],
        { duration: 500, delay: i * 110, easing: "linear" },
      );
    });
  }, [s.lit]); // once, when the input first reads as a username

  // the lens tilts toward the pointer through a damped spring, like the app's
  useEffect(() => {
    const el = core.current;
    if (!tilt || !el) return;
    const host = el.closest(".hb") as HTMLElement | null;
    let tx = 0;
    let ty = 0;
    let x = 0;
    let y = 0;
    let vx = 0;
    let vy = 0;
    let raf = 0;
    let last = 0;
    const step = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000 || 0.016);
      last = now;
      vx += (140 * (tx - x) - 18 * vx) * dt;
      vy += (140 * (ty - y) - 18 * vy) * dt;
      x += vx * dt;
      y += vy * dt;
      el.style.setProperty("--rx", `${(-y * 9).toFixed(2)}deg`);
      el.style.setProperty("--ry", `${(x * 11).toFixed(2)}deg`);
      raf = Math.abs(tx - x) + Math.abs(ty - y) + Math.abs(vx) + Math.abs(vy) > 0.002 ? requestAnimationFrame(step) : 0;
    };
    const move = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || !host) return;
      const r = host.getBoundingClientRect();
      tx = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1));
      ty = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1));
      if (!raf) {
        last = performance.now();
        raf = requestAnimationFrame(step);
      }
    };
    window.addEventListener("pointermove", move, { passive: true });
    return () => {
      window.removeEventListener("pointermove", move);
      cancelAnimationFrame(raf);
      el.style.removeProperty("--rx");
      el.style.removeProperty("--ry");
    };
  }, [tilt]);

  const coreStyle = {
    left: hub.x - hub.core / 2,
    top: hub.y - hub.core / 2,
    width: hub.core,
    height: hub.core,
    "--to-x": `${seed.x - hub.x}px`,
    "--to-y": `${seed.y - hub.y}px`,
    "--to-s": p.seedTile / hub.core,
  } as CSSProperties;

  return (
    <div ref={root} className="hb-hub" data-lit={s.lit || undefined} data-launched={launched || undefined} aria-hidden>
      <svg className="hb-spokes" width={p.w} height={p.h}>
        {spokes.map((sp, i) => {
          const on = s.lit && sp.type === "username";
          return (
            <g key={sp.type} className="hb-spoke" data-on={on || undefined} style={{ "--i": i } as CSSProperties}>
              <line x1={sp.x1} y1={sp.y1} x2={sp.x2} y2={sp.y2} pathLength={1} />
              {[0.35, 0.65].map((f) => (
                <rect key={f} x={sp.x1 + (sp.x2 - sp.x1) * f - 2} y={sp.y1 + (sp.y2 - sp.y1) * f - 2} width={4} height={4} rx={1} />
              ))}
            </g>
          );
        })}
        {[0, 1].map((i) => (
          <rect
            key={i}
            ref={(el) => {
              signals.current[i] = el;
            }}
            className="hb-signal"
            x={user.x2 - 2.5}
            y={user.y2 - 2.5}
            width={5}
            height={5}
            rx={1.2}
          />
        ))}
      </svg>

      {INPUT_TYPES.map((type, i) => {
        const t = hub.tiles[type];
        const on = s.lit && type === "username";
        const above = t.label === "above";
        return (
          <div
            key={type}
            className="hb-hubtile"
            data-kind={type}
            data-on={on || undefined}
            data-above={above || undefined}
            style={
              {
                left: t.x,
                top: t.y,
                "--i": i,
                "--fx": `${hub.x - t.x}px`,
                "--fy": `${hub.y - t.y}px`,
                "--tile": `${hub.tile}px`,
              } as CSSProperties
            }
          >
            <TypeTile type={type} size={hub.tile} state={on ? "selected" : s.lit ? "muted" : "idle"} className="tt-bevel hb-hubface" />
            <span className="hb-hublabel">{typeInfo(type).one}</span>
          </div>
        );
      })}

      <div className="hb-core-wrap" style={coreStyle} data-gone={s.landed > 0 || undefined}>
        <div ref={core} className="hb-core" data-on={s.lit || undefined}>
          <span className="hb-core-seed" />
          <MagnifyingGlass className="hb-core-lens" size={Math.round(hub.core * 0.42)} weight="light" />
          <At className="hb-core-at" size={Math.round(hub.core * 0.5)} weight="bold" />
        </div>
      </div>
    </div>
  );
}
