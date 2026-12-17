import { memo, useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Stop } from "@phosphor-icons/react";
import type { ActivityItem, SourceState } from "../../engine/types";
import { activeRuns, useApp, type Run, type RunSource } from "../../store/app";
import { cn } from "../../lib/cn";
import { ago, ms } from "../../lib/format";
import { Joint, RollingNumber } from "../../ui/entity-bits";
import { runLabelIdent } from "./bits";

const PAGE = 120;

function useNow(every: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), every);
    return () => window.clearInterval(t);
  }, [every]);
  return now;
}

export function ActivityTab() {
  const caseId = useApp((s) => s.doc.id);
  const runs = useApp((s) => s.runs);
  const activity = useApp((s) => s.doc.activity);
  const running = useMemo(() => activeRuns(runs, caseId).filter((r) => r.status === "running"), [runs, caseId]);

  return (
    <div className="pb-6">
      <AnimatePresence initial={false}>
        {running.length > 0 && (
          <motion.div
            key="live"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ type: "spring", stiffness: 380, damping: 36 }}
            className="overflow-hidden"
          >
            <div className="flex flex-col gap-2 px-3 pb-1 pt-3">
              {running.map((r) => (
                <LiveRun key={r.id} run={r} />
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      {activity.length ? <Log items={activity} /> : running.length ? null : <NoActivity />}
    </div>
  );
}

// ------------------------------------------------------------------ live runs

const STATE_ORDER: Record<SourceState, number> = { running: 0, queued: 1, error: 2, limited: 3, done: 4, empty: 5, skipped: 6 };
const STATE_WORD: Record<SourceState, string> = {
  queued: "Waiting",
  running: "Asking",
  done: "Answered",
  empty: "Nothing found",
  error: "Failed",
  skipped: "Skipped",
  limited: "Rate limited",
};

function clock(msTotal: number): string {
  const s = Math.max(0, Math.floor(msTotal / 1000));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

const LiveRun = memo(function LiveRun({ run }: { run: Run }) {
  const now = useNow(1000);
  const cancelRun = useApp((s) => s.cancelRun);
  const target = useApp((s) => (run.entityId ? s.doc.entities[run.entityId] : undefined));
  const sources = useMemo(
    () => Object.values(run.sources).sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.name.localeCompare(b.name)),
    [run.sources],
  );
  const answered = sources.filter((s) => s.state !== "queued" && s.state !== "running").length;
  const pct = sources.length ? answered / sources.length : 0;

  return (
    <motion.section
      layout
      initial={{ opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ type: "spring", stiffness: 460, damping: 34 }}
      className="overflow-hidden rounded-card border border-[rgba(197,253,218,.22)] bg-plate shadow-[0_0_30px_-14px_rgba(78,139,95,.9)]"
      aria-live="polite"
    >
      <div className="flex items-start gap-2.5 px-3 pb-2.5 pt-3">
        <span className="flex pt-[5.5px]">
          <Joint state="running" size={8} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-body text-ink">
            {run.kind === "investigate" ? "Searching " : "Expanding "}
            <span className={cn(runLabelIdent(run.label, run.kind === "expand" ? target : undefined) && "ident text-small")}>{run.label}</span>
          </div>
          <div className="text-small tabular-nums text-ink-3">
            {sources.length ? `${answered} of ${sources.length} sources answered` : "Choosing which sources to ask"}
            <span className="text-ink-4">, </span>
            {clock(now - run.startedAt)}
          </div>
        </div>
        <div className="flex flex-col items-end">
          <RollingNumber value={run.found} className="display text-[22px] leading-none text-mint" />
          <span className="mt-1 text-micro text-ink-3">found</span>
        </div>
      </div>
      <div className="mx-3 h-px overflow-hidden bg-wire">
        <motion.div
          className="h-full bg-mint"
          initial={false}
          animate={{ width: `${pct * 100}%` }}
          transition={{ type: "spring", stiffness: 120, damping: 24 }}
        />
      </div>
      {sources.length > 0 && (
        <ul className="max-h-[232px] overflow-y-auto px-1.5 py-1.5">
          {sources.map((s) => (
            <SourceRow key={s.key} s={s} />
          ))}
        </ul>
      )}
      <div className="flex justify-end border-t border-wire px-2 py-1.5">
        <button
          type="button"
          onClick={() => cancelRun(run.id)}
          className="inline-flex h-7 items-center gap-1.5 rounded-chip px-2.5 text-small text-ink-2 transition-colors hover:bg-plate-hi hover:text-ink"
        >
          <Stop size={12} weight="fill" />
          Stop this run
        </button>
      </div>
    </motion.section>
  );
});

function SourceRow({ s }: { s: RunSource }) {
  return (
    <li className="flex h-[26px] items-center gap-2.5 rounded-[7px] px-1.5 text-small" title={s.error ?? STATE_WORD[s.state]}>
      <Joint state={s.state} size={7} />
      <span className={cn("min-w-0 flex-1 truncate", s.state === "queued" ? "text-ink-3" : "text-ink-2")}>{s.name}</span>
      {s.state === "done" && s.count != null && <span className="tabular-nums text-ink">{s.count}</span>}
      {(s.state === "error" || s.state === "limited" || s.state === "empty" || s.state === "skipped") && (
        <span className={cn("text-micro", s.state === "error" || s.state === "limited" ? "text-alarm" : "text-ink-3")}>{STATE_WORD[s.state]}</span>
      )}
      <span className="w-[46px] text-right text-micro tabular-nums text-ink-4">{s.ms != null ? ms(s.ms) : ""}</span>
    </li>
  );
}

// ------------------------------------------------------------------ log

function jointFor(a: ActivityItem): SourceState | "lead" | undefined {
  if (a.state) return a.state === "running" || a.state === "queued" ? undefined : a.state;
  if (a.kind === "run" || a.kind === "expand") return "done";
  return undefined;
}

function dayLabel(ts: number, now: number): string {
  const d = new Date(ts);
  const today = new Date(now);
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(today) - start(d)) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  if (diff < 7) return d.toLocaleDateString(undefined, { weekday: "long" });
  return d.toLocaleDateString(undefined, { day: "numeric", month: "long", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

const Log = memo(function Log({ items }: { items: ActivityItem[] }) {
  const now = useNow(30000);
  const [limit, setLimit] = useState(PAGE);
  const entities = useApp((s) => s.doc.entities);
  const select = useApp((s) => s.select);

  // newest first by time, whatever order the log was written in (older files and the demo are oldest first)
  const sorted = useMemo(() => [...items].sort((a, b) => b.at - a.at), [items]);

  const days = useMemo(() => {
    const out: { label: string; items: ActivityItem[] }[] = [];
    for (const a of sorted.slice(0, limit)) {
      const label = dayLabel(a.at, now);
      const last = out[out.length - 1];
      if (last && last.label === label) last.items.push(a);
      else out.push({ label, items: [a] });
    }
    return out;
  }, [sorted, limit, now]);

  return (
    <div className="px-4 pt-3">
      {days.map((d) => (
        <section key={d.label} className="mb-2">
          <h3 className="sticky top-0 z-10 -mx-4 bg-slab px-4 py-2 text-small font-[600] text-ink-2">{d.label}</h3>
          <ol className="relative">
            {/* the wire the joints hang on */}
            <span aria-hidden className="absolute bottom-2 left-[3px] top-2 w-px bg-wire" />
            {d.items.map((a) => {
              const linked = a.entityId && entities[a.entityId] ? a.entityId : null;
              const body = (
                <>
                  <span className="absolute left-0 top-[10.5px] flex">
                    <Joint state={jointFor(a)} size={7} />
                  </span>
                  <span className={cn("block text-small text-ink-2", linked && "group-hover:text-ink")}>{a.text}</span>
                  <span className="mt-px flex gap-2 text-micro text-ink-3">
                    <span title={new Date(a.at).toLocaleString()}>{ago(a.at, now)}</span>
                    {a.ms != null && <span className="tabular-nums">{ms(a.ms)}</span>}
                  </span>
                </>
              );
              return (
                <li key={a.id}>
                  {linked ? (
                    <button
                      type="button"
                      onClick={() => select(linked)}
                      className="group relative block w-full rounded-[8px] py-1.5 pl-5 pr-1 text-left transition-colors hover:bg-plate"
                    >
                      {body}
                    </button>
                  ) : (
                    <div className="relative py-1.5 pl-5 pr-1">{body}</div>
                  )}
                </li>
              );
            })}
          </ol>
        </section>
      ))}
      {items.length > limit && (
        <button
          type="button"
          onClick={() => setLimit((l) => l + PAGE)}
          className="mb-2 h-8 w-full rounded-tile border border-wire text-small text-ink-2 transition-colors hover:border-wire-hi hover:text-ink"
        >
          Show {Math.min(PAGE, items.length - limit)} older
        </button>
      )}
    </div>
  );
});

function NoActivity() {
  return (
    <div className="px-5 pb-6 pt-8">
      <svg width="40" height="70" viewBox="0 0 40 70" aria-hidden>
        <path d="M4 6 V64" stroke="var(--wire-hi)" />
        <rect x="0.5" y="6.5" width="7" height="7" rx="2" fill="var(--ground)" stroke="var(--wire-hi)" />
        <rect x="0.5" y="31.5" width="7" height="7" rx="2" fill="var(--ground)" stroke="var(--wire-hi)" />
        <rect x="0.5" y="56.5" width="7" height="7" rx="2" fill="var(--ground)" stroke="var(--wire-hi)" />
        <path d="M14 10 H36 M14 35 H30 M14 60 H33" stroke="var(--wire)" strokeWidth="3" strokeLinecap="round" />
      </svg>
      <h2 className="display-soft mt-5 text-h3 text-ink">No activity yet</h2>
      <p className="mt-2 text-body leading-[20px] text-ink-2">
        Every search, expansion and source that answers is written here, with how long it took. While a run is going you can watch each source report in and
        stop it at any point.
      </p>
    </div>
  );
}
