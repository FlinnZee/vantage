import { useEffect } from "react";
import { create } from "zustand";
import { backendInfo } from "../engine/api";

// The built-in Tor switch (GET/PUT /tor, backend/engine/tor.py). One copy of its state for the
// whole app: the title bar chip and Settings > Engine read and change the same one.

export interface TorStatus {
  /** a tor program ships with this installation */
  available: boolean;
  /** the person turned Route through Tor on (kept across launches) */
  enabled: boolean;
  state: "off" | "starting" | "running" | "failed";
  progress: number;
  /** tor's own words for the step it is on, e.g. "Loading relay descriptors" */
  phase: string | null;
  /** why tor is stuck while it keeps trying, e.g. "connection refused" */
  problem: string | null;
  error: string | null;
  proxy: string | null;
  /** the engine's proxy is tor's right now */
  routing: boolean;
  /** the engine's proxy is still tor's address, even with tor stopped (lookups then fail) */
  holding?: boolean;
  /** the person's own proxy that tor reaches the Tor network through (no password), if any */
  upstream?: string | null;
  version: string | null;
}

/** Thrown when this engine has no such endpoint (an engine older than the app). */
export class NotInEngine extends Error {}

export async function engineJson<T>(path: string, fallback: string, init: RequestInit = {}, timeoutMs = 8000): Promise<T> {
  const { base, token } = await backendInfo();
  const headers = new Headers(init.headers);
  headers.set("X-Vantage-Token", token);
  if (init.body) headers.set("Content-Type", "application/json");
  const r = await fetch(`${base}${path}`, { ...init, headers, signal: AbortSignal.timeout(timeoutMs) });
  if (r.status === 404 && (!init.method || init.method === "GET")) throw new NotInEngine(path);
  if (!r.ok) {
    let detail: unknown = null;
    try {
      detail = ((await r.json()) as { detail?: unknown }).detail;
    } catch {
      /* not JSON */
    }
    throw new Error(typeof detail === "string" ? detail : fallback);
  }
  return (await r.json()) as T;
}

interface TorStore {
  /** null until the engine has answered, and for an engine without Tor */
  status: TorStatus | null;
  /** a switch in progress: the engine answers "off" only once tor has stopped */
  busy: "on" | "off" | null;
  refresh: () => Promise<void>;
  /** Turn Tor on or off. Resolves to the engine's refusal, if any, as a sentence. */
  flip: (on: boolean) => Promise<string | null>;
}

export const useTor = create<TorStore>((set, get) => ({
  status: null,
  busy: null,
  async refresh() {
    try {
      set({ status: await engineJson<TorStatus>("/tor", "Tor's state could not be read.") });
    } catch (e) {
      if (e instanceof NotInEngine) set({ status: null });
      // otherwise the engine is restarting: keep the last answer
    }
  },
  async flip(on) {
    set({ busy: on ? "on" : "off" });
    try {
      const status = await engineJson<TorStatus>(
        "/tor",
        on ? "Tor could not be started." : "Tor could not be stopped.",
        { method: "PUT", body: JSON.stringify({ enabled: on }) },
        20000,
      );
      set({ status });
      return null;
    } catch (e) {
      void get().refresh();
      return e instanceof Error && e.message ? e.message : on ? "Tor could not be started." : "Tor could not be stopped.";
    } finally {
      set({ busy: null });
    }
  },
}));

export interface TorChipView {
  joint: "done" | "running" | "error" | "skipped";
  text: string;
  tip: string;
}

/** What the title bar chip shows: nothing while Tor is off, else connecting, on, not in use or failed. */
export function torChip(tor: TorStatus | null, busy: "on" | "off" | null): TorChipView | null {
  if (busy === "off") return { joint: "running", text: "Stopping Tor", tip: "Putting your proxy setting back" };
  if (!tor) return null;
  if (tor.state === "starting" || (busy === "on" && tor.state !== "running")) {
    return { joint: "running", text: `Tor ${tor.progress}%`, tip: "Connecting to the Tor network. Lookups fail until it connects." };
  }
  if (tor.state === "running") {
    return tor.routing
      ? { joint: "done", text: "Tor", tip: "Every lookup goes through Tor" }
      : { joint: "skipped", text: "Tor not in use", tip: "Tor is running, but lookups use your own proxy" };
  }
  if (tor.state === "failed" && tor.enabled) {
    return tor.holding
      ? { joint: "error", text: "Tor failed", tip: "Tor has stopped and lookups are paused. Try again or turn Tor off in Settings." }
      : { joint: "error", text: "Tor failed", tip: "Tor has stopped. Lookups use your own proxy setting." };
  }
  return null;
}

let timer: number | undefined;
let pollers = 0;

/** Keep the Tor state fresh while the engine is online: quick while tor connects, slow while it
 * is on (it can also stop by itself), not at all while it is off. Every place that shows the state
 * mounts it; they share one timer. */
export function useTorPolling(online: boolean): void {
  const status = useTor((s) => s.status);
  const refresh = useTor((s) => s.refresh);
  useEffect(() => {
    pollers += 1;
    return () => {
      pollers -= 1;
      if (pollers === 0) {
        window.clearTimeout(timer);
        timer = undefined;
      }
    };
  }, []);
  useEffect(() => {
    if (online) void refresh();
  }, [online, refresh]);
  useEffect(() => {
    window.clearTimeout(timer);
    timer = undefined;
    if (!online || !status || (!status.enabled && status.state === "off")) return;
    timer = window.setTimeout(
      () => {
        timer = undefined;
        void refresh();
      },
      status.state === "starting" ? 600 : 5000,
    );
  }, [online, status, refresh]);
}
