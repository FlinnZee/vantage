// Shared input behaviour for the search hub and the compact search pill: type
// detection, a manual override, email completion, recent searches and validation.

import { useCallback, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import { CaretDown, Check, ClockCounterClockwise, EnvelopeSimple, MagicWand } from "@phosphor-icons/react";
import { SEARCHABLE, type EntityType, type InputKind } from "../../engine/types";
import { detectKind, emailCompletions, validate } from "../../lib/detect";
import { TYPE_META } from "../../lib/entity";
import { cn } from "../../lib/cn";
import { readLocalRaw, writeLocal } from "../../store/persist";
import { useApp } from "../../store/app";
import { ContextMenu, type MenuEntry } from "../../ui/overlays";

export interface Recent {
  value: string;
  kind: InputKind;
}

const RECENT_KEY = "recent"; // stored as vantage.recent
const KIND_MENU_W = 300;
const KIND_MENU_H = 352;
const RECENT_MAX = 8;

function readRecent(): Recent[] {
  try {
    const raw = JSON.parse(readLocalRaw(RECENT_KEY) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((r): r is Recent => !!r && typeof r === "object" && typeof (r as Recent).value === "string")
      .map((r) => ({ value: r.value, kind: (["auto", ...SEARCHABLE] as string[]).includes(r.kind) ? r.kind : "auto" }))
      .slice(0, RECENT_MAX);
  } catch {
    return [];
  }
}

function saveRecent(list: Recent[]) {
  writeLocal(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX)));
}

/** A search that was handed to the engine. */
export interface Started {
  runId: string;
  value: string;
  type: EntityType;
}

export interface Suggestion {
  value: string;
  kind: InputKind;
  from: "complete" | "recent";
}

export function useSearch() {
  const [value, setValueRaw] = useState("");
  const [kind, setKind] = useState<InputKind>("auto");
  const [touched, setTouched] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [recent, setRecent] = useState(readRecent);
  const [shake, setShake] = useState(0);

  const v = value.trim();
  const detected: EntityType | null = v ? detectKind(v) : null;
  const effective: EntityType | null = kind === "auto" ? detected : kind;
  const error = v && effective ? validate(effective, v) : null;

  const suggestions = useMemo<Suggestion[]>(() => {
    const out: Suggestion[] = emailCompletions(value).map((c) => ({ value: c, kind: "email", from: "complete" }));
    const q = value.trim().toLowerCase();
    for (const r of recent) {
      if (out.length >= RECENT_MAX) break;
      if (r.value.toLowerCase() === q) continue;
      if (!q || r.value.toLowerCase().includes(q)) out.push({ ...r, from: "recent" });
    }
    return out;
  }, [value, recent]);

  const setValue = useCallback((next: string) => {
    setValueRaw(next);
    setActive(-1);
    setListOpen(true);
  }, []);

  const remember = useCallback((r: Recent) => {
    setRecent((list) => {
      const next = [r, ...list.filter((x) => x.value.toLowerCase() !== r.value.toLowerCase())].slice(0, RECENT_MAX);
      saveRecent(next);
      return next;
    });
  }, []);

  /** Start a search. Returns what was started, or null when nothing was. */
  const submit = useCallback(
    (pick?: { value: string; kind: InputKind }): Started | null => {
      const val = (pick?.value ?? value).trim();
      const k = pick?.kind ?? kind;
      setTouched(true);
      setListOpen(false);
      if (!val) {
        setShake((n) => n + 1);
        return null;
      }
      const resolved = k === "auto" ? detectKind(val) : k;
      if (validate(resolved, val)) {
        if (pick) setValueRaw(val);
        setShake((n) => n + 1);
        return null;
      }
      const runId = useApp.getState().investigate(val, k);
      if (!runId) return null;
      remember({ value: val, kind: k });
      setTouched(false);
      setValueRaw(val);
      return { runId, value: val, type: resolved };
    },
    [value, kind, remember]
  );

  const reset = useCallback(() => {
    setValueRaw("");
    setKind("auto");
    setTouched(false);
    setActive(-1);
  }, []);

  /** Arrow keys walk the list, Tab accepts a completion, Enter runs, Escape closes or clears. */
  const onKeyDown = useCallback(
    (ev: KeyboardEvent<HTMLInputElement>, onRun: (started: Started) => void) => {
      const open = listOpen && suggestions.length > 0;
      if (ev.key === "ArrowDown" && suggestions.length) {
        ev.preventDefault();
        setListOpen(true);
        setActive((i) => (i + 1) % suggestions.length);
      } else if (ev.key === "ArrowUp" && suggestions.length) {
        ev.preventDefault();
        setListOpen(true);
        setActive((i) => (i <= 0 ? suggestions.length - 1 : i - 1));
      } else if (ev.key === "Tab" && open && suggestions[Math.max(0, active)]?.from === "complete") {
        ev.preventDefault();
        setValueRaw(suggestions[Math.max(0, active)].value);
        setActive(-1);
      } else if (ev.key === "Enter") {
        ev.preventDefault();
        const pick = open && active >= 0 ? suggestions[active] : undefined;
        const started = submit(pick);
        if (started) onRun(started);
      } else if (ev.key === "Escape") {
        if (open) {
          ev.preventDefault();
          ev.stopPropagation();
          setListOpen(false);
          setActive(-1);
        } else if (value) {
          ev.preventDefault();
          ev.stopPropagation();
          setValueRaw("");
        }
      }
    },
    [listOpen, suggestions, active, submit, value]
  );

  return {
    value,
    setValue,
    kind,
    setKind,
    detected,
    effective,
    error,
    showError: touched && !!error,
    suggestions,
    listOpen: listOpen && suggestions.length > 0,
    setListOpen,
    active,
    setActive,
    submit,
    reset,
    onKeyDown,
    shake,
  };
}

export type SearchState = ReturnType<typeof useSearch>;

/** The detected (or chosen) type, shown inside the input. Click to choose a type by hand. */
export function KindChip({ s, size = "md" }: { s: SearchState; size?: "sm" | "md" }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const ref = useRef<HTMLButtonElement>(null);
  const shown = s.kind === "auto" ? s.detected : s.kind;
  const I = shown ? TYPE_META[shown].icon : MagicWand;
  const label = shown ? TYPE_META[shown].one : "Auto";

  const items: MenuEntry[] = [
    {
      label: "Detect automatically",
      icon: s.kind === "auto" ? Check : MagicWand,
      detail: s.detected ? `reads as ${TYPE_META[s.detected].one.toLowerCase()}` : undefined,
      onSelect: () => s.setKind("auto"),
    },
    "sep",
    ...SEARCHABLE.map<MenuEntry>((k) => ({
      label: TYPE_META[k].one,
      icon: s.kind === k ? Check : TYPE_META[k].icon,
      detail: TYPE_META[k].hint,
      onSelect: () => s.setKind(k),
    })),
  ];

  return (
    <>
      <button
        ref={ref}
        type="button"
        aria-label={`Search type: ${label}. Change it`}
        aria-haspopup="menu"
        onClick={() => {
          const r = ref.current!.getBoundingClientRect();
          // open upward when there is no room below (the hub input sits low on the board)
          const below = window.innerHeight - r.bottom;
          setMenu({ x: r.right - KIND_MENU_W, y: below < KIND_MENU_H + 16 ? r.top - KIND_MENU_H - 6 : r.bottom + 6 });
        }}
        className={cn(
          "nodrag inline-flex flex-none items-center gap-1.5 rounded-chip border transition-colors duration-150",
          size === "sm" ? "h-6 px-1.5 text-micro" : "h-7 px-2 text-small",
          s.kind !== "auto"
            ? "border-mint-3 bg-[rgba(197,253,218,.08)] text-mint"
            : shown
              ? "border-[rgba(197,253,218,.28)] bg-[rgba(197,253,218,.05)] text-mint"
              : "border-wire-hi bg-plate text-ink-3 hover:text-ink-2"
        )}
      >
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={label}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ type: "spring", stiffness: 520, damping: 34 }}
            className="inline-flex items-center gap-1.5"
          >
            <I size={size === "sm" ? 12 : 13} weight={shown ? "bold" : "regular"} />
            {label}
          </motion.span>
        </AnimatePresence>
        <CaretDown size={10} className="opacity-60" />
      </button>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
    </>
  );
}

/** Completions and recent searches under the input. */
export function SuggestionList({ s, onRun, className }: { s: SearchState; onRun: (started: Started) => void; className?: string }) {
  return (
    <AnimatePresence>
      {s.listOpen && (
        <motion.ul
          role="listbox"
          aria-label="Suggestions"
          initial={{ opacity: 0, y: -6, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -4, scale: 0.98, transition: { duration: 0.12 } }}
          transition={{ type: "spring", stiffness: 560, damping: 36 }}
          className={cn("absolute left-0 right-0 top-[calc(100%+8px)] z-30 origin-top rounded-card p-1 floating", className)}
          onMouseDown={(e) => e.preventDefault()}
        >
          {s.suggestions.map((g, i) => {
            const k = g.kind === "auto" ? detectKind(g.value) : g.kind;
            const I = g.from === "complete" ? EnvelopeSimple : ClockCounterClockwise;
            return (
              <li
                key={`${g.from}:${g.value}`}
                role="option"
                aria-selected={i === s.active}
                onMouseEnter={() => s.setActive(i)}
                onClick={() => {
                  const started = s.submit(g);
                  if (started) onRun(started);
                }}
                className={cn(
                  "flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-[7px] text-body transition-colors",
                  i === s.active ? "bg-plate-top text-ink" : "text-ink-2"
                )}
              >
                <I size={14} className="flex-none text-ink-3" />
                <span className={cn("min-w-0 flex-1 truncate", k !== "name" && "ident")}>{g.value}</span>
                <span className="flex-none text-micro text-ink-3">{g.from === "complete" ? "Complete" : TYPE_META[k].one}</span>
              </li>
            );
          })}
        </motion.ul>
      )}
    </AnimatePresence>
  );
}
