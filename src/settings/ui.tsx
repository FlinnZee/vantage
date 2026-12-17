// Layout pieces shared by the settings sections.

import { useEffect, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import { Minus, Plus } from "@phosphor-icons/react";
import { cn } from "../lib/cn";

export function SectionHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="mb-7">
      <h2 className="display-soft text-h2 text-ink">{title}</h2>
      {children && <p className="mt-2 max-w-[60ch] text-body leading-[20px] text-ink-2">{children}</p>}
    </header>
  );
}

/** A setting: what it is on the left, the control on the right. */
export function Row({
  title,
  help,
  control,
  children,
  htmlFor,
  className,
}: {
  title: ReactNode;
  help?: ReactNode;
  control?: ReactNode;
  children?: ReactNode;
  htmlFor?: string;
  className?: string;
}) {
  return (
    <div className={cn("border-t border-wire py-4 first:border-t-0 first:pt-0", className)}>
      <div className="flex items-start gap-6">
        <div className="min-w-0 flex-1">
          {htmlFor ? (
            <label htmlFor={htmlFor} className="block text-body text-ink">
              {title}
            </label>
          ) : (
            <div className="text-body text-ink">{title}</div>
          )}
          {help && <div className="mt-1 max-w-[56ch] text-small leading-[17px] text-ink-3">{help}</div>}
        </div>
        {control && <div className="flex flex-none items-center pt-0.5">{control}</div>}
      </div>
      {children && <div className="mt-3">{children}</div>}
    </div>
  );
}

/** A plain block that groups rows, lit a little brighter than the sheet. */
export function Group({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("rounded-card border border-wire bg-plate px-4 py-4", className)}>{children}</div>;
}

/** Whole numbers with a stepper either side, clamped on blur. */
export function NumberField({
  id,
  value,
  onChange,
  min,
  max,
  step = 1,
  unit,
  disabled,
  label,
}: {
  id?: string;
  value: number;
  onChange: (n: number) => void;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  disabled?: boolean;
  label: string;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n / step) * step));
  const commit = (raw: string) => {
    const n = Number(raw.replace(/[^\d.]/g, ""));
    const next = Number.isFinite(n) && raw.trim() !== "" ? clamp(n) : value;
    setText(String(next));
    if (next !== value) onChange(next);
  };
  const bump = (dir: 1 | -1) => onChange(clamp(value + dir * step));
  const btn =
    "inline-flex h-full w-8 items-center justify-center text-ink-3 transition-colors hover:bg-plate-top hover:text-ink disabled:pointer-events-none disabled:opacity-30";
  return (
    <div className={cn("inline-flex items-center gap-2", disabled && "opacity-50")}>
      <div className="inline-flex h-8 items-stretch overflow-hidden rounded-chip border border-wire bg-ground focus-within:border-mint-3">
        <button type="button" className={btn} aria-label={`Less ${label}`} disabled={disabled || value <= min} onClick={() => bump(-1)}>
          <Minus size={12} weight="bold" />
        </button>
        <input
          id={id}
          type="text"
          inputMode="numeric"
          aria-label={label}
          disabled={disabled}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={(e) => commit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit((e.target as HTMLInputElement).value);
            if (e.key === "ArrowUp") {
              e.preventDefault();
              bump(1);
            }
            if (e.key === "ArrowDown") {
              e.preventDefault();
              bump(-1);
            }
          }}
          className="w-[58px] border-x border-wire bg-transparent text-center text-body tabular-nums text-ink outline-none focus-visible:outline-none"
        />
        <button type="button" className={btn} aria-label={`More ${label}`} disabled={disabled || value >= max} onClick={() => bump(1)}>
          <Plus size={12} weight="bold" />
        </button>
      </div>
      {unit && <span className="text-small text-ink-3">{unit}</span>}
    </div>
  );
}

/** Inline result line under a form: a lit check for success, red text for a problem. */
export function Feedback({ tone, children }: { tone: "good" | "bad" | "neutral"; children: ReactNode }) {
  return (
    <motion.p
      role={tone === "bad" ? "alert" : "status"}
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
      transition={{ type: "spring", stiffness: 500, damping: 34 }}
      className={cn("flex items-start gap-2 text-small", tone === "good" ? "text-mint" : tone === "bad" ? "text-alarm" : "text-ink-2")}
    >
      {tone === "good" && <span className="mt-[5px] h-[6px] w-[6px] flex-none rounded-[2px] bg-mint shadow-[0_0_8px_var(--mint-3)]" />}
      <span className="min-w-0">{children}</span>
    </motion.p>
  );
}

/** Turn an error from the engine into a sentence: it answers with JSON like {"detail": "..."}. */
export function readableError(e: unknown, fallback: string): string {
  const raw = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  if (!raw) return fallback;
  try {
    const d = JSON.parse(raw) as { detail?: unknown };
    if (typeof d.detail === "string") return d.detail;
    if (Array.isArray(d.detail) && d.detail[0] && typeof d.detail[0].msg === "string") return String(d.detail[0].msg);
  } catch {
    /* not JSON, use it as it is */
  }
  if (/Failed to fetch|NetworkError|Load failed/i.test(raw)) return "The lookup engine did not answer. It may be restarting.";
  return raw;
}
