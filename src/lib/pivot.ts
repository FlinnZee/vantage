// "Search the web" links for an entity, and a safe way to open them.
//
// Every link here is a plain public search or lookup page; nothing is fetched by
// Vantage itself. The person opens the page in their own browser and judges it.

import { isTauri } from "../engine/api";
import type { Entity } from "../engine/types";
import { chainOf } from "./detect";

export interface PivotLink {
  label: string;
  url: string;
}

const q = encodeURIComponent;
const quoted = (v: string) => q(`"${v}"`);

function web(v: string): PivotLink[] {
  return [
    { label: "Google", url: `https://www.google.com/search?q=${quoted(v)}` },
    { label: "Bing", url: `https://www.bing.com/search?q=${quoted(v)}` },
    { label: "DuckDuckGo", url: `https://duckduckgo.com/?q=${quoted(v)}` },
  ];
}

/** The handle a username or account is known by, without a leading @. */
function handleOf(e: Entity): string {
  const fromProps = e.props?.username ?? e.props?.handle ?? e.props?.login;
  if (fromProps) return fromProps.replace(/^@/, "");
  if (e.type === "username") return e.value.replace(/^@/, "");
  const raw = webAddress(e) ?? "";
  try {
    const u = new URL(raw);
    const fromQuery = u.searchParams.get("id") ?? u.searchParams.get("user");
    if (fromQuery) return fromQuery;
    const last = u.pathname.split("/").filter(Boolean).pop();
    if (last) return decodeURIComponent(last).replace(/^[@~]/, "");
  } catch {
    /* not a URL, fall through */
  }
  return e.label.replace(/^@/, "");
}

/** The entity's own page, if it has one that is a plain web address. */
function webAddress(e: Entity): string | null {
  return [e.url, e.value.trim()].find((u): u is string => !!u && /^https?:\/\/[^\s]+$/i.test(u)) ?? null;
}

// Block explorers for the chain the address belongs to (the same reading the engine uses),
// so a Litecoin or Tron address is not sent to a Bitcoin explorer.
function explorers(v: string): PivotLink[] {
  const a = q(v.trim());
  switch (chainOf(v)) {
    case "bitcoin":
      return [
        { label: "mempool.space", url: `https://mempool.space/address/${a}` },
        { label: "Blockchain.com", url: `https://www.blockchain.com/explorer/addresses/btc/${a}` },
        { label: "Blockchair", url: `https://blockchair.com/bitcoin/address/${a}` },
      ];
    case "ethereum":
      return [
        { label: "Etherscan", url: `https://etherscan.io/address/${a}` },
        { label: "Blockchair", url: `https://blockchair.com/ethereum/address/${a}` },
      ];
    case "litecoin":
      return [
        { label: "litecoinspace.org", url: `https://litecoinspace.org/address/${a}` },
        { label: "Blockchair", url: `https://blockchair.com/litecoin/address/${a}` },
      ];
    case "dogecoin":
      return [{ label: "Blockchair", url: `https://blockchair.com/dogecoin/address/${a}` }];
    case "tron":
      return [{ label: "Tronscan", url: `https://tronscan.org/#/address/${a}` }];
    case "solana":
      return [
        { label: "Solscan", url: `https://solscan.io/account/${a}` },
        { label: "Solana Explorer", url: `https://explorer.solana.com/address/${a}` },
      ];
    default:
      return [{ label: "Blockchair", url: `https://blockchair.com/search?q=${a}` }];
  }
}

function coords(e: Entity): { lat: number; lon: number } | null {
  const m = e.value.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
  const c = e.geo ? { lat: e.geo.lat, lon: e.geo.lon } : m ? { lat: Number(m[1]), lon: Number(m[2]) } : null;
  return c && Number.isFinite(c.lat) && Number.isFinite(c.lon) && Math.abs(c.lat) <= 90 && Math.abs(c.lon) <= 180 ? c : null;
}

/** Public search and lookup pages worth opening for this entity, best first. */
export function pivotLinks(e: Entity): PivotLink[] {
  const v = e.value.trim();
  switch (e.type) {
    case "email": {
      const domain = v.split("@")[1] ?? "";
      return [
        ...web(v),
        { label: "GitHub commits", url: `https://github.com/search?q=${q(v)}&type=commits` },
        { label: "Paste sites", url: `https://www.google.com/search?q=${q(`"${v}" site:pastebin.com OR site:ghostbin.site OR site:rentry.co`)}` },
        ...(domain ? [{ label: "Mail domain on Wayback", url: `https://web.archive.org/web/*/${q(domain)}` }] : []),
      ];
    }
    case "username": {
      const h = handleOf(e);
      return [
        ...web(h),
        { label: "GitHub", url: `https://github.com/${q(h)}` },
        { label: "Reddit", url: `https://www.reddit.com/user/${q(h)}` },
        { label: "X", url: `https://x.com/${q(h)}` },
        { label: "Instagram", url: `https://www.instagram.com/${q(h)}/` },
        { label: "TikTok", url: `https://www.tiktok.com/@${q(h)}` },
        { label: "Keybase", url: `https://keybase.io/${q(h)}` },
      ];
    }
    case "account": {
      const h = handleOf(e);
      const page = webAddress(e);
      return [
        ...(page
          ? [
              { label: "Profile page", url: page },
              { label: "Wayback Machine", url: `https://web.archive.org/web/*/${page}` },
            ]
          : []),
        ...web(h).slice(0, 2),
        { label: `${e.label} on Google`, url: `https://www.google.com/search?q=${q(`"${h}" ${e.props?.platform ?? e.label}`)}` },
      ];
    }
    case "name":
    case "person": {
      const name = e.type === "person" ? e.label : v;
      return [
        ...web(name),
        { label: "Google Images", url: `https://www.google.com/search?tbm=isch&q=${quoted(name)}` },
        { label: "LinkedIn", url: `https://www.linkedin.com/search/results/people/?keywords=${q(name)}` },
        { label: "Facebook", url: `https://www.facebook.com/search/people/?q=${q(name)}` },
      ];
    }
    case "phone": {
      const digits = v.replace(/[^\d]/g, "");
      return [...web(v), { label: "Digits only on Google", url: `https://www.google.com/search?q=${quoted(digits)}` }];
    }
    case "domain":
      return [
        { label: "Wayback Machine", url: `https://web.archive.org/web/*/${q(v)}` },
        { label: "Certificates on crt.sh", url: `https://crt.sh/?q=${q(v)}` },
        { label: "ICANN lookup", url: `https://lookup.icann.org/en/lookup?name=${q(v)}` },
        { label: "urlscan", url: `https://urlscan.io/domain/${q(v)}` },
        { label: "VirusTotal", url: `https://www.virustotal.com/gui/domain/${q(v)}` },
        { label: "Shodan", url: `https://www.shodan.io/search?query=${q(`hostname:${v}`)}` },
        { label: "Pages on Google", url: `https://www.google.com/search?q=${q(`site:${v}`)}` },
      ];
    case "ip":
      return [
        { label: "Shodan", url: `https://www.shodan.io/host/${q(v)}` },
        { label: "Censys", url: `https://search.censys.io/hosts/${q(v)}` },
        { label: "AbuseIPDB", url: `https://www.abuseipdb.com/check/${q(v)}` },
        { label: "VirusTotal", url: `https://www.virustotal.com/gui/ip-address/${q(v)}` },
        { label: "GreyNoise", url: `https://viz.greynoise.io/ip/${q(v)}` },
        { label: "ipinfo", url: `https://ipinfo.io/${q(v)}` },
      ];
    case "url":
      return [
        ...(/^https?:\/\//i.test(v) ? [{ label: "Open the page", url: v }] : []),
        { label: "Wayback Machine", url: `https://web.archive.org/web/*/${v}` },
        { label: "urlscan", url: `https://urlscan.io/search/#${q(`page.url:"${v}"`)}` },
        { label: "Google", url: `https://www.google.com/search?q=${quoted(v)}` },
      ];
    case "crypto":
    case "wallet":
      return [...explorers(v), { label: "Google", url: `https://www.google.com/search?q=${quoted(v)}` }];
    case "discord":
      return [{ label: "Discord lookup", url: `https://discordlookup.com/user/${q(v)}` }, ...web(v).slice(0, 2)];
    case "org":
      return [
        ...web(e.label).slice(0, 2),
        { label: "LinkedIn", url: `https://www.linkedin.com/search/results/companies/?keywords=${q(e.label)}` },
        { label: "OpenCorporates", url: `https://opencorporates.com/companies?q=${q(e.label)}` },
      ];
    case "location": {
      const c = coords(e);
      if (!c) return [{ label: "Google Maps", url: `https://www.google.com/maps/search/?api=1&query=${q(e.label)}` }, ...web(e.label).slice(0, 1)];
      const ll = `${c.lat},${c.lon}`;
      return [
        { label: "Google Maps", url: `https://www.google.com/maps/search/?api=1&query=${q(ll)}` },
        { label: "Street View", url: `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${q(ll)}` },
        { label: "OpenStreetMap", url: `https://www.openstreetmap.org/?mlat=${c.lat}&mlon=${c.lon}#map=16/${c.lat}/${c.lon}` },
      ];
    }
    case "breach":
      return [
        { label: "Have I Been Pwned", url: `https://haveibeenpwned.com/PwnedWebsites#${q(e.label.replace(/\s+/g, ""))}` },
        { label: "News on Google", url: `https://www.google.com/search?q=${q(`"${e.label}" data breach`)}` },
      ];
    case "service": {
      const ip = v.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/)?.[0];
      return ip
        ? [
            { label: "Shodan", url: `https://www.shodan.io/host/${q(ip)}` },
            { label: "Censys", url: `https://search.censys.io/hosts/${q(ip)}` },
          ]
        : web(e.label).slice(0, 1);
    }
    case "image":
      return [{ label: "Google", url: `https://www.google.com/search?q=${quoted(e.label)}` }];
    case "hash":
      // Shodan indexes every web server's favicon by this hash, so it finds the other hosts using the same icon
      if (e.props?.algorithm === "mmh3" && /^-?\d{1,10}$/.test(v)) {
        return [{ label: "Shodan favicon search", url: `https://www.shodan.io/search?query=${q(`http.favicon.hash:${v}`)}` }, ...web(v)];
      }
      return web(e.label);
    default:
      return web(e.label);
  }
}

/** Only web pages and mail links leave the app; anything else (file:, javascript:) is refused. */
export function isOpenable(url: string): boolean {
  try {
    return ["http:", "https:", "mailto:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

/** What to say when openExternal returns false for a link that already passed isOpenable. */
export const LINK_NOT_OPENED = "Vantage could not open that link in your browser. Check that a default browser is set, then try again.";

/** Open a link in the person's default browser. Returns false if the link was refused or did not open. */
export async function openExternal(url: string): Promise<boolean> {
  if (!isOpenable(url)) return false;
  // The parsed form, not the raw text: the desktop shell's scope is case-sensitive and does not
  // trim, so "HTTP://Example.com" or a value with a leading space would be refused as typed.
  const href = new URL(url).href;
  if (isTauri()) {
    try {
      const shell = await import("@tauri-apps/plugin-shell");
      await shell.open(href);
      return true;
    } catch {
      // The scope refused it or no browser started. window.open is no fallback here: the desktop
      // app does not allow new windows, so it would do nothing while reporting success.
      return false;
    }
  }
  window.open(href, "_blank", "noopener,noreferrer");
  return true;
}
