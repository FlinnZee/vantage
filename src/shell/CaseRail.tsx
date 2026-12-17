import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Copy, DownloadSimple, FolderOpen, PencilSimple, Plus, Sparkle, Trash } from "@phosphor-icons/react";
import type { CaseMeta } from "../engine/types";
import { useApp } from "../store/app";
import { ago, plural } from "../lib/format";
import { cn } from "../lib/cn";
import { Button } from "../ui/controls";
import { ContextMenu, type MenuEntry } from "../ui/overlays";
import { TypeTile } from "../ui/entity-bits";
import { APP_VERSION } from "../version";
import { exportCaseFile, importCaseFile } from "../report/files";
import { confirmAsk, promptAsk } from "../ui/ask";

const MOD = navigator.platform.toLowerCase().includes("mac") ? "⌘" : "Ctrl";

export function CaseRail() {
  const open = useApp((s) => s.railOpen);
  const index = useApp((s) => s.index);
  const doc = useApp((s) => s.doc);
  const newCase = useApp((s) => s.newCase);
  const openDemo = useApp((s) => s.openDemo);
  const status = useApp((s) => s.backend.status);
  const sources = useApp((s) => s.backend.sources);
  const runs = useApp((s) => s.runs);
  const [menu, setMenu] = useState<{ x: number; y: number; meta: CaseMeta } | null>(null);

  // the open case is always listed, even before its first save
  const list = index.some((m) => m.id === doc.id)
    ? index
    : Object.keys(doc.entities).length
      ? [{ id: doc.id, name: doc.name, createdAt: doc.createdAt, updatedAt: doc.updatedAt, entityCount: Object.keys(doc.entities).length, findingCount: 0 } as CaseMeta, ...index]
      : index;
  const busy = new Set(Object.values(runs).filter((r) => r.status === "running").map((r) => r.caseId));
  const hasDemo = index.some((m) => m.demo);

  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.aside
          key="rail"
          initial={{ width: 0, opacity: 0 }}
          animate={{ width: 252, opacity: 1 }}
          exit={{ width: 0, opacity: 0 }}
          transition={{ type: "spring", stiffness: 420, damping: 40 }}
          className="flex flex-none flex-col overflow-hidden"
          data-tour="rail"
        >
          <div className="flex w-[252px] flex-1 flex-col pb-3 pl-3 pr-2">
            <div className="flex items-center justify-between pb-2 pt-1">
              <span className="px-1 text-small font-[600] text-ink-2">Cases</span>
              <div className="flex items-center gap-1">
                <Button tone="quiet" size="sm" icon={FolderOpen} onClick={() => void importCaseFile()} title="Open a .vantage case file">
                  Open
                </Button>
                <Button tone="plain" size="sm" icon={Plus} onClick={newCase} title={`New case (${MOD} N)`}>
                  New
                </Button>
              </div>
            </div>

            <div className="-mr-1 flex-1 overflow-y-auto pr-1">
              {list.length === 0 && (
                <div className="mt-6 px-2 text-small leading-relaxed text-ink-3">
                  Cases you work on are saved here, on this machine only. Search for something to start one.
                </div>
              )}
              <ul className="flex flex-col gap-0.5">
                {list.map((m) => (
                  <CaseRow
                    key={m.id}
                    meta={m}
                    active={m.id === doc.id}
                    busy={busy.has(m.id)}
                    onMenu={(x, y) => setMenu({ x, y, meta: m })}
                  />
                ))}
              </ul>
            </div>

            {!hasDemo && (
              <button
                onClick={() => void openDemo()}
                className="mb-2 flex items-center gap-2 rounded-tile border border-dashed border-wire-hi px-3 py-2.5 text-left text-small text-ink-2 transition-colors hover:border-mint-3 hover:text-ink"
              >
                <Sparkle size={15} className="text-mint-2" />
                <span>
                  Open the demo case
                  <span className="block text-micro text-ink-3">A sample investigation to explore</span>
                </span>
              </button>
            )}

            <div className="flex items-center gap-2.5 rounded-tile px-2 py-2 text-small" data-tour="engine">
              <span className="joint" data-state={status === "online" ? "done" : status === "booting" ? "running" : "error"} />
              <span className="flex-1 text-ink-2">
                {status === "online" ? `Engine ready with ${sources.length || "all"} sources` : status === "booting" ? "Starting the engine" : "Engine offline, retrying"}
              </span>
              <span className="text-micro text-ink-4">v{APP_VERSION}</span>
            </div>
          </div>

          {menu && <CaseMenu {...menu} onClose={() => setMenu(null)} />}
        </motion.aside>
      )}
    </AnimatePresence>
  );
}

function CaseRow({ meta, active, busy, onMenu }: { meta: CaseMeta; active: boolean; busy: boolean; onMenu: (x: number, y: number) => void }) {
  const openCase = useApp((s) => s.openCase);
  return (
    <li>
      <button
        onClick={() => void openCase(meta.id)}
        onContextMenu={(e) => {
          e.preventDefault();
          onMenu(e.clientX, e.clientY);
        }}
        className={cn(
          "group relative flex w-full items-center gap-2.5 rounded-tile px-2 py-[7px] text-left transition-colors",
          active ? "bg-plate-hi" : "hover:bg-plate"
        )}
      >
        {active && <motion.span layoutId="rail-active" className="absolute -left-[7px] top-1/2 h-[6px] w-[6px] -translate-y-1/2 rounded-[2px] bg-mint shadow-[0_0_10px_var(--mint-3)]" />}
        <TypeTile type={meta.seedType ?? "username"} size={28} state={active ? "selected" : "muted"} />
        <span className="min-w-0 flex-1">
          <span className={cn("block truncate text-body", active ? "text-ink" : "text-ink-2 group-hover:text-ink")}>{meta.name}</span>
          {/* one line that never wraps: the time gives way first, the counts stay whole */}
          <span className="flex items-center gap-2 overflow-hidden whitespace-nowrap text-micro text-ink-3">
            {busy ? <span className="flex-none text-mint-2">Running</span> : <span className="min-w-0 truncate">{ago(meta.updatedAt)}</span>}
            <span className="flex-none">{plural(meta.entityCount, "node")}</span>
            {meta.findingCount > 0 && <span className="flex-none text-alarm">{plural(meta.findingCount, "finding")}</span>}
          </span>
        </span>
      </button>
    </li>
  );
}

function CaseMenu({ x, y, meta, onClose }: { x: number; y: number; meta: CaseMeta; onClose: () => void }) {
  const s = useApp.getState();
  const items: MenuEntry[] = [
    { label: "Open", icon: FolderOpen, onSelect: () => void s.openCase(meta.id) },
    {
      label: "Rename",
      icon: PencilSimple,
      disabled: meta.demo,
      onSelect: async () => {
        const name = await promptAsk({ title: "Rename case", initial: meta.name, confirmLabel: "Rename" });
        if (name) s.renameCase(meta.id, name);
      },
    },
    { label: "Duplicate", icon: Copy, onSelect: () => void s.duplicateCase(meta.id) },
    { label: "Save as file", icon: DownloadSimple, onSelect: () => void exportCaseFile(meta.id) },
    "sep",
    {
      label: "Delete case",
      icon: Trash,
      danger: true,
      onSelect: async () => {
        const ok = await confirmAsk({ title: `Delete ${meta.name}?`, body: "The case and everything on its board are removed from this machine. This cannot be undone.", confirmLabel: "Delete case", danger: true });
        if (ok) void s.deleteCase(meta.id);
      },
    },
  ];
  return <ContextMenu x={x} y={y} items={items} onClose={onClose} />;
}

