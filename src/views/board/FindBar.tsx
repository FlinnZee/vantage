import { memo, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Panel } from "@xyflow/react";
import { CaretDown, CaretUp, Eye, EyeSlash, MagnifyingGlass, X } from "@phosphor-icons/react";
import type { Entity, EntityType } from "../../engine/types";
import { ENTITY_TYPES } from "../../engine/types";
import { cn } from "../../lib/cn";
import { TYPE_META } from "../../lib/entity";
import { useApp } from "../../store/app";
import { IconButton } from "../../ui/controls";
import { hideOnBoard } from "./actions";
import { useBoardUI } from "./boardStore";

/** Everything the find bar looks at for one card, lower-cased. */
export function findText(e: Entity, tags: readonly string[] = []): string {
  return [e.label, e.value, TYPE_META[e.type].one, TYPE_META[e.type].many, e.method, ...(e.sources ?? []), ...tags, ...Object.values(e.props ?? {}), e.geo?.label]
    .filter(Boolean)
    .join("\n")
    .toLowerCase();
}

/** Cards that match a query and a set of types; null when there is nothing to match against. */
export function matchCards(entities: Entity[], tags: Record<string, string[]> | undefined, query: string, types: EntityType[]): Entity[] | null {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length && !types.length) return null;
  const typeSet = new Set(types);
  return entities.filter((e) => (!typeSet.size || typeSet.has(e.type)) && (!terms.length || terms.every((t) => findText(e, tags?.[e.id]).includes(t))));
}

/**
 * Find on this board: type to light the matching cards and dim the rest, narrow by type, and
 * step through the matches with Enter. Hidden cards are counted, not shown.
 */
function FindBarView() {
  const find = useBoardUI((s) => s.find);
  const entities = useApp((s) => s.doc.entities);
  const hidden = useApp((s) => s.doc.hidden);
  const tags = useApp((s) => s.doc.tags);
  const input = useRef<HTMLInputElement>(null);
  const [at, setAt] = useState(-1);

  const hiddenSet = useMemo(() => new Set(hidden ?? []), [hidden]);
  const all = useMemo(() => Object.values(entities), [entities]);
  const onBoard = useMemo(() => all.filter((e) => !hiddenSet.has(e.id)), [all, hiddenSet]);
  const typeCounts = useMemo(() => {
    const m = new Map<EntityType, number>();
    for (const e of onBoard) m.set(e.type, (m.get(e.type) ?? 0) + 1);
    return ENTITY_TYPES.filter((t) => m.has(t) || find.types.includes(t)).map((t) => ({ type: t, count: m.get(t) ?? 0 }));
  }, [onBoard, find.types]);

  const matches = useMemo(() => (find.open ? matchCards(onBoard, tags, find.query, find.types) : null), [find.open, onBoard, tags, find.query, find.types]);
  const hiddenMatches = useMemo(
    () => (find.open && hiddenSet.size ? (matchCards(all.filter((e) => hiddenSet.has(e.id)), tags, find.query, find.types) ?? []) : []),
    [find.open, all, hiddenSet, tags, find.query, find.types]
  );

  // what the board lights; a new set only when the matches change
  useEffect(() => {
    useBoardUI.setState({ hits: matches ? new Set(matches.map((e) => e.id)) : null });
    setAt(-1);
  }, [matches]);
  useEffect(() => () => useBoardUI.setState({ hits: null }), []);

  useEffect(() => {
    if (find.open) requestAnimationFrame(() => input.current?.select());
  }, [find.open]);

  const set = (patch: Partial<typeof find>) => useBoardUI.setState((s) => ({ find: { ...s.find, ...patch } }));
  const close = () => useBoardUI.setState({ find: { open: false, query: "", types: [] }, hits: null });

  /** Select the next (or previous) match; the board brings a card picked from outside into view. */
  const step = (dir: 1 | -1) => {
    if (!matches?.length) return;
    const next = (at + dir + matches.length) % matches.length;
    setAt(next);
    useApp.getState().select(matches[next].id);
  };

  return (
    <AnimatePresence>
      {find.open && (
        // below the row of the search pill, which sits in the middle of the same edge
        <Panel position="top-left" className="!mx-3.5 !mb-3.5 !mt-[60px]">
          <motion.div
            initial={{ opacity: 0, y: -8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ type: "spring", stiffness: 520, damping: 36 }}
            className="w-[340px] rounded-card floating"
            role="search"
            aria-label="Find on this board"
          >
            <div className="flex h-10 items-center gap-2 border-b border-wire pl-3 pr-1.5">
              <MagnifyingGlass size={14} className={cn("flex-none", matches?.length ? "text-mint" : "text-ink-3")} />
              <input
                ref={input}
                value={find.query}
                onChange={(e) => set({ query: e.target.value })}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
                    e.preventDefault();
                    input.current?.select();
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    step(e.shiftKey ? -1 : 1);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    close();
                  }
                }}
                placeholder="Find on this board"
                aria-label="Find on this board"
                spellCheck={false}
                autoComplete="off"
                className="min-w-0 flex-1 bg-transparent text-body text-ink outline-none placeholder:text-ink-3 focus-visible:outline-none"
              />
              <span className="flex-none text-micro tabular-nums text-ink-3" aria-live="polite">
                {matches == null ? "" : matches.length ? (at >= 0 ? `${at + 1} of ${matches.length}` : `${matches.length} found`) : "None found"}
              </span>
              <IconButton icon={CaretUp} label="Previous match" hint="Shift Enter" size={26} disabled={!matches?.length} onClick={() => step(-1)} className="disabled:opacity-35" />
              <IconButton icon={CaretDown} label="Next match" hint="Enter" size={26} disabled={!matches?.length} onClick={() => step(1)} className="disabled:opacity-35" />
              <IconButton icon={X} label="Close" hint="Esc" size={26} onClick={close} />
            </div>
            <div className="flex max-h-[148px] flex-wrap gap-1 overflow-y-auto p-2">
              {typeCounts.map(({ type, count }) => {
                const on = find.types.includes(type);
                const I = TYPE_META[type].icon;
                return (
                  <button
                    key={type}
                    type="button"
                    aria-pressed={on}
                    onClick={() => set({ types: on ? find.types.filter((t) => t !== type) : [...find.types, type] })}
                    className={cn(
                      "inline-flex h-6 items-center gap-1.5 rounded-[6px] border px-1.5 text-micro transition-colors duration-150",
                      on ? "border-mint-3 bg-[rgba(197,253,218,.08)] text-ink" : "border-wire text-ink-2 hover:border-wire-hi hover:text-ink"
                    )}
                  >
                    <I size={12} className={on ? "text-mint" : "text-ink-3"} weight={on ? "bold" : "regular"} />
                    {TYPE_META[type].many}
                    <span className={cn("tabular-nums", on ? "text-mint-2" : "text-ink-3")}>{count}</span>
                  </button>
                );
              })}
            </div>
            {(matches != null || hiddenMatches.length > 0) && (
              <div className="flex items-center gap-2 border-t border-wire px-3 py-2 text-micro text-ink-3">
                {hiddenMatches.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => useApp.getState().showOnBoard(hiddenMatches.map((e) => e.id))}
                    className="flex items-center gap-1 rounded-[6px] px-1 py-0.5 hover:text-ink"
                  >
                    <Eye size={12} />
                    {hiddenMatches.length === 1 ? "1 hidden card matches. Show it" : `${hiddenMatches.length} hidden cards match. Show them`}
                  </button>
                ) : (
                  <span>Matching cards stay lit.</span>
                )}
                <span className="flex-1" />
                {!!matches?.length && matches.length < onBoard.length && (
                  <button
                    type="button"
                    onClick={() => {
                      const keep = new Set(matches.map((e) => e.id));
                      hideOnBoard(onBoard.filter((e) => !keep.has(e.id)).map((e) => e.id));
                    }}
                    className="flex items-center gap-1 rounded-[6px] px-1 py-0.5 hover:text-ink"
                  >
                    <EyeSlash size={12} />
                    Hide the rest
                  </button>
                )}
              </div>
            )}
          </motion.div>
        </Panel>
      )}
    </AnimatePresence>
  );
}

export const FindBar = memo(FindBarView);
