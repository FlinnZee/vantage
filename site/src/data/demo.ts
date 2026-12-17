// The demo case that ships with the app, built by the app's own code. The hero
// board, the Read figure and the sample report all draw from it.

import { buildDemoCase } from "@app/demo/demoCase";
import type { Entity } from "@app/engine/types";

export const DEMO = buildDemoCase("site-demo");
export const ENTITIES: Entity[] = Object.values(DEMO.entities);

const byLabel = new Map(ENTITIES.map((e) => [e.label, e]));

export function entity(label: string): Entity {
  const e = byLabel.get(label);
  if (!e) throw new Error(`The demo case has no result called ${label}`);
  return e;
}

/** The case's links, by label: parent first. */
export const LINKS: { from: string; to: string }[] = Object.values(DEMO.edges).map((ed) => ({
  from: DEMO.entities[ed.source].label,
  to: DEMO.entities[ed.target].label,
}));

/** Results nobody has followed yet: the ones that carry a lead square in the app's board shot. */
export const LEADS = new Set(["Reddit", "Mastodon", "Keybase", "Codeberg", "Chess.com", "Strava", "adaquill"]);

export const RESULTS = ENTITIES.length;
export const FINDINGS = ENTITIES.reduce((n, e) => n + (e.findings?.length ?? 0), 0);
export const FINDINGS_BY_SEVERITY = ENTITIES.flatMap((e) => e.findings ?? []).reduce<Record<string, number>>((acc, f) => {
  acc[f.severity] = (acc[f.severity] ?? 0) + 1;
  return acc;
}, {});

/**
 * The demo case keeps the short source names the app's own transforms used;
 * the page calls each source by its name in the list of 22, and says plainly
 * that the photo was read on this computer.
 */
const SOURCE_NAMES: Record<string, string> = {
  DNS: "DNS records",
  XposedOrNot: "XposedOrNot breaches",
  Shodan: "Shodan InternetDB",
  EXIF: "the photo's EXIF, read on this computer",
};

export function sourceName(name: string): string {
  return SOURCE_NAMES[name] ?? name;
}

/** "Method: breach index" */
export function methodLine(method: string): string {
  return `Method: ${method}`;
}

/** A method as the start of a sentence: "Profile URL answered 200." */
export function methodSentence(method: string): string {
  return `${method.charAt(0).toUpperCase()}${method.slice(1)}.`;
}
