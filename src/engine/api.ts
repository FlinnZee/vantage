// Backend client. SSE for streaming investigations, POST for expand.
// Falls back to the mock engine (handled in the store) when the backend is down.

import type { Edge, Entity } from "./types";

export const BASE = (import.meta as { env?: Record<string, string> }).env?.VITE_API ?? "http://127.0.0.1:8000";

export async function checkBackend(): Promise<boolean> {
  try {
    const r = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(2500) });
    return r.ok;
  } catch {
    return false;
  }
}

/**
 * Poll /health until the backend answers or attempts run out.
 * The bundled sidecar needs ~1–2s to boot, so the first lookup after a cold
 * launch must wait instead of silently dropping to the mock engine.
 */
export async function waitForBackend(attempts = 8, delayMs = 700): Promise<boolean> {
  for (let i = 0; i < attempts; i++) {
    if (await checkBackend()) return true;
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, delayMs));
  }
  return false;
}

export interface SourceInfo {
  id: string;
  source: string;
  accepts: string[];
}

export async function fetchSources(): Promise<SourceInfo[]> {
  try {
    const r = await fetch(`${BASE}/sources`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return [];
    const d = await r.json();
    return (d.sources as SourceInfo[]) ?? [];
  } catch {
    return [];
  }
}

export interface StreamHandlers {
  onSeed: (seed: Entity) => void;
  onBatch: (entities: Entity[], edges: Edge[], sourcesQueried: number) => void;
  onDone: () => void;
  onError: () => void;
}

/** Start a streaming investigation. Returns a cancel function. */
export function streamInvestigation(
  value: string,
  kind: string,
  h: StreamHandlers
): () => void {
  const url = `${BASE}/investigate?value=${encodeURIComponent(value)}&kind=${encodeURIComponent(kind)}`;
  const es = new EventSource(url);
  let done = false;

  es.onmessage = (ev) => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (msg.event === "seed") {
      h.onSeed(msg.entity as Entity);
    } else if (msg.event === "batch") {
      h.onBatch(
        (msg.entities as Entity[]) ?? [],
        (msg.edges as Edge[]) ?? [],
        (msg.sources_queried as number) ?? 0
      );
    } else if (msg.event === "done") {
      done = true;
      es.close();
      h.onDone();
    }
  };

  es.onerror = () => {
    if (done) return;
    es.close();
    h.onError();
  };

  return () => {
    done = true;
    es.close();
  };
}

export async function expandEntityApi(
  entity: Entity
): Promise<{ entities: Entity[]; edges: Edge[] }> {
  const r = await fetch(`${BASE}/expand`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: entity.id,
      type: entity.type,
      label: entity.label,
      value: entity.value,
    }),
  });
  if (!r.ok) throw new Error("expand failed");
  return r.json();
}
