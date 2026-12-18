import { memo, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { CaretUp, Eye, EyeSlash } from "@phosphor-icons/react";
import { cn } from "../../lib/cn";
import { useApp } from "../../store/app";
import { TypeTile, tileState } from "../../ui/entity-bits";
import { useBoardUI } from "./boardStore";

/** How many cards are hidden on the board, with a way to bring them back, all or one by one. */
function HiddenChipView() {
  const hidden = useApp((s) => s.doc.hidden);
  const entities = useApp((s) => s.doc.entities);
  const dragging = useBoardUI((s) => s.dragging);
  const linking = useBoardUI((s) => !!s.linking);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const list = (hidden ?? []).map((id) => entities[id]).filter(Boolean);

  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", down, true);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("mousedown", down, true);
      window.removeEventListener("keydown", key, true);
    };
  }, [open]);

  useEffect(() => {
    if (!list.length) setOpen(false);
  }, [list.length]);

  return (
    // top right: the bottom edge belongs to messages, the dock and the overview map
    <div className="pointer-events-none absolute right-3.5 top-3.5 z-10 flex justify-end">
    <AnimatePresence>
      {list.length > 0 && !linking && (
        <motion.div
          ref={ref}
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: dragging ? 0.35 : 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={{ type: "spring", stiffness: 480, damping: 34 }}
          className="pointer-events-auto relative"
        >
          <AnimatePresence>
            {open && (
              <motion.ul
                initial={{ opacity: 0, y: -6, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ type: "spring", stiffness: 560, damping: 36 }}
                className="absolute right-0 top-[calc(100%+8px)] max-h-[280px] w-[300px] overflow-y-auto rounded-card p-1 floating"
                aria-label="Hidden cards"
              >
                {list.map((e) => (
                  <li key={e.id} className="flex items-center gap-2.5 rounded-[8px] py-1 pl-1.5 pr-1 hover:bg-plate-top">
                    <TypeTile type={e.type} size={22} state={tileState(e, false)} />
                    <span className="min-w-0 flex-1 truncate text-small text-ink-2">{e.label}</span>
                    <button
                      type="button"
                      onClick={() => useApp.getState().showOnBoard([e.id])}
                      className="flex h-6 flex-none items-center gap-1 rounded-[6px] px-1.5 text-micro text-ink-3 transition-colors hover:bg-plate-hi hover:text-ink"
                    >
                      <Eye size={12} />
                      Show
                    </button>
                  </li>
                ))}
              </motion.ul>
            )}
          </AnimatePresence>
          <div className="flex h-9 items-center gap-1 rounded-tile pl-3 pr-1 text-small text-ink-2 floating">
            <EyeSlash size={14} className="text-ink-3" />
            <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex h-7 items-center gap-1.5 rounded-[7px] px-1.5 hover:text-ink">
              {list.length === 1 ? "1 card hidden" : `${list.length} cards hidden`}
              <CaretUp size={11} className={cn("transition-transform", open && "rotate-180")} />
            </button>
            <button
              type="button"
              onClick={() => useApp.getState().showOnBoard("all")}
              className="h-7 rounded-[7px] border border-wire bg-plate-hi px-2.5 text-small text-ink transition-colors hover:border-wire-hi hover:bg-plate-top"
            >
              Show all
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
    </div>
  );
}

export const HiddenChip = memo(HiddenChipView);
