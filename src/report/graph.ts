// The board as a picture (SVG, PNG) or as data (JSON). The picture is drawn from the case
// itself, at the spots the board placed things, in the board's own look: cards with their type
// icon, links between them, notes and photos. Cards hidden on the board are left out of the
// picture; the JSON keeps everything and says what was hidden.
//
// The JSON follows the JSON Graph Format (jsongraphformat.info, version 2), so other graph
// tools can read it.

import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Entity, EntityType, Severity } from "../engine/types";
import { CONFIDENCE_META, TYPE_META, isIdentType, topSeverity } from "../lib/entity";
import { truncateMiddle } from "../lib/format";
import { isManual, type Case } from "../store/merge";
import { APP_VERSION } from "../version";
import { embeddedFonts, esc } from "./report";

// ------------------------------------------------------------------ JSON

export function buildGraphJson(doc: Case, exportedAt = Date.now()): string {
  const hidden = new Set(doc.hidden ?? []);
  const targets = new Set(doc.targets ?? []);
  const nodes: Record<string, { label: string; metadata: Record<string, unknown> }> = {};
  for (const e of Object.values(doc.entities)) {
    const p = doc.positions[e.id];
    nodes[e.id] = {
      label: e.label,
      metadata: dropEmpty({
        kind: "entity",
        type: e.type,
        value: e.value,
        confidence: e.confidence,
        method: e.method,
        sources: e.sources ?? (e.source ? [e.source] : undefined),
        depth: e.depth,
        seed: e.seed || undefined,
        target: targets.has(e.id) || undefined,
        hidden: hidden.has(e.id) || undefined,
        tags: doc.tags?.[e.id],
        pinned: doc.pinned.includes(e.id) || undefined,
        url: e.url,
        props: e.props,
        findings: e.findings,
        times: e.times,
        geo: e.geo,
        x: p?.x,
        y: p?.y,
      }),
    };
  }
  for (const img of Object.values(doc.images)) {
    nodes[img.id] = {
      label: img.name,
      metadata: dropEmpty({ kind: "photo", camera: img.exif, sha256: img.sha256, phash: img.phash, bytes: img.bytes, mime: img.mime, x: img.x, y: img.y }),
    };
  }
  for (const n of Object.values(doc.notes)) nodes[n.id] = { label: n.text.split("\n")[0].slice(0, 80) || "Note", metadata: { kind: "note", text: n.text, x: n.x, y: n.y } };

  const edges: { source: string; target: string; relation?: string; directed: boolean; metadata: Record<string, unknown> }[] = [];
  for (const ed of Object.values(doc.edges)) {
    if (!doc.entities[ed.source] || !doc.entities[ed.target]) continue;
    const manual = isManual(ed);
    edges.push({ source: ed.source, target: ed.target, relation: ed.label, directed: !manual, metadata: dropEmpty({ id: ed.id, manual: manual || undefined }) });
  }
  for (const img of Object.values(doc.images)) {
    if (img.locationId && doc.entities[img.locationId]) edges.push({ source: img.id, target: img.locationId, relation: "GPS position", directed: true, metadata: {} });
  }
  return JSON.stringify(
    {
      graph: {
        id: doc.id,
        type: "vantage case",
        label: doc.name,
        directed: true,
        metadata: dropEmpty({ app: `Vantage ${APP_VERSION}`, exported: new Date(exportedAt).toISOString(), seed: doc.seedId, demo: doc.demo || undefined }),
        nodes,
        edges,
      },
    },
    null,
    1
  );
}

function dropEmpty<T extends Record<string, unknown>>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(o)) {
    if (v === undefined || v === null || (Array.isArray(v) && !v.length) || (typeof v === "object" && !Array.isArray(v) && !Object.keys(v as object).length)) continue;
    (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

// ------------------------------------------------------------------ picture

const C = {
  ground: "#0e0e0e",
  dot: "#262626",
  plate: "#191919",
  plateHi: "#202020",
  wire: "#2b2b2b",
  wireHi: "#3a3a3a",
  ink: "#ededed",
  ink2: "#a6a6a6",
  ink3: "#6e6e6e",
  ink4: "#4a4a4a",
  mint: "#c5fdda",
  mint2: "#8fe3b0",
  mintLine: "rgba(197,253,218,.38)",
};
const SEV: Record<Severity, string> = { critical: "#ff6b62", high: "#ff9a57", medium: "#e9cd68", low: "#8fa3c0", info: "#7a7a7a" };
const CARD_TYPE: Partial<Record<EntityType, string>> = { service: "Service", crypto: "Crypto", asn: "AS number", pgp_key: "Public key" };

interface Box {
  cx: number;
  cy: number;
  w: number;
  h: number;
}

interface CardOut extends Box {
  svg: string;
}

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgba(hex: string, a: number): string {
  return `rgba(${rgb(hex).join(",")},${a})`;
}

/** `amount` of `hex` over `base`, as a plain colour every SVG viewer reads. */
function mix(hex: string, base: string, amount: number): string {
  const a = rgb(hex);
  const b = rgb(base);
  return `#${a.map((v, i) => Math.round(v * amount + b[i] * (1 - amount)).toString(16).padStart(2, "0")).join("")}`;
}

/** Cut text to fit a width, by a rough per-character measure of Mona Sans. */
function fit(text: string, px: number, size: number, ident: boolean): string {
  // Martian Mono is set at 87% width, so it runs about as wide as Mona Sans
  const per = size * (ident ? 0.57 : 0.54);
  const max = Math.max(4, Math.floor(px / per));
  if (text.length <= max) return text;
  return ident ? truncateMiddle(text, max) : `${text.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Phosphor icons as SVG markup, drawn once per type and weight into a detached element. (The
 * server renderer would do the same, but it would also land in the start-up bundle.)
 */
function iconMarkup(): { icon: (type: EntityType, color: string, size: number, x: number, y: number, bold?: boolean) => string; dispose: () => void } {
  const host = document.createElement("div");
  const root = createRoot(host);
  const cache = new Map<string, string>();
  const icon = (type: EntityType, color: string, size: number, x: number, y: number, bold?: boolean) => {
    const key = `${type}|${bold ? "b" : "r"}`;
    let inner = cache.get(key);
    if (inner == null) {
      flushSync(() => root.render(createElement(TYPE_META[type].icon, { size: 256, weight: bold ? "bold" : "regular" })));
      inner = /<svg[^>]*>([\s\S]*)<\/svg>/.exec(host.innerHTML)?.[1] ?? "";
      cache.set(key, inner);
    }
    return `<svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="0 0 256 256" fill="${color}" color="${color}">${inner}</svg>`;
  };
  return { icon, dispose: () => root.unmount() };
}

type Icon = ReturnType<typeof iconMarkup>["icon"];

function sizeOf(e: Entity): { w: number; compact: boolean } {
  if (e.seed) return { w: 256, compact: false };
  if (e.type === "person") return { w: 240, compact: false };
  if (e.type === "account") return { w: 204, compact: true };
  return { w: 226, compact: false };
}

function card(e: Entity, at: { x: number; y: number }, opts: { target: boolean; tags: readonly string[]; pinned: boolean }, icon: Icon): CardOut {
  const { w, compact } = sizeOf(e);
  const sev = topSeverity(e);
  const alarm = !e.seed && ((sev && sev !== "info" && sev !== "low") || e.type === "breach");
  const tint = alarm ? SEV[sev && sev !== "info" && sev !== "low" ? sev : "high"] : undefined;
  const showValue = !compact && e.value !== e.label && !/^https?:\/\//i.test(e.value);
  const findings = e.findings?.length ?? 0;
  const sources = (e.sources ?? (e.source ? [e.source] : [])).filter((s) => s !== "input").length;
  const tags = opts.tags.slice(0, 3);
  const tile = compact ? 30 : e.seed ? 42 : 34;
  const pad = compact ? 10 : 12;
  const top = compact ? 52 : showValue ? 66 : 58;
  const tagRow = tags.length ? 24 : 0;
  const foot = findings || opts.pinned || (!compact && sources) ? 27 : 0;
  const h = top + tagRow + foot;
  const x0 = at.x - w / 2;
  const y0 = at.y - h / 2;
  const border = e.seed ? C.mintLine : tint ? rgba(tint, 0.32) : C.wire;
  const fill = e.seed ? "#171c19" : tint ? mix(tint, C.plate, 0.05) : C.plate;
  const out: string[] = [];
  if (opts.target) out.push(`<rect x="${x0 - 4}" y="${y0 - 4}" width="${w + 8}" height="${h + 8}" rx="17" fill="none" stroke="${C.mintLine}" stroke-dasharray="4 3"/>`);
  out.push(`<rect x="${x0}" y="${y0}" width="${w}" height="${h}" rx="13" fill="${fill}" stroke="${border}"/>`);
  // type tile
  const tx = x0 + pad;
  const ty = y0 + (top - tile) / 2;
  const tileStroke = e.seed ? C.mint : tint ? rgba(tint, 0.5) : C.wireHi;
  const tileFill = e.seed ? "rgba(197,253,218,.1)" : tint ? rgba(tint, 0.08) : C.plateHi;
  const iconColor = e.seed ? C.mint : tint ?? C.ink2;
  out.push(`<rect x="${tx}" y="${ty}" width="${tile}" height="${tile}" rx="${Math.max(6, tile * 0.27)}" fill="${tileFill}" stroke="${tileStroke}"/>`);
  const is = Math.round(tile * 0.5);
  out.push(icon(e.type, iconColor, is, tx + (tile - is) / 2, ty + (tile - is) / 2, !!e.seed));
  // text
  const textX = tx + tile + 10;
  const textW = x0 + w - pad - textX;
  const ident = isIdentType(e.type) && e.label.trim().toLowerCase() === e.value.trim().toLowerCase();
  const labelSize = e.seed ? 16 : 13;
  if (compact) {
    out.push(`<text x="${textX}" y="${y0 + 24}" class="lbl" font-size="13">${esc(fit(e.label, textW, 13, ident))}</text>`);
    const sub = e.props?.category ?? e.props?.platform ?? TYPE_META[e.type].one;
    out.push(`<text x="${textX}" y="${y0 + 40}" class="sub">${esc(fit(sub, textW - 70, 11, false))}</text>`);
    if (e.confidence) out.push(confidence(e, x0 + w - pad, y0 + 40));
  } else {
    const typeText = e.seed ? `${TYPE_META[e.type].one} you searched` : (CARD_TYPE[e.type] ?? TYPE_META[e.type].one);
    let hx = textX;
    if (opts.target) {
      out.push(targetGlyph(hx, y0 + (showValue ? 15 : 19)));
      hx += 15;
    }
    const lineY = y0 + (showValue ? 22 : 26);
    const badge = !e.seed && e.confidence ? 76 : 0;
    out.push(`<text x="${hx}" y="${lineY}" class="sub">${esc(fit(typeText, textW - badge - (hx - textX), 11, false))}</text>`);
    if (!e.seed && e.confidence) out.push(confidence(e, x0 + w - pad, lineY));
    out.push(
      `<text x="${textX}" y="${lineY + (e.seed ? 21 : 18)}" class="lbl${ident ? " mono" : ""}${e.seed ? " seed" : ""}" font-size="${ident ? labelSize - 1.5 : labelSize}">${esc(fit(e.label, textW, labelSize, ident))}</text>`
    );
    if (showValue) out.push(`<text x="${textX}" y="${lineY + 35}" class="val mono">${esc(fit(e.value, textW, 10.5, true))}</text>`);
  }
  let rowY = y0 + top;
  if (tags.length) {
    let cx = x0 + pad;
    for (const t of tags) {
      const text = fit(t, 90, 10.5, false);
      const tw = Math.min(96, text.length * 6 + 12);
      out.push(`<rect x="${cx}" y="${rowY}" width="${tw}" height="16" rx="5" fill="${C.plateHi}" stroke="${C.wireHi}"/>`);
      out.push(`<text x="${cx + 6}" y="${rowY + 11.5}" class="tag">${esc(text)}</text>`);
      cx += tw + 4;
    }
    if (opts.tags.length > 3) out.push(`<text x="${cx + 2}" y="${rowY + 11.5}" class="tag dim">+${opts.tags.length - 3}</text>`);
    rowY += tagRow;
  }
  if (foot) {
    out.push(`<line x1="${x0}" y1="${rowY}" x2="${x0 + w}" y2="${rowY}" stroke="${e.seed ? "rgba(197,253,218,.12)" : tint ? rgba(tint, 0.16) : C.wire}"/>`);
    let fx = x0 + pad;
    const fy = rowY + 17.5;
    if (sources && !compact) {
      for (let i = 0; i < Math.min(sources, 4); i++) out.push(`<rect x="${fx + i * 7}" y="${fy - 6}" width="5" height="5" rx="1.5" fill="${C.ink4}"/>`);
      fx += Math.min(sources, 4) * 7 + 5;
      const t = sources === 1 ? "1 source" : `${sources} sources`;
      out.push(`<text x="${fx}" y="${fy}" class="foot">${t}</text>`);
      fx += t.length * 6 + 12;
    }
    if (findings && sev) {
      out.push(`<rect x="${fx}" y="${fy - 6.5}" width="6" height="6" rx="2" fill="${SEV[sev]}"/>`);
      out.push(`<text x="${fx + 11}" y="${fy}" class="foot strong" fill="${SEV[sev]}">${findings === 1 ? "1 finding" : `${findings} findings`}</text>`);
    }
  }
  return { cx: at.x, cy: at.y, w, h, svg: out.join("") };
}

function targetGlyph(x: number, y: number): string {
  // a small bullseye in mint, like the Target icon on the board
  return `<g fill="none" stroke="${C.mint}" stroke-width="1.4"><circle cx="${x + 5}" cy="${y}" r="5"/><circle cx="${x + 5}" cy="${y}" r="2.2"/></g>`;
}

function confidence(e: Entity, right: number, y: number): string {
  const c = e.confidence!;
  const label = CONFIDENCE_META[c].label;
  const color = c === "confirmed" ? C.mint : c === "likely" ? C.ink2 : C.ink3;
  const w = label.length * 5.6 + 18;
  const x = right - w;
  const sq =
    c === "confirmed"
      ? `<rect x="${x + 6}" y="${y - 6.5}" width="5" height="5" rx="1.5" fill="${C.mint}"/>`
      : c === "likely"
        ? `<rect x="${x + 6}" y="${y - 6.5}" width="5" height="5" rx="1.5" fill="${C.ink2}"/>`
        : `<rect x="${x + 6.5}" y="${y - 6}" width="4" height="4" rx="1" fill="none" stroke="${C.ink3}"/>`;
  return `<rect x="${x}" y="${y - 11}" width="${w}" height="15" rx="5" fill="${c === "confirmed" ? "rgba(197,253,218,.07)" : "none"}" stroke="${c === "confirmed" ? "rgba(197,253,218,.35)" : C.wireHi}"${
    c === "unverified" ? ' stroke-dasharray="2 2"' : ""
  }/>${sq}<text x="${x + 14}" y="${y}" class="conf" fill="${color}">${label}</text>`;
}

function noteCard(text: string, at: { x: number; y: number }, width = 232): CardOut {
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/)) {
      if ((line + " " + word).trim().length > 34) {
        if (line) lines.push(line);
        line = word;
      } else line = `${line} ${word}`.trim();
      if (lines.length >= 8) break;
    }
    if (lines.length >= 8) break;
    lines.push(line);
  }
  const shown = lines.slice(0, 8);
  if (lines.length > 8 || text.split("\n").length > 8) shown[7] = `${(shown[7] ?? "").slice(0, 31)}…`;
  const h = 26 + Math.max(1, shown.length) * 17;
  const x0 = at.x - width / 2;
  const y0 = at.y - h / 2;
  const body = shown.map((l, i) => `<text x="${x0 + 14}" y="${y0 + 25 + i * 17}" class="note">${esc(l)}</text>`).join("");
  return { cx: at.x, cy: at.y, w: width, h, svg: `<rect x="${x0}" y="${y0}" width="${width}" height="${h}" rx="13" fill="${C.plateHi}" stroke="${C.wireHi}" stroke-dasharray="4 3"/>${body}` };
}

function photoCard(name: string, thumb: string, gps: boolean, at: { x: number; y: number }, n: number): CardOut {
  const w = 216;
  const h = 176;
  const x0 = at.x - w / 2;
  const y0 = at.y - h / 2;
  const clip = `ph${n}`;
  const safe = thumb.startsWith("data:image/") ? thumb : "";
  return {
    cx: at.x,
    cy: at.y,
    w,
    h,
    svg:
      `<clipPath id="${clip}"><rect x="${x0}" y="${y0}" width="${w}" height="132" rx="13"/></clipPath>` +
      `<rect x="${x0}" y="${y0}" width="${w}" height="${h}" rx="13" fill="${C.plate}" stroke="${gps ? rgba(SEV.high, 0.55) : C.wire}"/>` +
      (safe ? `<image href="${esc(safe)}" x="${x0}" y="${y0}" width="${w}" height="132" preserveAspectRatio="xMidYMid slice" clip-path="url(#${clip})"/>` : "") +
      (gps ? `<rect x="${x0 + 10}" y="${y0 + 116}" width="6" height="6" rx="2" fill="${SEV.high}"/><text x="${x0 + 21}" y="${y0 + 122}" class="foot strong" fill="${SEV.high}">GPS position in image</text>` : "") +
      `<text x="${x0 + 12}" y="${y0 + 156}" class="lbl" font-size="13">${esc(fit(name, w - 24, 13, false))}</text>`,
  };
}

/** Where a line between two boxes leaves each of them. */
function clipLine(a: Box, b: Box): [number, number, number, number] | null {
  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  const exit = (bx: Box, sx: number, sy: number) => {
    const tx = sx ? (bx.w / 2 + 3) / Math.abs(sx) : Infinity;
    const ty = sy ? (bx.h / 2 + 3) / Math.abs(sy) : Infinity;
    return Math.min(tx, ty);
  };
  const s = exit(a, dx, dy);
  const t = 1 - exit(b, -dx, -dy);
  if (t - s <= 0.001) return null;
  return [a.cx + dx * s, a.cy + dy * s, a.cx + dx * t, a.cy + dy * t];
}

/** Spots for entities the board never placed: next to something they link to, else in a row below. */
function positionsFor(doc: Case, ids: string[]): Map<string, { x: number; y: number }> {
  const pos = new Map<string, { x: number; y: number }>();
  for (const id of ids) {
    const p = doc.positions[id];
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) pos.set(id, p);
  }
  const edges = Object.values(doc.edges);
  let k = 0;
  let spare = 0;
  const maxY = Math.max(0, ...[...pos.values()].map((p) => p.y));
  for (const id of ids) {
    if (pos.has(id)) continue;
    const ed = edges.find((d) => (d.source === id && pos.has(d.target)) || (d.target === id && pos.has(d.source)));
    if (ed) {
      const anchor = pos.get(ed.source === id ? ed.target : ed.source)!;
      const a = (k++ * 2.4) % (Math.PI * 2);
      pos.set(id, { x: anchor.x + Math.cos(a) * 300, y: anchor.y + Math.sin(a) * 170 });
    } else {
      pos.set(id, { x: (spare % 6) * 260, y: maxY + 220 + Math.floor(spare / 6) * 130 });
      spare++;
    }
  }
  return pos;
}

export interface GraphPicture {
  svg: string;
  width: number;
  height: number;
  /** cards drawn */
  count: number;
}

/** The board as one self-contained SVG: fonts embedded, nothing loaded from anywhere. */
export async function buildGraphSvg(doc: Case, exportedAt = Date.now()): Promise<GraphPicture> {
  const hidden = new Set(doc.hidden ?? []);
  const targets = new Set(doc.targets ?? []);
  const ents = Object.values(doc.entities).filter((e) => !hidden.has(e.id));
  const pos = positionsFor(
    doc,
    ents.map((e) => e.id)
  );
  const icons = iconMarkup();
  const boxes = new Map<string, CardOut>();
  try {
    for (const e of ents) boxes.set(e.id, card(e, pos.get(e.id)!, { target: targets.has(e.id), tags: doc.tags?.[e.id] ?? [], pinned: doc.pinned.includes(e.id) }, icons.icon));
  } finally {
    icons.dispose();
  }
  let n = 0;
  for (const img of Object.values(doc.images)) boxes.set(img.id, photoCard(img.name, img.thumb, !!img.exif?.GPS, { x: img.x, y: img.y }, n++));
  for (const note of Object.values(doc.notes)) boxes.set(note.id, noteCard(note.text, { x: note.x, y: note.y }, note.w));

  const wires: string[] = [];
  const labels: string[] = [];
  const line = (a: string, b: string, manual: boolean, label?: string) => {
    const A = boxes.get(a);
    const B = boxes.get(b);
    if (!A || !B) return;
    const seg = clipLine(A, B);
    if (!seg) return;
    const [x1, y1, x2, y2] = seg;
    wires.push(`<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" class="${manual ? "w hand" : "w"}"/>`);
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    wires.push(`<rect x="${(mx - 2.5).toFixed(1)}" y="${(my - 2.5).toFixed(1)}" width="5" height="5" rx="1.2" class="j"/>`);
    if (manual && label && label !== "linked by hand") {
      const text = fit(label, 200, 12, false);
      const tw = text.length * 6.4 + 16;
      labels.push(`<rect x="${(mx - tw / 2).toFixed(1)}" y="${(my - 30).toFixed(1)}" width="${tw.toFixed(1)}" height="21" rx="7" fill="#161616" stroke="${C.wire}"/>`);
      labels.push(`<text x="${mx.toFixed(1)}" y="${(my - 15.5).toFixed(1)}" class="wl">${esc(text)}</text>`);
    }
  };
  for (const ed of Object.values(doc.edges)) line(ed.source, ed.target, isManual(ed), ed.label);
  for (const img of Object.values(doc.images)) if (img.locationId) line(img.id, img.locationId, false);

  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const b of boxes.values()) {
    x0 = Math.min(x0, b.cx - b.w / 2 - 6);
    y0 = Math.min(y0, b.cy - b.h / 2 - 6);
    x1 = Math.max(x1, b.cx + b.w / 2 + 6);
    y1 = Math.max(y1, b.cy + b.h / 2 + 6);
  }
  if (!Number.isFinite(x0)) {
    x0 = 0;
    y0 = 0;
    x1 = 400;
    y1 = 200;
  }
  const pad = 56;
  const vx = Math.floor(x0 - pad);
  const vy = Math.floor(y0 - pad);
  const width = Math.ceil(x1 - x0 + pad * 2);
  const height = Math.ceil(y1 - y0 + pad * 2 + 22);
  const fonts = await embeddedFonts();
  const stamp = new Date(exportedAt).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
  const caption = `${doc.name}, ${stamp}. Made with Vantage ${APP_VERSION}.${hidden.size ? ` ${hidden.size === 1 ? "One card hidden on the board is" : `${hidden.size} cards hidden on the board are`} not shown.` : ""}`;

  const css = `${fonts}
text{font-family:"Mona Sans R","Mona Sans Variable","Mona Sans",system-ui,sans-serif}
.mono{font-family:"Martian Mono R","Martian Mono Variable","Martian Mono",ui-monospace,monospace;font-stretch:87%}
.lbl{fill:${C.ink};font-weight:560}
.lbl.seed{font-weight:620;font-stretch:112%}
.sub{fill:${C.ink3};font-size:11px}
.val{fill:${C.ink3};font-size:10.5px}
.conf{font-size:10.5px;font-weight:560}
.tag{fill:${C.ink2};font-size:10.5px}
.tag.dim{fill:${C.ink3}}
.foot{fill:${C.ink3};font-size:11px}
.foot.strong{font-weight:600}
.note{fill:${C.ink2};font-size:12.5px}
.w{stroke:#363636;stroke-width:1}
.w.hand{stroke:${C.ink4};stroke-dasharray:5 4}
.j{fill:${C.ground};stroke:${C.wireHi}}
.wl{fill:${C.ink};font-size:12px;text-anchor:middle}
.cap{fill:${C.ink3};font-size:12px}`;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="${vx} ${vy} ${width} ${height}">
<title>${esc(doc.name)}</title>
<style>${css}</style>
<defs><pattern id="dots" x="${vx}" y="${vy}" width="18" height="18" patternUnits="userSpaceOnUse"><circle cx="9" cy="9" r="1.1" fill="${C.dot}"/></pattern></defs>
<rect x="${vx}" y="${vy}" width="${width}" height="${height}" fill="${C.ground}"/>
<rect x="${vx}" y="${vy}" width="${width}" height="${height}" fill="url(#dots)"/>
<g>${wires.join("")}</g>
<g>${[...boxes.values()].map((b) => b.svg).join("")}</g>
<g>${labels.join("")}</g>
<text x="${vx + 24}" y="${vy + height - 20}" class="cap">${esc(caption)}</text>
</svg>`;
  return { svg, width, height, count: boxes.size };
}

// the largest picture a canvas reliably takes on every platform the app runs on
const MAX_SIDE = 8192;
const MAX_PIXELS = 48e6;

/** Draw the SVG into a PNG, twice the board's size where that fits. */
export async function svgToPng(pic: GraphPicture): Promise<Uint8Array> {
  const scale = Math.min(2, MAX_SIDE / pic.width, MAX_SIDE / pic.height, Math.sqrt(MAX_PIXELS / (pic.width * pic.height)));
  const w = Math.max(1, Math.round(pic.width * scale));
  const h = Math.max(1, Math.round(pic.height * scale));
  const img = new Image();
  img.decoding = "sync";
  img.width = w;
  img.height = h;
  // a data URL rather than a blob: some engines refuse to read back a canvas a blob SVG was drawn on
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(pic.svg)}`;
  await img.decode();
  // the embedded fonts can take a frame longer than the picture
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no canvas to draw on");
  ctx.drawImage(img, 0, 0, w, h);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
  if (!blob) throw new Error("the picture is too large to save as PNG");
  return new Uint8Array(await blob.arrayBuffer());
}
