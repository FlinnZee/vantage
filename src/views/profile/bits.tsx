// Small pieces shared by the Profile, Timeline and Table views.

import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion, useSpring, useTransform } from "motion/react";
import { Check, Copy } from "@phosphor-icons/react";
import type { EntityType } from "../../engine/types";
import { useApp } from "../../store/app";
import { cn } from "../../lib/cn";
import { TypeTile } from "../../ui/entity-bits";

/** Copy to the clipboard and say so. Falls back to a hidden textarea where the async API is blocked. */
export async function copyText(text: string, what = "Copied"): Promise<boolean> {
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    ta.remove();
  }
  const { toast } = useApp.getState();
  if (ok) toast(what, "good");
  else toast("The clipboard is not available here. Select the text and copy it by hand.", "bad");
  return ok;
}

/** Icon button that copies a value and flips to a check for a moment. */
export const CopyButton = memo(function CopyButton({
  value,
  what,
  size = 24,
  className,
}: {
  value: string;
  /** used in the toast and the accessible label, e.g. "email" */
  what: string;
  size?: number;
  className?: string;
}) {
  const [done, setDone] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      aria-label={`Copy ${what}`}
      title={`Copy ${what}`}
      onClick={(e) => {
        e.stopPropagation();
        void copyText(value, `Copied the ${what}`).then((ok) => {
          if (!ok) return;
          setDone(true);
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => setDone(false), 1400);
        });
      }}
      className={cn(
        "relative inline-flex flex-none items-center justify-center rounded-[6px] transition-colors",
        done ? "text-mint" : "text-ink-3 hover:bg-plate-top hover:text-ink",
        className
      )}
      style={{ width: size, height: size }}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={done ? "done" : "copy"}
          initial={{ scale: 0.4, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          exit={{ scale: 0.4, opacity: 0 }}
          transition={{ type: "spring", stiffness: 700, damping: 30 }}
          className="inline-flex"
        >
          {done ? <Check size={Math.round(size * 0.55)} weight="bold" /> : <Copy size={Math.round(size * 0.55)} />}
        </motion.span>
      </AnimatePresence>
    </button>
  );
});

/**
 * Size of an element, kept current with a ResizeObserver. Returns a callback ref
 * so it also works for elements that mount later (after an empty state).
 */
export function useSize<T extends HTMLElement>(): [(el: T | null) => void, { width: number; height: number }] {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: T | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!el) return;
    setSize({ width: el.clientWidth, height: el.clientHeight });
    const ro = new ResizeObserver(([entry]) => {
      const width = Math.round(entry.contentRect.width);
      const height = Math.round(entry.contentRect.height);
      setSize((s) => (s.width === width && s.height === height ? s : { width, height }));
    });
    ro.observe(el);
    observer.current = ro;
  }, []);
  useEffect(() => () => observer.current?.disconnect(), []);
  return [ref, size];
}

/** Width of an element; see useSize. */
export function useWidth<T extends HTMLElement>(): [(el: T | null) => void, number] {
  const [ref, size] = useSize<T>();
  return [ref, size.width];
}

/**
 * The first picture in a list that actually loads. Avatars come from many hosts
 * and some are refused (by the app's content policy or the host itself), so a
 * failure moves on to the next candidate instead of leaving a broken image.
 */
export function usePicture(sources: string[]): [string | null, () => void] {
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const src = sources.find((s) => !failed.has(s)) ?? null;
  const fail = useCallback(() => {
    if (src) setFailed((f) => new Set(f).add(src));
  }, [src]);
  return [src, fail];
}

/** A number that springs up from zero the first time it shows, then follows changes. */
export function CountUp({ value, className }: { value: number; className?: string }) {
  const systemReduce = useReducedMotion();
  const prefReduce = useApp((s) => s.prefs.reduceMotion);
  const still = !!systemReduce || prefReduce;
  const spring = useSpring(still ? value : 0, { stiffness: 110, damping: 22, mass: 0.9 });
  const shown = useTransform(spring, (v) => Math.round(v).toString());
  useEffect(() => {
    if (still) spring.jump(value);
    else spring.set(value);
  }, [spring, value, still]);
  return (
    <motion.span className={cn("tabular-nums", className)} aria-label={String(value)}>
      {shown}
    </motion.span>
  );
}

/** Plain section heading. Sentence case, no eyebrow. */
export function SectionTitle({ children, count, right, className }: { children: ReactNode; count?: number; right?: ReactNode; className?: string }) {
  return (
    <div className={cn("mb-3 flex items-baseline gap-2", className)}>
      <h3 className="text-body font-[620] text-ink">{children}</h3>
      {count != null && <span className="text-small tabular-nums text-ink-3">{count}</span>}
      <span className="h-px flex-1 translate-y-[-3px] bg-wire" />
      {right}
    </div>
  );
}

/**
 * Empty state shared by the three views: a small schematic of what would be here,
 * drawn with the same tiles and joints as the board, and one clear next step.
 */
export function EmptyStage({
  types,
  title,
  children,
  actions,
}: {
  types: [EntityType, EntityType, EntityType];
  title: string;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="relative flex h-full w-full items-center justify-center overflow-hidden">
      <div className="dot-field dot-field-fade pointer-events-none absolute inset-0" />
      <div className="relative flex max-w-[460px] flex-col items-center px-8 text-center">
        <svg width="236" height="92" viewBox="0 0 236 92" className="mb-7 overflow-visible" aria-hidden="true">
          <motion.path
            d="M 46 46 H 96 M 140 46 H 190"
            stroke="var(--wire-hi)"
            strokeWidth="1"
            fill="none"
            initial={{ pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 0.9, ease: [0.16, 1, 0.3, 1], delay: 0.15 }}
          />
          {[71, 165].map((x, i) => (
            <motion.rect
              key={x}
              x={x - 3.5}
              y={42.5}
              width="7"
              height="7"
              rx="2"
              fill="var(--ground)"
              stroke="var(--wire-hi)"
              initial={{ opacity: 0, scale: 0 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ type: "spring", stiffness: 500, damping: 20, delay: 0.55 + i * 0.12 }}
              style={{ transformOrigin: `${x}px 46px` }}
            />
          ))}
          {types.map((t, i) => (
            <foreignObject key={t} x={[2, 96, 190][i]} y={i === 1 ? 2 : 24} width={i === 1 ? 44 : 44} height={i === 1 ? 88 : 44} className="overflow-visible">
              <motion.div
                initial={{ opacity: 0, y: 8, scale: 0.8 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{ type: "spring", stiffness: 420, damping: 22, delay: 0.08 * i }}
                className="flex h-full items-center justify-center"
              >
                <TypeTile type={t} size={i === 1 ? 44 : 34} state="muted" className={i === 1 ? "border-dashed" : undefined} />
              </motion.div>
            </foreignObject>
          ))}
        </svg>
        <h2 className="display-soft text-h2 text-ink">{title}</h2>
        <div className="mt-2.5 text-lead text-ink-2">{children}</div>
        {actions && <div className="mt-6 flex items-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}
