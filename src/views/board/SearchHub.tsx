// The empty board: one large lens in the middle of a schematic, wired to every kind
// of thing Vantage can start from. Typing lights the wire to the kind it reads.
// Submitting folds the lens into the seed card, right where the seed will appear.

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { AnimatePresence, motion, useMotionValue, useSpring, useTransform } from "motion/react";
import { MagnifyingGlass, WarningCircle } from "@phosphor-icons/react";
import type { Entity, EntityType } from "../../engine/types";
import { TYPE_META } from "../../lib/entity";
import { cn } from "../../lib/cn";
import { useApp } from "../../store/app";
import { Kbd } from "../../ui/controls";
import { Joint, TypeTile } from "../../ui/entity-bits";
import { SeedPreview } from "./EntityNode";
import { KindChip, SuggestionList, useSearch, type Started } from "./search";

const W = 700;
const H = 412;
const C = { x: W / 2, y: H / 2 };
const CORE = 120;
const TILE = 52;
/** height of a tile's caption plus its gap, for tiles captioned from above */
const LABEL_H = 24;

// eight kinds around the lens: two columns at the sides, a pair above and a pair below
const SPOKES: { type: EntityType; dx: number; dy: number; label: "above" | "below" }[] = [
  { type: "username", dx: -178, dy: -150, label: "above" },
  { type: "name", dx: 178, dy: -150, label: "above" },
  { type: "email", dx: -300, dy: -52, label: "below" },
  { type: "phone", dx: 300, dy: -52, label: "below" },
  { type: "discord", dx: -300, dy: 60, label: "below" },
  { type: "domain", dx: 300, dy: 60, label: "below" },
  { type: "crypto", dx: -178, dy: 150, label: "below" },
  { type: "ip", dx: 178, dy: 150, label: "below" },
];

interface Geometry {
  type: EntityType;
  label: "above" | "below";
  x: number;
  y: number;
  /** visible part of the spoke, from the lens edge to the tile edge */
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function exitAt(hw: number, hh: number, dx: number, dy: number) {
  const tx = dx ? hw / Math.abs(dx) : Infinity;
  const ty = dy ? hh / Math.abs(dy) : Infinity;
  return Math.min(tx, ty);
}

const GEO: Geometry[] = SPOKES.map(({ type, dx, dy, label }) => {
  const x = C.x + dx;
  const y = C.y + dy;
  const t1 = exitAt(CORE / 2 + 18, CORE / 2 + 18, dx, dy);
  const t2 = 1 - exitAt(TILE / 2 + 9, TILE / 2 + 9, dx, dy);
  return { type, label, x, y, x1: C.x + dx * t1, y1: C.y + dy * t1, x2: C.x + dx * t2, y2: C.y + dy * t2 };
});

export interface LaunchInfo {
  runId: string;
  /** centre of the lens in client coordinates; the seed card lands exactly here */
  at: { x: number; y: number };
}

export function SearchHub({ onLaunch }: { onLaunch: (info: LaunchInfo) => void }) {
  const s = useSearch();
  const status = useApp((st) => st.backend.status);
  const sourceCount = useApp((st) => st.backend.sources.filter((x) => x.enabled).length);
  const openDemo = useApp((st) => st.openDemo);
  const [launch, setLaunch] = useState<{ runId: string; entity: Entity } | null>(null);
  const runStatus = useApp((st) => (launch ? st.runs[launch.runId]?.status : undefined));
  const box = useRef<HTMLDivElement>(null);
  const core = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const scale = useFitScale(box);

  // the run ended before the seed came back: hand the hub back to the person
  useEffect(() => {
    if (launch && runStatus && runStatus !== "running") setLaunch(null);
  }, [launch, runStatus]);

  // take focus when the hub shows, and again when the intro or tour that covered it closes,
  // as long as nothing else has claimed it in the meantime
  const covered = useApp((st) => st.onboarding.open || st.onboarding.tour);
  useEffect(() => {
    if (launch || covered) return;
    const a = document.activeElement;
    // the intro is still fading out when this runs, so focus inside it counts as free
    if (!a || a === document.body || !a.isConnected || a.closest("[data-onboarding]")) input.current?.focus({ preventScroll: true });
  }, [launch, covered]);

  const lit = s.value.trim() ? s.effective : null;
  const valid = !!lit && !s.error;

  // a slight tilt toward the pointer gives the lens some depth
  const mx = useMotionValue(0);
  const my = useMotionValue(0);
  const rx = useSpring(useTransform(my, [-1, 1], [9, -9]), { stiffness: 140, damping: 18 });
  const ry = useSpring(useTransform(mx, [-1, 1], [-11, 11]), { stiffness: 140, damping: 18 });
  const sheenX = useTransform(ry, [-11, 11], ["20%", "80%"]);
  const sheen = useTransform(sheenX, (v) => `radial-gradient(90% 70% at ${v} 0%, rgba(255,255,255,.09), transparent 62%)`);

  const run = ({ runId, value, type }: Started) => {
    const r = core.current?.getBoundingClientRect();
    setLaunch({ runId, entity: { id: "pending-seed", type, value, label: value, seed: true, depth: 0 } });
    if (r) onLaunch({ runId, at: { x: r.left + r.width / 2, y: r.top + r.height / 2 } });
  };

  // the lens leans toward the pointer anywhere over the board, not only over the controls
  useEffect(() => {
    if (launch) {
      mx.set(0);
      my.set(0);
      return;
    }
    const move = (e: PointerEvent) => {
      const r = box.current?.getBoundingClientRect();
      if (!r) return;
      mx.set(Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1)));
      my.set(Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1)));
    };
    window.addEventListener("pointermove", move);
    return () => window.removeEventListener("pointermove", move);
  }, [launch, mx, my]);

  const placeholder = "Search an email, username, name, phone, domain, IP, wallet or Discord ID";

  return (
    <motion.div
      className="pointer-events-none absolute inset-0 z-[5] flex flex-col items-center justify-center"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.28, delay: 0.05 } }}
    >
      <div ref={box} className="relative w-full flex-none" style={{ height: H * scale, maxWidth: W * scale }}>
        <div className="absolute left-1/2 top-0 origin-top" style={{ width: W, height: H, transform: `translateX(-50%) scale(${scale})` }}>
          <svg width={W} height={H} className="absolute inset-0 overflow-visible" aria-hidden>
            {GEO.map((g, i) => {
              const on = lit === g.type;
              return (
                <motion.g key={g.type} animate={{ opacity: launch ? 0 : on ? 1 : lit ? 0.45 : 1 }} transition={{ duration: launch ? 0.2 : 0.3, delay: launch ? i * 0.02 : 0 }}>
                  <line x1={g.x1} y1={g.y1} x2={g.x2} y2={g.y2} pathLength={1} className="hub-spoke" style={{ animationDelay: `${180 + i * 45}ms` }} data-on={on || undefined} />
                  {on && <line x1={g.x1} y1={g.y1} x2={g.x2} y2={g.y2} pathLength={100} className="hub-signal" />}
                  {[0.34, 0.68].map((f, j) => (
                    <rect
                      key={f}
                      x={g.x1 + (g.x2 - g.x1) * f - 2.5}
                      y={g.y1 + (g.y2 - g.y1) * f - 2.5}
                      width={5}
                      height={5}
                      rx={1.2}
                      className="hub-joint"
                      data-on={on || undefined}
                      style={{ transitionDelay: on ? `${120 + j * 110}ms` : "0ms", animationDelay: `${420 + i * 45 + j * 60}ms` }}
                    />
                  ))}
                </motion.g>
              );
            })}
          </svg>

          {GEO.map((g, i) => {
            const on = lit === g.type;
            return (
              <motion.button
                key={g.type}
                type="button"
                tabIndex={-1}
                aria-label={`Search a ${TYPE_META[g.type].one.toLowerCase()}`}
                className={cn("pointer-events-auto absolute flex items-center gap-2", g.label === "above" ? "flex-col-reverse" : "flex-col")}
                style={{ left: g.x - 50, top: g.y - TILE / 2 - (g.label === "above" ? LABEL_H : 0), width: 100 }}
                initial={{ opacity: 0, scale: 0.6 }}
                animate={launch ? { opacity: 0, scale: 0.7 } : { opacity: 1, scale: on ? 1.08 : 1 }}
                transition={launch ? { duration: 0.22, delay: i * 0.02 } : { type: "spring", stiffness: 420, damping: 24, delay: on ? 0 : 0.12 + i * 0.045 }}
                onClick={() => {
                  s.setKind(g.type);
                  input.current?.focus();
                }}
              >
                <TypeTile type={g.type} size={TILE} state={on ? "selected" : lit ? "muted" : "idle"} className={cn("hub-tile", on && "hub-tile-on")} />
                <span className={cn("h-4 text-small leading-4 transition-colors duration-200", on ? "text-mint" : "text-ink-3")}>{TYPE_META[g.type].one}</span>
              </motion.button>
            );
          })}

          {/* the lens, which becomes the seed card */}
          <div className="absolute" style={{ left: C.x, top: C.y }}>
            <div ref={core} className="absolute left-0 top-0 -translate-x-1/2 -translate-y-1/2" style={{ perspective: 700 }}>
              <motion.div
                className="hub-core relative flex items-center justify-center"
                style={{ rotateX: launch ? 0 : rx, rotateY: launch ? 0 : ry }}
                initial={{ width: CORE, height: CORE, borderRadius: 32, opacity: 0, scale: 0.86 }}
                animate={launch ? { width: 256, height: 86, borderRadius: 13, opacity: 0, scale: 1 } : { width: CORE, height: CORE, borderRadius: 32, opacity: 1, scale: 1 }}
                transition={launch ? { type: "spring", stiffness: 260, damping: 30, opacity: { duration: 0.25, delay: 0.22 } } : { type: "spring", stiffness: 300, damping: 26 }}
                data-on={valid || undefined}
              >
                <motion.span className="pointer-events-none absolute inset-0 rounded-[inherit]" style={{ background: sheen }} />
                <motion.span animate={{ opacity: launch ? 0 : 1, scale: launch ? 0.6 : 1 }} transition={{ duration: 0.18 }}>
                  <MagnifyingGlass size={48} weight="light" className={cn("transition-colors duration-300", valid ? "text-mint" : "text-ink-2")} />
                </motion.span>
              </motion.div>
              <AnimatePresence>
                {launch && (
                  <motion.div
                    key="seed"
                    className="absolute left-1/2 top-1/2"
                    initial={{ opacity: 0, scale: 0.92, x: "-50%", y: "-50%" }}
                    animate={{ opacity: 1, scale: 1, x: "-50%", y: "-50%" }}
                    transition={{ type: "spring", stiffness: 340, damping: 28, delay: 0.14 }}
                  >
                    <SeedPreview entity={launch.entity} running />
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
        </div>
      </div>

      <motion.div
        className="pointer-events-auto mt-3 flex w-full flex-col items-center px-6"
        animate={launch ? { opacity: 0, y: 14 } : { opacity: 1, y: 0 }}
        transition={launch ? { duration: 0.2 } : { type: "spring", stiffness: 300, damping: 30, delay: 0.25 }}
        initial={{ opacity: 0, y: 10 }}
      >
        <h2 className="display-soft text-center text-h2 text-ink">Start with one thing you know</h2>
        <p className="mt-2 text-center text-body text-ink-3">Vantage follows it across public sources and draws what it finds here.</p>

        <div className="relative mt-6 w-full max-w-[660px]" data-tour="search">
          <motion.label
            key={s.shake}
            animate={s.shake ? { x: [0, -7, 6, -4, 2, 0] } : undefined}
            transition={{ duration: 0.36 }}
            className={cn(
              "flex h-[54px] items-center gap-2.5 rounded-[15px] border bg-plate pl-4 pr-2.5 transition-[border-color,box-shadow] duration-200",
              "shadow-[inset_0_1px_0_rgba(255,255,255,.03),0_18px_40px_-22px_rgba(0,0,0,.9)]",
              s.showError
                ? "border-[rgba(255,107,98,.45)]"
                : "border-wire-hi focus-within:border-mint-3 focus-within:shadow-[0_0_0_4px_rgba(197,253,218,.06),0_18px_40px_-22px_rgba(0,0,0,.9)]"
            )}
          >
            <MagnifyingGlass size={18} className={cn("flex-none transition-colors", valid ? "text-mint" : "text-ink-3")} />
            <input
              ref={input}
              value={s.value}
              disabled={!!launch}
              onChange={(e) => s.setValue(e.target.value)}
              onKeyDown={(e) => s.onKeyDown(e, run)}
              onMouseDown={() => s.setListOpen(true)}
              onBlur={() => s.setListOpen(false)}
              placeholder={placeholder}
              aria-label={placeholder}
              aria-invalid={s.showError || undefined}
              spellCheck={false}
              autoComplete="off"
              className={cn(
                "min-w-0 flex-1 bg-transparent text-[14.5px] text-ink outline-none placeholder:text-ink-4 focus-visible:outline-none",
                s.value && s.effective !== "name" && "ident"
              )}
            />
            <AnimatePresence>
              {valid && (
                <motion.span initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.8 }} className="flex-none">
                  <Kbd>Enter</Kbd>
                </motion.span>
              )}
            </AnimatePresence>
            <KindChip s={s} />
          </motion.label>
          <SuggestionList s={s} onRun={run} />
        </div>

        <div className="mt-3 flex min-h-[22px] items-center justify-center gap-2 text-small" aria-live="polite">
          {s.showError ? (
            <span className="flex items-center gap-1.5 text-alarm">
              <WarningCircle size={14} weight="fill" />
              {s.error}
            </span>
          ) : (
            <EngineLine status={status} sources={sourceCount} onDemo={() => void openDemo()} />
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}

function EngineLine({ status, sources, onDemo }: { status: string; sources: number; onDemo: () => void }) {
  const retry = useApp((st) => st.retryBackend);
  const link = "text-ink-2 underline decoration-wire-hi underline-offset-4 transition-colors hover:text-mint hover:decoration-mint-3";
  const demo = (
    <button type="button" onClick={onDemo} className={link}>
      Open the demo case
    </button>
  );
  const divider = <span className="h-3 w-px bg-wire-hi" />;
  if (status === "online")
    return (
      <span className="flex items-center gap-2.5 text-ink-3">
        <span className="flex items-center gap-2">
          <Joint state="done" size={6} />
          {sources ? `${sources} sources ready` : "Ready to search"}
        </span>
        {divider}
        {demo}
      </span>
    );
  if (status === "booting")
    return (
      <span className="flex items-center gap-2.5 text-ink-3">
        <span className="flex items-center gap-2">
          <Joint state="running" size={6} />
          The lookup engine is starting…
        </span>
        {divider}
        {demo}
      </span>
    );
  return (
    <span className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-ink-3">
      <span className="flex items-center gap-2">
        <Joint state="error" size={6} />
        The lookup engine is not running. Vantage checks again every few seconds.
      </span>
      <button type="button" onClick={() => void retry()} className={link}>
        Check now
      </button>
      {divider}
      {demo}
    </span>
  );
}

/** Scale the schematic down in small windows so the input always stays on screen. */
function useFitScale(ref: RefObject<HTMLDivElement | null>) {
  const [scale, setScale] = useState(1);
  useLayoutEffect(() => {
    const host = ref.current?.parentElement;
    if (!host) return;
    const measure = () => {
      const r = host.getBoundingClientRect();
      const byW = (r.width - 40) / W;
      const byH = (r.height - 250) / H;
      setScale(Math.max(0.55, Math.min(1, byW, byH)));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(host);
    return () => ro.disconnect();
  }, [ref]);
  return scale;
}
