// Small pieces shared by the three inspector tabs.

import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Check, Copy } from "@phosphor-icons/react";
import type { Entity, EntityType } from "../../engine/types";
import { cn } from "../../lib/cn";
import { openExternal } from "../../lib/pivot";
import { useApp } from "../../store/app";
import { writeClipboard } from "../../report/clipboard";

/** A titled block in the inspector, separated from the one above by a hairline. */
export function Section({
  title,
  count,
  aside,
  children,
  className,
  index = 0,
}: {
  title: string;
  count?: number;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
  /** position in the stack, staggers the entrance a touch */
  index?: number;
}) {
  return (
    <motion.section
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ type: "spring", stiffness: 420, damping: 36, delay: Math.min(index, 8) * 0.03 }}
      className={cn("border-t border-wire px-4 pb-4 pt-3.5", className)}
    >
      <header className="mb-2.5 flex h-5 items-center gap-2">
        <h3 className="text-small font-[600] text-ink-2">{title}</h3>
        {count != null && <span className="text-micro tabular-nums text-ink-3">{count}</span>}
        <span className="flex-1" />
        {aside}
      </header>
      {children}
    </motion.section>
  );
}

/** Copies a value and flips to a check for a moment. No toast: the check is the confirmation. */
export const CopyGlyph = memo(function CopyGlyph({
  value,
  what,
  size = 26,
  className,
}: {
  value: string;
  /** finishes "Copy …" for the accessible label */
  what: string;
  size?: number;
  className?: string;
}) {
  const [done, setDone] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const run = async () => {
    const ok = await writeClipboard(value);
    if (!ok) {
      useApp.getState().toast("The clipboard is not available here. Select the text and copy it by hand.", "bad");
      return;
    }
    setDone(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setDone(false), 1300);
  };

  return (
    <button
      type="button"
      aria-label={done ? "Copied" : `Copy ${what}`}
      title={done ? "Copied" : `Copy ${what}`}
      onClick={(e) => {
        e.stopPropagation();
        void run();
      }}
      className={cn(
        "relative inline-flex flex-none items-center justify-center overflow-hidden rounded-[7px] transition-colors duration-150",
        done ? "bg-[rgba(197,253,218,.1)] text-mint" : "text-ink-3 hover:bg-plate-top hover:text-ink",
        className,
      )}
      style={{ width: size, height: size }}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={done ? "done" : "copy"}
          initial={{ scale: 0.3, opacity: 0, rotate: done ? -30 : 0 }}
          animate={{ scale: 1, opacity: 1, rotate: 0 }}
          exit={{ scale: 0.3, opacity: 0 }}
          transition={{ type: "spring", stiffness: 700, damping: 26 }}
          className="inline-flex"
        >
          {done ? <Check size={Math.round(size * 0.52)} weight="bold" /> : <Copy size={Math.round(size * 0.52)} />}
        </motion.span>
      </AnimatePresence>
    </button>
  );
});

const URL_RE = /^https?:\/\/\S+$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// the IPv6 branch needs a colon, or plain words made of hex letters ("cafe", "added") would match
const IP_RE = /^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$|^(?=[0-9a-f]*:)[0-9a-f:]{3,39}$/i;
const HASH_RE = /^(0x)?[0-9a-f]{24,}$/i;
const HANDLE_RE = /^@[\w.-]{2,}$/;
const COORD_RE = /^-?\d{1,3}\.\d+,\s*-?\d{1,3}\.\d+$/;

export function isUrl(v: string): boolean {
  return URL_RE.test(v.trim());
}

/** Does this text read as an identifier (set in mono) rather than prose? */
export function looksLikeIdent(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const t = v.trim();
  return URL_RE.test(t) || EMAIL_RE.test(t) || IP_RE.test(t) || HASH_RE.test(t) || HANDLE_RE.test(t) || COORD_RE.test(t);
}

// types whose value is itself an identifier, so a label that just repeats it is set in mono
const IDENT_TYPES = new Set<EntityType>(["email", "username", "phone", "domain", "url", "ip", "crypto", "wallet", "discord"]);

/** Should this entity's label be set as an identifier? */
export function identLabel(e: Pick<Entity, "type" | "label" | "value">): boolean {
  if (looksLikeIdent(e.label)) return true;
  return IDENT_TYPES.has(e.type) && e.label.trim().toLowerCase() === e.value.trim().toLowerCase();
}

/** Is a run's label (what was searched or expanded) an identifier? */
export function runLabelIdent(label: string, entity?: Pick<Entity, "type" | "label" | "value">): boolean {
  if (entity) return identLabel(entity);
  return looksLikeIdent(label) || !/\s/.test(label.trim());
}

/** Turns `public_repos` into `Public repos`. */
export function humanKey(k: string): string {
  const s = k
    .replace(/[_-]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .trim()
    .toLowerCase();
  return s ? s[0].toUpperCase() + s.slice(1) : k;
}

/** Open a link in the system browser, and say so when it is refused. */
export async function openLink(url: string): Promise<void> {
  const ok = await openExternal(url);
  if (!ok) useApp.getState().toast("Vantage could not open that link. Copy it and paste it into your browser instead.", "bad");
}

/** Mint-lit counter used by the summary blocks. */
export function BigCount({ value, label, tone = "ink" }: { value: number; label: string; tone?: "ink" | "alarm" | "mint" }) {
  return (
    <div className="min-w-0">
      <div className={cn("display text-[30px] tabular-nums leading-none", tone === "alarm" ? "text-alarm" : tone === "mint" ? "text-mint" : "text-ink")}>
        {value}
      </div>
      <div className="mt-1.5 text-small text-ink-3">{label}</div>
    </div>
  );
}

/** One-line hint with its key, used where a panel has nothing better to show. */
export function HintRow({ keys, children }: { keys: string[]; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 py-1 text-small text-ink-2">
      <span className="flex w-[74px] flex-none items-center gap-1">
        {keys.map((k) => (
          <kbd
            key={k}
            className="inline-flex h-[19px] min-w-[19px] items-center justify-center rounded-[5px] border border-wire-hi bg-plate px-1 font-sans text-[10.5px] font-[560] text-ink-2"
          >
            {k}
          </kbd>
        ))}
      </span>
      <span className="min-w-0 flex-1">{children}</span>
    </div>
  );
}

export const MOD = typeof navigator !== "undefined" && navigator.platform.toLowerCase().includes("mac") ? "⌘" : "Ctrl";
