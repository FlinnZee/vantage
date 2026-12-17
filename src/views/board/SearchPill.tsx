import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { MagnifyingGlass, WarningCircle } from "@phosphor-icons/react";
import { cn } from "../../lib/cn";
import { Kbd } from "../../ui/controls";
import { KindChip, SuggestionList, useSearch, type Started } from "./search";

export interface SearchPillHandle {
  focus: () => void;
}

/** A compact search at the top of a board that already has results: adds another seed to the case. */
export const SearchPill = forwardRef<SearchPillHandle, { onRun: (runId: string) => void }>(function SearchPill({ onRun }, ref) {
  const s = useSearch();
  const [focused, setFocused] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const open = focused || !!s.value;
  const valid = !!s.value.trim() && !s.error;

  useImperativeHandle(ref, () => ({ focus: () => input.current?.focus() }), []);

  const run = (started: Started) => {
    s.reset();
    input.current?.blur();
    onRun(started.runId);
  };

  return (
    <div className="pointer-events-none absolute inset-x-0 top-3.5 z-10 flex justify-center px-4">
      <motion.div
        className="pointer-events-auto relative max-w-full"
        initial={{ opacity: 0, y: -8, width: 300 }}
        animate={{ opacity: 1, y: 0, width: open ? 470 : 300 }}
        transition={{ type: "spring", stiffness: 420, damping: 34 }}
        data-tour="search"
      >
        <motion.label
          key={s.shake}
          animate={s.shake ? { x: [0, -6, 5, -3, 0] } : undefined}
          transition={{ duration: 0.32 }}
          className={cn(
            "flex h-9 items-center gap-2 rounded-tile border pl-3 pr-1.5 floating transition-colors",
            s.showError ? "border-[rgba(255,107,98,.45)]" : open ? "border-wire-hi" : "border-wire"
          )}
        >
          <MagnifyingGlass size={14} className={cn("flex-none transition-colors", valid ? "text-mint" : "text-ink-3")} />
          <input
            ref={input}
            value={s.value}
            onChange={(e) => s.setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && !s.value && !s.listOpen) {
                input.current?.blur();
                return;
              }
              s.onKeyDown(e, run);
            }}
            onFocus={() => {
              setFocused(true);
              s.setListOpen(true);
            }}
            onBlur={() => {
              setFocused(false);
              s.setListOpen(false);
            }}
            placeholder="Add another seed to this case"
            aria-label="Add another seed to this case"
            spellCheck={false}
            autoComplete="off"
            className={cn("min-w-0 flex-1 bg-transparent text-body text-ink outline-none placeholder:text-ink-3", s.value && s.effective !== "name" && "ident")}
          />
          {!open && <Kbd className="mr-1">/</Kbd>}
          <AnimatePresence initial={false}>
            {open && (
              <motion.span initial={{ opacity: 0, scale: 0.85 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.85 }} className="flex-none">
                <KindChip s={s} size="sm" />
              </motion.span>
            )}
          </AnimatePresence>
        </motion.label>
        <SuggestionList s={s} onRun={run} />
        <AnimatePresence>
          {s.showError && !s.listOpen && (
            <motion.div
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="absolute left-0 right-0 top-[calc(100%+8px)] flex items-center gap-1.5 rounded-chip px-2.5 py-1.5 text-small text-alarm floating"
            >
              <WarningCircle size={13} weight="fill" />
              {s.error}
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    </div>
  );
});
