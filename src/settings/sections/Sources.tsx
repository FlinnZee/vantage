import { memo, useCallback, useMemo, useRef, useState } from "react";
import { ArrowsClockwise, MagnifyingGlass } from "@phosphor-icons/react";
import { putSettings } from "../../engine/api";
import type { SourceInfo } from "../../engine/types";
import { useApp } from "../../store/app";
import { cn } from "../../lib/cn";
import { TYPE_META } from "../../lib/entity";
import { Button, Switch } from "../../ui/controls";
import { TypeTile } from "../../ui/entity-bits";
import { SectionHead, readableError } from "../ui";

export function SourcesSection() {
  const status = useApp((s) => s.backend.status);
  const sources = useApp((s) => s.backend.sources);
  const retry = useApp((s) => s.retryBackend);
  const [q, setQ] = useState("");
  // optimistic switch positions while a save is in flight
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const online = status === "online";

  const enabled = (s: SourceInfo) => pending[s.id] ?? s.enabled;
  const onCount = sources.filter(enabled).length;

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    const list = [...sources].sort((a, b) => a.name.localeCompare(b.name));
    if (!t) return list;
    return list.filter(
      (s) =>
        s.name.toLowerCase().includes(t) ||
        s.description.toLowerCase().includes(t) ||
        s.accepts.some((k) => TYPE_META[k].one.toLowerCase().includes(t) || TYPE_META[k].many.toLowerCase().includes(t)),
    );
  }, [sources, q]);

  // Saves go out one at a time, each carrying every switch position known at that
  // moment, so two quick clicks cannot land at the engine in the wrong order.
  const pendingRef = useRef<Record<string, boolean>>({});
  const queue = useRef<Promise<void>>(Promise.resolve());
  const apply = useCallback((changes: Record<string, boolean>) => {
    pendingRef.current = { ...pendingRef.current, ...changes };
    setPending(pendingRef.current);
    queue.current = queue.current.then(async () => {
      const st = useApp.getState();
      const disabled = st.backend.sources.filter((s) => !(pendingRef.current[s.id] ?? s.enabled)).map((s) => s.id);
      try {
        await putSettings({ disabled_sources: disabled });
        await st.refreshSources();
      } catch (e) {
        st.toast(`That change was not saved. ${readableError(e, "The engine did not answer.")}`, "bad");
      } finally {
        // a later click on the same switch keeps its own pending position
        const rest = { ...pendingRef.current };
        for (const [id, v] of Object.entries(changes)) if (rest[id] === v) delete rest[id];
        pendingRef.current = rest;
        setPending(rest);
      }
    });
  }, []);
  const toggle = useCallback((id: string, on: boolean) => apply({ [id]: on }), [apply]);

  if (!online) {
    return (
      <div>
        <SectionHead title="Sources">Each source is one place Vantage asks. Turn off the ones you do not want contacted.</SectionHead>
        <div className="flex flex-col items-start rounded-card border border-wire bg-plate px-5 py-6">
          <p className="text-body text-ink">{status === "booting" ? "The lookup engine is starting." : "The lookup engine is not answering."}</p>
          <p className="mt-1 max-w-[52ch] text-small text-ink-3">
            The list of sources comes from the engine, so it shows up here once the engine is running. Vantage keeps trying in the background.
          </p>
          {status !== "booting" && (
            <Button tone="plain" size="sm" className="mt-4" icon={ArrowsClockwise} onClick={() => void retry()}>
              Check again
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div>
      <SectionHead title="Sources">
        Each source is one place Vantage asks. Turn off the ones you do not want contacted; they are skipped by every search and expansion until you turn them
        back on.
      </SectionHead>

      <div className="mb-4 flex items-center gap-3">
        <label className="relative flex h-8 flex-1 items-center">
          <MagnifyingGlass size={14} className="pointer-events-none absolute left-2.5 text-ink-3" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Filter by name or by what it looks up"
            aria-label="Filter sources"
            spellCheck={false}
            className="h-full w-full rounded-chip border border-wire bg-ground pl-8 pr-2.5 text-body text-ink placeholder:text-ink-4 focus:border-mint-3 focus:outline-none"
          />
        </label>
        <span className="flex-none text-small tabular-nums text-ink-3">
          <span className="text-ink">{onCount}</span> of {sources.length} on
        </span>
        {onCount < sources.length && (
          <Button tone="quiet" size="sm" onClick={() => apply(Object.fromEntries(sources.filter((s) => !enabled(s)).map((s) => [s.id, true])))}>
            Turn all on
          </Button>
        )}
      </div>

      <ul className="overflow-hidden rounded-card border border-wire bg-plate">
        {shown.map((s) => (
          <SourceRow key={s.id} s={s} on={enabled(s)} saving={s.id in pending} onToggle={toggle} />
        ))}
        {!shown.length && <li className="px-4 py-8 text-center text-small text-ink-3">No source matches “{q}”.</li>}
      </ul>
    </div>
  );
}

const SourceRow = memo(function SourceRow({
  s,
  on,
  saving,
  onToggle,
}: {
  s: SourceInfo;
  on: boolean;
  saving: boolean;
  onToggle: (id: string, on: boolean) => void;
}) {
  return (
    <li className={cn("flex items-start gap-4 border-t border-wire px-4 py-3.5 first:border-t-0 transition-opacity", !on && "opacity-60")}>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="text-body text-ink">{s.name}</span>
          {!s.network && (
            <span className="rounded-[5px] border border-wire-hi px-1.5 text-micro leading-[16px] text-ink-2" title="Nothing leaves this machine">
              Runs on this machine
            </span>
          )}
        </div>
        <p className="mt-0.5 text-small leading-[17px] text-ink-3">{s.description}</p>
        <div className="mt-2 flex flex-wrap items-center gap-1">
          {s.accepts.map((k) => (
            <span key={k} className="inline-flex h-[22px] items-center gap-1.5 rounded-[7px] border border-wire bg-ground pl-[3px] pr-2 text-micro text-ink-2">
              <TypeTile type={k} size={16} state="muted" className="!border-0" />
              {TYPE_META[k].many}
            </span>
          ))}
        </div>
      </div>
      <div className="flex items-center gap-2 pt-0.5">
        {saving && <span className="joint" data-state="running" aria-label="Saving" />}
        <Switch checked={on} onChange={(v) => onToggle(s.id, v)} label={`${on ? "Turn off" : "Turn on"} ${s.name}`} />
      </div>
    </li>
  );
});
