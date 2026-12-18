import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowsClockwise, MagnifyingGlass } from "@phosphor-icons/react";
import { putSettings } from "../../engine/api";
import type { KeyInfo, SourceInfo } from "../../engine/types";
import { useApp } from "../../store/app";
import { cn } from "../../lib/cn";
import { TYPE_META, typeMeta } from "../../lib/entity";
import { Button, Switch } from "../../ui/controls";
import { TypeTile } from "../../ui/entity-bits";
import { useKeys } from "../keys";
import { openKeySettings } from "../nav";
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
  // "Turn all on" leaves active and paid sources alone: each of those is a choice to make on its own
  const offPassive = sources.filter((s) => !s.active && !s.paid && !enabled(s));

  // key status for keyed sources; only asked for when there are any, since reading it may
  // make the system ask the person to unlock their keyring
  const keyed = sources.some((s) => s.needs_key);
  const keysLoad = useKeys((s) => s.load);
  const refreshKeys = useKeys((s) => s.refresh);
  useEffect(() => {
    if (online && keyed) void refreshKeys();
  }, [online, keyed, refreshKeys]);
  const keyInfo = useMemo(() => {
    const m = new Map<string, KeyInfo>();
    if (keysLoad.state === "ready") for (const k of keysLoad.data.keys) m.set(k.name, k);
    return m;
  }, [keysLoad]);

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    const list = [...sources].sort((a, b) => a.name.localeCompare(b.name));
    if (!t) return list;
    return list.filter(
      (s) =>
        s.name.toLowerCase().includes(t) ||
        s.description.toLowerCase().includes(t) ||
        (t.length >= 3 && tagsOf(s).some((tag) => tag.toLowerCase().includes(t))) ||
        s.accepts.some((k) => typeMeta(k).one.toLowerCase().includes(t) || typeMeta(k).many.toLowerCase().includes(t)),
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
        {offPassive.length > 0 && (
          <Button tone="quiet" size="sm" onClick={() => apply(Object.fromEntries(offPassive.map((s) => [s.id, true])))}>
            Turn all on
          </Button>
        )}
      </div>

      <ul className="overflow-hidden rounded-card border border-wire bg-plate">
        {shown.map((s) => (
          <SourceRow
            key={s.id}
            s={s}
            on={enabled(s)}
            saving={s.id in pending}
            onToggle={toggle}
            keyInfo={s.needs_key ? keyInfo.get(s.needs_key) : undefined}
            keys={keysLoad.state === "ready" ? (keysLoad.data.store.available ? "ready" : "no-store") : keysLoad.state === "error" ? "failed" : "loading"}
          />
        ))}
        {!shown.length && <li className="px-4 py-8 text-center text-small text-ink-3">No source matches “{q}”.</li>}
      </ul>
    </div>
  );
}

const TAG = "rounded-[5px] border border-wire-hi px-1.5 text-micro leading-[16px] text-ink-2";

/** The labels a source row carries next to its name; the filter matches them too. */
function tagsOf(s: SourceInfo): string[] {
  return [
    !s.network && "Runs on this machine",
    s.needs_key && "Needs an API key",
    s.active && "Contacts the target",
    s.paid && "Uses paid credits",
  ].filter((x): x is string => !!x);
}

/** How far the key list has got: "no-store" when keys cannot be kept on this system at all. */
type KeysStatus = "loading" | "failed" | "ready" | "no-store";

const SourceRow = memo(function SourceRow({
  s,
  on,
  saving,
  onToggle,
  keyInfo,
  keys,
}: {
  s: SourceInfo;
  on: boolean;
  saving: boolean;
  onToggle: (id: string, on: boolean) => void;
  keyInfo?: KeyInfo;
  keys: KeysStatus;
}) {
  return (
    <li className={cn("flex items-start gap-4 border-t border-wire px-4 py-3.5 first:border-t-0 transition-opacity", !on && "opacity-60")}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-body text-ink">{s.name}</span>
          {tagsOf(s).map((tag) => (
            <span key={tag} className={TAG} title={tag === "Runs on this machine" ? "Nothing leaves this machine" : undefined}>
              {tag}
            </span>
          ))}
        </div>
        <p className="mt-0.5 text-small leading-[17px] text-ink-3">{s.description}</p>
        {s.active && (
          <p className="mt-1.5 max-w-[60ch] text-small leading-[17px] text-ink-2">
            This lookup reaches the target&apos;s own servers, and the target can notice it. Off until you turn it on.
          </p>
        )}
        {s.paid && (
          <p className="mt-1.5 max-w-[60ch] text-small leading-[17px] text-ink-2">
            Each lookup spends credits from your paid plan with this service. Off until you turn it on.
          </p>
        )}
        {s.needs_key && <KeyLine name={s.needs_key} info={keyInfo} keys={keys} />}
        <div className="mt-2 flex flex-wrap items-center gap-1">
          {s.accepts.map((k) => (
            <span key={k} className="inline-flex h-[22px] items-center gap-1.5 rounded-[7px] border border-wire bg-ground pl-[3px] pr-2 text-micro text-ink-2">
              {k in TYPE_META && <TypeTile type={k} size={16} state="muted" className="!border-0" />}
              {typeMeta(k).many}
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

/** Whether a keyed source has its key, with a way to add one. */
function KeyLine({ name, info, keys }: { name: string; info?: KeyInfo; keys: KeysStatus }) {
  const has = keys === "ready" && info?.set === true;
  const text =
    keys === "no-store"
      ? "Skipped: this system has no secure place to keep its key."
      : keys === "loading"
        ? "Checking whether its key is saved."
        : keys === "failed" || !info || info.set === null
          ? "Vantage could not check whether its key is saved."
          : has
            ? `${info.service} key saved.`
            : "Skipped until you add its key.";
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
      <span className={cn("flex items-center gap-2 text-small", has ? "text-mint" : "text-ink-2")}>
        <span className="joint" data-state={has ? "done" : keys === "loading" ? "running" : "skipped"} />
        {text}
      </span>
      {keys !== "no-store" && keys !== "loading" && (
        <Button tone="quiet" size="sm" className="!h-6 !px-1.5" onClick={() => openKeySettings(name)}>
          {has ? "Change key" : "Add key"}
        </Button>
      )}
    </div>
  );
}
