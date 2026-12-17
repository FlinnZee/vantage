// Case storage. Everything stays in this machine's WebView storage (IndexedDB).
// Writes for the same case are chained so a slow save can never land after a newer one.

import { clear, createStore, del, get, set } from "idb-keyval";
import type { CaseDoc, CaseMeta } from "../engine/types";

const db = createStore("vantage", "cases");
const INDEX_KEY = "index";
const caseKey = (id: string) => `case:${id}`;

const chains = new Map<string, Promise<unknown>>();
function chain<T>(key: string, job: () => Promise<T>): Promise<T> {
  const prev = chains.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(job);
  chains.set(key, next);
  void next.finally(() => {
    if (chains.get(key) === next) chains.delete(key);
  });
  return next;
}

export function loadIndex(): Promise<CaseMeta[]> {
  return chain(INDEX_KEY, async () => ((await get<CaseMeta[]>(INDEX_KEY, db)) ?? []).sort((a, b) => b.updatedAt - a.updatedAt));
}

export function saveIndex(index: CaseMeta[]): Promise<void> {
  const copy = index.map((m) => ({ ...m }));
  return chain(INDEX_KEY, () => set(INDEX_KEY, copy, db));
}

export function loadCase(id: string): Promise<CaseDoc | undefined> {
  return chain(caseKey(id), () => get<CaseDoc>(caseKey(id), db));
}

export function saveCase(doc: CaseDoc): Promise<void> {
  return chain(caseKey(doc.id), () => set(caseKey(doc.id), doc, db));
}

/** Like saveCase, but `take` picks the copy when the write comes up, so it can include changes made while it waited. */
export function saveCaseWhenDue(id: string, take: () => CaseDoc | undefined): Promise<void> {
  return chain(caseKey(id), async () => {
    const doc = take();
    if (doc) await set(caseKey(id), doc, db);
  });
}

/** Resolves once every write queued so far has landed (or failed). */
export async function settled(): Promise<void> {
  await Promise.allSettled([...chains.values()]);
}

/**
 * Read-modify-write a stored case that is not open, without racing other writes to it.
 * `fn` runs when the write comes up, not when it is queued; returning undefined skips the write.
 */
export function updateStoredCase(id: string, fn: (doc: CaseDoc) => CaseDoc | undefined): Promise<CaseDoc | undefined> {
  return chain(caseKey(id), async () => {
    const doc = await get<CaseDoc>(caseKey(id), db);
    if (!doc) return undefined;
    const next = fn(doc);
    if (next) await set(caseKey(id), next, db);
    return next;
  });
}

export function deleteCase(id: string): Promise<void> {
  return chain(caseKey(id), () => del(caseKey(id), db));
}

/**
 * Remove every stored case and the list of them, including records the list no longer
 * names. Writes already queued land first, so none of them can bring a case back afterwards.
 */
export async function clearCases(): Promise<void> {
  while (chains.size) await Promise.allSettled([...chains.values()]);
  await clear(db);
}

// small UI preferences live in localStorage
export function readLocal<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(`vantage.${key}`);
    return raw == null ? fallback : { ...fallback, ...JSON.parse(raw) };
  } catch {
    return fallback;
  }
}

export function readLocalRaw(key: string): string | null {
  try {
    return localStorage.getItem(`vantage.${key}`);
  } catch {
    return null;
  }
}

export function writeLocal(key: string, value: unknown): void {
  try {
    localStorage.setItem(`vantage.${key}`, typeof value === "string" ? value : JSON.stringify(value));
  } catch {
    /* storage full or disabled — preferences are not critical */
  }
}
