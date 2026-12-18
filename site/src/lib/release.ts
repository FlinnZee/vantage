// The latest release, read from GitHub after the page is idle. This is the
// page's only outside request: releases/latest, the same release the Download
// now links open. Anything other than a clean answer (404 with no release out,
// 403 when rate-limited, a timeout, a 1.x release) leaves the release lines
// empty; the Download now links never depend on it.

import { setState, type Release } from "./store";

const URL_LATEST = "https://api.github.com/repos/FlinnZee/vantage/releases/latest";
const CACHE_KEY = "vantage-site-release";
const CACHE_MS = 30 * 60 * 1000;
const TIMEOUT_MS = 4000;

interface Asset {
  name: string;
  size: number;
}

const DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" });

function megabytes(bytes: number): string {
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

function parse(json: unknown): Release | null {
  if (!json || typeof json !== "object") return null;
  const r = json as { tag_name?: unknown; published_at?: unknown; assets?: unknown };
  if (typeof r.tag_name !== "string" || typeof r.published_at !== "string") return null;
  const version = r.tag_name.replace(/^v/i, "");
  // the site describes 2.0; an older release would contradict it
  if (!(Number.parseInt(version, 10) >= 2)) return null;
  const when = new Date(r.published_at);
  if (Number.isNaN(when.getTime())) return null;
  const assets = (Array.isArray(r.assets) ? r.assets : []).filter(
    (a): a is Asset => !!a && typeof a.name === "string" && typeof a.size === "number",
  );
  const exe = assets.find((a) => a.name.endsWith("-setup.exe"));
  const msi = assets.find((a) => a.name.endsWith(".msi"));
  return {
    version,
    published: DATE.format(when),
    exe: exe ? { name: exe.name, size: megabytes(exe.size) } : undefined,
    msi: msi?.name,
  };
}

function cached(): Release | null | undefined {
  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    if (!raw) return undefined;
    const { at, release } = JSON.parse(raw) as { at: number; release: Release | null };
    return Date.now() - at < CACHE_MS ? release : undefined;
  } catch {
    return undefined;
  }
}

function remember(release: Release | null): void {
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), release }));
  } catch {
    // private mode or storage full: the lookup simply runs again next time
  }
}

async function lookup(): Promise<void> {
  const hit = cached();
  if (hit !== undefined) {
    if (hit) setState({ release: hit });
    return;
  }
  const abort = new AbortController();
  const timer = window.setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(URL_LATEST, { headers: { Accept: "application/vnd.github+json" }, signal: abort.signal });
    const release = res.status === 200 ? parse(await res.json()) : null;
    remember(release);
    if (release) setState({ release });
  } catch {
    // offline, blocked or timed out: say nothing
  } finally {
    window.clearTimeout(timer);
  }
}

/** Starts the lookup once the page has settled. */
export function startReleaseLookup(): void {
  const run = () => void lookup();
  if ("requestIdleCallback" in window) window.requestIdleCallback(run, { timeout: 4000 });
  else globalThis.setTimeout(run, 1200);
}

/** "Version 2.0.0, published 17 December 2026. Installer 25.7 MB." */
export function releaseSentence(r: Release): string {
  const base = `Version ${r.version}, published ${r.published}.`;
  return r.exe ? `${base} Installer ${r.exe.size}.` : base;
}
