import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { CheckCircle, Info, WarningCircle, X, type Icon } from "@phosphor-icons/react";
import { useApp } from "../store/app";
import { cn } from "../lib/cn";
import { Kbd } from "./controls";

export function Portal({ children }: { children: ReactNode }) {
  return createPortal(children, document.body);
}

// ---------------- context menu ----------------

export interface MenuItem {
  label: string;
  icon?: Icon;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  detail?: string;
  onSelect?: () => void;
}
export type MenuEntry = MenuItem | { section: string } | "sep";

export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuEntry[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ x: Math.min(x, window.innerWidth - r.width - 8), y: Math.min(y, window.innerHeight - r.height - 8) });
  }, [x, y]);

  // Callers often pass an inline onClose; reading it through a ref keeps the listeners bound once
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close.current();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    const blur = () => close.current();
    window.addEventListener("mousedown", down, true);
    window.addEventListener("keydown", key);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("mousedown", down, true);
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", blur);
    };
  }, []);

  return (
    <Portal>
      <motion.div
        ref={ref}
        role="menu"
        initial={{ opacity: 0, scale: 0.94, y: -4 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ type: "spring", stiffness: 600, damping: 34 }}
        style={{ left: pos.x, top: pos.y, transformOrigin: "top left" }}
        className="fixed z-[80] min-w-[220px] max-w-[320px] rounded-card p-1 floating"
        onContextMenu={(e) => e.preventDefault()}
      >
        {items.map((it, i) => {
          if (it === "sep") return <div key={i} className="my-1 h-px bg-wire" />;
          if ("section" in it)
            return (
              <div key={i} className="px-2.5 pb-1 pt-2 text-micro text-ink-3">
                {it.section}
              </div>
            );
          const I = it.icon;
          return (
            <button
              key={i}
              role="menuitem"
              disabled={it.disabled}
              onClick={() => {
                onClose();
                it.onSelect?.();
              }}
              className={cn(
                "flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-[7px] text-left text-body transition-colors disabled:opacity-40",
                it.danger ? "text-alarm hover:bg-[rgba(255,107,98,.1)]" : "text-ink hover:bg-plate-top"
              )}
            >
              {I ? <I size={15} className={it.danger ? "" : "text-ink-2"} /> : <span className="w-[15px]" />}
              <span className="min-w-0 flex-1 truncate">
                {it.label}
                {it.detail && <span className="ml-1.5 text-ink-3">{it.detail}</span>}
              </span>
              {it.hint && <Kbd>{it.hint}</Kbd>}
            </button>
          );
        })}
      </motion.div>
    </Portal>
  );
}

// ---------------- dialog ----------------

export function Dialog({
  open,
  onClose,
  children,
  width = 520,
  className,
  label,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  width?: number;
  className?: string;
  label: string;
}) {
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open, onClose]);
  return (
    <Portal>
      <AnimatePresence>
        {open && (
          <motion.div
            className="fixed inset-0 z-[70] flex items-start justify-center bg-black/55 pt-[12vh]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onMouseDown={(e) => e.target === e.currentTarget && onClose()}
          >
            <motion.div
              role="dialog"
              aria-label={label}
              aria-modal="true"
              initial={{ opacity: 0, scale: 0.96, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 6 }}
              transition={{ type: "spring", stiffness: 460, damping: 34 }}
              style={{ width }}
              className={cn("max-h-[76vh] overflow-hidden rounded-panel floating", className)}
            >
              {children}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </Portal>
  );
}

// ---------------- toasts ----------------

const TOAST_ICON: Record<string, Icon> = { neutral: Info, good: CheckCircle, bad: WarningCircle };

export function Toasts() {
  const toasts = useApp((s) => s.toasts);
  const dismiss = useApp((s) => s.dismissToast);
  return (
    <Portal>
      <div className="pointer-events-none fixed bottom-5 left-1/2 z-[90] flex w-[440px] -translate-x-1/2 flex-col items-center gap-2">
        <AnimatePresence initial={false}>
          {toasts.map((t) => {
            const I = TOAST_ICON[t.tone];
            return (
              <motion.div
                key={t.id}
                layout
                initial={{ opacity: 0, y: 16, scale: 0.94 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 8, scale: 0.96, transition: { duration: 0.15 } }}
                transition={{ type: "spring", stiffness: 520, damping: 36 }}
                className="pointer-events-auto flex w-full items-start gap-2.5 rounded-card px-3.5 py-2.5 text-body floating"
              >
                <I size={17} className={cn("mt-px flex-none", t.tone === "good" ? "text-mint" : t.tone === "bad" ? "text-alarm" : "text-ink-2")} weight="fill" />
                <span className="min-w-0 flex-1 text-ink">{t.text}</span>
                {t.action && (
                  <button
                    className="flex-none text-body font-[600] text-mint hover:underline"
                    onClick={() => {
                      t.action!.run();
                      dismiss(t.id);
                    }}
                  >
                    {t.action.label}
                  </button>
                )}
                <button aria-label="Dismiss" className="flex-none text-ink-3 hover:text-ink" onClick={() => dismiss(t.id)}>
                  <X size={14} />
                </button>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </Portal>
  );
}
