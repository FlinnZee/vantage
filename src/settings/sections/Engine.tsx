import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { AnimatePresence } from "motion/react";
import { ArrowsClockwise } from "@phosphor-icons/react";
import { getSettings, putSettings } from "../../engine/api";
import type { BackendSettings } from "../../engine/types";
import { useApp } from "../../store/app";
import { cn } from "../../lib/cn";
import { Button, TextField } from "../../ui/controls";
import { Feedback, Group, NumberField, Row, SectionHead, readableError } from "../ui";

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
          <Row
            title="Proxy"
            htmlFor={ids.proxy}
            help={
              <>
                Route every lookup through a proxy. Leave it empty to use the system proxy, if Windows has one, or to connect directly. Tor listens on{" "}
                <span className="ident text-ink-2">socks5://127.0.0.1:9050</span> (Tor Browser uses port 9150). Prefer{" "}
                <span className="ident text-ink-2">socks5h://</span> so names are resolved through the proxy too.
              </>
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
              <Button tone="plain" size="md" onClick={() => set("proxy", "socks5h://127.0.0.1:9050")}>
                Use Tor
              </Button>
              {draft?.proxy && (
                <Button tone="quiet" size="md" onClick={() => set("proxy", "")}>
                  Clear
                </Button>
              )}
            </div>
            <AnimatePresence>
              {proxyErr && (
                <div className="mt-2">
                  <Feedback tone="bad">{proxyErr}</Feedback>
                </div>
              )}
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
    </div>
  );
}
