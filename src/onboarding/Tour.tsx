// The guided tour: coachmarks over the real workspace. A dimmed backdrop with a
// rounded cut-out that springs from target to target, a card beside it, and a
// 1px lead line ending in a joint where the card points.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useApp } from "../store/app";
import { cn } from "../lib/cn";
import { Button, Kbd } from "../ui/controls";
import { Portal } from "../ui/overlays";

const MOD = typeof navigator !== "undefined" && navigator.platform.toLowerCase().includes("mac") ? "⌘" : "Ctrl";

interface TourStep {
  id: string;
  title: string;
  body: ReactNode;
  find: () => HTMLElement | null;
  /** space around the target inside the cut-out */
  pad?: number;
}

const q = (sel: string) => document.querySelector<HTMLElement>(sel);

/** The board's search field (the big hub on an empty case, the pill otherwise), or any field on the stage. */
function searchTarget(): HTMLElement | null {
  const marked = q('[data-tour="search"]');
  if (marked) return marked;
  const input = q('[data-tour="stage"] input');
  return (input?.closest("label") as HTMLElement | null) ?? input;
}

const STEPS: TourStep[] = [
  {
    id: "search",
    title: "Search from here",
    body: "Type what you have, an email, a handle, a domain or a phone number, and press Enter. Results land on the board around it.",
    find: searchTarget,
    pad: 8,
  },
  {
    id: "views",
    title: "Five ways to look at a case",
    body: (
      <>
        Board for connections, Profile for a summary of the person, Globe for places, Timeline for dates and Table for everything in rows. Keys <Kbd>1</Kbd> to{" "}
        <Kbd>5</Kbd> switch between them.
      </>
    ),
    find: () => q('[data-tour="views"]'),
  },
  {
    id: "depth",
    title: "How far it follows leads",
    body: "Depth 1 looks up only what you typed. Depth 2 and 3 also follow what comes back, which finds more but takes longer and gets noisier.",
    find: () => q('[data-tour="depth"]'),
  },
  {
    id: "readout",
    title: "The live readout",
    body: "While a search runs, every small square here is one source. It lights mint when the source answers and turns red when it fails.",
    find: () => q('[data-tour="readout"]'),
  },
  {
    id: "inspector",
    title: "Details and findings",
    body: "Select anything to see where it came from, how sure Vantage is about it, and what was found. Findings are sorted by severity.",
    find: () => q('[data-tour="inspector"]'),
    pad: 0,
  },
  {
    id: "rail",
    title: "Your cases",
    body: "Every case is saved here, on this machine. Right-click one to rename it, duplicate it or save it as a file.",
    find: () => q('[data-tour="rail"]'),
    pad: 0,
  },
  {
    id: "palette",
    title: "Everything from the keyboard",
    body: (
      <>
        Press <Kbd>{MOD} K</Kbd> to find anything in the case, switch views or run any command without reaching for the mouse.
      </>
    ),
    find: () => q('[data-tour="palette"]'),
  },
  {
    id: "engine",
    title: "The lookup engine",
    body: "Lookups run from a small engine on this machine. Its square turns mint when it is ready and red if it stops answering.",
    find: () => q('[data-tour="engine"]'),
  },
];

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

function visibleRect(el: HTMLElement | null): DOMRect | null {
  if (!el || !el.isConnected) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 4 || r.height < 4) return null;
  if (r.right < 0 || r.bottom < 0 || r.left > window.innerWidth || r.top > window.innerHeight) return null;
  return r;
}

/** Next step at or after `from` (in direction `dir`) whose target is on screen. */
function findStep(from: number, dir: 1 | -1): number {
  for (let i = from; i >= 0 && i < STEPS.length; i += dir) if (visibleRect(STEPS[i].find())) return i;
  return -1;
}

const CARD_W = 340;
const GAP = 18;
const MARGIN = 14;

type Side = "below" | "above" | "right" | "left";

function placeCard(t: Box, cardH: number): { x: number; y: number; side: Side } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const tall = t.h > vh * 0.45;
  const clampX = (x: number) => Math.max(MARGIN, Math.min(vw - CARD_W - MARGIN, x));
  const clampY = (y: number) => Math.max(MARGIN, Math.min(vh - cardH - MARGIN, y));
  if (tall) {
    // tall panels: put the card beside them, level with their upper third
    const right = t.x + t.w + GAP;
    if (right + CARD_W + MARGIN <= vw) return { x: right, y: clampY(t.y + Math.min(120, t.h * 0.2)), side: "right" };
    return { x: Math.max(MARGIN, t.x - GAP - CARD_W), y: clampY(t.y + Math.min(120, t.h * 0.2)), side: "left" };
  }
  const below = t.y + t.h + GAP;
  if (below + cardH + MARGIN <= vh) return { x: clampX(t.x + t.w / 2 - CARD_W / 2), y: below, side: "below" };
  return { x: clampX(t.x + t.w / 2 - CARD_W / 2), y: Math.max(MARGIN, t.y - GAP - cardH), side: "above" };
}

export function Tour() {
  const endTour = useApp((s) => s.endTour);
  const reducePref = useApp((s) => s.prefs.reduceMotion);
  const [index, setIndex] = useState(-1);
  const [box, setBox] = useState<Box | null>(null);
  const [cardH, setCardH] = useState(160);
  const card = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const nextBtn = useRef<HTMLButtonElement>(null);

  // the intro is still fading out and the board may still be loading: give both a moment
  useEffect(() => {
    let tries = 0;
    let poll = 0;
    const start = window.setTimeout(() => {
      poll = window.setInterval(() => {
        const first = findStep(0, 1);
        if (first >= 0 || ++tries > 25) {
          window.clearInterval(poll);
          if (first >= 0) setIndex(first);
          else endTour();
        }
      }, 140);
    }, 420);
    return () => {
      window.clearTimeout(start);
      window.clearInterval(poll);
    };
  }, [endTour]);

  // follow the target while it moves (panels slide in, the window resizes)
  useLayoutEffect(() => {
    if (index < 0) return;
    const step = STEPS[index];
    const pad = step.pad ?? 6;
    let el = step.find();
    let frame = 0;
    const measure = () => {
      if (!el?.isConnected) el = step.find();
      const r = visibleRect(el);
      if (!r) return;
      setBox((prev) => {
        // keep the outline inside the window so tall panels do not lose their rounded ends
        const x = Math.max(4, r.left - pad);
        const y = Math.max(4, r.top - pad);
        const right = Math.min(window.innerWidth - 4, r.right + pad);
        const bottom = Math.min(window.innerHeight - 4, r.bottom + pad);
        const next = { x, y, w: right - x, h: bottom - y };
        if (prev && Math.abs(prev.x - next.x) < 0.5 && Math.abs(prev.y - next.y) < 0.5 && Math.abs(prev.w - next.w) < 0.5 && Math.abs(prev.h - next.h) < 0.5) return prev;
        return next;
      });
    };
    measure();
    // keep measuring through layout animations for a moment after the step changes
    const until = performance.now() + 900;
    const loop = () => {
      measure();
      if (performance.now() < until) frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    const ro = new ResizeObserver(measure);
    if (el) ro.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [index]);

  useLayoutEffect(() => {
    if (card.current) setCardH(card.current.offsetHeight);
  }, [index, box]);

  // the card only renders once its target has been measured, so wait for that before focusing it
  const shown = index >= 0 && !!box;
  useEffect(() => {
    if (shown) nextBtn.current?.focus({ preventScroll: true });
  }, [index, shown]);

  // the backdrop already blocks the pointer; keep the keyboard in the card too,
  // so Enter or Space can never fire something hidden behind it
  useEffect(() => {
    const guard = (e: FocusEvent) => {
      const root = dialog.current;
      if (root && e.target instanceof Node && !root.contains(e.target)) nextBtn.current?.focus({ preventScroll: true });
    };
    document.addEventListener("focusin", guard);
    return () => document.removeEventListener("focusin", guard);
  }, []);

  const onTrap = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab" || !card.current) return;
    const items = Array.from(card.current.querySelectorAll<HTMLElement>("button:not([disabled])"));
    if (!items.length) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    e.preventDefault();
    items[(at + (e.shiftKey ? -1 : 1) + items.length) % items.length].focus();
  };

  const next = useCallback(() => {
    const n = findStep(index + 1, 1);
    if (n < 0) endTour();
    else setIndex(n);
  }, [index, endTour]);

  const back = useCallback(() => {
    const p = findStep(index - 1, -1);
    if (p >= 0) setIndex(p);
  }, [index]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        endTour();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        e.stopImmediatePropagation();
        next();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopImmediatePropagation();
        back();
      } else if ((e.ctrlKey || e.metaKey) && e.key.length === 1) {
        // reaching for a shortcut (Ctrl K on the palette step, say) means they are ready: get out of the way
        endTour();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [next, back, endTour]);

  // the steps that can actually be shown right now, for the joints and the count
  const available = STEPS.map((s, i) => (visibleRect(s.find()) || i === index ? i : -1)).filter((i) => i >= 0);
  const position = available.indexOf(index);
  const isLast = index >= 0 && findStep(index + 1, 1) < 0;
  const hasBack = index >= 0 && findStep(index - 1, -1) >= 0;
  const step = index >= 0 ? STEPS[index] : null;

  const spring = reducePref ? { duration: 0 } : { type: "spring" as const, stiffness: 260, damping: 30 };
  const place = box ? placeCard(box, cardH) : null;

  // lead line: from the card's edge facing the target to the cut-out's edge
  let lead: { x1: number; y1: number; x2: number; y2: number } | null = null;
  if (box && place) {
    const cx = Math.max(place.x + 24, Math.min(place.x + CARD_W - 24, box.x + box.w / 2));
    const cy = Math.max(place.y + 24, Math.min(place.y + cardH - 24, box.y + Math.min(box.h / 2, 60)));
    if (place.side === "below") lead = { x1: cx, y1: place.y, x2: cx, y2: box.y + box.h };
    else if (place.side === "above") lead = { x1: cx, y1: place.y + cardH, x2: cx, y2: box.y };
    else if (place.side === "right") lead = { x1: place.x, y1: cy, x2: box.x + box.w, y2: cy };
    else lead = { x1: place.x + CARD_W, y1: cy, x2: box.x, y2: cy };
  }

  return (
    <Portal>
      <motion.div
        ref={dialog}
        onKeyDown={onTrap}
        className="fixed inset-0 z-[85]"
        initial={{ opacity: 0 }}
        animate={{ opacity: box ? 1 : 0 }}
        transition={{ duration: 0.3 }}
        role="dialog"
        aria-modal="true"
        data-onboarding
        aria-label="Tour of the workspace"
      >
        <svg width="100%" height="100%" className="absolute inset-0" aria-hidden>
          <defs>
            <mask id="tour-cut">
              <rect width="100%" height="100%" fill="#fff" />
              {box && <motion.rect initial={false} animate={{ x: box.x, y: box.y, width: box.w, height: box.h }} transition={spring} rx={14} fill="#000" />}
            </mask>
          </defs>
          <rect width="100%" height="100%" fill="rgba(6,6,6,0.66)" mask="url(#tour-cut)" />
          {box && (
            <>
              <motion.rect
                initial={false}
                animate={{ x: box.x - 3, y: box.y - 3, width: box.w + 6, height: box.h + 6 }}
                transition={spring}
                rx={17}
                fill="none"
                stroke="rgba(143,227,176,.16)"
                strokeWidth={6}
              />
              <motion.rect
                initial={false}
                animate={{ x: box.x, y: box.y, width: box.w, height: box.h }}
                transition={spring}
                rx={14}
                fill="none"
                stroke="rgba(197,253,218,.55)"
                strokeWidth={1}
              />
            </>
          )}
          {lead && (
            <>
              <motion.line initial={false} animate={lead} transition={spring} stroke="rgba(197,253,218,.45)" strokeWidth={1} />
              <motion.rect
                initial={false}
                animate={{ x: lead.x2 - 3.5, y: lead.y2 - 3.5 }}
                transition={spring}
                width={7}
                height={7}
                rx={2}
                fill="#c5fdda"
                style={{ filter: "drop-shadow(0 0 5px rgba(78,139,95,.9))" }}
              />
            </>
          )}
        </svg>

        {step && place && (
          <motion.div
            ref={card}
            className="absolute left-0 top-0 rounded-card p-4 floating"
            style={{ width: CARD_W }}
            initial={{ opacity: 0, x: place.x, y: place.y + 8, scale: 0.97 }}
            animate={{ opacity: 1, x: place.x, y: place.y, scale: 1 }}
            transition={spring}
          >
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={step.id}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: reducePref ? 0 : 0.16 }}
              >
                <h2 className="text-lead font-[620] text-ink">{step.title}</h2>
                <p className="mt-1.5 text-body leading-[20px] text-ink-2">{step.body}</p>
              </motion.div>
            </AnimatePresence>
            <div className="mt-4 flex items-center gap-2">
              <div className="flex items-center gap-[5px]" aria-label={`Step ${position + 1} of ${available.length}`}>
                {available.map((i, k) => (
                  <span
                    key={i}
                    className={cn("h-[6px] rounded-[2px] border transition-all duration-200", k === position ? "w-[14px]" : "w-[6px]")}
                    style={{
                      background: k <= position ? "var(--mint)" : "var(--ground)",
                      borderColor: k <= position ? "var(--mint)" : "var(--wire-hi)",
                    }}
                  />
                ))}
              </div>
              <div className="flex-1" />
              {!isLast && (
                <Button tone="quiet" size="sm" onClick={endTour}>
                  End tour
                </Button>
              )}
              {hasBack && (
                <Button tone="plain" size="sm" onClick={back}>
                  Back
                </Button>
              )}
              <Button ref={nextBtn} tone="primary" size="sm" onClick={next} className="min-w-[64px]">
                {isLast ? "Done" : "Next"}
              </Button>
            </div>
          </motion.div>
        )}
      </motion.div>
    </Portal>
  );
}
