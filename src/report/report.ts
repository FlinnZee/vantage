// The case report: one self-contained HTML file. Fonts are embedded, there are no
// scripts, and a CSP meta tag stops the page from loading anything at all, so a
// report can be opened anywhere without phoning home. Every value in it came from
// the open web, so everything is escaped on the way in.

// The same font files the app already ships; they are read and embedded at export time.
import monaSansUrl from "@fontsource-variable/mona-sans/files/mona-sans-latin-standard-normal.woff2?url";
import martianMonoUrl from "@fontsource-variable/martian-mono/files/martian-mono-latin-standard-normal.woff2?url";
import type { CaseDoc, Entity } from "../engine/types";
import { CONFIDENCE_META, SEVERITY_LABEL, TYPE_META, isIdentType, topSeverity } from "../lib/entity";
import { isManual, type Case } from "../store/merge";
import { APP_VERSION } from "../version";
import { SEVERITY_ORDER, caseFacts, summarySentences, type CaseFacts } from "./summary";


export function esc(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Only plain web links become anchors; anything else is printed as text. */
function safeHref(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

/** An anchor showing the host, with the full address on hover. */
function link(url: string | undefined, text?: string): string {
  const href = safeHref(url);
  if (!href) return "";
  const shown = text ?? new URL(href).host.replace(/^www\./, "");
  return `<a href="${esc(href)}" title="${esc(href)}" rel="noopener noreferrer">${esc(shown)}</a>`;
}

function day(t: number | string): string {
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? esc(t) : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function stamp(t: number): string {
  return new Date(t).toLocaleString(undefined, { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function isIdent(e: Entity, text: string): boolean {
  return isIdentType(e.type) && text.trim().toLowerCase() === e.value.trim().toLowerCase();
}

const LOGO = `<svg class="mark" viewBox="0 0 32 32" width="22" height="22" aria-hidden="true"><g stroke="currentColor" stroke-width="2.1" fill="none"><line x1="8.6" y1="9.4" x2="15.1" y2="20.6"/><line x1="23.4" y1="9.4" x2="16.9" y2="20.6"/><rect x="5.4" y="5.4" width="6.2" height="6.2" rx="1.3" class="hollow" stroke-width="1.8"/><rect x="20.4" y="5.4" width="6.2" height="6.2" rx="1.3" class="hollow" stroke-width="1.8"/></g><rect x="12.2" y="19.2" width="7.6" height="7.6" rx="1.8" class="lit"/></svg>`;

// ------------------------------------------------------------------ board snapshot

interface Pt {
  x: number;
  y: number;
}

/** Positions for every entity: the board's own where it has them, a radial layout by depth where it does not. */
function layout(doc: CaseDoc, x: CaseFacts): Map<string, Pt> {
  const pos = new Map<string, Pt>();
  const ents = x.entities;
  const known = ents.filter((e) => doc.positions[e.id]);
  if (known.length >= ents.length * 0.6) {
    for (const e of known) pos.set(e.id, doc.positions[e.id]);
    // anything the board never placed goes next to something it is linked to
    let k = 0;
    for (const e of ents) {
      if (pos.has(e.id)) continue;
      const ed = Object.values(doc.edges).find((d) => (d.source === e.id && pos.has(d.target)) || (d.target === e.id && pos.has(d.source)));
      const anchor = ed ? pos.get(ed.source === e.id ? ed.target : ed.source)! : { x: 0, y: 0 };
      const a = (k++ * 2.4) % (Math.PI * 2);
      pos.set(e.id, { x: anchor.x + Math.cos(a) * 120, y: anchor.y + Math.sin(a) * 120 });
    }
    return pos;
  }
  const rings = new Map<number, Entity[]>();
  for (const e of ents) {
    const d = e.seed ? 0 : Math.max(1, e.depth ?? 1);
    rings.set(d, [...(rings.get(d) ?? []), e]);
  }
  for (const [d, list] of rings) {
    list.forEach((e, i) => {
      if (d === 0 && list.length === 1) return pos.set(e.id, { x: 0, y: 0 });
      const a = (i / list.length) * Math.PI * 2 + d * 0.4;
      pos.set(e.id, { x: Math.cos(a) * 240 * Math.max(d, 0.6), y: Math.sin(a) * 240 * Math.max(d, 0.6) });
    });
  }
  return pos;
}

function boardSvg(doc: CaseDoc, x: CaseFacts): string {
  if (!x.entities.length) return "";
  const raw = layout(doc, x);
  const pts = [...raw.values()];
  const minX = Math.min(...pts.map((p) => p.x));
  const maxX = Math.max(...pts.map((p) => p.x));
  const minY = Math.min(...pts.map((p) => p.y));
  const maxY = Math.max(...pts.map((p) => p.y));
  const W = 1000;
  const spanX = Math.max(maxX - minX, 1);
  const spanY = Math.max(maxY - minY, 1);
  const H = Math.round(Math.min(640, Math.max(340, (spanY / spanX) * W)));
  const pad = 56;
  const s = Math.min((W - pad * 2) / spanX, (H - pad * 2) / spanY);
  const ox = (W - spanX * s) / 2;
  const oy = (H - spanY * s) / 2;
  const at = new Map<string, Pt>();
  for (const [id, p] of raw) at.set(id, { x: ox + (p.x - minX) * s, y: oy + (p.y - minY) * s });

  const showAll = x.entities.length <= 36;
  const lines: string[] = [];
  for (const ed of Object.values(doc.edges)) {
    const a = at.get(ed.source);
    const b = at.get(ed.target);
    if (!a || !b) continue;
    lines.push(`<line class="${isManual(ed) ? "e hand" : "e"}" x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}"/>`);
  }
  const nodes: string[] = [];
  for (const e of x.entities) {
    const p = at.get(e.id);
    if (!p) continue;
    const sev = topSeverity(e);
    const cls = e.seed ? "n seed" : sev && sev !== "info" && sev !== "low" ? `n sev-${sev}` : "n";
    const size = e.seed ? 22 : 15;
    if ((doc as Case).targets?.includes(e.id)) {
      const r = size / 2 + 5;
      nodes.push(`<rect class="tg" x="${(p.x - r).toFixed(1)}" y="${(p.y - r).toFixed(1)}" width="${2 * r}" height="${2 * r}" rx="${e.seed ? 9 : 7}"/>`);
    }
    nodes.push(
      `<rect class="${cls}" x="${(p.x - size / 2).toFixed(1)}" y="${(p.y - size / 2).toFixed(1)}" width="${size}" height="${size}" rx="${e.seed ? 6 : 4}"><title>${esc(e.label)}</title></rect>`,
    );
    if (showAll || e.seed || e.findings?.length) {
      const text = e.label.length > 26 ? `${e.label.slice(0, 25)}…` : e.label;
      nodes.push(`<text class="lbl${e.seed ? " seed" : ""}" x="${p.x.toFixed(1)}" y="${(p.y + size / 2 + 14).toFixed(1)}">${esc(text)}</text>`);
    }
  }
  return `<svg class="board" viewBox="0 0 ${W} ${H}" role="img" aria-label="Snapshot of the case board">${lines.join("")}${nodes.join("")}</svg>`;
}

// ------------------------------------------------------------------ sections

function cover(x: CaseFacts, exportedAt: number): string {
  const { doc, seed } = x;
  const stats: [number, string][] = [
    [x.entities.length, x.entities.length === 1 ? "result" : "results"],
    [x.findings.length, x.findings.length === 1 ? "finding" : "findings"],
    [x.sources.length, x.sources.length === 1 ? "source" : "sources"],
    [x.places.length, x.places.length === 1 ? "place" : "places"],
    [x.events.length, x.events.length === 1 ? "dated event" : "dated events"],
  ];
  const serious = x.findings.some((f) => f.f.severity === "critical" || f.f.severity === "high");
  return `<header class="cover">
  <div class="brand">${LOGO}<span>Vantage</span>${doc.demo ? '<span class="tag">Demo case</span>' : ""}</div>
  <h1>${esc(doc.name)}</h1>
  ${seed ? `<p class="seed"><span class="tile">${esc(TYPE_META[seed.type].one)}</span>Started from <span class="ident">${esc(seed.value)}</span></p>` : ""}
  ${targetsLine(doc as Case)}
  <div class="stats">${stats
    .map(([n, l], i) => `<div class="stat${i === 1 && serious ? " alarm" : ""}"><b>${n}</b><span>${esc(l)}</span></div>`)
    .join("")}</div>
  <dl class="meta">
    <div><dt>Exported</dt><dd>${esc(stamp(exportedAt))}</dd></div>
    <div><dt>Case opened</dt><dd>${esc(stamp(doc.createdAt))}</dd></div>
    <div><dt>Prepared with</dt><dd>Vantage ${esc(APP_VERSION)}</dd></div>
  </dl>
</header>`;
}

function targetsLine(doc: Case): string {
  const list = (doc.targets ?? []).map((id) => doc.entities[id]).filter(Boolean);
  if (!list.length) return "";
  return `<p class="targets">Marked as ${list.length === 1 ? "the target" : "targets"}: ${list
    .map((e) => `<span class="${isIdent(e, e.label) ? "ident" : ""}">${esc(e.label)}</span>`)
    .join(", ")}</p>`;
}

function marksOf(doc: Case, e: Entity): string {
  const tags = doc.tags?.[e.id] ?? [];
  const target = doc.targets?.includes(e.id);
  if (!tags.length && !target) return "";
  return `<span class="marks">${target ? '<span class="tag">Target</span>' : ""}${tags.map((t) => `<span class="tag grey">${esc(t)}</span>`).join("")}</span>`;
}

function findingsSection(x: CaseFacts): string {
  if (!x.findings.length) {
    return `<section><h2>Findings</h2><p class="quiet">No source reported a finding for this case.</p></section>`;
  }
  const groups = SEVERITY_ORDER.filter((s) => x.findingsBySeverity.get(s)?.length)
    .map((sev) => {
      const rows = x.findingsBySeverity.get(sev)!;
      return `<div class="sev-group">
  <h3><i class="sq sev-${sev}"></i>${SEVERITY_LABEL[sev]}<span class="count">${rows.length}</span></h3>
  <table class="findings"><tbody>${rows
    .map(
      ({ f, e }) => `<tr>
    <td class="what"><strong>${esc(f.label)}</strong><span class="${/^[\w.+-]+@|^\d|^0x|^https?:/.test(f.value) ? "ident" : ""}">${esc(f.value)}</span></td>
    <td class="on"><span class="${isIdent(e, e.label) ? "ident" : ""}">${esc(e.label)}</span><small>${esc(TYPE_META[e.type].one)}, from ${esc(f.source)}</small></td>
  </tr>`,
    )
    .join("")}</tbody></table>
</div>`;
    })
    .join("");
  return `<section><h2>Findings<span class="count">${x.findings.length}</span></h2>${groups}</section>`;
}

function entitiesSection(x: CaseFacts): string {
  const blocks = x.byType
    .map(([type, list], groupIndex) => {
      const rows = list
        .map((e) => {
          const src = (e.sources ?? (e.source ? [e.source] : [])).filter((s) => s !== "input");
          const sameValue = e.label.trim().toLowerCase() === e.value.trim().toLowerCase();
          const sev = topSeverity(e);
          return `<tr${e.seed ? ' class="is-seed"' : ""}>
      <td class="res">${sev && sev !== "info" ? `<i class="sq sev-${sev}" title="${esc(SEVERITY_LABEL[sev])} finding"></i>` : ""}<span class="${isIdent(e, e.label) ? "ident" : ""}">${esc(e.label)}</span>${e.seed ? '<span class="tag">Seed</span>' : ""}${marksOf(x.doc as Case, e)}${
        sameValue ? "" : `<small class="ident">${esc(e.value)}</small>`
      }</td>
      <td class="conf">${e.confidence && CONFIDENCE_META[e.confidence] ? `<span class="conf-${e.confidence}">${esc(CONFIDENCE_META[e.confidence].label)}</span>` : ""}${e.method ? `<small>${esc(e.method)}</small>` : ""}</td>
      <td class="src">${src.map(esc).join(", ")}</td>
      <td class="lnk">${link(e.url ?? (/^https?:\/\//i.test(e.value) ? e.value : undefined))}</td>
    </tr>`;
        })
        .join("");
      return `<div class="type-group">
  <h3>${esc(list.length === 1 ? TYPE_META[type].one : TYPE_META[type].many)}<span class="count">${list.length}</span></h3>
  <table class="ents">${groupIndex === 0 ? "<thead><tr><th>Result</th><th>Confidence</th><th>Reported by</th><th>Link</th></tr></thead>" : ""}<tbody>${rows}</tbody></table>
</div>`;
    })
    .join("");
  return `<section><h2>Everything found<span class="count">${x.entities.length}</span></h2>${blocks}</section>`;
}

function timelineSection(x: CaseFacts): string {
  if (!x.events.length) return "";
  let year = 0;
  const rows = x.events
    .map((ev) => {
      const y = new Date(ev.time).getFullYear();
      const head = y !== year ? `<li class="year">${y}</li>` : "";
      year = y;
      return `${head}<li><i class="sq"></i><time>${day(ev.at)}</time><span>${esc(ev.label)}</span><small class="${isIdent(ev.entity, ev.entity.label) ? "ident" : ""}">${esc(ev.entity.label)}</small></li>`;
    })
    .join("");
  return `<section><h2>Timeline<span class="count">${x.events.length}</span></h2><ol class="timeline">${rows}</ol></section>`;
}

const PRECISION: Record<string, string> = { exact: "Exact position", city: "Accurate to the city", region: "Accurate to the region", country: "Country only" };

function placesSection(x: CaseFacts): string {
  if (!x.places.length) return "";
  const rows = x.places
    .map((e) => {
      const g = e.geo!;
      const osm = `https://www.openstreetmap.org/?mlat=${g.lat.toFixed(5)}&mlon=${g.lon.toFixed(5)}#map=13/${g.lat.toFixed(5)}/${g.lon.toFixed(5)}`;
      return `<tr><td><strong>${esc(g.label ?? e.label)}</strong><small class="${e.label !== (g.label ?? e.label) && isIdent(e, e.label) ? "ident" : ""}">${esc(e.label !== (g.label ?? e.label) ? e.label : TYPE_META[e.type].one)}</small></td><td class="ident">${g.lat.toFixed(5)}, ${g.lon.toFixed(5)}</td><td>${esc(
        g.precision ? (PRECISION[g.precision] ?? g.precision) : "",
      )}</td><td class="lnk">${link(osm, "OpenStreetMap")}</td></tr>`;
    })
    .join("");
  return `<section><h2>Places<span class="count">${x.places.length}</span></h2><table class="places"><tbody>${rows}</tbody></table></section>`;
}

function handLinksSection(doc: Case): string {
  const hand = Object.values(doc.edges).filter((ed) => isManual(ed) && doc.entities[ed.source] && doc.entities[ed.target]);
  if (!hand.length) return "";
  const rows = hand
    .map((ed) => {
      const a = doc.entities[ed.source];
      const b = doc.entities[ed.target];
      const label = ed.label && ed.label !== "linked by hand" ? ed.label : "";
      return `<tr><td><span class="${isIdent(a, a.label) ? "ident" : ""}">${esc(a.label)}</span></td><td class="rel">${esc(label)}</td><td><span class="${isIdent(b, b.label) ? "ident" : ""}">${esc(b.label)}</span></td></tr>`;
    })
    .join("");
  return `<section><h2>Linked by hand<span class="count">${hand.length}</span></h2><p class="quiet">Links the investigator drew between results. No source reported them.</p><table class="hand"><tbody>${rows}</tbody></table></section>`;
}

const PHOTO_ROWS = ["Camera", "Lens", "Taken", "GPS", "Serial", "Owner", "Author", "Software", "Edited with", "Modified"];

function photosSection(doc: Case): string {
  const photos = Object.values(doc.images).sort((a, b) => a.createdAt - b.createdAt);
  if (!photos.length) return "";
  const cards = photos
    .map((img) => {
      const rows = PHOTO_ROWS.filter((k) => img.exif?.[k])
        .map((k) => `<div><dt>${esc(k)}</dt><dd class="${k === "GPS" || k === "Serial" ? "ident" : ""}">${esc(img.exif![k])}</dd></div>`)
        .join("");
      const thumb = img.thumb.startsWith("data:image/") ? `<img src="${esc(img.thumb)}" alt="${esc(img.name)}">` : "";
      return `<figure class="photo">${thumb}<figcaption><strong>${esc(img.name)}</strong>${rows ? `<dl>${rows}</dl>` : '<p class="quiet">No camera or GPS details in the file.</p>'}${
        img.sha256 ? `<small class="ident">SHA-256 ${esc(img.sha256)}</small>` : ""
      }</figcaption></figure>`;
    })
    .join("");
  return `<section><h2>Photos<span class="count">${photos.length}</span></h2><p class="quiet">Read on the investigator's machine. Only a small preview of each photo is kept in the case.</p><div class="photos">${cards}</div></section>`;
}

function notesSection(doc: CaseDoc): string {
  const notes = Object.values(doc.notes)
    .filter((n) => n.text.trim())
    .sort((a, b) => a.createdAt - b.createdAt);
  if (!notes.length) return "";
  return `<section><h2>Notes<span class="count">${notes.length}</span></h2>${notes
    .map((n) => `<blockquote><p>${esc(n.text.trim())}</p><small>${esc(stamp(n.createdAt))}</small></blockquote>`)
    .join("")}</section>`;
}

function activitySection(doc: CaseDoc): string {
  if (!doc.activity.length) return "";
  const CAP = 250;
  // the latest CAP entries, read oldest first; sorted by time because older files were not always written newest first
  const items = [...doc.activity]
    .sort((a, b) => b.at - a.at)
    .slice(0, CAP)
    .reverse();
  return `<section class="appendix"><h2>Appendix: activity<span class="count">${doc.activity.length}</span></h2>
<p class="quiet">Every search, expansion and source response recorded in this case, oldest first.${doc.activity.length > CAP ? ` Only the latest ${CAP} are listed.` : ""}</p>
<ol class="log">${items
    .map(
      (a) =>
        `<li><time>${esc(new Date(a.at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }))}</time><span>${esc(a.text)}</span>${
          a.ms != null ? `<small>${a.ms < 1000 ? `${Math.round(a.ms)} ms` : `${(a.ms / 1000).toFixed(1)} s`}</small>` : ""
        }</li>`,
    )
    .join("")}</ol></section>`;
}

// ------------------------------------------------------------------ page

let fontCss: Promise<string> | null = null;

async function dataUrl(url: string): Promise<string> {
  if (url.startsWith("data:")) return url;
  const blob = await (await fetch(url)).blob();
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/** The @font-face rules with the fonts inlined. Without them the report falls back to system fonts, which is fine. */
export function embeddedFonts(): Promise<string> {
  fontCss ??= Promise.all([dataUrl(monaSansUrl), dataUrl(martianMonoUrl)])
    .then(
      ([mona, martian]) =>
        `@font-face{font-family:"Mona Sans R";src:url("${mona}") format("woff2");font-weight:200 900;font-stretch:75% 125%;font-display:block}` +
        `@font-face{font-family:"Martian Mono R";src:url("${martian}") format("woff2");font-weight:100 800;font-stretch:75% 112.5%;font-display:block}`,
    )
    .catch(() => {
      fontCss = null;
      return "";
    });
  return fontCss;
}

const CSS = `
:root{--ground:#0e0e0e;--slab:#131313;--plate:#191919;--wire:#2b2b2b;--wire-hi:#3a3a3a;--ink:#ededed;--ink-2:#a6a6a6;--ink-3:#6e6e6e;--mint:#c5fdda;--mint-3:#4e8b5f;
--critical:#ff6b62;--high:#ff9a57;--medium:#e9cd68;--low:#8fa3c0;--info:#7a7a7a;color-scheme:dark}
*{box-sizing:border-box}
html{background:var(--ground)}
body{margin:0;background:radial-gradient(900px 520px at 85% -10%,#1d1d1d,transparent 65%),var(--ground);color:var(--ink);font:14px/1.55 "Mona Sans R",system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:940px;margin:0 auto;padding:56px 48px 72px}
.ident,code{font-family:"Martian Mono R",ui-monospace,Consolas,monospace;font-stretch:87%;font-size:.9em;letter-spacing:-.01em;word-break:break-all}
a{color:var(--mint);text-decoration:underline;text-decoration-color:rgba(197,253,218,.35);text-underline-offset:2px;word-break:break-all}
small{display:block;color:var(--ink-3);font-size:12px;line-height:1.45}
.quiet{color:var(--ink-2)}
.count{margin-left:10px;color:var(--ink-3);font-weight:500;font-stretch:100%;font-size:.6em;vertical-align:middle}
.sq{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:9px;vertical-align:1px;background:var(--wire-hi)}
.sev-critical{background:var(--critical)}.sev-high{background:var(--high)}.sev-medium{background:var(--medium)}.sev-low{background:var(--low)}.sev-info{background:var(--info)}
.tag{display:inline-block;margin-left:8px;padding:0 6px;border:1px solid rgba(197,253,218,.35);border-radius:5px;color:var(--mint);font-size:11px;line-height:17px;vertical-align:2px;font-weight:560}
.cover{padding-bottom:40px;border-bottom:1px solid var(--wire)}
.brand{display:flex;align-items:center;gap:10px;color:var(--ink-2);font-weight:620;font-stretch:118%;letter-spacing:-.01em}
.brand .mark{color:var(--ink)}.mark .hollow{fill:var(--ground)}.mark .lit{fill:var(--mint)}
h1{margin:56px 0 0;font-size:52px;line-height:1;font-weight:720;font-stretch:125%;letter-spacing:-.03em;word-break:break-word}
.seed{margin:18px 0 0;color:var(--ink-2);font-size:16px;display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.seed .tile{display:inline-block;padding:2px 8px;border:1px solid var(--mint);border-radius:7px;color:var(--mint);background:rgba(197,253,218,.08);font-size:12px;box-shadow:0 0 22px -6px rgba(78,139,95,.9)}
.seed .ident{color:var(--ink);font-size:15px}
.stats{display:flex;gap:44px;margin-top:40px;flex-wrap:wrap}
.stat b{display:block;font-size:40px;line-height:1;font-weight:720;font-stretch:125%;letter-spacing:-.03em;font-variant-numeric:tabular-nums}
.stat span{display:block;margin-top:8px;color:var(--ink-3);font-size:13px}
.stat.alarm b{color:var(--critical)}
.meta{display:flex;gap:40px;margin:40px 0 0;flex-wrap:wrap}
.meta dt{color:var(--ink-3);font-size:12px}.meta dd{margin:2px 0 0;color:var(--ink-2);font-size:13px}
section{padding:44px 0 8px;border-bottom:1px solid var(--wire)}
section:last-of-type{border-bottom:0}
h2{margin:0 0 22px;font-size:26px;line-height:1.1;font-weight:660;font-stretch:115%;letter-spacing:-.02em}
h3{margin:28px 0 10px;font-size:14px;font-weight:620;color:var(--ink-2);display:flex;align-items:center}
h3 .count{font-size:12px}
.summary p{margin:0;max-width:68ch;font-size:16.5px;line-height:1.6;color:var(--ink)}
table{width:100%;border-collapse:collapse}
td,th{padding:10px 12px 10px 0;text-align:left;vertical-align:top;border-top:1px solid var(--wire)}
th{color:var(--ink-3);font-weight:500;font-size:12px;border-top:0;padding-top:0}
tr{break-inside:avoid}
.findings .what strong{display:block;font-weight:560}
.findings .what span{color:var(--ink-2)}
.findings .on{width:34%;color:var(--ink-2)}
.ents .res{width:38%}.ents .conf{width:20%}.ents .src{width:24%;color:var(--ink-2);font-size:13px}.ents .lnk{font-size:12.5px}
.ents .res small{margin-top:2px}
.ents tr.is-seed .res>span{color:var(--mint)}
.conf-confirmed{color:var(--mint)}.conf-likely{color:var(--ink-2)}.conf-unverified{color:var(--ink-3)}
.board{display:block;width:100%;height:auto;margin-top:4px;border:1px solid var(--wire);border-radius:18px;background:var(--slab);background-image:radial-gradient(circle,#232323 1px,transparent 1.3px);background-size:18px 18px}
.board .e{stroke:var(--wire-hi);stroke-width:1}
.board .e.hand{stroke-dasharray:4 3}
.board .tg{fill:none;stroke:var(--mint);stroke-width:1;stroke-dasharray:3 2;opacity:.7}
.targets{margin:12px 0 0;color:var(--ink-2);font-size:14px}
.marks{display:inline}
.tag.grey{border-color:var(--wire-hi);color:var(--ink-2)}
.hand td{font-size:13.5px}.hand .rel{color:var(--ink-2);width:34%}
.photos{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:16px}
.photo{margin:0;border:1px solid var(--wire);border-radius:13px;background:var(--plate);overflow:hidden;break-inside:avoid}
.photo img{display:block;width:100%;max-height:220px;object-fit:cover;background:var(--ground)}
.photo figcaption{padding:12px 14px}
.photo dl{margin:8px 0 0;display:grid;grid-template-columns:auto 1fr;gap:3px 10px;font-size:12.5px}
.photo dl div{display:contents}.photo dt{color:var(--ink-3)}.photo dd{margin:0;word-break:break-word}
.photo small{margin-top:8px;word-break:break-all}
.board .n{fill:#202020;stroke:#4a4a4a;stroke-width:1}
.board .n.seed{fill:rgba(197,253,218,.14);stroke:var(--mint);stroke-width:1.5}
.board .n.sev-critical{fill:rgba(255,107,98,.12);stroke:var(--critical)}.board .n.sev-high{fill:rgba(255,154,87,.12);stroke:var(--high)}.board .n.sev-medium{fill:rgba(233,205,104,.1);stroke:var(--medium)}
.board .lbl{fill:var(--ink-2);font-size:11px;text-anchor:middle;font-family:"Mona Sans R",system-ui,sans-serif}
.board .lbl.seed{fill:var(--mint);font-weight:620}
.caption{margin-top:10px;color:var(--ink-3);font-size:12px}
.timeline{list-style:none;margin:0;padding:0 0 0 4px;border-left:1px solid var(--wire)}
.timeline li{display:grid;grid-template-columns:120px 1fr auto;gap:14px;align-items:baseline;padding:7px 0 7px 18px;position:relative;break-inside:avoid}
.timeline li .sq{position:absolute;left:-4.5px;top:13px;margin:0;width:8px;height:8px;background:var(--ground);border:1px solid var(--wire-hi)}
.timeline li.year{display:block;padding:18px 0 4px 18px;color:var(--ink-3);font-size:12px;font-weight:600}
.timeline time{color:var(--ink);font-variant-numeric:tabular-nums}
.timeline small{text-align:right;max-width:260px}
.places td{font-size:13.5px}.places td small{margin-top:2px}
blockquote{margin:0 0 14px;padding:14px 18px;border:1px solid var(--wire);border-radius:13px;background:var(--plate)}
blockquote p{margin:0 0 6px;white-space:pre-wrap;word-break:break-word}
.log{list-style:none;margin:16px 0 0;padding:0;font-size:12.5px}
.log li{display:grid;grid-template-columns:130px 1fr auto;gap:12px;padding:5px 0;border-top:1px solid var(--wire);break-inside:avoid}
.log time{color:var(--ink-3);font-variant-numeric:tabular-nums}
.log span{color:var(--ink-2);word-break:break-word}
footer{margin-top:40px;padding-top:22px;border-top:1px solid var(--wire);color:var(--ink-3);font-size:12px;display:flex;gap:24px;justify-content:space-between;flex-wrap:wrap}
footer p{margin:0;max-width:62ch}
@page{margin:16mm 14mm}
@media print{
  :root{--ground:#fff;--slab:#fff;--plate:#f6f6f6;--wire:#dedede;--wire-hi:#c4c4c4;--ink:#111;--ink-2:#444;--ink-3:#777;--mint:#1f7a45;--critical:#c62d24;--high:#c4621d;--medium:#9a7b00;--low:#4b6286;--info:#777;color-scheme:light}
  html,body{background:#fff}
  body{font-size:11pt}
  main{max-width:none;padding:0}
  *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
  a{color:#111;text-decoration-color:#999}
  h1{font-size:36pt;margin-top:28mm}
  .cover{break-after:page;border-bottom:0}
  section{break-inside:auto;padding-top:28px}
  h2,h3{break-after:avoid}
  .seed .tile{box-shadow:none;background:none}
  .board{background:#fff;background-image:none;break-inside:avoid}
  .board .n{fill:#fff;stroke:#999}
  .board .n.seed{fill:#e3f5ea}
  .board .lbl{fill:#444}
  .board .lbl.seed{fill:#1f7a45}
  .photo{background:#fafafa}
  .appendix{break-before:page}
  blockquote{background:#fafafa}
}
`;

export async function buildReportHtml(doc: CaseDoc): Promise<string> {
  const fonts = await embeddedFonts();
  const x = caseFacts(doc);
  const exportedAt = Date.now();
  const board = boardSvg(doc, x);
  const body = [
    cover(x, exportedAt),
    `<section class="summary"><h2>Summary</h2><p>${summarySentences(x).map(esc).join(" ")}</p></section>`,
    findingsSection(x),
    board
      ? `<section><h2>Board</h2>${board}<p class="caption">How the results connect, as laid out on the board when this report was made. Lit squares carry findings; the ringed one is where the search started.</p></section>`
      : "",
    entitiesSection(x),
    handLinksSection(doc as Case),
    timelineSection(x),
    placesSection(x),
    photosSection(doc as Case),
    notesSection(doc),
    activitySection(doc),
  ].join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:">
<meta name="referrer" content="no-referrer">
<title>${esc(doc.name)} report</title>
<style>${fonts}${CSS}</style>
</head>
<body>
<main>
${body}
<footer>
  <p>Everything here came from public sources at the time of the search and may be out of date or wrong. Results marked likely or unverified are leads. Confirm anything important before acting on it, and handle this report as sensitive.</p>
  <span>Prepared with Vantage ${esc(APP_VERSION)}</span>
</footer>
</main>
</body>
</html>`;
}
