// The hero's board: the app's search hub types the demo input, folds into the
// seed and the demo case lands around it, once per page load. The board lies
// on a plane seen from a steep angle while it is still the hub and rises toward
// the visitor as the results land; afterwards it leans a little toward the
// pointer, every tile opens its card and the pill becomes a probe. With reduced
// motion the finished board is shown at once, still.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { cn } from "@app/lib/cn";
import { DESKTOP, MOBILE } from "../data/layouts";
import { entity } from "../data/demo";
import { setState as setStore, getState } from "../lib/store";
import { scrollToId, useMedia, useReducedMotion } from "../lib/motion";
import type { InputType } from "../data/sources";
import { Board, ORDER } from "./Board";
import { Hub } from "./Hub";
import { Probe } from "./Probe";
import { Strip } from "./Strip";
import { TileCard } from "./TileCard";
import { useRun } from "./run";

function startsFinished(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches || !!location.hash || window.scrollY > 0;
}

export function HeroBoard({ strip }: { strip: HTMLElement | null }) {
  const phone = useMedia("(max-width: 639px)");
  const wide = useMedia("(min-width: 1200px)");
  const fine = useMedia("(pointer: fine)");
  const reduced = useReducedMotion();
  const p = phone ? MOBILE : DESKTOP;
  const seed = p.tiles["ada-quill"];
  const [startFinal] = useState(startsFinished);
  const { state: s, play, finish: end, reset, isPlaying } = useRun(startFinal);
  // set while the run waits for the fonts; jumping to the end cancels it
  const pending = useRef(false);
  const finish = useCallback(() => {
    pending.current = false;
    end();
  }, [end]);
  const done = s.phase === "done";

  const zone = useRef<HTMLDivElement>(null);
  const tiles = useRef<(HTMLButtonElement | null)[]>([]);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [fading, setFading] = useState(false);
  const [stop, setStop] = useState(0);
  const [hover, setHover] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [tap, setTap] = useState<string | null>(null);

  // fit the design box to the zone
  useLayoutEffect(() => {
    const el = zone.current;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const cap = phone || wide ? 1.3 : 1;
  const scale = box.w ? Math.min(box.w / p.w, box.h / p.h, cap) : 0;
  // the chip sits on the board's corner but outside the scaled stage, so it keeps its size
  const chip = {
    left: Math.round(box.w / 2 - (p.w / 2 - p.chip.x) * scale),
    top: Math.round(box.h / 2 - (p.h / 2 - p.chip.y) * scale),
  };

  // play once the board is well in view and the fonts are in; jump to the end if it leaves
  const played = useRef(startFinal);
  useEffect(() => {
    const el = zone.current;
    if (!el) return;
    const enough = phone ? 0.4 : 0.5;
    const io = new IntersectionObserver(
      ([e]) => {
        if (!played.current && e.intersectionRatio >= enough) {
          played.current = true;
          pending.current = true;
          const fonts = Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 600))]);
          void fonts.then(() => {
            if (!pending.current) return;
            pending.current = false;
            play();
          });
        } else if (e.intersectionRatio < 0.2 && isPlaying()) {
          finish();
        }
      },
      { threshold: [0, 0.2, 0.4, 0.5, 1] },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [phone, play, finish, isPlaying]);

  useEffect(() => {
    if (reduced) finish();
  }, [reduced, finish]);

  const replay = useCallback(() => {
    setFading(true);
    setTap(null);
    window.setTimeout(() => {
      reset();
      setFading(false);
      requestAnimationFrame(play);
    }, 200);
  }, [reset, play]);

  const activate = useCallback((label: string | null, how: "hover" | "focus" | "tap") => {
    if (how === "hover") setHover(label);
    else if (how === "focus") {
      setFocus(label);
      if (label) setStop(ORDER.indexOf(label));
    } else setTap((t) => (t === label ? null : label));
  }, []);

  // an outside tap closes a tapped card
  useEffect(() => {
    if (!tap) return;
    const close = (e: PointerEvent) => {
      if (!(e.target as Element).closest(".hb-tile")) setTap(null);
    };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [tap]);

  const onKey = useCallback((e: KeyboardEvent, i: number) => {
    const last = ORDER.length - 1;
    const next =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? Math.min(last, i + 1)
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? Math.max(0, i - 1)
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? last
              : -1;
    if (e.key === "Escape") {
      setTap(null);
      setFocus(null);
      return;
    }
    if (next < 0) return;
    e.preventDefault();
    setStop(next);
    tiles.current[next]?.focus();
  }, []);

  const see = useCallback((type: InputType) => {
    setStore({ selected: type, chipFocus: getState().chipFocus + 1 });
    scrollToId("sources");
  }, []);

  const shown = done ? (tap ?? hover ?? focus) : null;
  const shownTile = shown ? tiles.current[ORDER.indexOf(shown)] : null;

  // once the board has settled, it leans a few degrees toward a mouse, through a damped spring
  const plane = useRef<HTMLDivElement>(null);
  const holding = useRef(false);
  holding.current = !!shown;
  const lean = done && fine && !reduced;
  useEffect(() => {
    const el = plane.current;
    const host = zone.current;
    if (!lean || !el || !host) return;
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
      vx += (60 * (tx - x) - 14 * vx) * dt;
      vy += (60 * (ty - y) - 14 * vy) * dt;
      x += vx * dt;
      y += vy * dt;
      el.style.setProperty("--lean-x", `${(-y * 3).toFixed(3)}deg`);
      el.style.setProperty("--lean-y", `${(x * 3).toFixed(3)}deg`);
      raf = Math.abs(tx - x) + Math.abs(ty - y) + Math.abs(vx) + Math.abs(vy) > 0.001 ? requestAnimationFrame(step) : 0;
    };
    const kick = () => {
      if (!raf) {
        last = performance.now();
        raf = requestAnimationFrame(step);
      }
    };
    const move = (e: PointerEvent) => {
      // a card is open: hold still so it stays on its tile
      if (e.pointerType !== "mouse" || holding.current) return;
      const r = host.getBoundingClientRect();
      if (e.clientY > r.bottom + 120 || e.clientY < r.top - 120) return;
      tx = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1));
      ty = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1));
      kick();
    };
    const away = () => {
      tx = 0;
      ty = 0;
      kick();
    };
    window.addEventListener("pointermove", move, { passive: true });
    document.documentElement.addEventListener("pointerleave", away);
    return () => {
      window.removeEventListener("pointermove", move);
      document.documentElement.removeEventListener("pointerleave", away);
      cancelAnimationFrame(raf);
      el.style.removeProperty("--lean-x");
      el.style.removeProperty("--lean-y");
    };
  }, [lean]);

  return (
    <div className={cn("hb", fading && "hb-fading")} ref={zone} data-phase={s.phase} data-instant={s.instant || undefined} data-preset={p.name}>
      {scale > 0 && (
        <div className="hb-stage" style={{ width: p.w, height: p.h, "--s": scale, "--label": `${p.labelSize}px` } as CSSProperties}>
          <div className="hb-cam">
            <div className="hb-plane" ref={plane}>
              <span className="hb-pool" style={{ left: seed.x, top: seed.y, "--seed": `${p.seedTile}px` } as CSSProperties} aria-hidden />
              {!done && <Hub p={p} s={s} tilt={fine && !reduced && (s.phase === "idle" || s.phase === "typing")} />}
              <div
                className="hb-group"
                role="group"
                aria-label="Demo case board, replayed. Every name and address is made up."
                onFocus={() => !done && finish()}
              >
                <Board p={p} s={s} stop={stop} hot={shown} tiles={tiles} onActivate={activate} onKey={onKey} />
              </div>
            </div>
          </div>
          <Probe p={p} s={s} onFocusDuringRun={finish} onSee={see} />
        </div>
      )}
      {scale > 0 && (
        <span className="hb-chip" style={chip}>
          Demo case
        </span>
      )}
      {shown && shownTile && zone.current && (
        <TileCard e={entity(shown)} tile={shownTile} host={zone.current} showFindings={shown !== "quill.example" || s.quill} />
      )}
      {strip && createPortal(<Strip s={s} replayable={!reduced} onReplay={replay} />, strip)}
    </div>
  );
}
