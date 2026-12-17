import { memo, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import type { Entity, Finding, Severity } from "../../engine/types";
import { useApp } from "../../store/app";
import { cn } from "../../lib/cn";
import { SEVERITY_LABEL } from "../../lib/entity";
import { plural } from "../../lib/format";
import { SeverityPill, TypeTile, tileState } from "../../ui/entity-bits";
import { identLabel, looksLikeIdent } from "./bits";

const ORDER: Severity[] = ["critical", "high", "medium", "low", "info"];

interface Row {
  f: Finding;
  e: Entity;
  key: string;
}

export function FindingsTab() {
  const entities = useApp((s) => s.doc.entities);
  const [filter, setFilter] = useState<Severity | "all">("all");

  const { groups, total, owners } = useMemo(() => {
    const groups = new Map<Severity, Row[]>();
    const owners = new Set<string>();
    let total = 0;
    for (const e of Object.values(entities)) {
      (e.findings ?? []).forEach((f, k) => {
        const list = groups.get(f.severity) ?? [];
        list.push({ f, e, key: `${e.id}|${f.label}|${f.value}|${k}` });
        groups.set(f.severity, list);
        owners.add(e.id);
        total++;
      });
    }
    for (const list of groups.values()) list.sort((a, b) => a.f.label.localeCompare(b.f.label) || a.e.label.localeCompare(b.e.label));
    return { groups, total, owners: owners.size };
  }, [entities]);

  if (!total) return <NoFindings />;

  const present = ORDER.filter((s) => groups.get(s)?.length);
  const active = filter !== "all" && !groups.get(filter)?.length ? "all" : filter;
  const shown = active === "all" ? present : [active];
  const serious = (groups.get("critical")?.length ?? 0) + (groups.get("high")?.length ?? 0);

  return (
    <div className="pb-6">
      <div className="px-4 pb-3 pt-4">
        <p className="text-body text-ink-2">
          <span className="text-ink">{plural(total, "finding")}</span> on {plural(owners, "result")}
          {serious > 0 && (
            <>
              , <span className="text-alarm">{serious} serious</span>
            </>
          )}
          .
        </p>
        <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Filter by severity">
          <Chip active={active === "all"} onClick={() => setFilter("all")} count={total}>
            All
          </Chip>
          {present.map((s) => (
            <Chip key={s} active={active === s} onClick={() => setFilter(s)} count={groups.get(s)!.length} severity={s}>
              {SEVERITY_LABEL[s]}
            </Chip>
          ))}
        </div>
      </div>

      <AnimatePresence initial={false} mode="popLayout">
        {shown.map((sev) => (
          <motion.section
            key={sev}
            layout
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: { duration: 0.12 } }}
            transition={{ type: "spring", stiffness: 420, damping: 36 }}
            className="px-4 pb-3"
          >
            <header className="flex h-8 items-center gap-2">
              <span className="h-[7px] w-[7px] rounded-[2px]" style={{ background: `var(--sev-${sev})` }} />
              <h3 className="text-small font-[600] text-ink-2">{SEVERITY_LABEL[sev]}</h3>
              <span className="text-micro tabular-nums text-ink-3">{groups.get(sev)!.length}</span>
              <span className="ml-1 h-px flex-1 bg-wire" />
            </header>
            <ul className="flex flex-col gap-1.5">
              {groups.get(sev)!.map((r) => (
                <FindingCard key={r.key} row={r} />
              ))}
            </ul>
          </motion.section>
        ))}
      </AnimatePresence>
    </div>
  );
}

function Chip({ active, onClick, count, severity, children }: { active: boolean; onClick: () => void; count: number; severity?: Severity; children: string }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "relative inline-flex h-[26px] items-center gap-1.5 rounded-chip border px-2 text-small transition-colors duration-150",
        active ? "border-wire-hi bg-plate-top text-ink" : "border-wire text-ink-3 hover:border-wire-hi hover:text-ink-2",
      )}
    >
      {severity && <span className="h-[6px] w-[6px] rounded-[2px]" style={{ background: `var(--sev-${severity})` }} />}
      {children}
      <span className={cn("tabular-nums", active ? "text-ink-2" : "text-ink-4")}>{count}</span>
    </button>
  );
}

const FindingCard = memo(function FindingCard({ row }: { row: Row }) {
  const { f, e } = row;
  const selected = useApp((s) => s.selectedId === e.id);
  const focus = () => {
    const s = useApp.getState();
    s.select(e.id);
    s.setView("board");
  };
  return (
    <li className={cn("overflow-hidden rounded-tile border bg-plate transition-colors", selected ? "border-mint-3" : "border-wire hover:border-wire-hi")}>
      <div className="flex items-start gap-2.5 px-3 pb-2 pt-2.5">
        <div className="min-w-0 flex-1">
          <div className="text-body text-ink">{f.label}</div>
          <div className={cn("selectable mt-0.5 break-words text-small text-ink-2", looksLikeIdent(f.value) && "ident")}>{f.value}</div>
        </div>
        <SeverityPill value={f.severity} />
      </div>
      <button
        type="button"
        onClick={focus}
        title="Show it on the board"
        className="group flex w-full items-center gap-2 border-t border-wire px-3 py-1.5 text-left transition-colors hover:bg-plate-hi"
      >
        <TypeTile type={e.type} size={20} state={tileState(e, selected)} />
        <span className={cn("min-w-0 flex-1 truncate text-small text-ink-2 group-hover:text-ink", identLabel(e) && "ident")}>{e.label}</span>
        <span className="flex-none truncate text-micro text-ink-4">from {f.source}</span>
      </button>
    </li>
  );
});

function NoFindings() {
  return (
    <div className="px-5 pb-6 pt-8">
      <svg width="120" height="56" viewBox="0 0 120 56" aria-hidden>
        <path d="M18 28 H102" stroke="var(--wire-hi)" strokeWidth="1" />
        {ORDER.map((s, k) => (
          <rect key={s} x={14.5 + k * 22} y={24.5} width={7} height={7} rx={2} fill="var(--ground)" stroke={`var(--sev-${s})`} strokeOpacity={0.55} />
        ))}
      </svg>
      <h2 className="display-soft mt-5 text-h3 text-ink">No findings in this case</h2>
      <p className="mt-2 text-body leading-[20px] text-ink-2">
        Findings are the things worth a second look: an email that appears in a breach, an open port with a known weakness, GPS coordinates left in a photo, a
        domain anyone can send mail as.
      </p>
      <p className="mt-3 text-body leading-[20px] text-ink-3">
        Sources add them as they answer. Search for something, or expand a result on the board, and they collect here by severity.
      </p>
    </div>
  );
}
