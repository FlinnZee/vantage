// Backend client. SSE for streaming investigations, POST for expand.
// Falls back to the mock engine (handled in the store) when the backend is down.

import type { Edge, Entity } from "./types";

const BASE = (import.meta as { env?: Record<string, string> }).env?.VITE_API ?? "http://127.0.0.1:8000";

export async function checkBackend(): Promise<boolean> {
  try {
    const r = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch {
    return false;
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
