// Tags on the selected result: shown as chips, removable, and a field to add one with the
// case's other tags offered as you type.

import { memo, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Plus, X } from "@phosphor-icons/react";
import { cn } from "../../lib/cn";
import { useApp } from "../../store/app";
import { cleanTag, tagCounts, TAGS_PER_ENTITY } from "../../store/merge";

const NONE: string[] = [];

export const TagEditor = memo(function TagEditor({ id }: { id: string }) {
  const tags = useApp((s) => s.doc.tags?.[id] ?? NONE);
  const all = useApp((s) => s.doc.tags);
  const entities = useApp((s) => s.doc.entities);
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);

  const suggestions = useMemo(() => {
    const have = new Set(tags.map((t) => t.toLowerCase()));
    const q = text.trim().toLowerCase();
    return tagCounts({ tags: all, entities })
      .filter((t) => !have.has(t.tag.toLowerCase()) && (!q || t.tag.toLowerCase().includes(q)))
      .slice(0, 6);
  }, [all, entities, tags, text]);

  const add = (raw: string) => {
    const t = cleanTag(raw);
    if (t) useApp.getState().addTag([id], t);
    setText("");
    input.current?.focus();
  };
  const full = tags.length >= TAGS_PER_ENTITY;

  return (
    <div className="relative mt-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <AnimatePresence initial={false}>
          {tags.map((t) => (
            <motion.span
              key={t}
              layout
              initial={{ opacity: 0, scale: 0.85 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.85 }}
              transition={{ type: "spring", stiffness: 600, damping: 34 }}
              className="inline-flex h-[22px] max-w-full items-center gap-1 rounded-[6px] border border-wire-hi bg-plate-hi pl-1.5 pr-0.5 text-micro text-ink-2"
            >
              <span className="min-w-0 truncate">{t}</span>
              <button
                type="button"
                aria-label={`Remove the tag ${t}`}
                title="Remove tag"
                onClick={() => useApp.getState().removeTag([id], t)}
                className="inline-flex h-4 w-4 flex-none items-center justify-center rounded-[4px] text-ink-3 hover:bg-plate-top hover:text-ink"
              >
                <X size={10} weight="bold" />
              </button>
            </motion.span>
          ))}
        </AnimatePresence>
        {!adding && !full && (
          <button
            type="button"
            onClick={() => {
              setAdding(true);
              requestAnimationFrame(() => input.current?.focus());
            }}
            className="inline-flex h-[22px] items-center gap-1 rounded-[6px] border border-dashed border-wire-hi px-1.5 text-micro text-ink-3 transition-colors hover:border-ink-3 hover:text-ink-2"
          >
            <Plus size={10} weight="bold" />
            {tags.length ? "Tag" : "Add a tag"}
          </button>
        )}
      </div>
      {adding && (
        <div className="mt-1.5">
          <input
            ref={input}
            value={text}
            maxLength={64}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                add(text);
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setAdding(false);
                setText("");
              }
            }}
            onBlur={() => {
              // a click on a suggestion lands before the field lets go
              window.setTimeout(() => {
                if (document.activeElement !== input.current) {
                  if (text.trim()) add(text);
                  setAdding(false);
                }
              }, 120);
            }}
            placeholder="Type a tag and press Enter"
            aria-label="New tag"
            spellCheck={false}
            className="h-7 w-full rounded-chip border border-wire bg-ground px-2 text-small text-ink outline-none transition-colors placeholder:text-ink-4 focus:border-mint-3 focus:outline-none"
          />
          {suggestions.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {suggestions.map((s) => (
                <button
                  key={s.tag}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => add(s.tag)}
                  className={cn("inline-flex h-[20px] items-center gap-1 rounded-[5px] px-1.5 text-micro text-ink-3 transition-colors hover:bg-plate-hi hover:text-ink-2")}
                >
                  {s.tag}
                  <span className="tabular-nums text-ink-4">{s.count}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
