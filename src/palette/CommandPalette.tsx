import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Command, defaultFilter } from "cmdk";
import {
  ArrowCounterClockwise,
  ArrowsClockwise,
  BracketsCurly,
  Clock,
  CopySimple,
  DownloadSimple,
  Eraser,
  Eye,
  FileHtml,
  FilePng,
  FileSvg,
  FolderOpen,
  GearSix,
  GlobeHemisphereWest,
  Graph,
  IdentificationCard,
  MagnifyingGlass,
  PlayCircle,
  Plus,
  Printer,
  SidebarSimple,
  Sparkle,
  Table,
  type Icon,
} from "@phosphor-icons/react";
import { SEARCHABLE, type Entity, type EntityType } from "../engine/types";
import { useApp, type View } from "../store/app";
import { cn } from "../lib/cn";
import { detectKind, validate } from "../lib/detect";
import { TYPE_META, isIdentType } from "../lib/entity";
import { ago, plural } from "../lib/format";
import { Kbd } from "../ui/controls";
import { Portal } from "../ui/overlays";
import { TypeTile, tileState } from "../ui/entity-bits";
import { importCaseFile } from "../report/files";
import { copySummaryMarkdown, exportGraphJson, exportGraphPng, exportGraphSvg, exportHtmlReport, printReport, saveCaseFile } from "../report/actions";
import { openSettings } from "../settings/nav";
import { openFind } from "../views/board/boardStore";
import { cleanAnyPhoto } from "../views/board/media/photoActions";
import { rowScore } from "./match";

const MOD = navigator.platform.toLowerCase().includes("mac") ? "⌘" : "Ctrl";

const LIST_MAX = 408;

// Kinds the detector is sure about. A bare word also passes as a username, so
// those searches go below matching commands instead of hijacking the top row.
const STRONG: EntityType[] = ["email", "ip", "domain", "phone", "crypto", "discord"];

type GroupId = "search" | "goto" | "entities" | "cases" | "actions";

const GROUP_TITLE: Record<GroupId, string> = {
  search: "Search",
  goto: "Go to",
  entities: "In this case",
  cases: "Cases",
  actions: "Actions",
};

interface PItem {
  id: string;
  group: GroupId;
  label: ReactNode;
  /** what the filter matches against */
  text: string;
  keywords?: string[];
  detail?: ReactNode;
  icon: ReactNode;
  keys?: string[];
  run: () => void;
  score?: number;
}

export function CommandPalette() {
  const open = useApp((s) => s.paletteOpen);
  return (
    <Portal>
      <AnimatePresence>{open && <Surface key="palette" />}</AnimatePresence>
    </Portal>
  );
}

function Glyph({ icon: I, tone = "plain" }: { icon: Icon; tone?: "plain" | "mint" }) {
  return (
    <span
      className={cn(
        "inline-flex h-[26px] w-[26px] flex-none items-center justify-center rounded-[8px] border",
        tone === "mint" ? "border-mint-3 bg-[rgba(197,253,218,.1)] text-mint" : "border-wire-hi bg-plate-hi text-ink-2",
      )}
    >
      <I size={14} weight={tone === "mint" ? "bold" : "regular"} />
    </span>
  );
}

const VIEWS: { view: View; label: string; icon: Icon; key: string }[] = [
  { view: "board", label: "Board", icon: Graph, key: "1" },
  { view: "profile", label: "Profile", icon: IdentificationCard, key: "2" },
  { view: "globe", label: "Globe", icon: GlobeHemisphereWest, key: "3" },
  { view: "timeline", label: "Timeline", icon: Clock, key: "4" },
  { view: "table", label: "Table", icon: Table, key: "5" },
];

function Surface() {
  const [q, setQ] = useState("");
  const [value, setValue] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [listHeight, setListHeight] = useState(0);
  // narrow picks: a run streaming into the case should not rebuild every row
  const entities = useApp((s) => s.doc.entities);
  const docId = useApp((s) => s.doc.id);
  const docDemo = useApp((s) => !!s.doc.demo);
  const index = useApp((s) => s.index);
  const view = useApp((s) => s.view);
  const status = useApp((s) => s.backend.status);
  const railOpen = useApp((s) => s.railOpen);
  const inspectorOpen = useApp((s) => s.inspector.open);
  const hasDemo = useApp((s) => s.index.some((m) => m.demo));
  const hiddenCount = useApp((s) => s.doc.hidden?.length ?? 0);

  // the list springs to the height of what it holds instead of leaving an empty box
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    setListHeight(el.offsetHeight);
    const ro = new ResizeObserver(() => setListHeight(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // put focus back where it was when the palette closes
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    return () => {
      if (before && document.contains(before)) before.focus({ preventScroll: true });
    };
  }, []);

  const close = () => useApp.getState().setPalette(false);
  // stable, so the memoised rows only redraw when their own selection changes
  const runItem = useCallback((it: PItem) => {
    useApp.getState().setPalette(false);
    it.run();
  }, []);

  const trimmed = q.trim();
  const detected = trimmed ? detectKind(trimmed) : null;
  const detectedOk = !!detected && validate(detected, trimmed) === null && trimmed.length >= 2;
  const strong = detectedOk && STRONG.includes(detected!);

  // ---------- everything that can be listed ----------
  const base = useMemo(() => {
    const goto: PItem[] = VIEWS.map((v) => ({
      id: `goto:${v.view}`,
      group: "goto",
      label: v.label,
      text: `${v.label} view`,
      keywords: ["view", "switch", "show"],
      icon: <Glyph icon={v.icon} tone={view === v.view ? "mint" : "plain"} />,
      detail: view === v.view ? "Showing now" : undefined,
      keys: [v.key],
      run: () => useApp.getState().setView(v.view),
    }));

    const s = () => useApp.getState();
    const actions: PItem[] = [
      {
        id: "act:new",
        group: "actions",
        label: "New case",
        text: "New case",
        keywords: ["create", "blank", "start"],
        icon: <Glyph icon={Plus} />,
        keys: [MOD, "N"],
        run: () => s().newCase(),
      },
      ...(!hasDemo || !docDemo
        ? [
            {
              id: "act:demo",
              group: "actions" as const,
              label: "Open the demo case",
              text: "Open demo case",
              keywords: ["sample", "example", "tour"],
              icon: <Glyph icon={Sparkle} />,
              run: () => void s().openDemo(),
            },
          ]
        : []),
      {
        id: "act:import",
        group: "actions",
        label: "Import a case file",
        text: "Import case file open",
        keywords: ["load", ".vantage", "json"],
        icon: <Glyph icon={FolderOpen} />,
        run: () => void importCaseFile(),
      },
      {
        id: "act:save",
        group: "actions",
        label: "Save case as file",
        text: "Save case as file",
        keywords: ["export", "backup", ".vantage", "download"],
        icon: <Glyph icon={DownloadSimple} />,
        run: () => void saveCaseFile(),
      },
      {
        id: "act:report",
        group: "actions",
        label: "Export report",
        text: "Export report html",
        keywords: ["share", "document", "html"],
        detail: "Self-contained HTML",
        icon: <Glyph icon={FileHtml} />,
        run: () => void exportHtmlReport(),
      },
      {
        id: "act:print",
        group: "actions",
        label: "Print or save as PDF",
        text: "Print save as PDF",
        keywords: ["pdf", "paper", "report"],
        icon: <Glyph icon={Printer} />,
        run: () => void printReport(),
      },
      {
        id: "act:png",
        group: "actions",
        label: "Export the board as PNG",
        text: "Export board graph PNG image picture screenshot",
        keywords: ["save", "graph", "png"],
        icon: <Glyph icon={FilePng} />,
        run: () => void exportGraphPng(),
      },
      {
        id: "act:svg",
        group: "actions",
        label: "Export the board as SVG",
        text: "Export board graph SVG drawing vector",
        keywords: ["save", "graph", "svg"],
        icon: <Glyph icon={FileSvg} />,
        run: () => void exportGraphSvg(),
      },
      {
        id: "act:json",
        group: "actions",
        label: "Export the board as JSON",
        text: "Export board graph JSON data nodes edges",
        keywords: ["save", "graph", "json", "data"],
        icon: <Glyph icon={BracketsCurly} />,
        run: () => void exportGraphJson(),
      },
      {
        id: "act:find",
        group: "actions",
        label: "Find on the board",
        text: "Find on the board search filter cards",
        keywords: ["filter", "type", "highlight"],
        icon: <Glyph icon={MagnifyingGlass} />,
        keys: [MOD, "F"],
        run: () => {
          s().setView("board");
          openFind();
        },
      },
      ...(hiddenCount
        ? [
            {
              id: "act:unhide",
              group: "actions" as const,
              label: hiddenCount === 1 ? "Show the hidden card" : `Show ${hiddenCount} hidden cards`,
              text: "Show hidden cards unhide board",
              keywords: ["unhide", "reveal"],
              icon: <Glyph icon={Eye} />,
              run: () => {
                s().showOnBoard("all");
                s().setView("board");
              },
            },
          ]
        : []),
      {
        id: "act:clean",
        group: "actions",
        label: "Save a photo without its metadata",
        text: "Remove metadata from a photo strip EXIF GPS clean",
        keywords: ["exif", "privacy", "gps", "strip", "scrub"],
        detail: "Nothing is added to the case",
        icon: <Glyph icon={Eraser} />,
        run: () => void cleanAnyPhoto(),
      },
      {
        id: "act:copy",
        group: "actions",
        label: "Copy case summary",
        text: "Copy case summary markdown",
        keywords: ["clipboard", "markdown", "paste"],
        detail: "Markdown",
        icon: <Glyph icon={CopySimple} />,
        run: () => void copySummaryMarkdown(),
      },
      {
        id: "act:settings",
        group: "actions",
        label: "Settings",
        text: "Settings preferences",
        keywords: ["options", "proxy", "tor", "sources"],
        icon: <Glyph icon={GearSix} />,
        keys: [MOD, ","],
        run: () => openSettings(),
      },
      {
        id: "act:sources",
        group: "actions",
        label: "Turn sources on or off",
        text: "Sources enable disable",
        keywords: ["settings", "lookups"],
        icon: <Glyph icon={GearSix} />,
        run: () => openSettings("sources"),
      },
      {
        id: "act:proxy",
        group: "actions",
        label: "Route lookups through a proxy or Tor",
        text: "Proxy Tor socks",
        keywords: ["settings", "privacy", "opsec", "socks5"],
        icon: <Glyph icon={GearSix} />,
        run: () => openSettings("engine"),
      },
      {
        id: "act:rail",
        group: "actions",
        label: railOpen ? "Hide cases" : "Show cases",
        text: "Show hide cases sidebar",
        keywords: ["rail", "sidebar", "toggle"],
        icon: <Glyph icon={SidebarSimple} />,
        keys: [MOD, "B"],
        run: () => s().toggleRail(),
      },
      {
        id: "act:panel",
        group: "actions",
        label: inspectorOpen ? "Hide the side panel" : "Show the side panel",
        text: "Show hide panel inspector",
        keywords: ["details", "toggle"],
        icon: (
          <span className="inline-flex -scale-x-100">
            <Glyph icon={SidebarSimple} />
          </span>
        ),
        keys: [MOD, "I"],
        run: () => s().setInspector({ open: !s().inspector.open }),
      },
      {
        id: "act:layout",
        group: "actions",
        label: "Reset board layout",
        text: "Reset board layout",
        keywords: ["arrange", "tidy", "positions"],
        icon: <Glyph icon={ArrowCounterClockwise} />,
        run: () => {
          s().resetLayout();
          s().setView("board");
        },
      },
      {
        id: "act:updates",
        group: "actions",
        label: "Check for updates",
        text: "Check for updates",
        keywords: ["version", "release", "upgrade"],
        icon: <Glyph icon={ArrowsClockwise} />,
        run: () => openSettings("updates"),
      },
      {
        id: "act:intro",
        group: "actions",
        label: "Replay the intro",
        text: "Replay the intro",
        keywords: ["onboarding", "tour", "welcome", "help"],
        icon: <Glyph icon={PlayCircle} />,
        run: () => s().replayOnboarding(),
      },
    ];

    const cases: PItem[] = index
      .filter((m) => m.id !== docId)
      .map((m) => ({
        id: `case:${m.id}`,
        group: "cases" as const,
        label: m.name,
        text: `${m.name} ${m.seedValue ?? ""}`,
        keywords: m.demo ? ["demo"] : undefined,
        detail: `${plural(m.entityCount, "result")}, ${ago(m.updatedAt)}`,
        icon: <TypeTile type={m.seedType ?? "username"} size={26} state="muted" />,
        run: () => void useApp.getState().openCase(m.id),
      }));

    return { goto, actions, cases };
  }, [view, hasDemo, docDemo, docId, index, railOpen, inspectorOpen, hiddenCount]);

  const entityItems = useMemo(() => {
    if (!trimmed) return [] as PItem[];
    const out: PItem[] = [];
    const t = trimmed.toLowerCase();
    for (const e of Object.values(entities)) {
      // exact pieces of a label or value first; loose fuzzy matching only on labels, since
      // values are long URLs and addresses that contain almost any run of letters
      const label = e.label.toLowerCase();
      const value = e.value.toLowerCase();
      const fuzzy = defaultFilter(e.label, trimmed);
      const score = label.startsWith(t) ? 1 : label.includes(t) ? 0.85 : value.includes(t) ? 0.7 : fuzzy > 0.3 ? fuzzy * 0.6 : 0;
      if (score > 0) out.push(entityItem(e, score));
    }
    return out.sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).slice(0, 8);
  }, [entities, trimmed]);

  const groups = useMemo(() => {
    const search: PItem[] = [];
    if (detectedOk && detected) {
      const offline = status !== "online";
      const run = (kind: EntityType) => () => {
        const id = useApp.getState().investigate(trimmed, kind);
        if (id) useApp.getState().setView("board");
      };
      search.push({
        id: `search:${detected}`,
        group: "search",
        label: (
          <span className="flex min-w-0 items-center gap-2">
            <span className="flex-none">Search</span>
            <span className="ident min-w-0 truncate text-ink">{trimmed}</span>
          </span>
        ),
        text: trimmed,
        detail: offline ? "Waiting for the engine" : TYPE_META[detected].one,
        icon: <TypeTile type={detected} size={26} state="seed" />,
        keys: ["Enter"],
        run: run(detected),
      });
      for (const k of SEARCHABLE) {
        if (k === detected || validate(k, trimmed) !== null) continue;
        search.push({
          id: `search:${k}`,
          group: "search",
          label: `Search as ${TYPE_META[k].one.toLowerCase()}`,
          text: trimmed,
          icon: <TypeTile type={k} size={26} state="idle" />,
          run: run(k),
        });
      }
    }

    if (!trimmed) {
      const recent = base.cases.slice(0, 4);
      // recent cases sit above the long list of actions: switching case is the more common errand
      return [
        { id: "goto" as GroupId, items: base.goto },
        ...(recent.length ? [{ id: "cases" as GroupId, items: recent }] : []),
        { id: "actions" as GroupId, items: base.actions },
      ];
    }

    const scored = (items: PItem[], limit = 99) =>
      items
        .map((it) => ({ ...it, score: rowScore(it, trimmed) }))
        .filter((it) => it.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);

    const rest = [
      { id: "entities" as GroupId, items: entityItems },
      { id: "goto" as GroupId, items: scored(base.goto) },
      { id: "actions" as GroupId, items: scored(base.actions) },
      { id: "cases" as GroupId, items: scored(base.cases, 5) },
    ]
      .filter((g) => g.items.length)
      .sort((a, b) => (b.items[0].score ?? 0) - (a.items[0].score ?? 0));

    if (!search.length) return rest;
    const sg = { id: "search" as GroupId, items: search };
    return strong || !rest.length ? [sg, ...rest] : [...rest, sg];
  }, [base, entityItems, trimmed, detectedOk, detected, strong, status]);

  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups]);

  // typing puts the best match under Enter; otherwise keep the row the person moved to,
  // as long as it is still listed
  const lastQuery = useRef(trimmed);
  useEffect(() => {
    if (lastQuery.current !== trimmed) {
      lastQuery.current = trimmed;
      setValue(flat[0]?.id ?? "");
    } else if (!flat.some((i) => i.id === value)) {
      setValue(flat[0]?.id ?? "");
    }
  }, [flat, value, trimmed]);

  return (
    <>
      <motion.div
        className="fixed inset-0 z-[72] bg-black/45"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0, transition: { duration: 0.12 } }}
        onMouseDown={close}
      />
      <div className="pointer-events-none fixed inset-x-0 top-[11vh] z-[73] flex justify-center px-6">
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label="Command palette"
          initial={{ opacity: 0, scale: 0.955, y: -14 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.98, y: -8, transition: { duration: 0.13 } }}
          transition={{ type: "spring", stiffness: 520, damping: 34, mass: 0.8 }}
          style={{ transformOrigin: "50% 0%" }}
          className="pointer-events-auto w-[660px] max-w-full overflow-hidden rounded-panel floating"
        >
          <Command
            label="Command palette"
            shouldFilter={false}
            loop
            vimBindings={false}
            value={value}
            onValueChange={setValue}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                if (q) setQ("");
                else close();
              }
            }}
          >
            <div className="relative flex h-[56px] items-center gap-3 border-b border-wire px-4">
              <MagnifyingGlass size={18} className="flex-none text-ink-3" />
              <Command.Input
                ref={input}
                autoFocus
                value={q}
                onValueChange={setQ}
                placeholder="Search for anything or type a command"
                className="h-full min-w-0 flex-1 bg-transparent text-lead text-ink outline-none placeholder:text-ink-4 focus-visible:outline-none"
              />
              <AnimatePresence mode="popLayout" initial={false}>
                {detectedOk && detected && (
                  <motion.span
                    key={detected}
                    initial={{ opacity: 0, scale: 0.8, x: 6 }}
                    animate={{ opacity: 1, scale: 1, x: 0 }}
                    exit={{ opacity: 0, scale: 0.85 }}
                    transition={{ type: "spring", stiffness: 600, damping: 32 }}
                    className={cn(
                      "flex h-7 flex-none items-center gap-1.5 rounded-chip border pl-1 pr-2 text-small",
                      strong ? "border-[rgba(197,253,218,.3)] text-mint" : "border-wire-hi text-ink-2",
                    )}
                    title="What Vantage thinks you typed"
                  >
                    <TypeTile type={detected} size={20} state={strong ? "seed" : "idle"} />
                    {TYPE_META[detected].one}
                  </motion.span>
                )}
              </AnimatePresence>
            </div>

            <motion.div
              layoutScroll
              initial={false}
              animate={{ height: Math.min(listHeight, LIST_MAX) }}
              transition={{ type: "spring", stiffness: 520, damping: 42 }}
              className="overflow-y-auto overscroll-contain"
            >
              <div ref={listRef} className="px-2 py-1.5">
                <Command.List>
                  {flat.length === 0 && <Empty q={trimmed} />}
                  {groups.map((g) => (
                    <Command.Group
                      key={g.id}
                      heading={GROUP_TITLE[g.id]}
                      className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:text-micro [&_[cmdk-group-heading]]:font-[560] [&_[cmdk-group-heading]]:text-ink-3"
                    >
                      {g.items.map((it) => (
                        <Row key={it.id} item={it} selected={value === it.id} onRun={runItem} />
                      ))}
                    </Command.Group>
                  ))}
                </Command.List>
              </div>
            </motion.div>

            <footer className="flex h-10 items-center gap-4 border-t border-wire px-4 text-micro text-ink-3">
              <span className="flex items-center gap-1.5">
                <Kbd>↑</Kbd>
                <Kbd>↓</Kbd>
                to move
              </span>
              <span className="flex items-center gap-1.5">
                <Kbd>Enter</Kbd>
                to run
              </span>
              <span className="flex items-center gap-1.5">
                <Kbd>Esc</Kbd>
                {q ? "to clear" : "to close"}
              </span>
              <span className="flex-1" />
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="joint" data-state={status === "online" ? "done" : status === "booting" ? "running" : "error"} />
                <span className="truncate">{status === "online" ? "Engine ready" : status === "booting" ? "Engine starting" : "Engine offline"}</span>
              </span>
            </footer>
          </Command>
        </motion.div>
      </div>
    </>
  );
}

function entityItem(e: Entity, score: number): PItem {
  const ident = isIdentType(e.type);
  const sameValue = e.label.trim().toLowerCase() === e.value.trim().toLowerCase();
  return {
    id: `ent:${e.id}`,
    group: "entities",
    label: <span className={cn("truncate", ident && sameValue && "ident text-[12.5px]")}>{e.label}</span>,
    text: `${e.label} ${e.value}`,
    detail: sameValue ? TYPE_META[e.type].one : <span className="ident">{e.value}</span>,
    icon: <TypeTile type={e.type} size={26} state={tileState(e, false)} />,
    score,
    run: () => {
      const s = useApp.getState();
      s.select(e.id);
      s.setView("board");
    },
  };
}

const Row = memo(function Row({ item, selected, onRun }: { item: PItem; selected: boolean; onRun: (it: PItem) => void }) {
  return (
    <Command.Item
      value={item.id}
      onSelect={() => onRun(item)}
      className={cn(
        "relative flex h-[42px] cursor-default select-none items-center gap-3 rounded-tile px-2.5 text-body outline-none transition-colors duration-100",
        selected ? "text-ink" : "text-ink-2",
      )}
    >
      {selected && (
        <motion.span
          layoutId="palette-highlight"
          aria-hidden
          className="absolute inset-0 rounded-tile border border-wire-hi bg-plate-top"
          transition={{ type: "spring", stiffness: 650, damping: 44, mass: 0.7 }}
        >
          {/* the selected row's joint */}
          <span className="absolute -left-[3px] top-1/2 h-[6px] w-[6px] -translate-y-1/2 rounded-[2px] bg-mint shadow-[0_0_10px_var(--mint-3)]" />
        </motion.span>
      )}
      <span className="relative flex-none">{item.icon}</span>
      <span className="relative flex min-w-0 flex-1 items-baseline gap-2">
        <span className="min-w-0 truncate">{item.label}</span>
        {item.detail && <span className="min-w-0 flex-none truncate text-small text-ink-3">{item.detail}</span>}
      </span>
      {item.keys && (
        <span className="relative flex flex-none items-center gap-1">
          {item.keys.map((k) => (
            <Kbd key={k}>{k}</Kbd>
          ))}
        </span>
      )}
    </Command.Item>
  );
});

function Empty({ q }: { q: string }) {
  return (
    <div className="flex h-[220px] flex-col items-center justify-center px-10 text-center">
      <svg width="64" height="28" viewBox="0 0 64 28" aria-hidden>
        <path d="M8 14 H56" stroke="var(--wire-hi)" strokeDasharray="3 3" />
        <rect x="3.5" y="10.5" width="7" height="7" rx="2" fill="var(--ground)" stroke="var(--wire-hi)" />
        <rect x="53.5" y="10.5" width="7" height="7" rx="2" fill="var(--ground)" stroke="var(--wire-hi)" />
      </svg>
      <div className="mt-4 text-lead text-ink">Nothing matches “{q.length > 40 ? `${q.slice(0, 40)}…` : q}”</div>
      <p className="mt-1.5 max-w-[380px] text-body text-ink-3">
        Type an email, username, domain, IP address, phone number or wallet to search for it, or part of a command like “export” or “proxy”.
      </p>
    </div>
  );
}
