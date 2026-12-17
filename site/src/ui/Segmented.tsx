// The app's segmented control, as a real radio group or tab list: arrow keys,
// Home and End move the choice, and only the chosen option is in the tab order.

import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@app/lib/cn";

export interface Option<T extends string> {
  value: T;
  label: ReactNode;
  /** text for assistive tech when the label is not plain text */
  name?: string;
  id?: string;
  controls?: string;
}

interface Props<T extends string> {
  role: "radiogroup" | "tablist";
  label: string;
  value: T;
  options: Option<T>[];
  onChange: (v: T) => void;
  size?: "sm" | "md";
  className?: string;
}

export function Segmented<T extends string>({ role, label, value, options, onChange, size = "md", className }: Props<T>) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const plate = useRef<HTMLSpanElement>(null);
  const index = Math.max(0, options.findIndex((o) => o.value === value));

  // the plate under the chosen option slides to it
  useLayoutEffect(() => {
    const move = () => {
      const b = refs.current[index];
      const el = plate.current;
      if (!b || !el) return;
      el.style.width = `${b.offsetWidth}px`;
      el.style.height = `${b.offsetHeight}px`;
      el.style.transform = `translate(${b.offsetLeft}px, ${b.offsetTop}px)`;
    };
    move();
    const ro = new ResizeObserver(move);
    refs.current.forEach((b) => b && ro.observe(b));
    return () => ro.disconnect();
  }, [index, options.length]);

  const move = (e: KeyboardEvent) => {
    const last = options.length - 1;
    const next =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? (index + 1) % options.length
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? (index - 1 + options.length) % options.length
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? last
              : -1;
    if (next < 0) return;
    e.preventDefault();
    onChange(options[next].value);
    refs.current[next]?.focus();
  };

  return (
    <div className={cn("seg", size === "sm" && "seg-sm", className)} role={role} aria-label={label} onKeyDown={move}>
      <span className="seg-plate" ref={plate} aria-hidden />
      {options.map((o, i) => {
        const on = i === index;
        return (
          <button
            key={o.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            id={o.id}
            type="button"
            role={role === "tablist" ? "tab" : "radio"}
            aria-selected={role === "tablist" ? on : undefined}
            aria-checked={role === "radiogroup" ? on : undefined}
            aria-controls={o.controls}
            aria-label={o.name}
            tabIndex={on ? 0 : -1}
            className="seg-opt"
            data-on={on || undefined}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
