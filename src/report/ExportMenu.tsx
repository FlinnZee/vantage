import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { BracketsCurly, CopySimple, FileCsv, FileHtml, FilePng, FileSvg, Printer, ShareNetwork, type Icon } from "@phosphor-icons/react";
import { useApp } from "../store/app";
import { plural } from "../lib/format";
import { Portal } from "../ui/overlays";
import { copySummaryMarkdown, exportEntitiesCsv, exportGraphJson, exportGraphPng, exportGraphSvg, exportHtmlReport, printReport, saveCaseFile } from "./actions";

// The toolbar opens the menu 240px left of its button's right edge; line our own
// (wider) right edge up with the button instead.
const TOOLBAR_ANCHOR = 240;
const WIDTH = 312;

interface Item {
  id: string;
  icon: Icon;
  label: string;
  detail: string;
  run: () => Promise<void>;
}

const ITEMS: Item[] = [
  { id: "html", icon: FileHtml, label: "Report", detail: "One HTML file with everything in the case. Opens in any browser, offline.", run: exportHtmlReport },
  { id: "print", icon: Printer, label: "Print or save as PDF", detail: "The same report, laid out for paper.", run: printReport },
  { id: "case", icon: ShareNetwork, label: "Case file", detail: "A .vantage file someone can open in Vantage and keep working on.", run: saveCaseFile },
  { id: "csv", icon: FileCsv, label: "Entities as CSV", detail: "One row per result, for a spreadsheet.", run: exportEntitiesCsv },
  { id: "md", icon: CopySimple, label: "Copy summary", detail: "Markdown on the clipboard, ready for a ticket or a chat.", run: copySummaryMarkdown },
];

// the board itself, as drawn: a picture to paste somewhere, or the graph as data
const GRAPH: Item[] = [
  { id: "png", icon: FilePng, label: "PNG", detail: "The board as an image, at twice its size on screen.", run: exportGraphPng },
  { id: "svg", icon: FileSvg, label: "SVG", detail: "The board as a drawing that stays sharp at any size.", run: exportGraphSvg },
  { id: "json", icon: BracketsCurly, label: "JSON", detail: "Every result and link as a graph other tools can read.", run: exportGraphJson },
];

export function ExportMenu({ x, y, onClose }: { x: number; y: number; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const count = useApp((s) => Object.keys(s.doc.entities).length);
  const boardItems = useApp((s) => Object.keys(s.doc.images).length + Object.keys(s.doc.notes).length);
  const findings = useApp((s) => Object.values(s.doc.entities).reduce((n, e) => n + (e.findings?.length ?? 0), 0));
  const name = useApp((s) => s.doc.name);
  const [pos, setPos] = useState({ left: x + TOOLBAR_ANCHOR - WIDTH, top: y });
  const empty = count === 0;

  useLayoutEffect(() => {
    const h = ref.current?.getBoundingClientRect().height ?? 0;
    setPos({
      left: Math.max(8, Math.min(x + TOOLBAR_ANCHOR - WIDTH, window.innerWidth - WIDTH - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - h - 8)),
    });
  }, [x, y]);

  // The toolbar hands a fresh onClose on every render (and it re-renders all through a
  // run), so it is read through a ref: re-running this effect would yank focus back to
  // the first item mid-navigation.
  const closeRef = useRef(onClose);
  useLayoutEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const first = buttons.current.find((b) => b && !b.disabled);
    first?.focus({ preventScroll: true });
    const close = () => closeRef.current();
    const down = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    // when focus is somewhere else (an empty case leaves nothing to focus), Escape still closes
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !ref.current?.contains(document.activeElement)) close();
    };
    window.addEventListener("mousedown", down, true);
    window.addEventListener("keydown", key);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("mousedown", down, true);
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", close);
      if (before && document.contains(before)) before.focus({ preventScroll: true });
    };
  }, []);

  // close first: saving opens a native dialog, and the menu should not sit under it
  const run = (it: Item) => {
    onClose();
    void it.run();
  };

  return (
    <Portal>
      <motion.div
        ref={ref}
        role="menu"
        aria-label="Export"
        initial={{ opacity: 0, scale: 0.95, y: -6 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ type: "spring", stiffness: 560, damping: 34 }}
        style={{ left: pos.left, top: pos.top, width: WIDTH, transformOrigin: "top right" }}
        className="fixed z-[80] overflow-hidden rounded-card floating"
        onContextMenu={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            // stop here so the board does not also drop its selection
            e.preventDefault();
            e.stopPropagation();
            onClose();
            return;
          }
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
          e.preventDefault();
          const live = buttons.current.filter((b): b is HTMLButtonElement => !!b && !b.disabled);
          if (!live.length) return;
          const at = live.indexOf(document.activeElement as HTMLButtonElement);
          const next =
            e.key === "Home" ? 0 : e.key === "End" ? live.length - 1 : e.key === "ArrowDown" ? (at + 1) % live.length : (at - 1 + live.length) % live.length;
          live[next]?.focus();
        }}
      >
        <div className="border-b border-wire px-3.5 pb-2.5 pt-3">
          <div className="truncate text-body text-ink">{name}</div>
          <div className="text-small text-ink-3">{empty ? "Nothing to export yet" : `${plural(count, "result")}, ${plural(findings, "finding")}`}</div>
        </div>
        <div className="p-1">
          {ITEMS.map((it, i) => {
            const I = it.icon;
            return (
              <button
                key={it.id}
                ref={(el) => {
                  buttons.current[i] = el;
                }}
                type="button"
                role="menuitem"
                disabled={empty}
                onClick={() => run(it)}
                className="group flex w-full items-start gap-3 rounded-[10px] px-2.5 py-2 text-left outline-none transition-colors duration-100 hover:bg-plate-top focus-visible:bg-plate-top disabled:opacity-40"
              >
                <span className="mt-px inline-flex h-[30px] w-[30px] flex-none items-center justify-center rounded-[9px] border border-wire-hi bg-plate-hi text-ink-2 transition-colors group-hover:text-ink group-focus-visible:text-ink">
                  <I size={16} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-body text-ink">{it.label}</span>
                  <span className="block text-small leading-[16px] text-ink-3">{it.detail}</span>
                </span>
              </button>
            );
          })}
        </div>
        <div className="border-t border-wire px-3.5 pb-2.5 pt-2">
          <div className="mb-1.5 text-micro text-ink-3">The board</div>
          <div className="grid grid-cols-3 gap-1">
            {GRAPH.map((it, k) => {
              const I = it.icon;
              const i = ITEMS.length + k;
              return (
                <button
                  key={it.id}
                  ref={(el) => {
                    buttons.current[i] = el;
                  }}
                  type="button"
                  role="menuitem"
                  title={it.detail}
                  aria-label={`Board as ${it.label}. ${it.detail}`}
                  disabled={empty && !boardItems}
                  onClick={() => run(it)}
                  className="group flex h-9 items-center justify-center gap-1.5 rounded-[9px] border border-wire bg-plate-hi text-small text-ink-2 outline-none transition-colors duration-100 hover:border-wire-hi hover:bg-plate-top hover:text-ink focus-visible:border-wire-hi focus-visible:bg-plate-top focus-visible:text-ink disabled:opacity-40"
                >
                  <I size={15} className="text-ink-3 transition-colors group-hover:text-ink-2" />
                  {it.label}
                </button>
              );
            })}
          </div>
        </div>
        <p className="border-t border-wire px-3.5 py-2.5 text-micro leading-[15px] text-ink-3">
          {empty
            ? "Search for something first. Exports include everything on the board."
            : "Exports include everything on the board, notes too. Treat them as sensitive."}
        </p>
      </motion.div>
    </Portal>
  );
}
