import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Handle, Position, useViewportStore, type NodeProps } from "@xyflow/react";
import { NotePencil, Trash } from "@phosphor-icons/react";
import { cn } from "../../lib/cn";
import { ago } from "../../lib/format";
import { useApp } from "../../store/app";
import { takeFreshNode, useBoardUI } from "./boardStore";
import { LOD_ZOOM, type NoteNodeT } from "./types";

const SAVE_MS = 400;

/** What a note says when zoomed out: its first few words. */
export function noteFarText(text: string): string {
  const t = text.trim();
  return t ? t.split(/\s+/).slice(0, 6).join(" ") : "Empty note";
}

function NoteNodeView({ id, data, dragging }: NodeProps<NoteNodeT>) {
  const note = data.note;
  // writes go to the case this note is in, also the ones that land after another case is opened.
  // It comes from the board: a duplicated case has the same note ids, so this node can be kept
  // on and shown the copy's note when the copy is opened.
  const caseId = data.caseId;
  const [text, setText] = useState(note.text);
  const [fresh] = useState(() => takeFreshNode(id));
  const dim = useBoardUI((s) => s.focus != null);
  const far = useViewportStore((s) => s.transform[2] < LOD_ZOOM);
  const place = useBoardUI((s) => s.labels.get(id));
  const area = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const editing = useRef(false);

  // follow outside changes (undo, another window, the same note in another case) unless the person is typing
  useEffect(() => {
    if (!editing.current) setText(note.text);
  }, [note.text, caseId]);

  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text, far]);

  // a note made a moment ago by the person is ready to type into
  const wantsFocus = useRef(fresh && !note.text);
  useEffect(() => {
    // the text box only exists up close; focus it as soon as it does
    if (!wantsFocus.current || far) return;
    const raf = requestAnimationFrame(() => {
      if (!area.current) return;
      area.current.focus({ preventScroll: true });
      wantsFocus.current = false;
    });
    return () => cancelAnimationFrame(raf);
  }, [far]);

  // flush a pending edit if the board unmounts mid-sentence, or the node moves on to another case
  const pending = useRef<string | null>(null);
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      if (pending.current != null) useApp.getState().updateNote(id, { text: pending.current }, caseId);
      // written once: the node may live on for another case
      pending.current = null;
    },
    [id, caseId]
  );

  const save = (v: string) => {
    window.clearTimeout(timer.current);
    pending.current = null;
    if (v !== note.text) useApp.getState().updateNote(id, { text: v }, caseId);
  };

  const remove = () => {
    const s = useApp.getState();
    const { x, y } = note;
    const kept = text;
    s.removeNote(id, caseId);
    if (kept.trim()) s.toast("Note deleted", "neutral", { label: "Undo", run: () => useApp.getState().addNote(x, y, kept, caseId) });
  };

  return (
    <div className={cn("vn group/note", fresh && "vn-pop")} data-dim={dim || undefined} style={{ "--w": `${note.w ?? 236}px` } as CSSProperties}>
      <Handle type="target" position={Position.Top} className="vn-handle" isConnectable={false} />
      <Handle type="source" position={Position.Bottom} className="vn-handle" isConnectable={false} />
      {far ? (
        <div className="vn-body vn-far" style={{ "--t": "46px", "--r": "12px" } as CSSProperties}>
          <div className="vn-far-tile vn-far-note flex items-center justify-center text-ink-3">
            <NotePencil size={22} />
          </div>
          <div className="vn-far-label" data-place={place}>
            {noteFarText(text)}
          </div>
        </div>
      ) : (
        <div className="vn-body vn-note">
          <div className="flex h-8 items-center gap-2 pl-3 pr-1.5">
            <NotePencil size={13} className="text-ink-3" />
            <span className="text-micro text-ink-3">Note, {ago(note.createdAt)}</span>
            <span className="flex-1" />
            {!dragging && (
              <button
                type="button"
                aria-label="Delete note"
                title="Delete note"
                onClick={remove}
                className="nodrag flex h-6 w-6 items-center justify-center rounded-[6px] text-ink-3 opacity-0 transition-opacity hover:bg-plate-top hover:text-alarm focus-visible:opacity-100 group-hover/note:opacity-100"
              >
                <Trash size={13} />
              </button>
            )}
          </div>
          <textarea
            ref={area}
            rows={2}
            value={text}
            spellCheck
            aria-label="Note text"
            placeholder="Write down what this means or what to check next"
            className="nodrag block px-3 pb-3 text-body leading-[20px] text-ink-2 placeholder:text-ink-4"
            onFocus={() => {
              editing.current = true;
            }}
            onChange={(ev) => {
              const v = ev.target.value;
              setText(v);
              pending.current = v;
              window.clearTimeout(timer.current);
              timer.current = window.setTimeout(() => save(v), SAVE_MS);
            }}
            onBlur={() => {
              editing.current = false;
              save(text);
            }}
            onKeyDown={(ev) => {
              if (ev.key === "Escape") (ev.target as HTMLTextAreaElement).blur();
              ev.stopPropagation();
            }}
          />
        </div>
      )}
    </div>
  );
}

export const NoteNode = memo(NoteNodeView);
