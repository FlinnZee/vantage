// Lightweight, keyless update check against GitHub Releases.
// No update server, no signing keys — compares the running version to the
// latest published release and points the user at the download page.

import { APP_VERSION, REPO, RELEASES_URL } from "../version";

export interface UpdateInfo {
  current: string;
  latest: string | null;
  hasUpdate: boolean;
  url: string;
  notes?: string;
  error?: string;
}

function parse(v: string): number[] {
  return v.replace(/^v/i, "").split(/[.+-]/).map((n) => parseInt(n, 10) || 0);
}

/** Returns true when a > b (semver-ish, numeric segments). */
function isNewer(a: string, b: string): boolean {
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

export async function checkForUpdate(): Promise<UpdateInfo> {
  const base: UpdateInfo = {
    current: APP_VERSION,
    latest: null,
    hasUpdate: false,
    url: RELEASES_URL,
  };
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(6000),
    });
    if (!r.ok) {
      // 404 = no releases yet; treat as up to date rather than an error.
      return r.status === 404 ? base : { ...base, error: `GitHub returned ${r.status}` };
    }
    const d = await r.json();
    const latest = String(d.tag_name ?? "").replace(/^v/i, "") || null;
    return {
      ...base,
      latest,
      hasUpdate: latest ? isNewer(latest, APP_VERSION) : false,
      url: d.html_url ?? RELEASES_URL,
      notes: d.body ?? undefined,
    };
  } catch (e) {
    return { ...base, error: e instanceof Error ? e.message : "network error" };
  }
}

/** Open a URL in the user's default browser (Tauri shell, else a new tab). */
export async function openExternal(url: string): Promise<void> {
  try {
    const shell = await import("@tauri-apps/plugin-shell");
    await shell.open(url);
    return;
  } catch {
    // not running under Tauri (dev in a plain browser) — fall back
    window.open(url, "_blank", "noopener,noreferrer");
  }
}
