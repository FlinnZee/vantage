// CSV and Markdown exports of a case.

import type { Entity } from "../engine/types";
import { CONFIDENCE_META, SEVERITY_LABEL, TYPE_META, isIdentType, topSeverity } from "../lib/entity";
import { isManual, type Case } from "../store/merge";
import { APP_VERSION } from "../version";
import { SEVERITY_ORDER, caseFacts, summarySentences } from "./summary";

/**
 * One CSV cell. Values that a spreadsheet would read as a formula (=, +, -, @, tab,
 * carriage return at the start) get a leading apostrophe: OSINT data is written by
 * strangers, and a cell like =HYPERLINK(...) must stay text. A plain number such as
 * a negative longitude is left alone: it cannot run as a formula, and the apostrophe
 * is a literal character in CSV that would make every reader see text, not a number.
 */
function cell(v: unknown): string {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const COLUMNS = [
  "type",
  "label",
  "value",
  "seed",
  "confidence",
  "method",
  "depth",
  "sources",
  "top_severity",
  "findings",
  "latitude",
  "longitude",
  "place",
  "dates",
  "url",
  "properties",
  "id",
  // 2.1 columns go last, so a 2.0 reader that goes by position still finds every column it knew
  "target",
  "tags",
] as const;

function row(e: Entity, doc: Case): string[] {
  const src = (e.sources ?? (e.source ? [e.source] : [])).filter((s) => s !== "input");
  const sev = topSeverity(e);
  return [
    e.type,
    e.label,
    e.value,
    e.seed ? "yes" : "",
    e.confidence ?? "",
    e.method ?? "",
    e.depth != null ? String(e.depth) : "",
    src.join("; "),
    sev ?? "",
    (e.findings ?? []).map((f) => `${f.severity}: ${f.label} (${f.value})`).join("; "),
    e.geo ? e.geo.lat.toFixed(6) : "",
    e.geo ? e.geo.lon.toFixed(6) : "",
    e.geo?.label ?? "",
    (e.times ?? []).map((t) => `${t.at} ${t.label}`).join("; "),
    e.url ?? "",
    Object.entries(e.props ?? {})
      .map(([k, v]) => `${k}=${v}`)
      .join("; "),
    e.id,
    doc.targets?.includes(e.id) ? "yes" : "",
    (doc.tags?.[e.id] ?? []).join("; "),
  ];
}

export function buildCsv(doc: Case): string {
  const x = caseFacts(doc);
  const lines = [COLUMNS.join(",")];
  for (const [, list] of x.byType) for (const e of list) lines.push(row(e, doc).map(cell).join(","));
  // a byte order mark so Excel opens the file as UTF-8 instead of guessing
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

function tagText(doc: Case, id: string): string {
  const tags = doc.tags?.[id];
  return tags?.length ? `, tagged ${tags.map(md).join(", ")}` : "";
}

function count(n: number, one: string): string {
  return `${n} ${n === 1 ? one : `${one}s`}`;
}

/** Inline code that survives any value, including ones with backticks in them. */
function code(v: string): string {
  const clean = v.replace(/[\r\n]+/g, " ");
  const longest = Math.max(0, ...(clean.match(/`+/g) ?? []).map((m) => m.length));
  const fence = "`".repeat(longest + 1);
  const pad = clean.startsWith("`") || clean.endsWith("`") ? " " : "";
  return `${fence}${pad}${clean}${pad}${fence}`;
}

/** Plain text with Markdown's control characters neutralised. */
function md(v: string): string {
  return v.replace(/[\r\n]+/g, " ").replace(/([\\`*_[\]<>#|!])/g, "\\$1");
}

// types whose value is what a person reads and types; the summary shows these as code
const VALUE_TYPES = new Set(["email", "username", "domain", "ip", "phone", "crypto", "discord"]);

/**
 * An entity named in prose. Serials, transaction ids and full links read badly, so the label is
 * used ("example.org (issued 2024)", "owner/name") unless the value is all there is.
 */
function nameOf(e: Entity): string {
  if (VALUE_TYPES.has(e.type)) return code(e.value);
  return e.type !== "url" && isIdentType(e.type) && e.label === e.value ? code(e.value) : md(e.label);
}

export function buildMarkdown(doc: Case): string {
  const x = caseFacts(doc);
  const out: string[] = [];
  out.push(`## ${md(doc.name)}`);
  out.push("");
  if (x.seed) out.push(`Started from the ${TYPE_META[x.seed.type].one.toLowerCase()} ${code(x.seed.value)}.`);
  out.push(
    `${count(x.entities.length, "result")}, ${count(x.findings.length, "finding")}, ${count(x.sources.length, "source")}. Exported ${new Date().toLocaleString(undefined, {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    })}.`,
  );
  out.push("");
  out.push(summarySentences(x).map(md).join(" "));

  const targets = (doc.targets ?? []).map((id) => doc.entities[id]).filter(Boolean);
  if (targets.length) {
    out.push("", "### Targets", "");
    for (const e of targets) out.push(`- ${nameOf(e)} (${md(TYPE_META[e.type].one.toLowerCase())})${tagText(doc, e.id)}`);
  }

  if (x.findings.length) {
    out.push("", "### Findings", "");
    for (const sev of SEVERITY_ORDER) {
      for (const { f, e } of x.findingsBySeverity.get(sev) ?? []) {
        out.push(`- **${SEVERITY_LABEL[sev]}**: ${md(f.label)}, ${md(f.value)} (on ${md(e.label)}, from ${md(f.source)})`);
      }
    }
  }

  out.push("", "### What was found", "");
  for (const [type, list] of x.byType) {
    const confirmed = list.filter((e) => e.confidence === "confirmed").length;
    const names = list
      .slice(0, 6)
      .map(nameOf)
      .join(", ");
    out.push(
      `- ${list.length} ${md(list.length === 1 ? TYPE_META[type].one.toLowerCase() : TYPE_META[type].many.toLowerCase())}${
        confirmed ? ` (${confirmed} ${CONFIDENCE_META.confirmed.label.toLowerCase()})` : ""
      }: ${names}${list.length > 6 ? `, and ${list.length - 6} more` : ""}`,
    );
  }

  if (x.places.length) {
    out.push("", "### Places", "");
    for (const p of x.places.slice(0, 10)) out.push(`- ${md(String(p.geo?.label ?? p.label ?? ""))}, ${code(`${p.geo!.lat.toFixed(5)}, ${p.geo!.lon.toFixed(5)}`)}`);
  }

  const hand = Object.values(doc.edges).filter((ed) => isManual(ed) && doc.entities[ed.source] && doc.entities[ed.target]);
  if (hand.length) {
    out.push("", "### Linked by hand", "");
    for (const ed of hand) out.push(`- ${md(doc.entities[ed.source].label)} and ${md(doc.entities[ed.target].label)}${ed.label && ed.label !== "linked by hand" ? `: ${md(ed.label)}` : ""}`);
  }

  const notes = Object.values(doc.notes).filter((n) => n.text.trim());
  if (notes.length) {
    out.push("", "### Notes", "");
    for (const n of notes) out.push(`> ${md(n.text.trim())}`, "");
  }

  out.push("", `_Prepared with Vantage ${APP_VERSION}. Results come from public sources and can be wrong; confirm before acting._`);
  return (
    out
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim() + "\n"
  );
}
