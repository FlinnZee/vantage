// Every result in the case as a sortable, filterable list. Dense on purpose: this
// is the view for scanning a big case and for getting data out of it.

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type UIEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowSquareOut, CaretDown, CaretUp, Copy, FileCsv, Graph, MagnifyingGlass, Tag, Target, TextAlignLeft, TreeStructure, X } from "@phosphor-icons/react";
import type { Confidence, Entity, EntityType } from "../../engine/types";
import { ENTITY_TYPES } from "../../engine/types";
import { useApp } from "../../store/app";
import { cn } from "../../lib/cn";
import { TYPE_META, canPivot, topSeverity } from "../../lib/entity";
import { LINK_NOT_OPENED, isOpenable, openExternal } from "../../lib/pivot";
import { saveText, safeFileName } from "../../report/files";
import { Button, Segmented, Switch, Tip } from "../../ui/controls";
import { ConfidenceBadge, SeverityPill, TypeTile, tileState } from "../../ui/entity-bits";
import { ContextMenu, type MenuEntry } from "../../ui/overlays";
import { copyText, CountUp, EmptyStage, useSize } from "../profile/bits";
import { isIdentifier } from "../profile/EntityRow";
import { tagCounts } from "../../store/merge";
import { askTag } from "../board/actions";
import { COLUMNS, cellText, compare, defaultOrder, haystack, sourcesOf, toCsv, type ColKey, type MarksOf, type RowMarks } from "./columns";
import "./table.css";

const ROW_H = 40;
const WINDOW_FROM = 300;
const OVERSCAN = 10;

type ConfFilter = "all" | Confidence;
interface Sort {
  key: ColKey;
  dir: 1 | -1;
}

// filters survive switching views for the rest of the session
const remembered: { query: string; types: EntityType[]; conf: ConfFilter; findingsOnly: boolean; targetsOnly: boolean; tags: string[]; sort: Sort | null } = {
  query: "",
  types: [],
  conf: "all",
  findingsOnly: false,
  targetsOnly: false,
  tags: [],
  sort: null,
};

const NO_TAGS: readonly string[] = [];

export default function TableView() {
  const doc = useApp((s) => s.doc);
  const selectedId = useApp((s) => s.selectedId);
  const select = useApp((s) => s.select);
  const setView = useApp((s) => s.setView);

  const [query, setQuery] = useState(remembered.query);
  const [types, setTypes] = useState<EntityType[]>(remembered.types);
  const [conf, setConf] = useState<ConfFilter>(remembered.conf);
  const [findingsOnly, setFindingsOnly] = useState(remembered.findingsOnly);
  const [targetsOnly, setTargetsOnly] = useState(remembered.targetsOnly);
  const [tagFilter, setTagFilter] = useState<string[]>(remembered.tags);
  const [sort, setSort] = useState<Sort | null>(remembered.sort);
  useEffect(() => {
    Object.assign(remembered, { query, types, conf, findingsOnly, targetsOnly, tags: tagFilter, sort });
  }, [query, types, conf, findingsOnly, targetsOnly, tagFilter, sort]);

  // tags and targets are kept in the case, beside the entities; rows read them through this
  const marks: MarksOf = useMemo(() => {
    const targets = new Set(doc.targets ?? []);
    const cache = new Map<string, RowMarks>();
    return (id: string) => {
      let m = cache.get(id);
      if (!m) {
        m = { tags: doc.tags?.[id] ?? NO_TAGS, target: targets.has(id) };
        cache.set(id, m);
      }
      return m;
    };
  }, [doc.tags, doc.targets]);
  const tagList = useMemo(() => {
    const counts = tagCounts(doc);
    // a remembered tag this case does not have keeps a chip, so the filter can be turned off
    for (const t of tagFilter) if (!counts.some((c) => c.tag.toLowerCase() === t.toLowerCase())) counts.push({ tag: t, count: 0 });
    return counts;
  }, [doc, tagFilter]);
  const targetCount = useMemo(() => (doc.targets ?? []).filter((id) => doc.entities[id]).length, [doc.targets, doc.entities]);

  const all = useMemo(() => Object.values(doc.entities), [doc.entities]);
  const hay = useMemo(() => new Map(all.map((e) => [e.id, haystack(e, marks)])), [all, marks]);
  const typeCounts = useMemo(() => {
    const m = new Map<EntityType, number>();
    for (const e of all) m.set(e.type, (m.get(e.type) ?? 0) + 1);
    // a remembered filter for a type this case does not have still gets a chip,
    // otherwise it would hide every row with no visible way to turn it off
    return ENTITY_TYPES.filter((t) => m.has(t) || types.includes(t)).map((t) => ({ type: t, count: m.get(t) ?? 0 }));
  }, [all, types]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const terms = q ? q.split(/\s+/) : [];
    const typeSet = new Set(types);
    const wantTags = new Set(tagFilter.map((t) => t.toLowerCase()));
    const out = all.filter((e) => {
      if (typeSet.size && !typeSet.has(e.type)) return false;
      if (conf !== "all" && e.confidence !== conf) return false;
      if (findingsOnly && !e.findings?.length) return false;
      if (targetsOnly && !marks(e.id).target) return false;
      if (wantTags.size && !(marks(e.id).tags ?? []).some((t) => wantTags.has(t.toLowerCase()))) return false;
      if (terms.length) {
        const h = hay.get(e.id) ?? "";
        if (!terms.every((t) => h.includes(t))) return false;
      }
      return true;
    });
    if (sort) {
      const cmp = compare(sort.key, marks);
      out.sort((a, b) => cmp(a, b) * sort.dir);
    } else out.sort((a, b) => defaultOrder(a, b, marks));
    return out;
  }, [all, hay, query, types, conf, findingsOnly, targetsOnly, tagFilter, marks, sort]);

  const filtered = query.trim() !== "" || types.length > 0 || conf !== "all" || findingsOnly || targetsOnly || tagFilter.length > 0;
  const clearFilters = () => {
    setQuery("");
    setTypes([]);
    setConf("all");
    setFindingsOnly(false);
    setTargetsOnly(false);
    setTagFilter([]);
  };

  // ---------------- layout + windowing ----------------
  const [wrapRef, wrap] = useSize<HTMLDivElement>();
  const cols = useMemo(() => COLUMNS.filter((c) => wrap.width >= c.showFrom), [wrap.width]);
  const colKeys = useMemo(() => cols.map((c) => c.key), [cols]);
  const template = `20px ${cols.map((c) => c.track).join(" ")} 12px`;
  const scroller = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const raf = useRef(0);
  const windowed = rows.length > WINDOW_FROM;
  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    // a short table renders every row anyway, so scrolling it needs no re-render
    if (!windowed) return;
    const top = e.currentTarget.scrollTop;
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => setScrollTop(top));
  };
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  useEffect(() => {
    if (windowed && scroller.current) setScrollTop(scroller.current.scrollTop);
  }, [windowed]);

  const viewH = Math.max(0, wrap.height - 36);
  const first = windowed ? Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN) : 0;
  const last = windowed ? Math.min(rows.length, Math.ceil((scrollTop + viewH) / ROW_H) + OVERSCAN) : rows.length;

  // ---------------- selection ----------------
  const [menu, setMenu] = useState<{ x: number; y: number; e: Entity } | null>(null);
  // stable, so the menu does not re-subscribe its key listener on every render
  const closeMenu = useCallback(() => setMenu(null), []);
  const ensureVisible = useCallback((index: number) => {
    const el = scroller.current;
    if (!el) return;
    const top = index * ROW_H;
    const bottom = top + ROW_H;
    const visTop = el.scrollTop;
    const visBottom = el.scrollTop + el.clientHeight - 36;
    if (top < visTop) el.scrollTop = top;
    else if (bottom > visBottom) el.scrollTop = bottom - (el.clientHeight - 36);
  }, []);

  // keep an outside selection (board, inspector, palette) in view here too. Reads
  // the latest rows through a ref so typing in the filter does not scroll.
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  useLayoutEffect(() => {
    if (!selectedId) return;
    const i = rowsRef.current.findIndex((r) => r.id === selectedId);
    if (i >= 0) ensureVisible(i);
  }, [selectedId, ensureVisible]);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (menu) {
      // Escape with the menu open closes the menu and nothing else; stopping it
      // here keeps the app-wide Escape from also dropping the selection
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setMenu(null);
      }
      return;
    }
    if (!rows.length) return;
    const i = selectedId ? rows.findIndex((r) => r.id === selectedId) : -1;
    const page = Math.max(1, Math.floor((scroller.current?.clientHeight ?? 400) / ROW_H) - 2);
    let next = -1;
    switch (e.key) {
      case "ArrowDown":
        next = Math.min(rows.length - 1, i + 1);
        break;
      case "ArrowUp":
        next = i <= 0 ? 0 : i - 1;
        break;
      case "PageDown":
        next = Math.min(rows.length - 1, Math.max(0, i) + page);
        break;
      case "PageUp":
        next = Math.max(0, i - page);
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = rows.length - 1;
        break;
      case "Escape":
        select(null);
        e.preventDefault();
        return;
      case "c":
        if ((e.ctrlKey || e.metaKey) && i >= 0 && !window.getSelection()?.toString()) {
          void copyText(rows[i].value, "Copied the value");
          e.preventDefault();
        }
        return;
      default:
        return;
    }
    e.preventDefault();
    select(rows[next].id);
    ensureVisible(next);
  };

  // ---------------- cells ----------------
  const [flash, setFlash] = useState<string | null>(null);
  const flashTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(flashTimer.current), []);
  const marksRef = useRef(marks);
  marksRef.current = marks;
  const copyCell = useCallback((e: Entity, key: ColKey) => {
    const text = cellText(e, key, marksRef.current);
    if (!text) return;
    void copyText(text, `Copied the ${key === "first" ? "source" : key}`);
    setFlash(`${e.id}|${key}`);
    window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlash(null), 650);
  }, []);

  const onRowMenu = useCallback(
    (ev: ReactMouseEvent, e: Entity) => {
      ev.preventDefault();
      select(e.id);
      setMenu({ x: ev.clientX, y: ev.clientY, e });
    },
    [select]
  );

  // first paint pops the rows in; later filter changes should not replay it
  const [intro, setIntro] = useState(true);
  useEffect(() => {
    const t = window.setTimeout(() => setIntro(false), 900);
    return () => window.clearTimeout(t);
  }, []);

  const exportCsv = async () => {
    const { toast } = useApp.getState();
    try {
      const path = await saveText(`${safeFileName(doc.name)}.csv`, toCsv(rows, marks), [{ name: "CSV", extensions: ["csv"] }]);
      if (path) toast(`Saved ${rows.length} ${rows.length === 1 ? "row" : "rows"} as CSV`, "good");
    } catch (err) {
      toast(err instanceof Error ? `Could not save the CSV: ${err.message}` : "Could not save the CSV.", "bad");
    }
  };

  if (!all.length) {
    return (
      <EmptyStage
        types={["email", "username", "domain"]}
        title="Nothing to list yet"
        actions={
          <Button tone="primary" icon={MagnifyingGlass} onClick={() => setView("board")}>
            Start a search on the board
          </Button>
        }
      >
        Every result a search turns up lands in this table, ready to sort, filter and export as CSV.
      </EmptyStage>
    );
  }

  return (
    <div className="absolute inset-0 flex flex-col">
      <FilterBar
        query={query}
        setQuery={setQuery}
        conf={conf}
        setConf={setConf}
        findingsOnly={findingsOnly}
        setFindingsOnly={setFindingsOnly}
        targetsOnly={targetsOnly}
        setTargetsOnly={setTargetsOnly}
        targetCount={targetCount}
        tagFilter={tagFilter}
        setTagFilter={setTagFilter}
        tagList={tagList}
        types={types}
        setTypes={setTypes}
        typeCounts={typeCounts}
        shown={rows.length}
        total={all.length}
        filtered={filtered}
        onClear={clearFilters}
        onExport={() => void exportCsv()}
      />

      <div ref={wrapRef} className="relative min-h-0 flex-1">
        <div
          ref={scroller}
          tabIndex={0}
          role="grid"
          aria-label="Results"
          aria-rowcount={rows.length + 1}
          onKeyDown={onKey}
          onScroll={onScroll}
          className="absolute inset-0 overflow-y-auto overflow-x-hidden outline-none"
        >
          <div
            role="row"
            aria-rowindex={1}
            className="sticky top-0 z-10 grid h-9 items-center border-b border-wire bg-slab text-small text-ink-3"
            style={{ gridTemplateColumns: template }}
          >
            <span />
            {cols.map((c) => (
              <HeaderCell key={c.key} title={c.title} align={c.align} active={sort?.key === c.key ? sort.dir : 0} onClick={() => setSort((s) => nextSort(s, c.key))} />
            ))}
            <span />
          </div>

          {rows.length ? (
            <div className="relative" style={{ height: rows.length * ROW_H }}>
              {rows.slice(first, last).map((e, k) => {
                const i = first + k;
                return (
                  <Row
                    key={e.id}
                    entity={e}
                    index={i}
                    top={i * ROW_H}
                    template={template}
                    cols={colKeys}
                    selected={e.id === selectedId}
                    marks={marks(e.id)}
                    flash={flash?.startsWith(`${e.id}|`) ? (flash.split("|")[1] as ColKey) : null}
                    intro={intro && i < 28}
                    onSelect={select}
                    onCopy={copyCell}
                    onMenu={onRowMenu}
                  />
                );
              })}
            </div>
          ) : (
            <div className="flex flex-col items-center px-6 py-16 text-center">
              <p className="text-lead text-ink">Nothing matches these filters</p>
              <p className="mt-1 text-body text-ink-3">{all.length === 1 ? "The only result is hidden by them." : `All ${all.length} results are hidden by them.`}</p>
              <Button className="mt-5" tone="plain" icon={X} onClick={clearFilters}>
                Clear filters
              </Button>
            </div>
          )}
        </div>
      </div>

      {menu && <ContextMenu x={menu.x} y={menu.y} items={rowMenu(menu.e, setView, copyCell)} onClose={closeMenu} />}
    </div>
  );
}

// counts and severity read best biggest first; text and type read best A to Z
const DESC_FIRST = new Set<ColKey>(["findings", "confidence", "sources"]);

/** Header clicks cycle: first direction, the other direction, back to the default order. */
function nextSort(s: Sort | null, key: ColKey): Sort | null {
  const firstDir: 1 | -1 = DESC_FIRST.has(key) ? -1 : 1;
  if (s?.key !== key) return { key, dir: firstDir };
  return s.dir === firstDir ? { key, dir: (firstDir * -1) as 1 | -1 } : null;
}

function rowMenu(e: Entity, setView: (v: "board") => void, copyCell: (e: Entity, k: ColKey) => void): MenuEntry[] {
  const s = useApp.getState();
  const online = s.backend.status === "online";
  const link = [e.url, e.value].find((u): u is string => !!u && /^https?:\/\//i.test(u) && isOpenable(u));
  const items: MenuEntry[] = [
    { label: "Copy value", icon: Copy, hint: "Ctrl C", onSelect: () => copyCell(e, "value") },
    {
      label: "Copy as text",
      icon: TextAlignLeft,
      onSelect: () =>
        void copyText([`${TYPE_META[e.type].one}: ${e.label}`, e.value !== e.label ? e.value : "", cellText(e, "findings")].filter(Boolean).join("\n"), "Copied the row"),
    },
  ];
  if (link) items.push({ label: "Open the link", icon: ArrowSquareOut, onSelect: () => void openExternal(link).then((ok) => ok || s.toast(LINK_NOT_OPENED, "bad")) });
  items.push("sep");
  const target = !!s.doc.targets?.includes(e.id);
  items.push({ label: target ? "No longer a target" : "Mark as target", icon: Target, onSelect: () => s.setTarget([e.id], !target) });
  items.push({ label: "Add a tag", icon: Tag, onSelect: () => void askTag([e.id]) });
  if (canPivot(e)) items.push({ label: "Expand", icon: TreeStructure, disabled: !online, detail: online ? undefined : "The engine is offline", onSelect: () => s.expand(e.id) });
  items.push({
    label: "Show on the board",
    icon: Graph,
    onSelect: () => {
      s.select(e.id);
      setView("board");
    },
  });
  return items;
}

// ---------------------------------------------------------------- header

function HeaderCell({ title, active, onClick, align }: { title: string; active: 0 | 1 | -1; onClick: () => void; align?: "right" }) {
  const Icon = active === -1 ? CaretDown : CaretUp;
  return (
    <button
      role="columnheader"
      aria-sort={active === 1 ? "ascending" : active === -1 ? "descending" : "none"}
      onClick={onClick}
      className={cn(
        "group flex h-full min-w-0 items-center gap-1 px-2 text-left transition-colors hover:text-ink-2",
        active ? "text-ink" : "text-ink-3",
        align === "right" && "justify-end"
      )}
    >
      <span className="truncate">{title}</span>
      <span className={cn("flex-none transition-opacity", active ? "text-mint opacity-100" : "opacity-0 group-hover:opacity-60")}>
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={active}
            initial={{ y: active === -1 ? -6 : 6, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ type: "spring", stiffness: 600, damping: 32 }}
            className="inline-flex"
          >
            <Icon size={11} weight="bold" />
          </motion.span>
        </AnimatePresence>
      </span>
    </button>
  );
}

// ---------------------------------------------------------------- row

const Row = memo(function Row({
  entity: e,
  index,
  top,
  template,
  cols,
  selected,
  marks,
  flash,
  intro,
  onSelect,
  onCopy,
  onMenu,
}: {
  entity: Entity;
  index: number;
  top: number;
  template: string;
  cols: ColKey[];
  selected: boolean;
  marks: RowMarks;
  flash: ColKey | null;
  intro: boolean;
  onSelect: (id: string) => void;
  onCopy: (e: Entity, key: ColKey) => void;
  onMenu: (ev: ReactMouseEvent, e: Entity) => void;
}) {
  return (
    <div
      role="row"
      aria-rowindex={index + 2}
      aria-selected={selected}
      onClick={() => onSelect(e.id)}
      onContextMenu={(ev) => onMenu(ev, e)}
      className={cn(
        "group absolute inset-x-0 grid cursor-default items-center border-b border-[rgba(43,43,43,.55)] transition-colors duration-100",
        selected ? "bg-plate-hi" : "hover:bg-plate",
        intro && "vt-row-in"
      )}
      style={{ top, height: ROW_H, gridTemplateColumns: template, ["--i" as string]: index }}
    >
      <span className="flex items-center justify-center" aria-hidden="true">
        <span
          className={cn(
            "h-[7px] w-[7px] rounded-joint transition-transform duration-200",
            selected ? "scale-100 bg-mint shadow-[0_0_10px_-1px_var(--mint-3)]" : "scale-0 bg-mint"
          )}
        />
      </span>
      {cols.map((k) => (
        <Cell key={k} e={e} k={k} selected={selected} marks={marks} showTags={!cols.includes("tags")} flash={flash === k} onCopy={onCopy} />
      ))}
      <span />
    </div>
  );
});

function Cell({
  e,
  k,
  selected,
  marks,
  showTags,
  flash,
  onCopy,
}: {
  e: Entity;
  k: ColKey;
  selected: boolean;
  marks: RowMarks;
  showTags: boolean;
  flash: boolean;
  onCopy: (e: Entity, key: ColKey) => void;
}) {
  return (
    <div
      role="gridcell"
      onDoubleClick={(ev) => {
        ev.preventDefault();
        window.getSelection()?.removeAllRanges();
        onCopy(e, k);
      }}
      className={cn(
        "relative flex h-full min-w-0 items-center px-2 transition-colors duration-300",
        k === "depth" && "justify-end",
        flash && "bg-[rgba(197,253,218,.09)] duration-0"
      )}
      title={k === "sources" ? sourcesOf(e).join(", ") || undefined : undefined}
    >
      <CellBody e={e} k={k} selected={selected} marks={marks} showTags={showTags} />
    </div>
  );
}

/** Values that are machine identifiers (links, coordinates, handles) are set in mono; names are not. */
function looksLikeIdentifier(e: Entity): boolean {
  return isIdentifier(e) || /^[a-z][a-z0-9+.-]*:\/\//i.test(e.value) || /^\s*-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?\s*$/.test(e.value);
}

function TagChips({ tags, max }: { tags: readonly string[]; max: number }) {
  return (
    <>
      {tags.slice(0, max).map((t) => (
        <span key={t} className="min-w-[28px] max-w-[90px] shrink-[4] truncate rounded-[5px] border border-wire-hi bg-plate-hi px-1 text-micro text-ink-2" title={t}>
          {t}
        </span>
      ))}
      {tags.length > max && <span className="flex-none text-micro text-ink-3">+{tags.length - max}</span>}
    </>
  );
}

function CellBody({ e, k, selected, marks, showTags }: { e: Entity; k: ColKey; selected: boolean; marks: RowMarks; showTags: boolean }) {
  switch (k) {
    case "tags":
      return marks.tags?.length ? (
        <span className="flex min-w-0 items-center gap-1 overflow-hidden">
          <TagChips tags={marks.tags} max={3} />
        </span>
      ) : (
        <span className="text-small text-ink-4">None</span>
      );
    case "type":
      return (
        <span className="flex min-w-0 items-center gap-2">
          <TypeTile type={e.type} size={24} state={tileState(e, selected)} />
          <span className="truncate text-small text-ink-2">{TYPE_META[e.type].one}</span>
        </span>
      );
    case "label":
      return (
        <span className="flex min-w-0 items-center gap-2">
          {marks.target && (
            <span title="Marked as target" className="flex flex-none">
              <Target size={13} weight="bold" className="text-mint" aria-label="Marked as target" />
            </span>
          )}
          {e.label.trim() ? (
            <span className={cn("truncate text-body", e.seed ? "text-mint" : "text-ink", isIdentifier(e) && e.label === e.value && "ident text-small")}>{e.label}</span>
          ) : (
            <span className="truncate text-body text-ink-4">Unnamed</span>
          )}
          {/* the marks give way before the label does: they shrink to nothing first */}
          {(e.seed || (showTags && !!marks.tags?.length)) && (
            <span className="flex min-w-0 shrink-[1000] items-center gap-1.5 overflow-hidden">
              {e.seed &&
                (showTags ? (
                  <span title="Searched" className="flex flex-none text-mint-2">
                    <MagnifyingGlass size={12} weight="bold" aria-label="Searched" />
                  </span>
                ) : (
                  <span className="flex-none rounded-[5px] border border-mint-3 px-1 text-micro text-mint-2">Searched</span>
                ))}
              {/* without a Tags column the tags show as a count, named on hover */}
              {showTags && marks.tags?.length ? (
                <span title={`Tagged ${marks.tags.join(", ")}`} className="flex flex-none items-center gap-0.5 text-micro tabular-nums text-ink-3">
                  <Tag size={11} weight="bold" aria-label="Tags" />
                  {marks.tags.length}
                </span>
              ) : null}
            </span>
          )}
        </span>
      );
    case "value":
      return <span className={cn("truncate text-small text-ink-2", looksLikeIdentifier(e) && "ident")}>{e.value}</span>;
    case "confidence":
      return e.confidence ? <ConfidenceBadge value={e.confidence} compact /> : <span className="text-small text-ink-4">Unrated</span>;
    case "sources": {
      const n = sourcesOf(e).length;
      return (
        <span className="flex items-center gap-[3px]">
          {Array.from({ length: Math.min(n, 4) }, (_, i) => (
            <span key={i} className="block h-[6px] w-[6px] rounded-[1.5px] bg-ink-3" />
          ))}
          <span className="ml-1.5 text-small tabular-nums text-ink-2">{n || ""}</span>
        </span>
      );
    }
    case "findings": {
      const sev = topSeverity(e);
      const n = e.findings?.length ?? 0;
      return sev ? (
        <span className="flex items-center gap-1.5">
          <SeverityPill value={sev} />
          {n > 1 && <span className="text-micro tabular-nums text-ink-3">+{n - 1}</span>}
        </span>
      ) : (
        <span className="text-small text-ink-4">None</span>
      );
    }
    case "depth":
      return <span className="text-small tabular-nums text-ink-2">{e.depth ?? ""}</span>;
    case "first":
      return <span className="truncate text-small text-ink-3">{cellText(e, "first")}</span>;
  }
}

// ---------------------------------------------------------------- filters

const FilterBar = memo(function FilterBar({
  query,
  setQuery,
  conf,
  setConf,
  findingsOnly,
  setFindingsOnly,
  targetsOnly,
  setTargetsOnly,
  targetCount,
  tagFilter,
  setTagFilter,
  tagList,
  types,
  setTypes,
  typeCounts,
  shown,
  total,
  filtered,
  onClear,
  onExport,
}: {
  query: string;
  setQuery: (v: string) => void;
  conf: ConfFilter;
  setConf: (v: ConfFilter) => void;
  findingsOnly: boolean;
  setFindingsOnly: (v: boolean) => void;
  targetsOnly: boolean;
  setTargetsOnly: (v: boolean) => void;
  targetCount: number;
  tagFilter: string[];
  setTagFilter: (fn: (t: string[]) => string[]) => void;
  tagList: { tag: string; count: number }[];
  types: EntityType[];
  setTypes: (fn: (t: EntityType[]) => EntityType[]) => void;
  typeCounts: { type: EntityType; count: number }[];
  shown: number;
  total: number;
  filtered: boolean;
  onClear: () => void;
  onExport: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="flex-none border-b border-wire">
      <div className="flex h-14 items-center gap-3 pl-4 pr-3">
        <label className="relative flex h-8 w-[240px] min-w-[160px] flex-shrink items-center">
          <MagnifyingGlass size={14} className="pointer-events-none absolute left-2.5 text-ink-3" />
          <input
            ref={input}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query) {
                e.stopPropagation();
                setQuery("");
              }
            }}
            spellCheck={false}
            placeholder="Filter by any text"
            aria-label="Filter rows"
            className="h-8 w-full rounded-chip border border-wire bg-ground pl-8 pr-7 text-body text-ink transition-colors placeholder:text-ink-4 focus:border-mint-3 focus:outline-none"
          />
          {query && (
            <button
              aria-label="Clear the text filter"
              onClick={() => {
                setQuery("");
                input.current?.focus();
              }}
              className="absolute right-1.5 flex h-5 w-5 items-center justify-center rounded-[5px] text-ink-3 hover:bg-plate-hi hover:text-ink"
            >
              <X size={12} />
            </button>
          )}
        </label>
        <Segmented<ConfFilter>
          size="sm"
          layoutKey="table-confidence"
          value={conf}
          onChange={setConf}
          options={[
            { value: "all", label: "Any" },
            { value: "confirmed", label: "Confirmed" },
            { value: "likely", label: "Likely" },
            { value: "unverified", label: "Unverified" },
          ]}
        />
        <label className="flex flex-none cursor-pointer items-center gap-2 text-small text-ink-2">
          <Switch checked={findingsOnly} onChange={setFindingsOnly} label="Only results with findings" />
          <span className="hidden xl:inline">Only with findings</span>
          <span className="xl:hidden">Findings</span>
        </label>
        <div className="flex-1" />
        <span className="flex flex-none items-baseline gap-1 text-small text-ink-3">
          {filtered ? (
            <>
              <CountUp value={shown} className="text-body text-ink" /> of {total}
            </>
          ) : (
            <>
              <CountUp value={total} className="text-body text-ink" /> results
            </>
          )}
        </span>
        <Tip label="Save the rows you can see as a CSV file">
          <Button size="sm" tone="plain" icon={FileCsv} onClick={onExport} disabled={!shown}>
            Export CSV
          </Button>
        </Tip>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 pb-3 pl-4 pr-3">
        {typeCounts.map(({ type, count }) => {
          const on = types.includes(type);
          const I = TYPE_META[type].icon;
          return (
            <motion.button
              key={type}
              whileTap={{ scale: 0.95 }}
              aria-pressed={on}
              onClick={() => setTypes((t) => (on ? t.filter((x) => x !== type) : [...t, type]))}
              className={cn(
                "inline-flex h-7 flex-none items-center gap-1.5 rounded-chip border px-2 text-small transition-colors duration-150",
                on ? "border-mint-3 bg-[rgba(197,253,218,.08)] text-ink" : "border-wire text-ink-2 hover:border-wire-hi hover:text-ink"
              )}
            >
              <I size={13} className={on ? "text-mint" : "text-ink-3"} weight={on ? "bold" : "regular"} />
              {TYPE_META[type].many}
              <span className={cn("tabular-nums", on ? "text-mint-2" : "text-ink-3")}>{count}</span>
            </motion.button>
          );
        })}
        {(targetCount > 0 || targetsOnly || tagList.length > 0) && <span className="mx-1 h-4 w-px flex-none bg-wire" aria-hidden />}
        {(targetCount > 0 || targetsOnly) && (
          <motion.button
            whileTap={{ scale: 0.95 }}
            aria-pressed={targetsOnly}
            onClick={() => setTargetsOnly(!targetsOnly)}
            className={cn(
              "inline-flex h-7 flex-none items-center gap-1.5 rounded-chip border px-2 text-small transition-colors duration-150",
              targetsOnly ? "border-mint-3 bg-[rgba(197,253,218,.08)] text-ink" : "border-wire text-ink-2 hover:border-wire-hi hover:text-ink"
            )}
          >
            <Target size={13} className={targetsOnly ? "text-mint" : "text-ink-3"} weight={targetsOnly ? "bold" : "regular"} />
            Targets
            <span className={cn("tabular-nums", targetsOnly ? "text-mint-2" : "text-ink-3")}>{targetCount}</span>
          </motion.button>
        )}
        {tagList.map(({ tag, count }) => {
          const on = tagFilter.some((t) => t.toLowerCase() === tag.toLowerCase());
          return (
            <motion.button
              key={`tag:${tag}`}
              whileTap={{ scale: 0.95 }}
              aria-pressed={on}
              aria-label={`Tag ${tag}`}
              onClick={() => setTagFilter((t) => (on ? t.filter((x) => x.toLowerCase() !== tag.toLowerCase()) : [...t, tag]))}
              className={cn(
                "inline-flex h-7 max-w-[180px] flex-none items-center gap-1.5 rounded-chip border px-2 text-small transition-colors duration-150",
                on ? "border-mint-3 bg-[rgba(197,253,218,.08)] text-ink" : "border-wire text-ink-2 hover:border-wire-hi hover:text-ink"
              )}
            >
              <Tag size={13} className={cn("flex-none", on ? "text-mint" : "text-ink-3")} weight={on ? "bold" : "regular"} />
              <span className="truncate">{tag}</span>
              <span className={cn("tabular-nums", on ? "text-mint-2" : "text-ink-3")}>{count}</span>
            </motion.button>
          );
        })}
        <AnimatePresence>
          {filtered && (
            <motion.button
              initial={{ opacity: 0, x: -6 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -6 }}
              onClick={onClear}
              className="ml-1 inline-flex h-7 flex-none items-center gap-1 rounded-chip px-2 text-small text-ink-3 transition-colors hover:text-ink"
            >
              <X size={12} /> Clear filters
            </motion.button>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
});
