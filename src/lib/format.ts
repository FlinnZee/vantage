const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

export function ago(ts: number, now = Date.now()): string {
  const s = Math.round((ts - now) / 1000);
  const a = Math.abs(s);
  if (a < 45) return "just now";
  if (a < 3600) return rtf.format(Math.round(s / 60), "minute");
  if (a < 86400) return rtf.format(Math.round(s / 3600), "hour");
  if (a < 86400 * 30) return rtf.format(Math.round(s / 86400), "day");
  return new Date(ts).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export function ms(n?: number): string {
  if (n == null) return "";
  return n < 1000 ? `${Math.round(n)} ms` : `${(n / 1000).toFixed(1)} s`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Two-digit counter used by the live run readout. */
export function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function isoDay(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? at : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export function truncateMiddle(s: string | null | undefined, max = 34): string {
  if (typeof s !== "string") return s == null ? "" : String(s);
  if (s.length <= max) return s;
  const keep = Math.floor((max - 1) / 2);
  return `${s.slice(0, keep)}…${s.slice(-keep)}`;
}
