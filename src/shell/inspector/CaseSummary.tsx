import { memo, useMemo } from "react";
import { motion } from "motion/react";
import { Sparkle } from "@phosphor-icons/react";
import type { ActivityItem, Entity, EntityType, Finding } from "../../engine/types";
import { SEVERITY_RANK } from "../../engine/types";
import { activeRuns, useApp } from "../../store/app";
import { cn } from "../../lib/cn";
import { TYPE_META } from "../../lib/entity";
import { ago, ms, plural } from "../../lib/format";
import { Button } from "../../ui/controls";
import { Joint, SeverityPill, TypeTile } from "../../ui/entity-bits";
import { BigCount, HintRow, MOD, Section, identLabel, looksLikeIdent, runLabelIdent } from "./bits";

/** What the Details tab shows when nothing is selected: the shape of the case at a glance. */
export const CaseSummary = memo(function CaseSummary() {
  // narrow picks, so dragging nodes around (which rewrites positions) does not redraw this
  const entities = useApp((s) => s.doc.entities);
  const seedId = useApp((s) => s.doc.seedId);
  const caseId = useApp((s) => s.doc.id);
  const name = useApp((s) => s.doc.name);
  const activity = useApp((s) => s.doc.activity);
  const runs = useApp((s) => s.runs);
  const select = useApp((s) => s.select);

  const data = useMemo(() => {
    const ents = Object.values(entities);
    const seed = (seedId && entities[seedId]) || ents.find((e) => e.seed);
    const byType = new Map<EntityType, number>();
    const sources = new Set<string>();
    const findings: { f: Finding; e: Entity }[] = [];
    for (const e of ents) {
      byType.set(e.type, (byType.get(e.type) ?? 0) + 1);
      for (const s of e.sources ?? (e.source ? [e.source] : [])) if (s !== "input") sources.add(s);
      for (const f of e.findings ?? []) findings.push({ f, e });
    }
    findings.sort((a, b) => SEVERITY_RANK[b.f.severity] - SEVERITY_RANK[a.f.severity]);
    const types = [...byType.entries()].sort((a, b) => b[1] - a[1]);
    return { ents, seed, types, findings, sources: sources.size };
  }, [entities, seedId]);

  const lastRun = useMemo(() => activeRuns(runs, caseId)[0], [runs, caseId]);
  // by time rather than position, so a log written oldest first still reads right
  const lastLogged = useMemo(
    () => activity.reduce<ActivityItem | undefined>((best, a) => ((a.kind === "run" || a.kind === "expand") && (!best || a.at > best.at) ? a : best), undefined),
    [activity],
  );

  if (!data.ents.length) return <EmptyCase />;

  const max = data.types[0]?.[1] ?? 1;
  const alarming = data.findings.filter((x) => SEVERITY_RANK[x.f.severity] >= SEVERITY_RANK.medium).length;

  let i = 0;
  return (
    <div className="pb-6">
      <div className="relative px-4 pb-5 pt-4">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 h-36 dot-field opacity-50 [mask-image:linear-gradient(to_bottom,#000,transparent)]"
        />
        <div className="relative">
          <div className="text-small text-ink-3">Nothing selected. This is the case so far.</div>
          <h2 className="display-soft mt-1.5 break-words text-h3 text-ink">{name}</h2>
          {data.seed && (
            <button
              type="button"
              onClick={() => select(data.seed!.id)}
              className="mt-3 flex w-full items-center gap-2.5 rounded-tile border border-wire bg-ground py-1.5 pl-1.5 pr-2.5 text-left transition-colors hover:border-wire-hi"
            >
              <TypeTile type={data.seed.type} size={28} state="seed" />
              <span className="min-w-0 flex-1">
                <span className="block text-micro text-ink-3">Started from this {TYPE_META[data.seed.type].one.toLowerCase()}</span>
                <span className={cn("block truncate text-body text-ink", identLabel({ ...data.seed, label: data.seed.value }) && "ident text-small")}>
                  {data.seed.value}
                </span>
              </span>
            </button>
          )}
          <div className="mt-5 grid grid-cols-3 gap-3">
            <BigCount value={data.ents.length} label={data.ents.length === 1 ? "result" : "results"} />
            <BigCount value={data.findings.length} label={data.findings.length === 1 ? "finding" : "findings"} tone={alarming ? "alarm" : "ink"} />
            <BigCount value={data.sources} label={data.sources === 1 ? "source" : "sources"} />
          </div>
        </div>
      </div>

      <Section title="What is in it" count={data.types.length} index={i++}>
        <ul className="flex flex-col">
          {data.types.map(([type, n]) => (
            <li key={type} className="flex items-center gap-2.5 py-[3px]">
              <TypeTile type={type} size={22} state="muted" />
              <span className="w-[112px] flex-none truncate text-small text-ink-2">{n === 1 ? TYPE_META[type].one : TYPE_META[type].many}</span>
              <span className="relative h-[3px] flex-1 overflow-hidden rounded-full bg-plate-hi">
                <motion.span
                  className="absolute inset-y-0 left-0 rounded-full bg-ink-3"
                  initial={{ width: 0 }}
                  animate={{ width: `${Math.max(6, (n / max) * 100)}%` }}
                  transition={{ type: "spring", stiffness: 160, damping: 26, delay: 0.05 }}
                />
              </span>
              <span className="w-6 flex-none text-right text-small tabular-nums text-ink">{n}</span>
            </li>
          ))}
        </ul>
      </Section>

      {data.findings.length > 0 && (
        <Section
          title="Needs a look"
          count={data.findings.length}
          index={i++}
          aside={
            data.findings.length > 3 ? (
              <button type="button" onClick={() => useApp.getState().setInspector({ tab: "findings" })} className="text-micro text-ink-3 hover:text-ink-2">
                See all
              </button>
            ) : undefined
          }
        >
          <ul className="flex flex-col gap-1">
            {data.findings.slice(0, 3).map(({ f, e }, k) => (
              <li key={`${e.id}|${f.label}|${k}`}>
                <button
                  type="button"
                  onClick={() => select(e.id)}
                  className="grid w-full grid-cols-[66px_minmax(0,1fr)] items-start gap-2.5 rounded-tile px-1.5 py-1.5 text-left transition-colors hover:bg-plate-hi"
                >
                  <span className="pt-px">
                    <SeverityPill value={f.severity} />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-body text-ink">{f.label}</span>
                    <span className="block truncate text-small text-ink-3">
                      {f.value && <span className={cn("text-ink-2", looksLikeIdent(f.value) && "ident")}>{f.value} </span>}
                      on {e.label}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {(lastRun || lastLogged) && (
        <Section title="Last run" index={i++}>
          {lastRun ? (
            <div className="flex items-start gap-2.5">
              <span className="flex pt-[4.5px]">
                <Joint
                  state={lastRun.status === "running" ? "running" : lastRun.status === "failed" ? "error" : lastRun.status === "cancelled" ? "skipped" : "done"}
                  size={7}
                />
              </span>
              <div className="min-w-0 text-small">
                <div className="text-ink">
                  {lastRun.kind === "investigate" ? "Searched" : "Expanded"}{" "}
                  <span
                    className={cn(
                      runLabelIdent(lastRun.label, lastRun.kind === "expand" && lastRun.entityId ? entities[lastRun.entityId] : undefined) && "ident",
                    )}
                  >
                    {lastRun.label}
                  </span>
                </div>
                <div className="text-ink-3">
                  {lastRun.status === "running"
                    ? `Running, ${plural(lastRun.found, "result")} so far`
                    : lastRun.status === "failed"
                      ? (lastRun.error ?? "The run failed")
                      : lastRun.status === "cancelled"
                        ? `Stopped after ${plural(lastRun.found, "result")}`
                        : `${plural(lastRun.found, "result")} in ${ms((lastRun.endedAt ?? lastRun.startedAt) - lastRun.startedAt)}, ${ago(lastRun.endedAt ?? lastRun.startedAt)}`}
                </div>
              </div>
            </div>
          ) : (
            lastLogged && (
              <div className="flex items-start gap-2.5">
                <span className="flex pt-[4.5px]">
                  <Joint state="done" size={7} />
                </span>
                <div className="min-w-0 text-small">
                  <div className="text-ink">{lastLogged.text}</div>
                  <div className="text-ink-3">{ago(lastLogged.at)}</div>
                </div>
              </div>
            )
          )}
        </Section>
      )}

      <Section title="Shortcuts" index={i++}>
        <Hints />
      </Section>
    </div>
  );
});

function Hints() {
  return (
    <div>
      <HintRow keys={[MOD, "K"]}>Search for anything or run a command</HintRow>
      <HintRow keys={["E"]}>Expand the selected result</HintRow>
      <HintRow keys={[MOD, "F"]}>Find on the board</HintRow>
      <HintRow keys={["L"]}>Draw a link from the selected card</HintRow>
      <HintRow keys={["H"]}>Hide the selected cards on the board</HintRow>
      <HintRow keys={["1–5"]}>Switch between the five views</HintRow>
      <HintRow keys={[MOD, "I"]}>Hide or show this panel</HintRow>
    </div>
  );
}

function EmptyCase() {
  const openDemo = useApp((s) => s.openDemo);
  const hasDemo = useApp((s) => s.index.some((m) => m.demo));
  return (
    <div className="px-5 pb-6 pt-7">
      <EmptyDiagram />
      <h2 className="display-soft mt-6 text-h3 text-ink">Nothing to inspect yet</h2>
      <p className="mt-2 text-body leading-[20px] text-ink-2">
        Search for an email, username, domain, IP address, phone number or wallet. Whatever turns up lands on the board, and anything you click is explained
        here.
      </p>
      {!hasDemo && (
        <Button tone="plain" icon={Sparkle} className="mt-5" onClick={() => void openDemo()}>
          Open the demo case
        </Button>
      )}
      <div className="mt-7 border-t border-wire pt-4">
        <Hints />
      </div>
    </div>
  );
}

/** One empty tile wired to two open joints: a seed waiting for its first leads. */
function EmptyDiagram() {
  return (
    <svg width="148" height="72" viewBox="0 0 148 72" aria-hidden className="overflow-visible">
      <path d="M44 36 H96 M96 36 V14 H128 M96 36 V58 H128" fill="none" stroke="var(--wire-hi)" strokeWidth="1" />
      <rect x="8.5" y="18.5" width="35" height="35" rx="9.5" fill="var(--plate)" stroke="var(--wire-hi)" strokeDasharray="3 3" />
      <rect x="92.5" y="32.5" width="7" height="7" rx="2" fill="var(--ground)" stroke="var(--wire-hi)" />
      <rect x="127.5" y="10.5" width="7" height="7" rx="2" fill="var(--ground)" stroke="var(--wire-hi)" />
      <rect x="127.5" y="54.5" width="7" height="7" rx="2" fill="var(--ground)" stroke="var(--wire-hi)" />
      <rect x="22" y="32" width="8" height="8" rx="2" fill="var(--mint)" className="animate-pulse" />
    </svg>
  );
}
