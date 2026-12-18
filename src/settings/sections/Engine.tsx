import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowsClockwise } from "@phosphor-icons/react";
import { getSettings, putSettings } from "../../engine/api";
import type { BackendSettings } from "../../engine/types";
import { useApp } from "../../store/app";
import { cn } from "../../lib/cn";
import { Button, Switch, TextField } from "../../ui/controls";
import { Feedback, Group, NumberField, Row, SectionHead, readableError } from "../ui";
import { NotInEngine, engineJson, useTor, useTorPolling } from "../../shell/torStatus";

// Bounds the engine enforces (backend/engine/settings.py); checked here too so a
// mistake shows up while typing rather than after Save.
const TIMEOUT = { min: 3, max: 60 };
const CONCURRENCY = { min: 1, max: 64 };
const CAP = { min: 50, max: 2000 };
const UA_MAX = 300;

type Draft = Pick<BackendSettings, "user_agent" | "timeout" | "concurrency" | "max_entities"> & { proxy: string };

function toDraft(s: BackendSettings): Draft {
  return { proxy: s.proxy ?? "", user_agent: s.user_agent, timeout: Math.round(s.timeout), concurrency: s.concurrency, max_entities: s.max_entities };
}

export function proxyProblem(raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  if (/\s/.test(v)) return "A proxy address cannot contain spaces.";
  const m = v.match(/^([a-z0-9]+):\/\//i);
  if (!m) return "Start with the scheme: http://, https://, socks5:// or socks5h://.";
  if (!["http", "https", "socks5", "socks5h"].includes(m[1].toLowerCase())) return `${m[1]}:// is not supported. Use http, https, socks5 or socks5h.`;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return "That is not a valid address. It should look like socks5://127.0.0.1:9050.";
  }
  if (!u.hostname) return "Add a host after the scheme, for example 127.0.0.1.";
  if (u.port && (Number(u.port) < 1 || Number(u.port) > 65535)) return "The port must be between 1 and 65535.";
  if ((u.pathname && u.pathname !== "/") || u.search || u.hash) return "Only the scheme, host and port belong here, no path.";
  return null;
}

function uaProblem(v: string): string | null {
  const t = v.trim();
  if (!t) return "The user agent cannot be empty.";
  if (t.length > UA_MAX) return `Keep it under ${UA_MAX} characters.`;
  if (/[^\x20-\x7e]/.test(t)) return "Only plain printable characters are allowed.";
  return null;
}

type Load = { state: "idle" | "loading" } | { state: "ready"; saved: BackendSettings } | { state: "error"; message: string };

export function EngineSection() {
  const status = useApp((s) => s.backend.status);
  const version = useApp((s) => s.backend.version);
  const sourceCount = useApp((s) => s.backend.sources.length);
  const retry = useApp((s) => s.retryBackend);
  const [load, setLoad] = useState<Load>({ state: "idle" });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ tone: "good" | "bad"; text: string } | null>(null);
  const ids = { proxy: useId(), ua: useId() };
  const online = status === "online";
  const tor = useTor((s) => s.status);

  const fetchSettings = useCallback(async () => {
    setLoad({ state: "loading" });
    try {
      const saved = await getSettings();
      setLoad({ state: "ready", saved });
      setDraft(toDraft(saved));
    } catch (e) {
      setLoad({ state: "error", message: readableError(e, "The settings could not be read.") });
    }
  }, []);

  useEffect(() => {
    if (online) void fetchSettings();
  }, [online, fetchSettings]);

  // Turning Tor on or off changes the proxy inside the engine. Show the new one, unless the
  // proxy field holds an edit of the person's own that is not saved yet.
  const latest = useRef({ load, draft });
  latest.current = { load, draft };
  const syncProxy = useCallback(async () => {
    let next: BackendSettings;
    try {
      next = await getSettings();
    } catch {
      return; // the next full load picks it up
    }
    const { load: was, draft: typed } = latest.current;
    const untouched = !typed || was.state !== "ready" || typed.proxy.trim() === (was.saved.proxy ?? "");
    setLoad({ state: "ready", saved: next });
    if (untouched) setDraft((d) => (d ? { ...d, proxy: next.proxy ?? "" } : toDraft(next)));
  }, []);

  useEffect(() => {
    if (result?.tone !== "good") return;
    const t = window.setTimeout(() => setResult(null), 4000);
    return () => window.clearTimeout(t);
  }, [result]);

  const saved = load.state === "ready" ? toDraft(load.saved) : null;
  const changes = useMemo(() => {
    if (!draft || !saved) return {} as Partial<BackendSettings>;
    const out: Partial<BackendSettings> = {};
    if (draft.proxy.trim() !== saved.proxy) out.proxy = draft.proxy.trim() || null;
    if (draft.user_agent.trim() !== saved.user_agent) out.user_agent = draft.user_agent.trim();
    if (draft.timeout !== saved.timeout) out.timeout = draft.timeout;
    if (draft.concurrency !== saved.concurrency) out.concurrency = draft.concurrency;
    if (draft.max_entities !== saved.max_entities) out.max_entities = draft.max_entities;
    return out;
  }, [draft, saved]);
  const dirty = Object.keys(changes).length > 0;
  const proxyErr = draft ? proxyProblem(draft.proxy) : null;
  // the built-in switch replaces the old way of pointing the proxy at a Tor of your own
  const builtInTor = !!tor?.available;
  // Tor's address is the proxy in effect (routing, or paused after a failure): a saved edit replaces it
  const torStopped = tor?.state === "failed";
  const torHoldsProxy = !!tor?.enabled && (tor.routing || (torStopped && !!tor.holding));
  const leavesTor = torHoldsProxy && changes.proxy !== undefined && !proxyErr;
  const uaErr = draft ? uaProblem(draft.user_agent) : null;
  const disabled = !online || load.state !== "ready" || !draft;

  const save = async () => {
    if (!dirty || proxyErr || uaErr) return;
    setSaving(true);
    setResult(null);
    try {
      const next = await putSettings(changes);
      setLoad({ state: "ready", saved: next });
      setDraft(toDraft(next));
      setResult({ tone: "good", text: "Saved. Lookups from now on use these settings." });
      if (changes.proxy !== undefined) void useTor.getState().refresh();
    } catch (e) {
      setResult({ tone: "bad", text: readableError(e, "The engine did not accept these settings.") });
    } finally {
      setSaving(false);
    }
  };

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => {
    setDraft((d) => (d ? { ...d, [k]: v } : d));
    setResult(null);
  };

  return (
    <div>
      <SectionHead title="Engine">
        The lookup engine runs on this machine and makes every request. These settings change how it reaches the outside world.
      </SectionHead>

      <div
        className={cn(
          "mb-6 flex items-center gap-3 rounded-card border px-4 py-3",
          online ? "border-[rgba(197,253,218,.2)] bg-[rgba(197,253,218,.04)]" : "border-wire bg-plate",
        )}
      >
        <span className="joint" data-state={online ? "done" : status === "booting" ? "running" : "error"} />
        <div className="min-w-0 flex-1">
          <div className="text-body text-ink">
            {online ? "Running" : status === "booting" ? "Starting up" : "Not answering"}
            {online && version && <span className="ml-2 text-small text-ink-3">version {version}</span>}
          </div>
          <div className="text-small text-ink-3">
            {online
              ? `${sourceCount} sources available. Changes here apply to the next lookup.`
              : status === "booting"
                ? "A cold start can take a few seconds. Settings unlock once it answers."
                : "Settings live inside the engine, so they can be changed once it is running again. Vantage keeps retrying."}
          </div>
        </div>
        {!online && status !== "booting" && (
          <Button tone="plain" size="sm" icon={ArrowsClockwise} onClick={() => void retry()}>
            Check again
          </Button>
        )}
      </div>

      {online && load.state === "error" && (
        <div className="mb-6 rounded-card border border-[rgba(255,107,98,.3)] bg-[rgba(255,107,98,.05)] px-4 py-3">
          <p className="text-body text-ink">The settings could not be loaded.</p>
          <p className="mt-0.5 text-small text-ink-2">{load.message}</p>
          <Button tone="plain" size="sm" className="mt-3" icon={ArrowsClockwise} onClick={() => void fetchSettings()}>
            Try again
          </Button>
        </div>
      )}

      <fieldset disabled={disabled} className={cn("min-w-0 transition-opacity", disabled && "opacity-55")}>
        <Group>
          <TorRow online={online && load.state === "ready"} onProxyChanged={syncProxy} />
          <Row
            title="Proxy"
            htmlFor={ids.proxy}
            help={
              builtInTor ? (
                <>
                  Route every lookup through a proxy of your own. Leave it empty to use the system proxy, if one is set, or to connect directly. Prefer{" "}
                  <span className="ident text-ink-2">socks5h://</span> so names are resolved through the proxy too.
                </>
              ) : (
                <>
                  Route every lookup through a proxy. Leave it empty to use the system proxy, if one is set, or to connect directly. A Tor you run yourself listens on{" "}
                  <span className="ident text-ink-2">socks5://127.0.0.1:9050</span> (Tor Browser uses port 9150). Prefer{" "}
                  <span className="ident text-ink-2">socks5h://</span> so names are resolved through the proxy too.
                </>
              )
            }
          >
            <div className="flex items-center gap-2">
              <TextField
                id={ids.proxy}
                mono
                value={draft?.proxy ?? ""}
                placeholder="socks5h://127.0.0.1:9050"
                onChange={(e) => set("proxy", e.target.value)}
                aria-invalid={!!proxyErr}
                className={cn("flex-1", proxyErr && "!border-[rgba(255,107,98,.55)]")}
              />
              {!builtInTor && (
                <Button tone="plain" size="md" onClick={() => set("proxy", "socks5h://127.0.0.1:9050")}>
                  Use Tor
                </Button>
              )}
              {draft?.proxy && (
                <Button tone="quiet" size="md" onClick={() => set("proxy", "")}>
                  Clear
                </Button>
              )}
            </div>
            <AnimatePresence>
              {proxyErr ? (
                <div key="err" className="mt-2">
                  <Feedback tone="bad">{proxyErr}</Feedback>
                </div>
              ) : leavesTor ? (
                <div key="tor" className="mt-2">
                  <Feedback tone="neutral">
                    {torStopped
                      ? changes.proxy
                        ? "Tor has stopped. Saving this sends lookups through this proxy instead, until Tor is started again."
                        : "Tor has stopped. Saving an empty proxy lets lookups go out directly, or through the system proxy, until Tor is started again."
                      : changes.proxy
                        ? "Saving this stops routing lookups through Tor: they go through this proxy instead. Tor keeps running until you turn it off."
                        : "Saving an empty proxy stops routing lookups through Tor: they go out directly, or through the system proxy. Tor keeps running until you turn it off."}
                  </Feedback>
                </div>
              ) : null}
            </AnimatePresence>
          </Row>

          <Row
            title="User agent"
            htmlFor={ids.ua}
            help="How the engine introduces itself to the sites it asks. The default looks like an ordinary desktop browser."
          >
            <TextField
              id={ids.ua}
              mono
              value={draft?.user_agent ?? ""}
              onChange={(e) => set("user_agent", e.target.value)}
              aria-invalid={!!uaErr}
              className={cn("text-small", uaErr && "!border-[rgba(255,107,98,.55)]")}
            />
            <AnimatePresence>
              {uaErr && (
                <div className="mt-2">
                  <Feedback tone="bad">{uaErr}</Feedback>
                </div>
              )}
            </AnimatePresence>
          </Row>

          <Row
            title="Request timeout"
            help="How long to wait for one site before giving up on it. Raise it when going through Tor."
            control={
              <NumberField
                label="timeout"
                value={draft?.timeout ?? 10}
                min={TIMEOUT.min}
                max={TIMEOUT.max}
                unit="seconds"
                onChange={(n) => set("timeout", n)}
                disabled={disabled}
              />
            }
          />
          <Row
            title="Requests at once"
            help="The most requests in flight across all runs. Lower is gentler on rate limits and slow connections."
            control={
              <NumberField
                label="requests at once"
                value={draft?.concurrency ?? 16}
                min={CONCURRENCY.min}
                max={CONCURRENCY.max}
                onChange={(n) => set("concurrency", n)}
                disabled={disabled}
              />
            }
          />
          <Row
            title="Result cap per run"
            help="A run stops adding results at this number, so a deep search cannot flood the board."
            control={
              <NumberField
                label="result cap"
                value={draft?.max_entities ?? 500}
                min={CAP.min}
                max={CAP.max}
                step={50}
                unit="results"
                onChange={(n) => set("max_entities", n)}
                disabled={disabled}
              />
            }
          />
        </Group>
      </fieldset>

      <div className="mt-5 flex min-h-[32px] items-center gap-3">
        <Button tone="primary" disabled={disabled || !dirty || !!proxyErr || !!uaErr || saving} onClick={() => void save()}>
          {saving ? "Saving" : "Save changes"}
        </Button>
        <Button tone="quiet" disabled={disabled || !dirty || saving} onClick={() => saved && setDraft(saved)}>
          Discard
        </Button>
        <div className="min-w-0 flex-1">
          <AnimatePresence mode="wait">
            {result ? (
              <Feedback key={result.text} tone={result.tone}>
                {result.text}
              </Feedback>
            ) : dirty && !disabled ? (
              <Feedback key="dirty" tone="neutral">
                {Object.keys(changes).length === 1 ? "One change not saved yet." : `${Object.keys(changes).length} changes not saved yet.`}
              </Feedback>
            ) : null}
          </AnimatePresence>
        </div>
      </div>

      <BundledData online={online} />
    </div>
  );
}

// ---------------------------------------------------------------- Tor and bundled data
// Both talk to the engine directly: GET/PUT /tor (through the shared state in
// shell/torStatus.ts, which the title bar's chip reads too) and GET /data, POST /data/update
// (backend/engine/tor.py and backend/engine/data_updates.py).

interface DataList {
  id: string;
  name: string;
  description: string;
  source: string;
  licence: string;
  /** the credit its licence asks for, one sentence */
  credit: string;
  updatable: boolean;
  note: string | null;
  in_use: "bundled" | "updated" | "missing";
  /** ISO date of the copy in use */
  version: string | null;
  bundled: string | null;
  updated: string | null;
  /** one more sentence about it, e.g. "494 sites in use." */
  detail: string | null;
  checked: string | null;
  error: string | null;
}

interface DataResult {
  id: string;
  outcome: "updated" | "current" | "failed" | "limited";
  message: string;
}

interface DataOverview {
  available: boolean;
  message: string | null;
  updating: boolean;
  lists: DataList[];
  results?: DataResult[];
}

function TorRow({ online, onProxyChanged }: { online: boolean; onProxyChanged: () => void }) {
  const tor = useTor((s) => s.status);
  const busy = useTor((s) => s.busy);
  const [problem, setProblem] = useState<string | null>(null);
  useTorPolling(online);

  if (!tor || (!tor.available && !tor.enabled)) return null;

  const flip = async (on: boolean) => {
    setProblem(null);
    const refused = await useTor.getState().flip(on);
    if (refused) setProblem(readableError(new Error(refused), on ? "Tor could not be started." : "Tor could not be stopped."));
    onProxyChanged();
  };

  const state = busy === "off" ? "stopping" : busy === "on" && tor.state !== "running" ? "starting" : tor.state;
  const showStatus = problem || tor.enabled || busy;

  return (
    <Row
      title="Route through Tor"
      help="Starts the Tor program that comes with Vantage and sends every lookup through it, so sites see a Tor address instead of yours. If a proxy is set below when you turn it on, Tor reaches the Tor network through that proxy. Lookups get slower, and some sites refuse Tor."
      control={<Switch checked={busy ? busy === "on" : tor.enabled} onChange={(v) => void flip(v)} label="Route every lookup through Tor" />}
    >
      {showStatus && (
        <div className="rounded-tile border border-wire bg-ground px-3 py-2.5" role="status" aria-live="polite">
          {problem ? (
            <TorLine joint="error" text={problem} />
          ) : state === "stopping" ? (
            <TorLine joint="running" text="Stopping Tor and putting your proxy setting back" />
          ) : state === "starting" ? (
            <div>
              <div className="flex items-center gap-2.5 text-small text-ink">
                <span className="joint" data-state="running" />
                <span className="min-w-0 flex-1">
                  Connecting to the Tor network
                  {tor.upstream && (
                    <>
                      {" "}
                      through <span className="ident text-ink-2">{tor.upstream}</span>
                    </>
                  )}
                </span>
                <span className="tabular-nums text-ink-3">{tor.progress}%</span>
              </div>
              <div
                className="ml-[16px] mt-2 h-[3px] overflow-hidden rounded-full bg-wire"
                role="progressbar"
                aria-label="Tor connection progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={tor.progress}
              >
                <motion.div
                  className="h-full rounded-full bg-mint-2"
                  initial={false}
                  animate={{ width: `${Math.max(3, tor.progress)}%` }}
                  transition={{ type: "spring", stiffness: 140, damping: 26 }}
                />
              </div>
              <p className="ml-[16px] mt-1.5 text-small text-ink-3">
                {tor.phase ?? "Starting"}
                {tor.problem ? `. Tor reports ${tor.problem} and keeps trying.` : "."} Until it connects, lookups fail instead of going out directly.
              </p>
            </div>
          ) : state === "running" && tor.routing ? (
            <TorLine
              joint="done"
              text={
                <>
                  Connected. Every lookup goes through Tor at <span className="ident text-ink-2">{tor.proxy}</span>
                  {tor.upstream ? (
                    <>
                      , and Tor reaches the network through <span className="ident text-ink-2">{tor.upstream}</span>.
                    </>
                  ) : (
                    "."
                  )}
                </>
              }
            />
          ) : state === "running" ? (
            <div className="flex items-center gap-3">
              <TorLine joint="skipped" text="Tor is running, but lookups use the proxy below instead." />
              <Button tone="plain" size="sm" onClick={() => void flip(true)}>
                Route through Tor
              </Button>
            </div>
          ) : state === "failed" ? (
            <div className="flex items-start gap-3">
              <TorLine
                joint="error"
                text={
                  <>
                    {tor.error ?? "Tor stopped."}
                    {tor.enabled && (
                      <span className="mt-1 block text-ink-3">
                        {!tor.holding
                          ? "Lookups use the proxy below until you try again."
                          : tor.available
                            ? "Lookups stay paused until you try again or turn this off."
                            : "Lookups stay paused until you turn this off."}
                      </span>
                    )}
                  </>
                }
              />
              {tor.available && (
                <Button tone="plain" size="sm" icon={ArrowsClockwise} onClick={() => void flip(true)}>
                  Try again
                </Button>
              )}
            </div>
          ) : (
            <TorLine joint="running" text="Starting Tor" />
          )}
        </div>
      )}
    </Row>
  );
}

function TorLine({ joint, text }: { joint: "done" | "running" | "error" | "skipped"; text: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-1 items-start gap-2.5 text-small text-ink-2">
      <span className="joint mt-[5px]" data-state={joint} />
      <span className="min-w-0">{text}</span>
    </div>
  );
}

function fullDate(iso: string): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

function BundledData({ online }: { online: boolean }) {
  const [data, setData] = useState<DataOverview | null>(null);
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<Record<string, DataResult>>({});
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await engineJson<DataOverview>("/data", "The bundled lists could not be read."));
    } catch (e) {
      if (e instanceof NotInEngine) setData(null);
    }
  }, []);

  useEffect(() => {
    if (online) void load();
  }, [online, load]);

  if (!data) return null;
  const canUpdate = data.available && data.lists.some((l) => l.updatable);

  const update = async () => {
    setRunning(true);
    setProblem(null);
    setResults({});
    try {
      // big files, maybe through Tor: give the engine its time
      const answer = await engineJson<DataOverview>("/data/update", "The lists could not be updated.", { method: "POST", body: "{}" }, 6 * 60 * 1000);
      setData(answer);
      setResults(Object.fromEntries((answer.results ?? []).map((r) => [r.id, r])));
    } catch (e) {
      const timedOut = e instanceof DOMException && e.name === "TimeoutError";
      setProblem(timedOut ? "The update took too long and was left to finish in the engine. Check again in a minute." : readableError(e, "The lists could not be updated."));
      void load();
    } finally {
      setRunning(false);
    }
  };

  // the credit each licence asks for, for every list in use
  const credits = [...new Set(data.lists.filter((l) => l.in_use !== "missing").map((l) => l.credit))];

  return (
    <section className="mt-10" aria-labelledby="bundled-data-title">
      <div className="mb-3 flex items-end gap-4">
        <div className="min-w-0 flex-1">
          <h3 id="bundled-data-title" className="text-lead text-ink">
            Bundled data
          </h3>
          <p className="mt-1 max-w-[60ch] text-small leading-[17px] text-ink-3">
            Lists that come with Vantage and are read on this machine. Updates are downloaded by the engine through the proxy above, Tor included, and kept with your
            settings. A newer version of Vantage brings newer lists of its own.
          </p>
        </div>
        <Button tone="plain" icon={ArrowsClockwise} disabled={!online || running || !canUpdate} onClick={() => void update()}>
          {running ? "Updating lists" : "Update lists"}
        </Button>
      </div>

      {!data.available && data.message && <p className="mb-3 text-small text-ink-3">{data.message}</p>}

      <Group className="py-3">
        {data.lists.map((l) => (
          <DataRow key={l.id} list={l} result={results[l.id]} running={running && l.updatable} />
        ))}
      </Group>

      <AnimatePresence>
        {problem && (
          <div className="mt-3">
            <Feedback tone="bad">{problem}</Feedback>
          </div>
        )}
      </AnimatePresence>

      {credits.length > 0 && <p className="mt-3 max-w-[70ch] text-small leading-[17px] text-ink-3">{credits.join(" ")}</p>}
    </section>
  );
}

function DataRow({ list: l, result, running }: { list: DataList; result?: DataResult; running: boolean }) {
  // "limited" is the list's source asking to come back later, not something broken
  const limited = result?.outcome === "limited";
  const failed = result ? result.outcome === "failed" : !!l.error;
  const joint = running ? "running" : failed ? "error" : limited || l.in_use === "missing" ? "skipped" : "done";
  const where = l.in_use === "updated" ? "Updated copy" : l.in_use === "bundled" ? "Came with Vantage" : "Not installed";
  const line = result?.message ?? (l.error ? `The last update failed: ${l.error}` : null);
  return (
    <div className="flex items-start gap-3 border-t border-wire py-3 first:border-t-0 first:pt-1 last:pb-1">
      <span className="joint mt-[7px]" data-state={joint} />
      <div className="min-w-0 flex-1">
        <div className="text-body text-ink">{l.name}</div>
        <div className="mt-0.5 text-small leading-[17px] text-ink-3">
          {l.description}
          {l.detail ? ` ${l.detail}` : ""}
          {!l.updatable && l.note ? ` ${l.note}` : ""}
        </div>
        {line && !running && (
          <div className={cn("mt-1 text-small", failed ? "text-alarm" : result?.outcome === "updated" ? "text-mint" : "text-ink-2")}>{line}</div>
        )}
      </div>
      <div className="flex-none pt-0.5 text-right text-small">
        <div className="tabular-nums text-ink-2">{l.version ? fullDate(l.version) : l.in_use === "missing" ? "" : l.source}</div>
        <div className="text-ink-3">{where}</div>
      </div>
    </div>
  );
}
