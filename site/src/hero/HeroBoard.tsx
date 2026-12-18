// The hero's board: the app's search hub assembles, types the demo input, folds
// into the seed and the demo case lands around it, once per page load. The
// board lies on a plane seen from a steep angle while it is still the hub and
// rises toward the visitor as the results land; afterwards it leans a little
// toward the pointer, every tile opens its card, tiles can be dragged about and
// the pill becomes a probe. With reduced motion the finished board is shown at
// once, still.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { cn } from "@app/lib/cn";
import { DESKTOP, MOBILE } from "../data/layouts";
import { LANDINGS } from "../data/script";
import { entity } from "../data/demo";
import { setState as setStore, getState } from "../lib/store";
import { scrollToId, useMedia, useReducedMotion } from "../lib/motion";
import type { InputType } from "../data/sources";
import { Board, ORDER, type BoardHandle } from "./Board";
import { Hub } from "./Hub";
import { Probe } from "./Probe";
import { Strip } from "./Strip";
import { TileCard } from "./TileCard";
import { useRun } from "./run";
import { EASE_OUT, hold, play as animate, settle } from "./springs";

function startsFinished(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches || !!location.hash || window.scrollY > 0;
}

const wait = (ms: number) => new Promise<void>((done) => window.setTimeout(done, Math.max(0, ms)));

/** How far the board leans toward a mouse, and how far it slides the other way. */
const LEAN = { x: 4, y: 5, shift: 6 };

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
    settle();
    end();
  }, [end]);
  const done = s.phase === "done";
  // until the run starts, the hub, the pill and the strip's joints wait unseen, to assemble
  const armed = s.phase === "idle" && !reduced;

  const zone = useRef<HTMLDivElement>(null);
  const tiles = useRef<(HTMLButtonElement | null)[]>([]);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [fading, setFading] = useState(false);
  const [stop, setStop] = useState(0);
  const [hover, setHover] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [tap, setTap] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const board = useRef<BoardHandle>(null);
  const chipRef = useRef<HTMLSpanElement>(null);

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

  // Play once the lens is well in view and the fonts are in, and never before
  // 600ms from the start of the page: by then the headline has nearly risen, so
  // the copy and the board read as two beats. Jump to the end if the board leaves.
  const played = useRef(startFinal);
  const ready = scale > 0;
  useEffect(() => {
    const host = zone.current;
    if (!ready || !host) return;
    const lens = host.querySelector(".hb-core-wrap");
    let io: IntersectionObserver | null = null;
    if (lens && !played.current) {
      io = new IntersectionObserver(
        ([e]) => {
          if (played.current || e.intersectionRatio < 0.6) return;
          played.current = true;
          pending.current = true;
          io?.disconnect();
          const fonts = Promise.race([document.fonts.ready, wait(600)]);
          void fonts
            .then(() => wait(600 - performance.now()))
            .then(() => {
              if (!pending.current) return;
              pending.current = false;
              play();
            });
        },
        { threshold: [0, 0.6, 1] },
      );
      io.observe(lens);
    }
    const away = new IntersectionObserver(
      ([e]) => {
        if (e.intersectionRatio < 0.2 && (isPlaying() || pending.current)) finish();
      },
      { threshold: [0, 0.2] },
    );
    away.observe(host);
    return () => {
      io?.disconnect();
      away.disconnect();
    };
  }, [ready, play, finish, isPlaying]);

  // the demo case chip comes in with the hub
  const assembling = s.phase === "assemble" && !s.instant;
  useLayoutEffect(() => {
    if (assembling) hold(animate(chipRef.current, [{ translate: "0 4px", opacity: 0 }, { translate: "0 0", opacity: 1 }], { duration: 300, easing: EASE_OUT }));
  }, [assembling]);

  useEffect(() => {
    if (reduced) finish();
  }, [reduced, finish]);

  const replay = useCallback(() => {
    setFading(true);
    setTap(null);
    window.setTimeout(() => {
      // dragged tiles go back while the board is faded out
      board.current?.reset();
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

  const shown = done && !dragging ? (tap ?? hover ?? focus) : null;
  const shownTile = shown ? tiles.current[ORDER.indexOf(shown)] : null;

  // From the launch on, the board leans a few degrees toward a mouse over it and
  // slides a little the other way, over the page's dots, through a damped
  // spring. It holds still while a card is open or a tile is held.
  const plane = useRef<HTMLDivElement>(null);
  const holding = useRef(false);
  holding.current = !!shown || dragging;
  const aim = useRef<((x: number, y: number, degX: number, degY: number) => void) | null>(null);
  const lean = (s.phase === "launch" || s.phase === "board" || done) && !reduced;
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
    let degX = LEAN.x;
    let degY = LEAN.y;
    let raf = 0;
    let last = 0;
    const step = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000 || 0.016);
      last = now;
      vx += (60 * (tx - x) - 14 * vx) * dt;
      vy += (60 * (ty - y) - 14 * vy) * dt;
      x += vx * dt;
      y += vy * dt;
      el.style.setProperty("--lean-x", `${(-y * degX).toFixed(3)}deg`);
      el.style.setProperty("--lean-y", `${(x * degY).toFixed(3)}deg`);
      el.style.setProperty("--shift-x", `${(-x * LEAN.shift).toFixed(2)}px`);
      el.style.setProperty("--shift-y", `${(-y * LEAN.shift).toFixed(2)}px`);
      raf = Math.abs(tx - x) + Math.abs(ty - y) + Math.abs(vx) + Math.abs(vy) > 0.001 ? requestAnimationFrame(step) : 0;
    };
    const kick = () => {
      if (!raf) {
        last = performance.now();
        raf = requestAnimationFrame(step);
      }
    };
    aim.current = (nx, ny, dx, dy) => {
      if (holding.current) return;
      tx = nx;
      ty = ny;
      degX = dx;
      degY = dy;
      kick();
    };
    const move = (e: PointerEvent) => {
      // a card is open or a tile is held: hold still so the card stays on its tile
      if (e.pointerType !== "mouse" || holding.current) return;
      const r = host.getBoundingClientRect();
      const pad = 40;
      // only over the board: reading the headline or aiming at a button leaves it level
      const over = e.clientX > r.left - pad && e.clientX < r.right + pad && e.clientY > r.top - pad && e.clientY < r.bottom + pad;
      tx = over ? Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1)) : 0;
      ty = over ? Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1)) : 0;
      degX = LEAN.x;
      degY = LEAN.y;
      kick();
    };
    const away = () => {
      tx = 0;
      ty = 0;
      kick();
    };
    if (fine) {
      window.addEventListener("pointermove", move, { passive: true });
      document.documentElement.addEventListener("pointerleave", away);
    }
    return () => {
      aim.current = null;
      window.removeEventListener("pointermove", move);
      document.documentElement.removeEventListener("pointerleave", away);
      cancelAnimationFrame(raf);
      for (const v of ["--lean-x", "--lean-y", "--shift-x", "--shift-y"]) el.style.removeProperty(v);
    };
  }, [lean, fine]);

  // After the run: dragging, the odd signal along a wire, and a phone's tilt.
  // They are their own small chunk, fetched once the board is done.
  const busy = useRef(false);
  busy.current = !!shown || !!hover || dragging || fading;
  const after = done && !reduced;
  useEffect(() => {
    const host = zone.current;
    if (!after || !host) return;
    let stop: (() => void) | null = null;
    let gone = false;
    void import("./after").then(({ startAfter }) => {
      if (gone || !board.current) return;
      stop = startAfter({
        host,
        board: board.current,
        p,
        aim: (x, y, dx, dy) => aim.current?.(x, y, dx, dy),
        dragging: setDragging,
        busy: () => busy.current,
      });
    });
    return () => {
      gone = true;
      stop?.();
      setDragging(false);
    };
  }, [after, p]);

  return (
    <div
      className={cn("hb", fading && "hb-fading")}
      ref={zone}
      data-phase={s.phase}
      data-instant={s.instant || undefined}
      data-armed={armed || undefined}
      data-dragging={dragging || undefined}
      data-preset={p.name}
    >
      {scale > 0 && (
        <div className="hb-stage" style={{ width: p.w, height: p.h, "--s": scale, "--label": `${p.labelSize}px` } as CSSProperties}>
          <div className="hb-cam">
            <div className="hb-plane" ref={plane}>
              <span
                className="hb-pool"
                style={{ left: seed.x, top: seed.y, "--seed": `${p.seedTile}px`, "--landed": s.landed / LANDINGS.length } as CSSProperties}
                aria-hidden
              />
              {!done && <Hub p={p} s={s} tilt={fine && !reduced && (s.phase === "idle" || s.phase === "assemble" || s.phase === "typing")} />}
              <div
                className="hb-group"
                role="group"
                aria-label="Demo case board, replayed. Every name and address is made up."
                onFocus={() => !done && finish()}
              >
                <Board p={p} s={s} stop={stop} hot={shown} tiles={tiles} onActivate={activate} onKey={onKey} handle={board} />
              </div>
            </div>
          </div>
          <Probe p={p} s={s} onFocusDuringRun={finish} onSee={see} />
        </div>
      )}
      {scale > 0 && (
        <span ref={chipRef} className="hb-chip" style={chip}>
          Demo case
        </span>
      )}
      {shown && shownTile && zone.current && (
        <TileCard e={entity(shown)} tile={shownTile} host={zone.current} showFindings={shown !== "quill.example" || s.quill} />
      )}
      {strip && createPortal(<Strip s={s} armed={armed} replayable={!reduced} onReplay={replay} />, strip)}
    </div>
  );
}
