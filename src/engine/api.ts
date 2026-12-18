// Backend client.
//
// The sidecar listens on a random localhost port and only answers requests that
// carry the per-launch token. Under Tauri both come from the Rust side
// (`backend_info` command). In a plain browser during development they come from
// VITE_API / VITE_TOKEN, matching `python backend/server.py --dev`.

import type { BackendSettings, Entity, Health, KeysOverview, RunEvent, SourceInfo } from "./types";

export interface BackendInfo {
  base: string;
  token: string;
}

const env = (import.meta as { env?: Record<string, string> }).env ?? {};
let cached: Promise<BackendInfo> | null = null;

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function backendInfo(): Promise<BackendInfo> {
  if (!cached) {
    cached = (async () => {
      if (isTauri()) {
        const { invoke } = await import("@tauri-apps/api/core");
        const info = await invoke<{ port: number; token: string }>("backend_info");
        return { base: `http://127.0.0.1:${info.port}`, token: info.token };
      }
      return { base: env.VITE_API ?? "http://127.0.0.1:8765", token: env.VITE_TOKEN ?? "dev" };
    })().catch((e) => {
      cached = null;
      throw e;
    });
  }
  return cached;
}

/** Forget the cached port and token, e.g. after the shell restarted the backend. */
export function resetBackendInfo(): void {
  cached = null;
}

/** Ask the shell to start a fresh backend (new port and token). Only meaningful under Tauri. */
export async function restartBackend(): Promise<BackendInfo | null> {
  if (!isTauri()) return null;
  const { invoke } = await import("@tauri-apps/api/core");
  const info = await invoke<{ port: number; token: string }>("restart_backend");
  const next = { base: `http://127.0.0.1:${info.port}`, token: info.token };
  cached = Promise.resolve(next);
  return next;
}

/** Called when the backend process exits without being asked to. Returns an unsubscribe function. */
export async function onBackendExited(cb: (code: number | null) => void): Promise<() => void> {
  if (!isTauri()) return () => undefined;
  const { listen } = await import("@tauri-apps/api/event");
  return listen<{ code: number | null }>("backend-exited", (e) => cb(e.payload?.code ?? null));
}

/** The backend answers errors as {"detail": "..."}; turn that into a sentence. */
async function errorText(r: Response, fallback: string): Promise<string> {
  try {
    const body = await r.text();
    try {
      const j = JSON.parse(body) as { detail?: unknown };
      if (typeof j.detail === "string") return j.detail;
      if (Array.isArray(j.detail) && j.detail.length) {
        const first = j.detail[0] as { msg?: string };
        if (first?.msg) return first.msg;
      }
    } catch {
      /* not JSON */
    }
    return body.trim().slice(0, 200) || fallback;
  } catch {
    return fallback;
  }
}

async function call(path: string, init: RequestInit = {}, timeoutMs = 8000): Promise<Response> {
  const { base, token } = await backendInfo();
  const headers = new Headers(init.headers);
  headers.set("X-Vantage-Token", token);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  return fetch(`${base}${path}`, {
    ...init,
    headers,
    signal: init.signal ?? AbortSignal.timeout(timeoutMs),
  });
}

/**
 * A remote picture fetched by the engine (through the user's proxy, never by the webview
 * itself) and handed back as raw bytes. Throws when the engine refuses or cannot get it.
 */
export async function fetchPicture(url: string, signal?: AbortSignal): Promise<Blob> {
  const r = await call(`/image?u=${encodeURIComponent(url)}`, { signal: signal ?? AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(await errorText(r, `The picture could not be fetched (${r.status})`));
  return r.blob();
}

export async function health(): Promise<Health | null> {
  try {
    const r = await call("/health", {}, 2000);
    if (!r.ok) return null;
    const h = (await r.json()) as Health;
    // anything else squatting on the port will not speak this shape
    return h && h.ok === true && typeof h.version === "string" ? h : null;
  } catch {
    return null;
  }
}

/** Wait for the sidecar to come up. A cold PyInstaller start can take several seconds. */
export async function waitForBackend(totalMs = 25000, stepMs = 400): Promise<Health | null> {
  const until = Date.now() + totalMs;
  while (Date.now() < until) {
    const h = await health();
    if (h) return h;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return null;
}

export interface ReleaseInfo {
  /** the tag without its leading v, e.g. "2.0.0" */
  version: string;
  tag: string;
  /** always a page of this project's releases on GitHub */
  url: string;
  notes: string | null;
  published_at: string | null;
}

/**
 * The latest published release. The engine asks GitHub, so the check goes through the user's
 * proxy like every lookup. Null when no release has been published yet; throws a readable
 * error for anything else, including an engine that is not running.
 */
export async function fetchRelease(fresh = false): Promise<ReleaseInfo | null> {
  let r: Response;
  try {
    // longer than the engine's own deadline at the default timeout, so its answer arrives first
    r = await call(fresh ? "/release?fresh=true" : "/release", {}, 30000);
  } catch (e) {
    const timedOut = e instanceof DOMException && e.name === "TimeoutError";
    throw new Error(
      timedOut
        ? "GitHub did not answer in time. Try again later."
        : "The lookup engine is not running, so Vantage cannot check for updates. Try again once it is back."
    );
  }
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(await errorText(r, `The update check failed (${r.status}). Try again later.`));
  const d = (await r.json().catch(() => null)) as Partial<ReleaseInfo> | null;
  if (!d || typeof d.version !== "string" || typeof d.tag !== "string" || typeof d.url !== "string") {
    throw new Error("The update check got an answer Vantage could not read. Try again later.");
  }
  return {
    version: d.version,
    tag: d.tag,
    url: d.url,
    notes: typeof d.notes === "string" ? d.notes : null,
    published_at: typeof d.published_at === "string" ? d.published_at : null,
  };
}

export async function fetchSources(): Promise<SourceInfo[]> {
  const r = await call("/sources");
  if (!r.ok) throw new Error(`Sources request failed (${r.status})`);
  const d = await r.json();
  return (d.sources as SourceInfo[]) ?? [];
}

export async function getSettings(): Promise<BackendSettings> {
  const r = await call("/settings");
  if (!r.ok) throw new Error(`Settings request failed (${r.status})`);
  return r.json();
}

export async function putSettings(s: Partial<BackendSettings>): Promise<BackendSettings> {
  const r = await call("/settings", { method: "PUT", body: JSON.stringify(s) });
  if (!r.ok) throw new Error(await errorText(r, `Settings were not saved (${r.status}).`));
  return r.json();
}

/** Key-based services and whether each key is set. Values never come back from the engine. */
export async function fetchKeys(): Promise<KeysOverview> {
  // long enough for the system to ask the person to unlock their keyring first
  const r = await call("/keys", {}, 60000);
  if (!r.ok) throw new Error(await errorText(r, `API keys could not be read (${r.status}).`));
  const d = (await r.json()) as KeysOverview;
  return { store: d.store, keys: Array.isArray(d.keys) ? d.keys : [] };
}

/**
 * Save an API key in the system's credential store. Resolves with whether it is now set; throws
 * the engine's reason when it refuses (bad value, no secure store, store locked). A longer timeout
 * than other calls, because the system may ask the person to unlock their keyring first.
 */
export async function putKey(name: string, value: string): Promise<boolean | null> {
  const r = await call(`/keys/${encodeURIComponent(name)}`, { method: "PUT", body: JSON.stringify({ value }) }, 60000);
  if (!r.ok) throw new Error(await errorText(r, `The key was not saved (${r.status}).`));
  return ((await r.json()) as { set: boolean | null }).set;
}

/** Remove an API key from the credential store. Removing a key that is not set is fine. */
export async function deleteKey(name: string): Promise<boolean | null> {
  const r = await call(`/keys/${encodeURIComponent(name)}`, { method: "DELETE" }, 60000);
  if (!r.ok) throw new Error(await errorText(r, `The key was not removed (${r.status}).`));
  return ((await r.json()) as { set: boolean | null }).set;
}

export interface InvestigateRequest {
  value: string;
  kind: string;
  depth: number;
  sources?: string[];
}

export interface ExpandRequest {
  entity: Pick<Entity, "id" | "type" | "value" | "label" | "depth">;
  depth: number;
  sources?: string[];
}

/**
 * Open a streaming run. `onEvent` gets every frame in order. The returned
 * function aborts the request; after that no further events are delivered.
 * Resolves `finished` when the stream ends for any reason.
 */
export function openRun(
  path: "/investigate" | "/expand",
  body: InvestigateRequest | ExpandRequest,
  onEvent: (ev: RunEvent) => void
): { cancel: () => void; finished: Promise<"done" | "cancelled" | "failed"> } {
  const ctrl = new AbortController();
  let cancelled = false;

  const finished = (async (): Promise<"done" | "cancelled" | "failed"> => {
    let sawDone = false;
    try {
      const r = await call(path, { method: "POST", body: JSON.stringify(body), signal: ctrl.signal });
      if (!r.ok || !r.body) {
        const msg =
          r.status === 401 ? "The lookup engine rejected this session. Restart Vantage if this keeps happening." : await errorText(r, `The lookup engine answered ${r.status}.`);
        if (!cancelled) onEvent({ event: "error", message: msg });
        return "failed";
      }
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let cut: number;
        while ((cut = buf.indexOf("\n\n")) !== -1) {
          const frame = buf.slice(0, cut);
          buf = buf.slice(cut + 2);
          const data = frame
            .split("\n")
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5).trimStart())
            .join("\n");
          if (!data) continue;
          let ev: RunEvent;
          try {
            ev = JSON.parse(data) as RunEvent;
          } catch {
            continue;
          }
          if (cancelled) return "cancelled";
          if (ev.event === "done") sawDone = true;
          onEvent(ev);
        }
      }
      if (cancelled) return "cancelled";
      if (!sawDone) {
        onEvent({ event: "error", message: "The connection to the backend closed before the run finished." });
        return "failed";
      }
      return "done";
    } catch (e) {
      if (cancelled || ctrl.signal.aborted) return "cancelled";
      onEvent({
        event: "error",
        message: e instanceof Error ? `Backend unreachable: ${e.message}` : "Backend unreachable.",
      });
      return "failed";
    }
  })();

  return {
    cancel: () => {
      cancelled = true;
      ctrl.abort();
    },
    finished,
  };
}
