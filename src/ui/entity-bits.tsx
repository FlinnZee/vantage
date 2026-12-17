import { motion } from "motion/react";
import type { Confidence, Entity, EntityType, Severity, SourceState } from "../engine/types";
import { cn } from "../lib/cn";
import { CONFIDENCE_META, SEVERITY_LABEL, TYPE_META, isAlarm } from "../lib/entity";

/** The rounded-square icon tile from the schematic. State decides the light, type decides the icon. */
export function TypeTile({
  type,
  size = 36,
  state = "idle",
  className,
}: {
  type: EntityType;
  size?: number;
  state?: "idle" | "seed" | "selected" | "alarm" | "muted";
  className?: string;
}) {
  const I = TYPE_META[type].icon;
  return (
    <span
      className={cn(
        "relative inline-flex flex-none items-center justify-center border transition-[box-shadow,border-color,background] duration-200",
        state === "seed" && "border-mint bg-[rgba(197,253,218,.1)] text-mint shadow-bloom",
        state === "selected" && "border-mint-2 bg-plate-top text-mint",
        state === "alarm" && "border-[rgba(255,107,98,.55)] bg-[rgba(255,107,98,.07)] text-alarm",
        state === "idle" && "border-wire-hi bg-plate-hi text-ink-2",
        state === "muted" && "border-wire bg-plate text-ink-3",
        className
      )}
      style={{ width: size, height: size, borderRadius: Math.max(6, size * 0.27) }}
    >
      <I size={Math.round(size * 0.5)} weight={state === "seed" ? "bold" : "regular"} />
    </span>
  );
}

export function tileState(e: Entity, selected: boolean): "seed" | "selected" | "alarm" | "idle" {
  if (selected) return "selected";
  if (e.seed) return "seed";
  if (isAlarm(e)) return "alarm";
  return "idle";
}

/** A junction square. Used for sources in a run and unexpanded leads. */
export function Joint({ state, size = 7, title }: { state?: SourceState | "lead"; size?: number; title?: string }) {
  const s =
    state === "done" || state === "empty"
      ? "done"
      : state === "running"
        ? "running"
        : state === "error" || state === "limited"
          ? "error"
          : state === "skipped"
            ? "skipped"
            : undefined;
  return (
    <span
      className="joint"
      data-state={s}
      title={title}
      style={{ width: size, height: size, opacity: state === "empty" ? 0.45 : undefined }}
    />
  );
}

const CONF_STYLE: Record<Confidence, string> = {
  confirmed: "text-mint border-[rgba(197,253,218,.35)] bg-[rgba(197,253,218,.07)]",
  likely: "text-ink-2 border-wire-hi bg-plate-hi",
  unverified: "text-ink-3 border-dashed border-wire-hi",
};

export function ConfidenceBadge({ value, compact }: { value?: Confidence; compact?: boolean }) {
  if (!value) return null;
  return (
    <span
      title={CONFIDENCE_META[value].explain}
      className={cn("inline-flex items-center gap-1 rounded-[6px] border px-1.5 text-micro font-[560]", compact ? "h-[17px]" : "h-5", CONF_STYLE[value])}
    >
      <span
        className="inline-block h-[5px] w-[5px] rounded-[1.5px]"
        style={{ background: value === "confirmed" ? "var(--mint)" : value === "likely" ? "var(--ink-2)" : "transparent", border: value === "unverified" ? "1px solid var(--ink-3)" : undefined }}
      />
      {CONFIDENCE_META[value].label}
    </span>
  );
}

export function SeverityPill({ value }: { value: Severity }) {
  return (
    <span
      className="inline-flex h-5 items-center gap-1.5 rounded-[6px] px-1.5 text-micro font-[600]"
      style={{ color: `var(--sev-${value})`, background: `color-mix(in srgb, var(--sev-${value}) 12%, transparent)` }}
    >
      <span className="h-[6px] w-[6px] rounded-[2px]" style={{ background: `var(--sev-${value})` }} />
      {SEVERITY_LABEL[value]}
    </span>
  );
}

/** Animated count that rolls when it changes — used by the run readout. */
export function RollingNumber({ value, className }: { value: number; className?: string }) {
  const digits = String(value).padStart(2, "0").split("");
  return (
    <span className={cn("inline-flex overflow-hidden tabular-nums", className)} aria-label={String(value)}>
      {digits.map((d, i) => (
        <span key={`${digits.length}-${i}`} className="relative inline-block" style={{ width: "0.62em" }}>
          <motion.span
            key={d}
            initial={{ y: "-100%", opacity: 0 }}
            animate={{ y: "0%", opacity: 1 }}
            transition={{ type: "spring", stiffness: 380, damping: 30 }}
            className="inline-block"
          >
            {d}
          </motion.span>
        </span>
      ))}
    </span>
  );
}
