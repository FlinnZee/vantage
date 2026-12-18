import { useEffect, useRef, useState } from "react";
import { GearSix, MagnifyingGlass, SidebarSimple } from "@phosphor-icons/react";
import { LogoMark } from "../brand/Logo";
import { isTauri } from "../engine/api";
import { flushBeforeClose, useApp } from "../store/app";
import { cn } from "../lib/cn";
import { IconButton, Kbd } from "../ui/controls";
import { TorChip } from "./TorChip";

const MOD = navigator.platform.toLowerCase().includes("mac") ? "⌘" : "Ctrl";

export function Titlebar() {
  const doc = useApp((s) => s.doc);
  const rename = useApp((s) => s.renameCase);
  const setPalette = useApp((s) => s.setPalette);
  const setSettings = useApp((s) => s.setSettings);
  const toggleRail = useApp((s) => s.toggleRail);
  const railOpen = useApp((s) => s.railOpen);
  const status = useApp((s) => s.backend.status);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(doc.name);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => setDraft(doc.name), [doc.name, doc.id]);
  useEffect(() => {
    if (editing) input.current?.select();
  }, [editing]);

  const commit = () => {
    setEditing(false);
    if (draft.trim() && draft !== doc.name) rename(doc.id, draft);
    else setDraft(doc.name);
  };

  return (
    <header data-tauri-drag-region className="relative z-30 flex h-[var(--titlebar-h)] flex-none items-center gap-2 pl-3 pr-0">
      <div className="flex items-center gap-2" data-tauri-drag-region>
        <LogoMark size={20} idle={status !== "online"} className="text-ink" />
        <IconButton icon={SidebarSimple} label={railOpen ? "Hide cases" : "Show cases"} hint={`${MOD} B`} size={26} tipSide="right" onClick={toggleRail} />
      </div>

      <nav className="flex min-w-0 items-center gap-1.5 text-body" data-tauri-drag-region aria-label="Breadcrumb">
        <span className="text-ink-3" data-tauri-drag-region>
          Cases
        </span>
        <span className="text-ink-4" data-tauri-drag-region>
          /
        </span>
        {editing ? (
          <input
            ref={input}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit();
              if (e.key === "Escape") {
                setDraft(doc.name);
                setEditing(false);
              }
            }}
            className="h-6 w-[260px] rounded-[6px] border border-mint-3 bg-ground px-1.5 text-body text-ink outline-none"
            aria-label="Case name"
          />
        ) : (
          <button
            onDoubleClick={() => !doc.demo && setEditing(true)}
            title={doc.demo ? "The demo case cannot be renamed" : "Double-click to rename"}
            className="max-w-[320px] truncate rounded-[6px] px-1 text-ink hover:bg-plate-hi"
          >
            {doc.name}
          </button>
        )}
        {doc.demo && <span className="rounded-[5px] border border-wire-hi px-1.5 text-micro text-ink-2">Demo</span>}
      </nav>

      <div className="h-full flex-1" data-tauri-drag-region />

      <button
        onClick={() => setPalette(true)}
        data-tour="palette"
        className="flex h-7 w-[300px] items-center gap-2 rounded-chip border border-wire bg-slab px-2.5 text-body text-ink-3 transition-colors hover:border-wire-hi hover:text-ink-2"
      >
        <MagnifyingGlass size={14} />
        <span className="flex-1 text-left">Search or run a command</span>
        <Kbd>{MOD} K</Kbd>
      </button>

      <TorChip />
      <div className="h-full w-6" data-tauri-drag-region />
      <IconButton icon={GearSix} label="Settings" hint={`${MOD} ,`} size={28} tipSide="left" onClick={() => setSettings(true)} />
      <WindowControls />
    </header>
  );
}

function WindowControls() {
  const [max, setMax] = useState(false);
  if (!isTauri()) return <div className="w-3" />;

  const win = async () => (await import("@tauri-apps/api/window")).getCurrentWindow();
  const btn = "flex h-[var(--titlebar-h)] w-[46px] items-center justify-center text-ink-2 transition-colors";

  return (
    <div className="ml-2 flex items-center">
      <button aria-label="Minimise" className={cn(btn, "hover:bg-plate-hi hover:text-ink")} onClick={async () => (await win()).minimize()}>
        <svg width="10" height="10" viewBox="0 0 10 10">
          <path d="M0 5.5h10" stroke="currentColor" strokeWidth="1" />
        </svg>
      </button>
      <button
        aria-label={max ? "Restore" : "Maximise"}
        className={cn(btn, "hover:bg-plate-hi hover:text-ink")}
        onClick={async () => {
          const w = await win();
          await w.toggleMaximize();
          setMax(await w.isMaximized());
        }}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1">
          {max ? (
            <>
              <rect x="0.5" y="2.5" width="7" height="7" rx="1" />
              <path d="M2.5 2.5V1.5a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-1" />
            </>
          ) : (
            <rect x="0.5" y="0.5" width="9" height="9" rx="1.5" />
          )}
        </svg>
      </button>
      <button
        aria-label="Close"
        className={cn(btn, "hover:bg-[#c42b1c] hover:text-white")}
        onClick={async () => {
          // App's close handler saves too; this still saves if that handler could not be registered
          await flushBeforeClose();
          await (await win()).close();
        }}
      >
        <svg width="10" height="10" viewBox="0 0 10 10">
          <path d="M0.5 0.5l9 9M9.5 0.5l-9 9" stroke="currentColor" strokeWidth="1" />
        </svg>
      </button>
    </div>
  );
}
