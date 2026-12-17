import { useEffect, useRef, useState, type RefObject } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Clock, Export, GlobeHemisphereWest, Graph, IdentificationCard, Stop, Table } from "@phosphor-icons/react";
import { activeRuns, useApp, type Run, type View } from "../store/app";
import { cn } from "../lib/cn";
import { ms, plural } from "../lib/format";
import { Button, IconButton, Segmented, Tip } from "../ui/controls";
import { Joint, RollingNumber } from "../ui/entity-bits";
import { ExportMenu } from "../report/ExportMenu";

const VIEWS: { value: View; label: string; icon: typeof Graph }[] = [
  { value: "board", label: "Board", icon: Graph },
  { value: "profile", label: "Profile", icon: IdentificationCard },
  { value: "globe", label: "Globe", icon: GlobeHemisphereWest },
  { value: "timeline", label: "Timeline", icon: Clock },
  { value: "table", label: "Table", icon: Table },
];

export function Toolbar() {
  const view = useApp((s) => s.view);
  const setView = useApp((s) => s.setView);
  const depth = useApp((s) => s.prefs.depth);
  const setPrefs = useApp((s) => s.setPrefs);
  const [exportAt, setExportAt] = useState<{ x: number; y: number } | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const narrow = useNarrow(bar, 980);
  const tight = useNarrow(bar, 720);

  return (
    <div ref={bar} className="flex h-11 flex-none items-center gap-3 px-1">
      <div data-tour="views" className="flex-none">
        <Segmented
          value={view}
          onChange={setView}
          layoutKey="views"
          compact={narrow}
          options={VIEWS.map((v) => ({ value: v.value, label: v.label, icon: v.icon }))}
        />
      </div>
      <RunReadout />
      <div className="flex-1" />
      <Tip label="How far Vantage follows new leads on its own" side="bottom">
        <div className="flex flex-none items-center gap-2" data-tour="depth">
          {!tight && <span className="text-small text-ink-3">Depth</span>}
          <Segmented
            size="sm"
            layoutKey="depth"
            value={String(depth) as "1" | "2" | "3"}
            onChange={(v) => setPrefs({ depth: Number(v) as 1 | 2 | 3 })}
            options={[
              { value: "1", label: "1", title: "Only the thing you searched" },
              { value: "2", label: "2", title: "Also follow confirmed emails, domains, IPs and wallets" },
              { value: "3", label: "3", title: "One more hop. Slower, and noisier" },
            ]}
          />
        </div>
      </Tip>
      {tight ? (
        <IconButton
          icon={Export}
          label="Export"
          className="flex-none"
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            setExportAt({ x: r.right - 240, y: r.bottom + 6 });
          }}
        />
      ) : (
        <Button
          tone="plain"
          icon={Export}
          className="flex-none"
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            setExportAt({ x: r.right - 240, y: r.bottom + 6 });
          }}
        >
          Export
        </Button>
      )}
      {exportAt && <ExportMenu x={exportAt.x} y={exportAt.y} onClose={() => setExportAt(null)} />}
    </div>
  );
}

/** True while the element is narrower than the given width. */
function useNarrow(ref: RefObject<HTMLElement | null>, below: number): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width < below));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, below]);
  return narrow;
}

/** Live readout of the newest run in this case: a rolling count and one joint per source. */
function RunReadout() {
  const caseId = useApp((s) => s.doc.id);
  const runs = useApp((s) => s.runs);
  const cancelRun = useApp((s) => s.cancelRun);
  const [now, setNow] = useState(Date.now());
  const list = activeRuns(runs, caseId);
  const running = list.filter((r) => r.status === "running");
  const latest: Run | undefined = running[0] ?? list[0];
  const visible = latest && (latest.status === "running" || now - (latest.endedAt ?? 0) < 9000);

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  return (
    <AnimatePresence mode="popLayout">
      {visible && latest && (
        <motion.div
          key={latest.id}
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ type: "spring", stiffness: 420, damping: 34 }}
          className="flex min-w-0 shrink items-center gap-3 overflow-hidden rounded-tile border border-wire bg-slab py-1 pl-3 pr-1.5"
          data-tour="readout"
        >
          <div className="flex flex-none items-baseline gap-1.5">
            <span className="text-small text-ink-3">Found</span>
            <RollingNumber value={latest.found} className={cn("display text-[22px] leading-none", latest.status === "running" ? "text-mint" : "text-ink")} />
          </div>
          <SourceJoints run={latest} />
          <span className="min-w-0 max-w-[220px] truncate text-small text-ink-3">{describe(latest, now)}</span>
          {latest.status === "running" && (
            <button
              onClick={() => running.forEach((r) => cancelRun(r.id))}
              className="flex h-6 flex-none items-center gap-1 rounded-[6px] px-1.5 text-small text-ink-2 hover:bg-plate-hi hover:text-ink"
            >
              <Stop size={12} weight="fill" /> Stop
            </button>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function SourceJoints({ run }: { run: Run }) {
  const items = Object.values(run.sources).slice(0, 48);
  if (!items.length) return <Joint state="running" />;
  return (
    // Two fixed rows, filling column by column, so a long source list grows sideways by half and never wraps into the controls
    <div className="grid flex-none grid-flow-col grid-rows-2 gap-[3px]">
      {items.map((s) => (
        <Tip key={s.key} label={`${s.name}: ${stateText(s.state)}${s.count ? `, ${s.count}` : ""}${s.ms ? ` in ${ms(s.ms)}` : ""}`} side="bottom">
          <Joint state={s.state} size={7} />
        </Tip>
      ))}
    </div>
  );
}

function stateText(s: string): string {
  return (
    {
      queued: "waiting",
      running: "asking",
      done: "answered",
      empty: "nothing found",
      error: "failed",
      skipped: "skipped",
      limited: "rate limited",
    } as Record<string, string>
  )[s] ?? s;
}

function describe(r: Run, now: number): string {
  const srcs = Object.values(r.sources);
  const doneCount = srcs.filter((s) => !["queued", "running"].includes(s.state)).length;
  if (r.status === "running") return `${doneCount} of ${srcs.length || "?"} sources answered for ${r.label}`;
  if (r.status === "failed") return r.error ?? "The run failed";
  if (r.status === "cancelled") return "Stopped";
  const secs = Math.round(((r.endedAt ?? now) - r.startedAt) / 100) / 10;
  return `${plural(r.found, "result")} in ${secs}s${r.truncated ? ", stopped at the cap" : ""}`;
}
