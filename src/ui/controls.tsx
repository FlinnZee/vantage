import { forwardRef, useId, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { motion } from "motion/react";
import type { Icon } from "@phosphor-icons/react";
import { cn } from "../lib/cn";

type Tone = "primary" | "plain" | "quiet" | "danger";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: Tone;
  size?: "sm" | "md" | "lg";
  icon?: Icon;
  trailing?: ReactNode;
}

const TONES: Record<Tone, string> = {
  primary:
    "bg-mint text-mint-ink font-[620] hover:bg-[#d6ffe6] shadow-[0_0_0_1px_rgba(197,253,218,.6),0_8px_24px_-10px_rgba(78,139,95,.9)]",
  plain: "bg-plate-hi text-ink border border-wire hover:bg-plate-top hover:border-wire-hi",
  quiet: "text-ink-2 hover:text-ink hover:bg-plate-hi",
  danger: "text-alarm border border-[rgba(255,107,98,.3)] hover:bg-[rgba(255,107,98,.08)]",
};

const SIZES = {
  sm: "h-7 px-2.5 text-small gap-1.5 rounded-chip",
  md: "h-8 px-3 text-body gap-2 rounded-chip",
  lg: "h-10 px-4 text-lead gap-2 rounded-tile",
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { tone = "plain", size = "md", icon: I, trailing, className, children, ...rest },
  ref
) {
  return (
    <button
      ref={ref}
      className={cn(
        "inline-flex select-none items-center justify-center whitespace-nowrap transition-[background,border-color,color,transform] duration-150 ease-out active:scale-[0.97] disabled:pointer-events-none disabled:opacity-40",
        TONES[tone],
        SIZES[size],
        className
      )}
      {...rest}
    >
      {I && <I size={size === "lg" ? 17 : 15} weight={tone === "primary" ? "bold" : "regular"} />}
      {children}
      {trailing}
    </button>
  );
});

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: Icon;
  label: string;
  size?: number;
  active?: boolean;
  /** keyboard hint shown in the tooltip */
  hint?: string;
  tipSide?: "top" | "bottom" | "left" | "right";
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon: I, label, size = 30, active, hint, tipSide = "bottom", className, ...rest },
  ref
) {
  return (
    <Tip label={label} hint={hint} side={tipSide}>
      <button
        ref={ref}
        aria-label={label}
        aria-pressed={active}
        className={cn(
          "inline-flex items-center justify-center rounded-chip transition-colors duration-150",
          active ? "bg-plate-top text-mint" : "text-ink-2 hover:bg-plate-hi hover:text-ink",
          className
        )}
        style={{ width: size, height: size }}
        {...rest}
      >
        <I size={Math.round(size * 0.53)} weight={active ? "bold" : "regular"} />
      </button>
    </Tip>
  );
});

/** Lightweight tooltip. Pure CSS so it costs nothing on dense boards. */
export function Tip({
  label,
  hint,
  side = "bottom",
  children,
}: {
  label: string;
  hint?: string;
  side?: "top" | "bottom" | "left" | "right";
  children: ReactNode;
}) {
  const pos = {
    bottom: "top-full left-1/2 -translate-x-1/2 mt-2",
    top: "bottom-full left-1/2 -translate-x-1/2 mb-2",
    left: "right-full top-1/2 -translate-y-1/2 mr-2",
    right: "left-full top-1/2 -translate-y-1/2 ml-2",
  }[side];
  return (
    <span className="group/tip relative inline-flex">
      {children}
      <span
        role="tooltip"
        className={cn(
          "pointer-events-none absolute z-[60] flex items-center gap-2 whitespace-nowrap rounded-chip px-2 py-1 text-small text-ink opacity-0 transition-opacity delay-0 duration-100 group-hover/tip:opacity-100 group-hover/tip:delay-300 floating",
          pos
        )}
      >
        {label}
        {hint && <Kbd>{hint}</Kbd>}
      </span>
    </span>
  );
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[5px] border border-wire-hi bg-plate px-1 font-sans text-[10.5px] font-[560] text-ink-2",
        className
      )}
    >
      {children}
    </kbd>
  );
}

/** Segmented control with a sliding plate under the active option. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  size = "md",
  className,
  layoutKey,
  compact,
}: {
  value: T;
  options: { value: T; label: ReactNode; icon?: Icon; title?: string }[];
  onChange: (v: T) => void;
  size?: "sm" | "md";
  className?: string;
  /** unique per instance so indicators don't fly between controls */
  layoutKey?: string;
  /** Only the chosen option keeps its label; the rest show their icon, named on hover */
  compact?: boolean;
}) {
  const auto = useId();
  const lid = `seg-${layoutKey ?? auto}`;
  return (
    <div className={cn("relative inline-flex items-center rounded-tile border border-wire bg-slab p-[3px]", className)} role="tablist">
      {options.map((o) => {
        const active = o.value === value;
        const I = o.icon;
        const iconOnly = compact && !!I && !active;
        return (
          <button
            key={o.value}
            role="tab"
            aria-selected={active}
            aria-label={iconOnly && typeof o.label === "string" ? o.label : undefined}
            title={o.title ?? (iconOnly && typeof o.label === "string" ? o.label : undefined)}
            onClick={() => onChange(o.value)}
            className={cn(
              "relative z-10 inline-flex items-center gap-1.5 rounded-[7px] transition-colors duration-150",
              size === "sm" ? "h-6 px-2 text-small" : iconOnly ? "h-7 px-2 text-body" : "h-7 px-3 text-body",
              active ? "text-ink" : "text-ink-3 hover:text-ink-2"
            )}
          >
            {active && (
              <motion.span
                layoutId={lid}
                className="absolute inset-0 -z-10 rounded-[7px] border border-wire-hi bg-plate-top"
                transition={{ type: "spring", stiffness: 520, damping: 38 }}
              />
            )}
            {I && <I size={size === "sm" ? 13 : 15} weight={active ? "bold" : "regular"} />}
            {!iconOnly && o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Underline tabs for panels. */
export function Tabs<T extends string>({
  value,
  tabs,
  onChange,
  layoutKey,
  bare,
}: {
  value: T;
  tabs: { value: T; label: string; count?: number; alarm?: boolean }[];
  onChange: (v: T) => void;
  layoutKey: string;
  /** Leave the rule off, for a parent row that draws its own across its full width */
  bare?: boolean;
}) {
  return (
    <div className={cn("flex items-center gap-4 px-4", !bare && "border-b border-wire")} role="tablist">
      {tabs.map((t) => {
        const active = t.value === value;
        return (
          <button
            key={t.value}
            role="tab"
            aria-selected={active}
            onClick={() => onChange(t.value)}
            className={cn("relative flex h-10 items-center gap-1.5 text-body transition-colors", active ? "text-ink" : "text-ink-3 hover:text-ink-2")}
          >
            {t.label}
            {t.count != null && t.count > 0 && (
              <span className={cn("rounded-[5px] px-1 text-micro font-[600]", t.alarm ? "bg-[rgba(255,107,98,.14)] text-alarm" : "bg-plate-top text-ink-2")}>
                {t.count}
              </span>
            )}
            {active && (
              <motion.span
                layoutId={`tab-${layoutKey}`}
                className="absolute -bottom-px left-0 right-0 h-[2px] rounded-full bg-mint"
                transition={{ type: "spring", stiffness: 520, damping: 40 }}
              />
            )}
          </button>
        );
      })}
    </div>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-[20px] w-[34px] flex-none items-center rounded-full border transition-colors duration-200",
        checked ? "border-mint-3 bg-[rgba(197,253,218,.18)]" : "border-wire-hi bg-plate"
      )}
    >
      <motion.span
        layout
        transition={{ type: "spring", stiffness: 700, damping: 40 }}
        className={cn("block h-[14px] w-[14px] rounded-[4px]", checked ? "ml-[16px] bg-mint shadow-[0_0_10px_-1px_var(--mint-3)]" : "ml-[2px] bg-ink-3")}
      />
    </button>
  );
}

export const TextField = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { mono?: boolean }>(function TextField(
  { className, mono, ...rest },
  ref
) {
  return (
    <input
      ref={ref}
      spellCheck={false}
      className={cn(
        "h-8 w-full rounded-chip border border-wire bg-ground px-2.5 text-body text-ink placeholder:text-ink-4 transition-colors focus:border-mint-3 focus:outline-none",
        mono && "ident",
        className
      )}
      {...rest}
    />
  );
});
