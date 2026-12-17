// Keyless update check against GitHub Releases.
// There is no update server and no signing key: Vantage compares its own version
// with the latest published release and sends the person to the release page.
// The lookup engine asks GitHub, not the webview, so the check goes through the
// proxy set in Settings like every lookup instead of revealing the real address.

import { APP_VERSION, RELEASES_URL } from "../version";
import { fetchRelease, health } from "./api";

export { openExternal } from "../lib/pivot";

export interface UpdateInfo {
  current: string;
  latest: string | null;
  hasUpdate: boolean;
  url: string;
  notes?: string;
  publishedAt?: string;
  error?: string;
}

function parse(v: string): number[] {
  return v
    .replace(/^v/i, "")
    .split("-")[0]
    .split(".")
    .map((n) => parseInt(n, 10) || 0);
}

/** True when version a is newer than b. Numeric segments only; a pre-release suffix is ignored. */
export function isNewer(a: string, b: string): boolean {
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

const OFFLINE = "Vantage could not check for updates because its lookup engine is not running.";

// GitHub allows 60 unauthenticated API calls an hour per address, so a result is
// reused for a while instead of asking again every time Settings is opened.
const REUSE_MS = 10 * 60 * 1000;
let last: { at: number; info: UpdateInfo } | null = null;

/** A link to this project's releases page, judged the way the browser will read it (../ and \\ resolved). */
function isReleasePage(link: string): boolean {
  if (link === RELEASES_URL) return true;
  try {
    const url = new URL(link);
    const base = new URL(RELEASES_URL);
    return url.protocol === "https:" && url.host === base.host && url.pathname.startsWith(`${base.pathname}/`);
  } catch {
    return false;
  }
}

export async function checkForUpdate(opts: { fresh?: boolean } = {}): Promise<UpdateInfo> {
  if (!opts.fresh && last && Date.now() - last.at < REUSE_MS && !last.info.error) return last.info;

  const base: UpdateInfo = { current: APP_VERSION, latest: null, hasUpdate: false, url: RELEASES_URL };
  let info: UpdateInfo;
  try {
    const r = await fetchRelease(!!opts.fresh);
    if (!r) {
      // no published release yet, so nothing can be newer than this build
      info = base;
    } else {
      const latest = r.version || null;
      info = {
        ...base,
        latest,
        hasUpdate: latest ? isNewer(latest, APP_VERSION) : false,
        // the engine already limits this, but the link is opened in the browser, so it is checked here too
        url: isReleasePage(r.url) ? r.url : RELEASES_URL,
        notes: r.notes ?? undefined,
        publishedAt: r.published_at ?? undefined,
      };
    }
  } catch (e) {
    // A refused connection and a GitHub or proxy failure both arrive as errors; asking the
    // engine for its health tells a stopped engine apart from one that reported a problem.
    const reported = e instanceof Error && e.message ? e.message : "The update check did not finish. Try again later.";
    info = { ...base, error: (await health()) ? reported : OFFLINE };
  }
  last = { at: Date.now(), info };
  return info;
}
