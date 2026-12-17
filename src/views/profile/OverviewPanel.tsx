import { memo, useMemo } from "react";
import { motion } from "motion/react";
import { Clock, TreeStructure } from "@phosphor-icons/react";
import { useApp } from "../../store/app";
import { cn } from "../../lib/cn";
import { Button } from "../../ui/controls";
import { Joint, TypeTile, tileState } from "../../ui/entity-bits";
import { isIdentifier } from "./EntityRow";
import { FindingLine } from "./FindingLine";
import { SectionTitle } from "./bits";
import { parseDate, type Dossier, type Lead } from "./dossier";
import type { ProfileTab } from "./Profile";

export const OverviewPanel = memo(function OverviewPanel({
  d,
  width,
  selectedId,
  onSelect,
  onJump,
}: {
  d: Dossier;
  width: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onJump: (t: ProfileTab) => void;
}) {
  const wide = width >= 900;
  const top = d.findings.slice(0, 5);
  const [first, ...rest] = d.summary;

  return (
    <div className={cn(wide ? "grid grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] gap-12" : "flex flex-col gap-11")}>
      <section className="min-w-0">
        <div className="max-w-[62ch]">
          <p className="selectable display-soft break-words text-[21px] leading-[30px] text-ink [overflow-wrap:anywhere]">{first}</p>
          {rest.length > 0 && <p className="selectable mt-3 break-words text-lead leading-[25px] text-ink-2 [overflow-wrap:anywhere]">{rest.join(" ")}</p>}
        </div>

        <div className="mt-9">
          <SectionTitle
            count={d.findings.length}
            right={
              d.findings.length > top.length ? (
                <button onClick={() => onJump("exposure")} className="text-small text-ink-3 transition-colors hover:text-ink">
                  See all {d.findings.length}
                </button>
              ) : undefined
            }
          >
            Top findings
          </SectionTitle>
          {top.length ? (
            <div className="-mx-3 flex flex-col">
              {top.map((r, i) => (
                <motion.div
                  key={r.key}
                  initial={{ opacity: 0, x: -8 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ type: "spring", stiffness: 420, damping: 32, delay: 0.04 * i }}
                >
                  <FindingLine row={r} selected={r.entity.id === selectedId} onSelect={onSelect} />
                </motion.div>
              ))}
            </div>
          ) : (
            <p className="text-body text-ink-3">Nothing has been flagged. Findings appear here when a source spots a breach, an open service or a leaked position.</p>
          )}
        </div>
      </section>

      <aside className={cn("min-w-0", !wide && width >= 640 && "grid grid-cols-2 gap-x-10")}>
        <div className="min-w-0">
          <SectionTitle count={d.leads.length || undefined}>Check next</SectionTitle>
          {d.leads.length ? (
            <div className="-mx-2 flex flex-col">
              {d.leads.map((l) => (
                <LeadRow key={l.entity.id} lead={l} selected={l.entity.id === selectedId} onSelect={onSelect} />
              ))}
            </div>
          ) : (
            <p className="text-body text-ink-3">Every lead in this case has been followed. Search something new on the board to keep going.</p>
          )}
        </div>

        <div className={cn("min-w-0", (wide || width < 640) && "mt-9")}>
          <Traces d={d} />

          {d.sources.length > 0 && (
            <div className="mt-9 first:mt-0">
              <SectionTitle count={d.sources.length}>Where it came from</SectionTitle>
              <SourceBars d={d} />
            </div>
          )}
        </div>
      </aside>
    </div>
  );
});

const LeadRow = memo(function LeadRow({ lead, selected, onSelect }: { lead: Lead; selected: boolean; onSelect: (id: string) => void }) {
  const e = lead.entity;
  const expand = useApp((s) => s.expand);
  const online = useApp((s) => s.backend.status === "online");
  return (
    <div className={cn("group flex items-center gap-3 rounded-tile py-2 pl-2 pr-1.5 transition-colors", selected ? "bg-plate-hi" : "hover:bg-plate")}>
      <span title="Not expanded yet" className="flex w-2 justify-center">
        <Joint state={selected ? "done" : "lead"} size={7} />
      </span>
      <button onClick={() => onSelect(e.id)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <TypeTile type={e.type} size={30} state={tileState(e, selected)} />
        <span className="min-w-0 flex-1">
          <span className={cn("block truncate text-body text-ink", isIdentifier(e) && "ident")}>{e.label}</span>
          <span className="block truncate text-small text-ink-3">{lead.reason}</span>
        </span>
      </button>
      <Button
        size="sm"
        tone="quiet"
        icon={TreeStructure}
        disabled={!online}
        title={online ? `Run every source that accepts this ${e.type}` : "The lookup engine is offline"}
        onClick={() => expand(e.id)}
        className="opacity-70 group-hover:opacity-100"
      >
        Expand
      </Button>
    </div>
  );
});

/**
 * Dated traces by year, one square per dated event. Shows at a glance whether
 * the footprint is old and steady or a recent burst.
 */
function Traces({ d }: { d: Dossier }) {
  const setView = useApp((s) => s.setView);
  const years = useMemo(() => {
    const byYear = new Map<number, number>();
    for (const e of d.all)
      for (const t of e.times ?? []) {
        const at = parseDate(t.at);
        if (at) byYear.set(at.getUTCFullYear(), (byYear.get(at.getUTCFullYear()) ?? 0) + 1);
      }
    if (!byYear.size) return null;
    const ys = [...byYear.keys()];
    const lo = Math.min(...ys);
    const hi = Math.max(...ys);
    return { lo, hi, cols: Array.from({ length: hi - lo + 1 }, (_, i) => ({ year: lo + i, n: byYear.get(lo + i) ?? 0 })) };
  }, [d.all]);

  if (!years) return null;
  const tallest = Math.max(...years.cols.map((c) => c.n));
  const total = years.cols.reduce((n, c) => n + c.n, 0);

  return (
    <div>
      <SectionTitle
        count={total}
        right={
          <button onClick={() => setView("timeline")} className="inline-flex items-center gap-1 text-small text-ink-3 transition-colors hover:text-ink">
            <Clock size={13} /> Open the timeline
          </button>
        }
      >
        Dated traces
      </SectionTitle>
      <button onClick={() => setView("timeline")} className="block w-full rounded-tile text-left" aria-label="Open the timeline">
        <div className="flex h-[58px] items-end gap-[3px]">
          {years.cols.map((c, i) => (
            <div key={c.year} className="flex min-w-0 flex-1 flex-col-reverse items-center gap-[3px]" title={`${c.year}: ${c.n} dated ${c.n === 1 ? "event" : "events"}`}>
              <span className="h-px w-full bg-wire-hi" />
              {Array.from({ length: Math.min(c.n, 6) }, (_, k) => (
                <motion.span
                  key={k}
                  initial={{ opacity: 0, scale: 0 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ type: "spring", stiffness: 520, damping: 24, delay: 0.15 + i * 0.03 + k * 0.05 }}
                  className="block h-[7px] w-[7px] rounded-[2px] bg-ink-3"
                  style={c.n === tallest ? { background: "var(--ink-2)" } : undefined}
                />
              ))}
            </div>
          ))}
        </div>
        <div className="mt-1.5 flex justify-between text-micro tabular-nums text-ink-3">
          <span>{years.lo}</span>
          {years.hi !== years.lo && <span>{years.hi}</span>}
        </div>
      </button>
    </div>
  );
}

function SourceBars({ d }: { d: Dossier }) {
  const shown = d.sources.slice(0, 6);
  const max = shown[0]?.count ?? 1;
  return (
    <div className="flex flex-col gap-2.5">
      {shown.map((s, i) => (
        <div key={s.name} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
          <span className="truncate text-small text-ink-2">{s.name}</span>
          <span className="text-small tabular-nums text-ink-3">{s.count}</span>
          <span className="col-span-2 block h-px bg-wire">
            <motion.span
              className="block h-px origin-left bg-ink-3"
              initial={{ scaleX: 0 }}
              animate={{ scaleX: s.count / max }}
              transition={{ type: "spring", stiffness: 160, damping: 26, delay: 0.1 + i * 0.05 }}
            />
          </span>
        </div>
      ))}
      {d.sources.length > shown.length && <span className="text-small text-ink-3">and {d.sources.length - shown.length} more</span>}
    </div>
  );
}
