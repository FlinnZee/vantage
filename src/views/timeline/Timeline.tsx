// Every dated trace in the case on one axis: account ages, registrations,
// breaches, certificates, archive snapshots, photo times. Pan by dragging or
// scrolling, zoom with Ctrl and the wheel (or a pinch), step through events with
// the arrow keys.

import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { animate, motion, useReducedMotion } from "motion/react";
import { ArrowsInLineHorizontal, ClockCounterClockwise, Graph, Minus, Plus, Pulse } from "@phosphor-icons/react";
import { useApp } from "../../store/app";
import { cn } from "../../lib/cn";
import { Button, IconButton, Kbd, Switch, Tip } from "../../ui/controls";
import { EmptyStage, useSize } from "../profile/bits";
import { EntityTile } from "../profile/platforms";
import { DAY, HOUR, formatSpan, pickLevel, tickIndex, tickLabel, ticks } from "./axis";
import { CARD_MAX, CARD_MIN, STEM_INSET, cardWidth, collectItems, packLanes, resetCardWidths, type TLItem } from "./lanes";
import "./timeline.css";

const YEAR = 365.2425 * DAY;
const MIN_SPAN = 6 * HOUR;
const MAX_SPAN = 160 * YEAR;
const RULER_H = 30;
const CARD_H = 40;
const PITCH = 50;
const STEM_GAP = 22;
const TOP_BAND = 16;
const BOTTOM_BAND = 24;

interface View {
  start: number;
  span: number;
}

let rememberActivity = false;

const clampSpan = (s: number) => Math.min(MAX_SPAN, Math.max(MIN_SPAN, s));

/**
 * A view that shows lo..hi with room for the cards: the last event's card hangs
 * to the right of its joint, so the right margin is a card's width, not a percentage.
 */
function fitTo(lo: number, hi: number, W: number): View {
  const left = 56;
  const right = Math.min(W * 0.4, CARD_MAX + 24);
  const usable = Math.max(80, W - left - right);
  // a single moment still gets a few months around it
  const range = Math.max(hi - lo, 120 * DAY);
  const span = clampSpan((range * W) / usable);
  const midX = left + usable / 2;
  return { start: (lo + hi) / 2 - (midX * span) / W, span };
}

export default function Timeline() {
  const doc = useApp((s) => s.doc);
  const selectedId = useApp((s) => s.selectedId);
  const select = useApp((s) => s.select);
  const setView = useApp((s) => s.setView);
  const prefReduce = useApp((s) => s.prefs.reduceMotion);
  const systemReduce = useReducedMotion();
  const reduce = prefReduce || !!systemReduce;

  const [withActivity, setWithActivityState] = useState(rememberActivity);
  const setWithActivity = (v: boolean) => {
    rememberActivity = v;
    setWithActivityState(v);
  };
  const items = useMemo(() => collectItems(doc, withActivity), [doc, withActivity]);
  const traces = useMemo(() => items.filter((i) => !i.activity), [items]);
  const traceCount = traces.length;
  // counted from what is drawn, since activity with an impossible time is left out
  const eventCount = items.length - traceCount;
  const traceSpan = traceCount ? { lo: traces[0].t, hi: traces[traceCount - 1].t } : null;

  const [fontsTick, setFontsTick] = useState(0);
  useEffect(() => {
    let live = true;
    // measure again once the real faces are in; the first pass may have used a fallback
    void Promise.all([document.fonts?.load('500 12px "Mona Sans Variable"'), document.fonts?.load('400 11px "Mona Sans Variable"')])
      .catch(() => undefined)
      .then(() => {
        if (!live) return;
        resetCardWidths();
        setFontsTick((n) => n + 1);
      });
    return () => {
      live = false;
    };
  }, []);
  const widths = useMemo(() => {
    void fontsTick;
    return new Map(items.map((i) => [i.key, cardWidth(i)]));
  }, [items, fontsTick]);

  const [stageRef, size] = useSize<HTMLDivElement>();
  const W = size.width;
  const H = size.height;
  // the stage unmounts behind the empty state, so the wheel listener follows the element itself
  const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null);
  const bindStage = useCallback(
    (el: HTMLDivElement | null) => {
      setStageEl(el);
      stageRef(el);
    },
    [stageRef]
  );

  const extent = useMemo(() => {
    if (!items.length) return null;
    return { lo: items[0].t, hi: items[items.length - 1].t };
  }, [items]);

  const [view, setViewState] = useState<View | null>(null);
  const viewRef = useRef<View | null>(null);
  viewRef.current = view;
  const anim = useRef<{ stop: () => void } | null>(null);
  const glide = useRef(0);

  const stopMotion = useCallback(() => {
    anim.current?.stop();
    anim.current = null;
    cancelAnimationFrame(glide.current);
  }, []);

  const setV = useCallback((v: View) => {
    const span = clampSpan(v.span);
    setViewState({ start: v.start + (v.span - span) / 2, span });
  }, []);

  /** Spring the view to a target, zooming in log space so it feels even at every scale. */
  const flyTo = useCallback(
    (to: View, opts: { stiffness?: number; damping?: number; from?: View } = {}) => {
      stopMotion();
      const from = opts.from ?? viewRef.current;
      if (!from || reduce) {
        setV(to);
        return;
      }
      const fromMid = from.start + from.span / 2;
      const toMid = to.start + to.span / 2;
      const a = Math.log(from.span);
      const b = Math.log(clampSpan(to.span));
      anim.current = animate(0, 1, {
        type: "spring",
        stiffness: opts.stiffness ?? 140,
        damping: opts.damping ?? 24,
        restDelta: 0.0005,
        onUpdate: (p) => {
          const span = Math.exp(a + (b - a) * p);
          const mid = fromMid + (toMid - fromMid) * p;
          setViewState({ start: mid - span / 2, span });
        },
      });
    },
    [reduce, setV, stopMotion]
  );

  // Fit on open. Later, refit when the activity toggle changes the range, or when
  // new dates arrive and the person has not moved the view themselves; never pull
  // the view away from something they zoomed in on.
  const fitKey = extent ? `${extent.lo}:${extent.hi}` : "";
  const opened = useRef(false);
  const moved = useRef(false);
  const lastActivity = useRef(withActivity);
  const caseId = useRef(doc.id);
  if (caseId.current !== doc.id) {
    // another case was opened while this view is up: its range has nothing to do
    // with where the last one was panned to, so it gets a fresh opening fit
    caseId.current = doc.id;
    opened.current = false;
    moved.current = false;
  }
  useEffect(() => {
    if (!extent || !W) return;
    const target = fitTo(extent.lo, extent.hi, W);
    if (!opened.current) {
      opened.current = true;
      // start a little wider and settle in, so the eye reads the range as it lands
      const wide = { start: target.start - target.span * 0.9, span: target.span * 2.8 };
      setV(wide);
      flyTo(target, { stiffness: 70, damping: 18, from: wide });
      return;
    }
    const toggled = lastActivity.current !== withActivity;
    lastActivity.current = withActivity;
    if (toggled || !moved.current) {
      moved.current = false;
      flyTo(target);
    }
  }, [fitKey, W > 0, withActivity, doc.id]);

  useEffect(() => stopMotion, [stopMotion]);

  const pxPerMs = view && W ? W / view.span : 0;

  // ---------------- lanes ----------------
  const axisY = Math.round(RULER_H + (H - RULER_H) * 0.5);
  // keep a band clear under the ruler for the Today tag and one along the bottom
  // for the hints, so neither ever sits on top of a card
  const above = Math.max(0, Math.floor((axisY - RULER_H - TOP_BAND - STEM_GAP - 6) / PITCH));
  const below = Math.max(0, Math.floor((H - axisY - STEM_GAP - BOTTOM_BAND) / PITCH));
  const slots = useMemo(() => {
    const s: { side: "up" | "down"; k: number }[] = [];
    for (let k = 0; k < Math.max(above, below); k++) {
      if (k < above) s.push({ side: "up", k });
      if (k < below) s.push({ side: "down", k });
    }
    return s;
  }, [above, below]);
  const lanes = useMemo(() => (pxPerMs ? packLanes(items, widths, pxPerMs, slots.length) : new Map<string, number>()), [items, widths, pxPerMs, slots.length]);
  const hidden = items.length - lanes.size;

  // ---------------- selection ----------------
  const [focusKey, setFocusKey] = useState<string | null>(null);
  useEffect(() => {
    const cur = focusKey ? items.find((i) => i.key === focusKey) : undefined;
    if (cur && cur.entity?.id === selectedId) return;
    const first = selectedId ? items.find((i) => i.entity?.id === selectedId) : undefined;
    setFocusKey(first?.key ?? null);
  }, [selectedId, items]);

  const focusItem = focusKey ? items.find((i) => i.key === focusKey) : undefined;

  const choose = useCallback(
    (it: TLItem) => {
      setFocusKey(it.key);
      if (it.entity) select(it.entity.id);
    },
    [select]
  );

  /** Pan just far enough that the event and its card are in view, not to the centre. */
  const reveal = (it: TLItem) => {
    const v = viewRef.current;
    if (!v || !W) return;
    const msPerPx = v.span / W;
    const leftRoom = 56 * msPerPx;
    const rightRoom = ((widths.get(it.key) ?? CARD_MIN) + 32) * msPerPx;
    let start = v.start;
    if (it.t < v.start + leftRoom) start = it.t - leftRoom;
    else if (it.t > v.start + v.span - rightRoom) start = it.t + rightRoom - v.span;
    if (start === v.start) return;
    moved.current = true;
    flyTo({ start, span: v.span }, { stiffness: 200, damping: 30 });
  };

  // ---------------- input ----------------
  const zoomAt = useCallback(
    (factor: number, atX?: number) => {
      const v = viewRef.current;
      if (!v || !W) return;
      stopMotion();
      moved.current = true;
      const x = atX ?? W / 2;
      const t = v.start + (x / W) * v.span;
      const span = clampSpan(v.span * factor);
      setViewState({ start: t - (x / W) * span, span });
    },
    [W, stopMotion]
  );

  useEffect(() => {
    const el = stageEl;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      const v = viewRef.current;
      if (!v || !W) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        zoomAt(Math.exp(e.deltaY * 0.0024), e.clientX - r.left);
      } else {
        stopMotion();
        moved.current = true;
        const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        setViewState({ start: v.start + (d / W) * v.span, span: v.span });
      }
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [stageEl, W, zoomAt, stopMotion]);

  const drag = useRef<{ x: number; start: number; moved: boolean; lastX: number; lastT: number; v: number } | null>(null);
  const swallowClick = useRef(false);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !viewRef.current) return;
    stopMotion();
    drag.current = { x: e.clientX, start: viewRef.current.start, moved: false, lastX: e.clientX, lastT: performance.now(), v: 0 };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    const v = viewRef.current;
    if (!d || !v || !W) return;
    const dx = e.clientX - d.x;
    if (!d.moved) {
      if (Math.abs(dx) < 4) return;
      d.moved = true;
      moved.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    const now = performance.now();
    d.v = (e.clientX - d.lastX) / Math.max(1, now - d.lastT);
    d.lastX = e.clientX;
    d.lastT = now;
    setViewState({ start: d.start - (dx / W) * v.span, span: v.span });
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d?.moved) return;
    swallowClick.current = true;
    window.setTimeout(() => (swallowClick.current = false), 0);
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    // a flick keeps gliding for a moment
    let vel = performance.now() - d.lastT > 70 || reduce ? 0 : d.v;
    let last = performance.now();
    const step = (now: number) => {
      const dt = now - last;
      last = now;
      const cur = viewRef.current;
      if (!cur || Math.abs(vel) < 0.02 || !W) return;
      setViewState({ start: cur.start - ((vel * dt) / W) * cur.span, span: cur.span });
      vel *= Math.pow(0.93, dt / 16);
      glide.current = requestAnimationFrame(step);
    };
    glide.current = requestAnimationFrame(step);
  };

  const fit = useCallback(() => {
    if (!extent) return;
    moved.current = false;
    flyTo(fitTo(extent.lo, extent.hi, W));
  }, [extent, flyTo, W]);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!items.length) return;
    const idx = focusKey ? items.findIndex((i) => i.key === focusKey) : -1;
    let next: TLItem | undefined;
    switch (e.key) {
      case "ArrowRight":
        next = items[Math.min(items.length - 1, idx + 1)];
        break;
      case "ArrowLeft":
        next = items[idx <= 0 ? 0 : idx - 1];
        break;
      case "Home":
        next = items[0];
        break;
      case "End":
        next = items[items.length - 1];
        break;
      case "+":
      case "=":
        zoomAt(0.6);
        break;
      case "-":
      case "_":
        zoomAt(1 / 0.6);
        break;
      case "0":
      case "f":
        fit();
        break;
      case "Escape":
        select(null);
        setFocusKey(null);
        break;
      default:
        return;
    }
    e.preventDefault();
    if (next) {
      choose(next);
      reveal(next);
    }
  };

  // ---------------- empty ----------------
  if (!items.length) {
    const hasActivity = doc.activity.length > 0;
    return (
      <EmptyStage
        types={["account", "breach", "image"]}
        title="Nothing with a date yet"
        actions={
          <>
            <Button tone="primary" icon={Graph} onClick={() => setView("board")}>
              Go to the board
            </Button>
            {hasActivity && !withActivity && (
              <Button tone="plain" icon={ClockCounterClockwise} onClick={() => setWithActivity(true)}>
                Show case activity
              </Button>
            )}
          </>
        }
      >
        Dates come from GitHub account ages, domain registrations, breaches, certificates, web archive snapshots, Discord IDs and the time a photo was taken. Expand those
        results and their dates land here.
      </EmptyStage>
    );
  }

  const v = view;
  const level = pxPerMs ? pickLevel(pxPerMs, 96) : null;
  const minor = pxPerMs ? pickLevel(pxPerMs, 14) : null;
  const xOf = (t: number) => (v ? (t - v.start) * pxPerMs : 0);
  const now = Date.now();

  const sliderValue = v ? Math.round(1000 * (1 - (Math.log(v.span) - Math.log(MIN_SPAN)) / (Math.log(MAX_SPAN) - Math.log(MIN_SPAN)))) : 0;

  return (
    <div className="absolute inset-0 flex flex-col">
      {/* header */}
      <div className="flex h-14 flex-none items-center gap-4 border-b border-wire pl-5 pr-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2.5">
            <h2 className="display-soft text-h3 text-ink">Timeline</h2>
            <span className="truncate text-small text-ink-3">
              {traceSpan ? `${traceCount} dated ${traceCount === 1 ? "trace" : "traces"}, ${formatSpan(traceSpan.lo, traceSpan.hi)}` : "No dated traces"}
              {withActivity && eventCount ? `, plus ${eventCount} case ${eventCount === 1 ? "event" : "events"}` : ""}
            </span>
          </div>
        </div>
        <label className="flex flex-none cursor-pointer items-center gap-2 text-small text-ink-2">
          <Switch checked={withActivity} onChange={setWithActivity} label="Show case activity" />
          Case activity
        </label>
        <span className="h-5 w-px bg-wire" />
        <div className="flex flex-none items-center gap-1">
          <IconButton icon={Minus} label="Zoom out" hint="-" size={26} onClick={() => zoomAt(1 / 0.6)} />
          <input
            type="range"
            min={0}
            max={1000}
            value={sliderValue}
            aria-label="Zoom"
            onChange={(e) => {
              const p = 1 - Number(e.target.value) / 1000;
              const span = Math.exp(Math.log(MIN_SPAN) + p * (Math.log(MAX_SPAN) - Math.log(MIN_SPAN)));
              const cur = viewRef.current;
              if (cur) zoomAt(span / cur.span);
            }}
            className="vt-range w-[104px]"
          />
          <IconButton icon={Plus} label="Zoom in" hint="+" size={26} onClick={() => zoomAt(0.6)} />
        </div>
        <Tip label="Fit every event" hint="0">
          <Button size="sm" tone="plain" icon={ArrowsInLineHorizontal} onClick={fit}>
            Fit
          </Button>
        </Tip>
      </div>

      {/* stage */}
      <div
        ref={bindStage}
        tabIndex={0}
        role="application"
        aria-label="Timeline. Arrow keys step through events, plus and minus zoom, zero fits everything."
        onKeyDown={onKey}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest("button")) return;
          const r = e.currentTarget.getBoundingClientRect();
          zoomAt(0.5, e.clientX - r.left);
        }}
        className="relative min-h-0 flex-1 cursor-grab overflow-hidden outline-none active:cursor-grabbing focus-visible:shadow-[inset_0_0_0_1.5px_var(--mint-3)]"
      >
        {v && W > 0 && level && minor && (
          <>
            <Ruler v={v} W={W} H={H} pxPerMs={pxPerMs} level={level} minor={minor} axisY={axisY} />
            {level.unit !== "year" && <ContextYear t={v.start + v.span / 2} />}
            {now >= v.start && now <= v.start + v.span && <Today x={xOf(now)} H={H} />}

            <svg width={W} height={H} className="pointer-events-none absolute inset-0" aria-hidden="true">
              <line x1={0} x2={W} y1={axisY + 0.5} y2={axisY + 0.5} stroke="var(--wire-hi)" />
              {items.map((it) => {
                const x = xOf(it.t);
                if (x < -260 || x > W + 20) return null;
                const lane = lanes.get(it.key);
                const focused = it.key === focusKey;
                const sel = focused || (!!it.entity && it.entity.id === selectedId);
                const slot = lane != null ? slots[lane] : null;
                const px = Math.round(x) + 0.5;
                const stem =
                  slot &&
                  (slot.side === "up" ? (
                    <line
                      x1={px}
                      x2={px}
                      y1={axisY - 5}
                      y2={axisY - STEM_GAP - slot.k * PITCH}
                      stroke={focused ? "var(--mint-2)" : it.state === "alarm" ? "rgba(255,107,98,.45)" : "var(--wire-hi)"}
                    />
                  ) : (
                    <line
                      x1={px}
                      x2={px}
                      y1={axisY + 5}
                      y2={axisY + STEM_GAP + slot.k * PITCH}
                      stroke={focused ? "var(--mint-2)" : it.state === "alarm" ? "rgba(255,107,98,.45)" : "var(--wire-hi)"}
                    />
                  ));
                return (
                  <g key={it.key}>
                    {stem}
                    <JointMark x={x} y={axisY} state={it.state} selected={sel} />
                  </g>
                );
              })}
            </svg>

            {items.map((it, i) => {
              const lane = lanes.get(it.key);
              if (lane == null) return null;
              const x = xOf(it.t);
              const w = widths.get(it.key) ?? CARD_MIN;
              const left = x - STEM_INSET;
              if (left > W + 10 || left + w < -10) return null;
              const slot = slots[lane];
              const top = slot.side === "up" ? axisY - STEM_GAP - slot.k * PITCH - CARD_H : axisY + STEM_GAP + slot.k * PITCH;
              return (
                <EventCard
                  key={it.key}
                  item={it}
                  left={left}
                  top={top}
                  width={w}
                  index={i}
                  focused={it.key === focusKey}
                  related={!!it.entity && it.entity.id === selectedId && it.key !== focusKey}
                  onChoose={(item) => {
                    if (swallowClick.current) return;
                    choose(item);
                  }}
                />
              );
            })}
          </>
        )}
      </div>

      {/* overview strip */}
      {v && extent && W > 0 && (
        <Overview
          items={items}
          view={v}
          extent={extent}
          focusKey={focusKey}
          onPan={(start) => {
            stopMotion();
            moved.current = true;
            setViewState((cur) => (cur ? { start, span: cur.span } : cur));
          }}
          onJump={(mid) => {
            moved.current = true;
            flyTo({ start: mid - v.span / 2, span: v.span }, { stiffness: 220, damping: 30 });
          }}
        />
      )}

      <span className="sr-only" aria-live="polite">
        {focusItem ? `${focusItem.label}, ${focusItem.date}${focusItem.entity ? `, ${focusItem.entity.label}` : ""}` : ""}
      </span>

      {hidden > 0 && (
        <div className="pointer-events-none absolute bottom-[60px] left-4 rounded-chip border border-wire bg-slab/90 px-2 py-1 text-micro text-ink-2">
          {hidden} {hidden === 1 ? "event overlaps" : "events overlap"} others here. Zoom in to separate them.
        </div>
      )}
      <div className="pointer-events-none absolute bottom-[58px] right-4 hidden items-center gap-1.5 text-micro text-ink-3 lg:flex">
        <Kbd>Ctrl</Kbd> and scroll to zoom, <Kbd>←</Kbd>
        <Kbd>→</Kbd> to step
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- pieces

const Ruler = memo(function Ruler({
  v,
  W,
  H,
  pxPerMs,
  level,
  minor,
  axisY,
}: {
  v: View;
  W: number;
  H: number;
  pxPerMs: number;
  level: ReturnType<typeof pickLevel>;
  minor: ReturnType<typeof pickLevel>;
  axisY: number;
}) {
  const end = v.start + v.span;
  const major = ticks(v.start - v.span * 0.1, end, level);
  const small = minor.unit === level.unit && minor.step === level.step ? [] : ticks(v.start, end, minor, 600);
  return (
    <svg width={W} height={H} className="pointer-events-none absolute inset-0" aria-hidden="true">
      <rect x={0} y={0} width={W} height={RULER_H} fill="var(--slab)" />
      <line x1={0} x2={W} y1={RULER_H + 0.5} y2={RULER_H + 0.5} stroke="var(--wire)" />
      {small.map((t) => {
        const x = Math.round((t - v.start) * pxPerMs) + 0.5;
        return (
          <g key={`m${t}`}>
            <line x1={x} x2={x} y1={RULER_H - 4} y2={RULER_H} stroke="var(--wire-hi)" />
            <line x1={x} x2={x} y1={axisY - 3} y2={axisY + 3} stroke="var(--wire-hi)" />
          </g>
        );
      })}
      {major.map((t, i) => {
        const x = Math.round((t - v.start) * pxPerMs) + 0.5;
        const nx = i + 1 < major.length ? Math.round((major[i + 1] - v.start) * pxPerMs) : W;
        const lab = tickLabel(t, level);
        return (
          <g key={`M${t}`}>
            {/* every other band is a shade lighter so periods read as blocks */}
            {tickIndex(t, level) % 2 === 0 && <rect x={x} y={RULER_H + 1} width={Math.max(0, nx - x)} height={H} fill="rgba(255,255,255,.012)" />}
            <line x1={x} x2={x} y1={RULER_H - 9} y2={H} stroke="var(--wire)" strokeOpacity={lab.strong ? 0.9 : 0.5} />
            {x + 6 > 0 && (
              <text
                x={x + 6}
                y={RULER_H - 11}
                fontSize={11}
                fill={lab.strong ? "var(--ink-2)" : "var(--ink-3)"}
                fontWeight={lab.strong ? 600 : 450}
                style={{ fontVariantNumeric: "tabular-nums" }}
              >
                {lab.text}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
});

function ContextYear({ t }: { t: number }) {
  const d = new Date(t);
  return (
    <div className="pointer-events-none absolute left-5 top-[42px] select-none">
      <span className="display text-[40px] leading-none" style={{ color: "rgba(255,255,255,.07)" }}>
        {d.getUTCFullYear()}
      </span>
    </div>
  );
}

function Today({ x, H }: { x: number; H: number }) {
  return (
    <div className="pointer-events-none absolute top-0" style={{ left: x, height: H }}>
      <div className="absolute bottom-0 top-[31px] w-px" style={{ background: "linear-gradient(to bottom, var(--mint-line), transparent 85%)" }} />
      <span className="absolute top-[38px] -translate-x-1/2 whitespace-nowrap rounded-[6px] border border-mint-3 bg-[#141a16] px-1.5 text-micro font-[560] leading-[15px] text-mint">
        Today
      </span>
    </div>
  );
}

const JOINT_FILL: Record<TLItem["state"], { fill: string; stroke: string; dash?: string }> = {
  alarm: { fill: "var(--alarm)", stroke: "var(--alarm)" },
  confirmed: { fill: "var(--mint-2)", stroke: "var(--mint-2)" },
  likely: { fill: "var(--ink-3)", stroke: "var(--ink-3)" },
  unverified: { fill: "var(--ground)", stroke: "var(--ink-3)", dash: "2 1.5" },
  activity: { fill: "var(--ground)", stroke: "var(--wire-hi)" },
};

function JointMark({ x, y, state, selected }: { x: number; y: number; state: TLItem["state"]; selected: boolean }) {
  const s = JOINT_FILL[state];
  const r = selected ? 5.5 : 4;
  return (
    <g>
      {selected && <rect x={x - 9} y={y - 9} width={18} height={18} rx={4} fill="none" stroke="var(--mint-line)" />}
      <rect
        x={x - r}
        y={y - r}
        width={r * 2}
        height={r * 2}
        rx={selected ? 2.5 : 2}
        fill={selected ? "var(--mint)" : s.fill}
        stroke={selected ? "var(--mint)" : s.stroke}
        strokeDasharray={selected ? undefined : s.dash}
        style={selected ? { filter: "drop-shadow(0 0 6px rgba(78,139,95,.95))" } : undefined}
      />
    </g>
  );
}

// cards mounted after the opening moment (panning into view) should not pop in again
let openedAt = 0;

const EventCard = memo(function EventCard({
  item: it,
  left,
  top,
  width,
  index,
  focused,
  related,
  onChoose,
}: {
  item: TLItem;
  left: number;
  top: number;
  width: number;
  index: number;
  focused: boolean;
  related: boolean;
  onChoose: (it: TLItem) => void;
}) {
  const [intro] = useState(() => {
    const now = performance.now();
    if (!openedAt || now - openedAt > 1400) openedAt = now;
    return now - openedAt < 900;
  });
  const e = it.entity;
  const alarm = it.state === "alarm";
  const activity = it.state === "activity";
  return (
    <motion.button
      initial={intro ? { opacity: 0, scale: 0.85, y: 8 } : false}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      transition={{ type: "spring", stiffness: 420, damping: 26, delay: intro ? 0.25 + Math.min(index, 24) * 0.03 : 0 }}
      whileHover={{ y: -2 }}
      onClick={() => onChoose(it)}
      // the stage steps through events with the arrow keys, so the cards stay out of the tab order
      tabIndex={-1}
      aria-pressed={focused}
      title={`${it.label}, ${it.date}${e ? `, ${e.label}` : ""}`}
      className={cn(
        "group absolute flex items-center gap-2 rounded-tile border pl-2 pr-3 text-left transition-[border-color,background-color,box-shadow] duration-150 hover:z-10",
        focused
          ? "z-10 border-mint-2 bg-plate-hi shadow-bloom"
          : related
            ? "border-mint-line bg-plate"
            : alarm
              ? "border-[rgba(255,107,98,.42)] bg-[#1b1312] hover:shadow-bloom-alarm"
              : activity
                ? "border-dashed border-wire-hi bg-slab hover:border-ink-4"
                : "border-wire-hi bg-plate hover:border-ink-4 hover:shadow-float"
      )}
      style={{ left, top, width, height: CARD_H, transitionProperty: "border-color, background-color, box-shadow, top" }}
    >
      {e ? (
        <EntityTile entity={e} size={24} state={focused ? "selected" : alarm ? "alarm" : activity ? "muted" : "idle"} />
      ) : (
        <span className="flex h-6 w-6 flex-none items-center justify-center rounded-[7px] border border-wire bg-plate text-ink-3">
          <Pulse size={12} />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className={cn("block truncate text-small font-[500]", activity ? "text-ink-2" : "text-ink")}>{it.label}</span>
        <span className={cn("block truncate text-micro", focused ? "text-mint-2" : "text-ink-3")}>{it.date}</span>
      </span>
    </motion.button>
  );
});

// ---------------------------------------------------------------- overview strip

const Overview = memo(function Overview({
  items,
  view,
  extent,
  focusKey,
  onPan,
  onJump,
}: {
  items: TLItem[];
  view: View;
  extent: { lo: number; hi: number };
  focusKey: string | null;
  onPan: (start: number) => void;
  onJump: (mid: number) => void;
}) {
  const [ref, size] = useSize<HTMLDivElement>();
  const W = size.width;
  const span = Math.max(extent.hi - extent.lo, 30 * DAY);
  const lo = extent.lo - span * 0.04;
  const hi = extent.lo + span * 1.04;
  const k = W / (hi - lo);
  const x = (t: number) => (t - lo) * k;
  const winL = Math.max(0, x(view.start));
  const winR = Math.min(W, x(view.start + view.span));
  const drag = useRef<{ x: number; start: number } | null>(null);

  return (
    <div className="flex h-[52px] flex-none items-center gap-3 border-t border-wire px-5">
      <span className="text-micro tabular-nums text-ink-3">{new Date(extent.lo).getUTCFullYear()}</span>
      <div
        ref={ref}
        tabIndex={0}
        className="relative h-7 min-w-0 flex-1 cursor-pointer rounded-[7px] outline-none focus-visible:shadow-[0_0_0_1.5px_var(--mint-3)]"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          const r = e.currentTarget.getBoundingClientRect();
          const px = e.clientX - r.left;
          if (px >= winL - 2 && px <= winR + 2) {
            drag.current = { x: e.clientX, start: view.start };
            e.currentTarget.setPointerCapture(e.pointerId);
          } else {
            onJump(lo + px / k);
          }
        }}
        onPointerMove={(e) => {
          if (!drag.current || !k) return;
          // a lost pointerup (released outside the window) must not leave the strip stuck to the cursor
          if (!(e.buttons & 1)) {
            drag.current = null;
            return;
          }
          onPan(drag.current.start + (e.clientX - drag.current.x) / k);
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
        onKeyDown={(e) => {
          const step = view.span * (e.shiftKey ? 0.5 : 0.1);
          if (e.key === "ArrowLeft") onPan(view.start - step);
          else if (e.key === "ArrowRight") onPan(view.start + step);
          else if (e.key === "Home") onJump(extent.lo + view.span / 2 - view.span * 0.05);
          else if (e.key === "End") onJump(extent.hi - view.span / 2 + view.span * 0.2);
          else return;
          e.preventDefault();
        }}
        role="slider"
        aria-label="Visible range. Arrow keys move it."
        aria-valuemin={lo}
        aria-valuemax={hi}
        aria-valuenow={view.start + view.span / 2}
        aria-valuetext={`${new Date(view.start).getUTCFullYear()} to ${new Date(view.start + view.span).getUTCFullYear()}`}
      >
        {W > 0 && (
          <svg width={W} height={28} className="absolute inset-0 overflow-visible">
            <line x1={0} x2={W} y1={14.5} y2={14.5} stroke="var(--wire)" />
            {items.map((it) => {
              const px = Math.round(x(it.t)) + 0.5;
              const color = it.key === focusKey ? "var(--mint)" : it.state === "alarm" ? "var(--alarm)" : it.state === "confirmed" ? "var(--mint-3)" : "var(--ink-4)";
              return <line key={it.key} x1={px} x2={px} y1={8} y2={21} stroke={color} />;
            })}
            <rect
              x={winL}
              y={1.5}
              width={Math.max(4, winR - winL)}
              height={25}
              rx={6}
              fill="rgba(197,253,218,.05)"
              stroke="var(--mint-line)"
              className="cursor-grab active:cursor-grabbing"
            />
          </svg>
        )}
      </div>
      <span className="text-micro tabular-nums text-ink-3">{new Date(extent.hi).getUTCFullYear()}</span>
    </div>
  );
});
