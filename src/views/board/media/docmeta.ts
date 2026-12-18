// Who wrote a document, with what, and when: read from PDF, Office (docx, xlsx, pptx and the
// older doc, xls, ppt) and OpenDocument files on this machine. Nothing is uploaded and nothing
// in the file is run; the reader only looks at the metadata blocks and gives up quietly on
// anything it cannot follow.

import { MAX_XML, parseXmp, xmlField, xmpDate, type XmpInfo } from "../../../engine/exif";
import { inflate } from "./bytes";

export interface DocMeta {
  /** what kind of file, in words: "PDF 1.7", "Word document" */
  format: string;
  title?: string;
  subject?: string;
  keywords?: string;
  comments?: string;
  author?: string;
  lastModifiedBy?: string;
  company?: string;
  manager?: string;
  /** the program the document was made in */
  tool?: string;
  /** the library that wrote the PDF, when it differs from the program */
  producer?: string;
  /** ISO 8601 */
  created?: string;
  modified?: string;
  printed?: string;
  revision?: string;
  editingTime?: string;
  pages?: string;
  template?: string;
  encrypted?: boolean;
  /** programs named in the XMP editing history */
  history?: string[];
}

const MAX_PART = 4 * 1024 * 1024;
const MAX_STREAMS = 64;
// all object streams of one PDF together; past this the reader stops unpacking more
const MAX_STREAM_BYTES = 16 * 1024 * 1024;
// the head of one object stream; at about a dozen bytes per object this is far more than writers use
const MAX_HEAD = 1024 * 1024;
const MAX_TEXT = 512;

/** Read a document's metadata, or null when it is not a format this knows. Never throws. */
export async function readDocMeta(b: Uint8Array, name: string): Promise<DocMeta | null> {
  try {
    const head = ascii(b, 0, 8);
    if (ascii(b, 0, 1024).includes("%PDF-")) return await readPdf(b);
    if (head.startsWith("PK\u0003\u0004")) return await readZipDoc(b, name);
    if (b.length > 512 && hexOf(b.subarray(0, 8)) === "d0cf11e0a1b11ae1") return readCfb(b, name);
  } catch {
    /* a damaged file has nothing worth reporting */
  }
  return null;
}

// ------------------------------------------------------------------ shared

function ascii(b: Uint8Array, at: number, len: number): string {
  let s = "";
  const end = Math.min(b.length, at + len);
  for (let i = at; i < end; i++) s += String.fromCharCode(b[i]);
  return s;
}

function hexOf(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

export function clean(s: string | undefined | null): string | undefined {
  if (s == null) return undefined;
  const t = s
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return t ? t.slice(0, MAX_TEXT) : undefined;
}

function plausible(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const t = Date.parse(iso.length === 10 ? `${iso}T00:00:00Z` : /[zZ]|[+-]\d{2}:\d{2}$/.test(iso) ? iso : `${iso}Z`);
  if (!Number.isFinite(t)) return undefined;
  const y = new Date(t).getUTCFullYear();
  return y >= 1970 && y <= 2100 ? iso : undefined;
}

function minutes(m: number): string | undefined {
  if (!Number.isFinite(m) || m <= 0) return undefined;
  if (m < 60) return `${Math.round(m)} ${Math.round(m) === 1 ? "minute" : "minutes"}`;
  const h = Math.floor(m / 60);
  const r = Math.round(m % 60);
  return `${h} ${h === 1 ? "hour" : "hours"}${r ? ` ${r} min` : ""}`;
}

function dropEmpty(d: DocMeta): DocMeta {
  for (const k of Object.keys(d) as (keyof DocMeta)[]) {
    const v = d[k];
    if (v === undefined || v === "" || (Array.isArray(v) && !v.length)) delete d[k];
  }
  return d;
}

function fromXmp(d: DocMeta, x: XmpInfo | undefined) {
  if (!x) return;
  d.title ??= x.title;
  d.author ??= x.creator;
  d.tool ??= x.tool;
  d.created ??= plausible(x.created);
  d.modified ??= plausible(x.modified);
  if (x.history?.length) d.history = x.history;
}

// ------------------------------------------------------------------ PDF

type PdfVal =
  | { t: "dict"; m: Map<string, PdfVal> }
  | { t: "arr"; a: PdfVal[] }
  | { t: "str"; b: Uint8Array }
  | { t: "name"; s: string }
  | { t: "num"; n: number }
  | { t: "ref"; n: number; g: number }
  | { t: "kw"; s: string };

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([40, 41, 60, 62, 91, 93, 123, 125, 47, 37]);

// how far one value may run: an Info dictionary is a few hundred bytes, the dictionary in front of
// a stream even less, and a crafted file must not make each look-up read to the end
const MAX_OBJECT = 256 * 1024;
const MAX_DICT = 64 * 1024;

/** A small reader for PDF values: enough for dictionaries of strings, names, numbers and references. */
class PdfParser {
  readonly end: number;

  constructor(
    readonly b: Uint8Array,
    public p: number,
    window = MAX_OBJECT
  ) {
    this.end = Math.min(b.length, p + window);
  }

  ws() {
    const b = this.b;
    while (this.p < this.end) {
      if (WS.has(b[this.p])) this.p++;
      else if (b[this.p] === 37) while (this.p < this.end && b[this.p] !== 10 && b[this.p] !== 13) this.p++;
      else break;
    }
  }

  value(depth = 0): PdfVal | undefined {
    if (depth > 24) return undefined;
    this.ws();
    const b = this.b;
    if (this.p >= this.end) return undefined;
    const c = b[this.p];
    if (c === 60 && b[this.p + 1] === 60) {
      this.p += 2;
      const m = new Map<string, PdfVal>();
      for (let guard = 0; guard < 4096; guard++) {
        this.ws();
        if (b[this.p] === 62 && b[this.p + 1] === 62) {
          this.p += 2;
          return { t: "dict", m };
        }
        if (b[this.p] !== 47) return { t: "dict", m };
        const key = this.name();
        const v = this.value(depth + 1);
        if (!v) return { t: "dict", m };
        m.set(key, v);
      }
      return { t: "dict", m };
    }
    if (c === 60) return this.hexString();
    if (c === 40) return this.literal();
    if (c === 47) return { t: "name", s: this.name() };
    if (c === 91) {
      this.p++;
      const a: PdfVal[] = [];
      for (let guard = 0; guard < 4096; guard++) {
        this.ws();
        if (b[this.p] === 93) {
          this.p++;
          break;
        }
        const v = this.value(depth + 1);
        if (!v) break;
        a.push(v);
      }
      return { t: "arr", a };
    }
    const tok = this.token();
    if (!tok) return undefined;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(tok)) {
      // "12 0 R" is a reference; look ahead without consuming anything else
      if (/^\d+$/.test(tok)) {
        const save = this.p;
        this.ws();
        const g = this.token();
        if (g && /^\d+$/.test(g)) {
          this.ws();
          if (this.token() === "R") return { t: "ref", n: Number(tok), g: Number(g) };
        }
        this.p = save;
      }
      return { t: "num", n: Number(tok) };
    }
    return { t: "kw", s: tok };
  }

  token(): string {
    const b = this.b;
    const start = this.p;
    while (this.p < this.end && !WS.has(b[this.p]) && !DELIM.has(b[this.p])) this.p++;
    return ascii(b, start, Math.min(this.p - start, 256));
  }

  name(): string {
    this.p++; // the slash
    const raw = this.token();
    return raw.replace(/#([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
  }

  hexString(): PdfVal {
    const b = this.b;
    this.p++;
    let digits = "";
    while (this.p < this.end && b[this.p] !== 62) {
      const c = b[this.p++];
      if ((c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102)) digits += String.fromCharCode(c);
    }
    this.p++;
    if (digits.length % 2) digits += "0";
    const out = new Uint8Array(digits.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(digits.slice(i * 2, i * 2 + 2), 16);
    return { t: "str", b: out };
  }

  literal(): PdfVal {
    const b = this.b;
    this.p++;
    const out: number[] = [];
    let depth = 1;
    while (this.p < this.end && out.length < 65536) {
      const c = b[this.p++];
      if (c === 92) {
        const n = b[this.p++];
        const map: Record<number, number> = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12, 40: 40, 41: 41, 92: 92 };
        if (n === undefined) break;
        if (map[n] !== undefined) out.push(map[n]);
        else if (n >= 48 && n <= 55) {
          let v = n - 48;
          for (let k = 0; k < 2 && b[this.p] >= 48 && b[this.p] <= 55; k++) v = v * 8 + (b[this.p++] - 48);
          out.push(v & 0xff);
        } else if (n === 13) {
          if (b[this.p] === 10) this.p++;
        } else if (n !== 10) out.push(n);
      } else if (c === 40) {
        depth++;
        out.push(c);
      } else if (c === 41) {
        if (--depth === 0) break;
        out.push(c);
      } else out.push(c);
    }
    return { t: "str", b: Uint8Array.from(out) };
  }
}

// PDFDocEncoding differs from Latin-1 only in 0x80 to 0xA0
const PDF_DOC_HIGH = "•†‡…—–ƒ⁄‹›−‰„“”‘’‚™ﬁﬂŁŒŠŸŽıłœšž";

export function pdfText(b: Uint8Array): string | undefined {
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return clean(new TextDecoder("utf-16be").decode(b.subarray(2)));
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return clean(new TextDecoder("utf-8").decode(b.subarray(3)));
  let s = "";
  for (const c of b) s += c >= 0x80 && c <= 0x9e ? PDF_DOC_HIGH[c - 0x80] : c === 0xa0 ? "€" : String.fromCharCode(c);
  return clean(s);
}

/** "D:20240803174200+02'00'" as "2024-08-03T17:42:00+02:00". */
export function pdfDate(v: string | undefined): string | undefined {
  if (!v) return undefined;
  const m = /^(?:D:)?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?\s*([Zz+-])?\s*(\d{2})?'?(\d{2})?'?/.exec(v.trim());
  if (!m) return undefined;
  const [, y, mo = "01", d = "01", h, mi = "00", s = "00", z, zh, zm = "00"] = m;
  const day = `${y}-${mo}-${d}`;
  if (h == null) return plausible(day);
  const local = `${day}T${h}:${mi}:${s}`;
  // a value like 31 February would roll over into March; only a real moment is kept
  const t = Date.parse(`${local}Z`);
  if (!Number.isFinite(t) || !new Date(t).toISOString().startsWith(local)) return undefined;
  const zone = z === "Z" || z === "z" ? "Z" : z && zh ? `${z}${zh}:${zm}` : "";
  return plausible(`${local}${zone}`);
}

// Object headers indexed in one pass. Past this many the rest of the file is searched per look-up,
// and only for a few look-ups, so a file of millions of bare headers costs little time or memory.
const MAX_INDEX = 1 << 18;
const MAX_TAIL_LOOKUPS = 8;

/** PDF white-space: NUL, tab, line feed, form feed, carriage return, space. */
function pdfSpace(c: number): boolean {
  return c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;
}

function isDigit(c: number): boolean {
  return c >= 48 && c <= 57;
}

/**
 * Calls `found` for each "n g obj" header from `from` on, with the number, generation and where the
 * header starts and ends; stops when `found` returns false. Reading back from an "obj" never passes
 * the "obj" before it, so the scan is linear.
 */
function objHeaders(t: string, from: number, found: (n: number, g: number, start: number, end: number) => boolean): void {
  for (let at = t.indexOf("obj", from); at >= 0; at = t.indexOf("obj", at + 3)) {
    const end = at + 3;
    const next = end < t.length ? t.charCodeAt(end) : 32;
    if (isDigit(next) || ((next | 32) >= 97 && (next | 32) <= 122) || next === 95) continue;
    let p = at;
    while (p > 0 && pdfSpace(t.charCodeAt(p - 1))) p--;
    let q = p;
    while (q > 0 && isDigit(t.charCodeAt(q - 1))) q--;
    let r = q;
    while (r > 0 && pdfSpace(t.charCodeAt(r - 1))) r--;
    let s = r;
    while (s > 0 && isDigit(t.charCodeAt(s - 1))) s--;
    if (p === at || q === p || p - q > 5 || r === q || s === r || r - s > 10) continue;
    let g = 0;
    for (let i = q; i < p; i++) g = g * 10 + t.charCodeAt(i) - 48;
    let n = 0;
    for (let i = s; i < r; i++) n = n * 10 + t.charCodeAt(i) - 48;
    if (!found(n, g, s, end)) return;
  }
}

interface ObjAt {
  b: Uint8Array;
  p: number;
}

class PdfDoc {
  readonly text: string;
  private stm: Map<number, ObjAt> | null = null;
  /** object number → end of its newest header, and the generation of that header when not 0 */
  private ends: Map<number, number> | null = null;
  private gens = new Map<number, number>();
  /** where indexing stopped; the text from here on is searched per look-up */
  private indexedTo = 0;
  private tail = new Map<number, { g: number; end: number } | null>();

  constructor(readonly b: Uint8Array) {
    // one character per byte, so a position in the text is the same position in the bytes
    this.text = new TextDecoder("latin1").decode(b);
  }

  private index(): Map<number, number> {
    if (this.ends) return this.ends;
    const ends = new Map<number, number>();
    let count = 0;
    this.indexedTo = this.text.length;
    objHeaders(this.text, 0, (n, g, start, end) => {
      if (++count > MAX_INDEX) {
        this.indexedTo = start;
        return false;
      }
      ends.set(n, end);
      if (g) this.gens.set(n, g);
      else if (this.gens.size) this.gens.delete(n);
      return true;
    });
    return (this.ends = ends);
  }

  /** The last "n g obj" in the file (the newest revision), in plain text. */
  plainObject(n: number, g: number): ObjAt | undefined {
    const ends = this.index();
    let last: { g: number; end: number } | null | undefined = this.tail.get(n);
    if (last === undefined && this.indexedTo < this.text.length && this.tail.size < MAX_TAIL_LOOKUPS) {
      last = null;
      // one number is quicker to find with a pattern than by reading every header again
      const re = new RegExp(`(?:^|[^0-9])${n}[\\0\\t\\n\\f\\r ]+(\\d{1,5})[\\0\\t\\n\\f\\r ]+obj(?![A-Za-z0-9_])`, "g");
      re.lastIndex = this.indexedTo - 1;
      for (let m = re.exec(this.text); m; m = re.exec(this.text)) last = { g: Number(m[1]), end: m.index + m[0].length };
      this.tail.set(n, last);
    }
    // a newer header with another generation means the object asked for was deleted
    if (last) return last.g === g ? { b: this.b, p: last.end } : undefined;
    const end = ends.get(n);
    return end != null && (this.gens.get(n) ?? 0) === g ? { b: this.b, p: end } : undefined;
  }

  async object(n: number, g = 0): Promise<PdfVal | undefined> {
    const at = this.plainObject(n, g) ?? (await this.streams()).get(n);
    return at ? new PdfParser(at.b, at.p).value() : undefined;
  }

  async resolve(v: PdfVal | undefined, hops = 0): Promise<PdfVal | undefined> {
    if (v?.t !== "ref" || hops > 4) return v;
    return this.resolve(await this.object(v.n, v.g), hops + 1);
  }

  /** The raw bytes of the stream that follows the dictionary ending at `p`. */
  async streamData(dict: Map<string, PdfVal>, p: number): Promise<Uint8Array | undefined> {
    const parser = new PdfParser(this.b, p);
    parser.ws();
    if (ascii(this.b, parser.p, 6) !== "stream") return undefined;
    let start = parser.p + 6;
    if (this.b[start] === 13) start++;
    if (this.b[start] === 10) start++;
    const len = await this.resolve(dict.get("Length"));
    let end = start;
    if (len?.t === "num" && len.n >= 0 && start + len.n <= this.b.length) end = start + len.n;
    else {
      const at = this.text.slice(start, start + MAX_PART).indexOf("endstream");
      if (at < 0) return undefined;
      end = start + at;
    }
    if (len?.t !== "num") while (end > start && (this.b[end - 1] === 10 || this.b[end - 1] === 13)) end--;
    return this.b.subarray(start, end);
  }

  /** Decoded stream data, when the stream is uncompressed or Flate-compressed without a predictor. */
  async decoded(dict: Map<string, PdfVal>, p: number, limit = MAX_PART): Promise<Uint8Array | undefined> {
    const raw = await this.streamData(dict, p);
    if (!raw) return undefined;
    const f = dict.get("Filter");
    const filters = f?.t === "name" ? [f.s] : f?.t === "arr" ? f.a.map((x) => (x.t === "name" ? x.s : "?")) : [];
    if (!filters.length) return raw.length > limit ? raw.subarray(0, limit) : raw;
    if (filters.length !== 1 || filters[0] !== "FlateDecode" || dict.has("DecodeParms")) return undefined;
    return (await inflate(raw, "deflate", limit)) ?? undefined;
  }

  /** The dictionary of the object whose body contains `index`, with where it ends. */
  dictAround(index: number): { m: Map<string, PdfVal>; end: number } | undefined {
    // both searches stay within 4 KB before `index`, so a file full of near misses stays linear
    const from = Math.max(0, index - 4096);
    const near = this.text.slice(from, index);
    const objAt = near.lastIndexOf("obj");
    if (objAt < 0) return undefined;
    const open = near.indexOf("<<", objAt);
    if (open < 0) return undefined;
    const start = from + open;
    const parser = new PdfParser(this.b, start, MAX_DICT);
    const v = parser.value();
    return v?.t === "dict" ? { m: v.m, end: parser.p } : undefined;
  }

  /** Objects packed into compressed object streams (PDF 1.5 and later), by object number. */
  async streams(): Promise<Map<number, ObjAt>> {
    if (this.stm) return this.stm;
    const map = new Map<number, ObjAt>();
    this.stm = map;
    const re = /\/Type\s*\/ObjStm\b/g;
    let count = 0;
    let bytes = 0;
    let packed = 0;
    for (let m = re.exec(this.text); m && count < MAX_STREAMS && bytes < MAX_STREAM_BYTES && packed < MAX_INDEX; m = re.exec(this.text)) {
      count++;
      const d = this.dictAround(m.index);
      if (!d) continue;
      const data = await this.decoded(d.m, d.end, Math.min(MAX_PART, MAX_STREAM_BYTES - bytes));
      bytes += data?.length ?? 0;
      const n = d.m.get("N");
      const first = d.m.get("First");
      if (!data || n?.t !== "num" || first?.t !== "num") continue;
      // the head lists a number and an offset per object; the count shared by all streams is capped
      const head = new TextDecoder("latin1").decode(data.subarray(0, Math.min(first.n, data.length, MAX_HEAD))).trim().split(/\s+/).map(Number);
      for (let i = 0; i + 1 < head.length && i / 2 < n.n && packed < MAX_INDEX; i += 2, packed++) {
        const at = first.n + head[i + 1];
        // a newer revision of the file may carry the same object again; the later stream wins
        if (Number.isFinite(head[i]) && at < data.length) map.set(head[i], { b: data, p: at });
      }
    }
    return map;
  }

  /** The newest reference written under a trailer key (/Info, /Root). */
  trailerRef(key: string): { n: number; g: number } | undefined {
    const re = new RegExp(`/${key}\\s+(\\d+)\\s+(\\d+)\\s+R`, "g");
    let last: RegExpExecArray | null = null;
    for (let m = re.exec(this.text); m; m = re.exec(this.text)) last = m;
    return last ? { n: Number(last[1]), g: Number(last[2]) } : undefined;
  }

  /** Every XMP packet in the file, plain or in a compressed metadata stream. */
  async xmpPackets(): Promise<string[]> {
    const out: string[] = [];
    const open = "<x:xmpmeta";
    const close = "</x:xmpmeta>";
    for (let p = this.text.indexOf(open); p >= 0 && out.length < 16; ) {
      const end = this.text.indexOf(close, p + open.length);
      // without a closing tag here there is none after any later opening tag either
      if (end < 0) break;
      const stop = Math.min(end + close.length, p + MAX_XML);
      out.push(new TextDecoder("utf-8").decode(this.b.subarray(p, stop)));
      p = this.text.indexOf(open, end + close.length);
    }
    const meta = /\/Subtype\s*\/XML\b/g;
    let tries = 0;
    let count = 0;
    for (let m = meta.exec(this.text); m && count < 8 && tries < MAX_STREAMS; m = meta.exec(this.text)) {
      tries++;
      const d = this.dictAround(m.index);
      const f = d?.m.get("Filter");
      if (!d || !f) continue; // an uncompressed packet was already found above
      count++;
      const data = await this.decoded(d.m, d.end, MAX_XML);
      if (data) out.push(new TextDecoder("utf-8").decode(data));
    }
    return out;
  }
}

async function readPdf(b: Uint8Array): Promise<DocMeta> {
  const pdf = new PdfDoc(b);
  const version = /%PDF-(\d\.\d)/.exec(pdf.text.slice(0, 1024))?.[1];
  const d: DocMeta = { format: version ? `PDF ${version}` : "PDF" };
  // an encrypted file's info strings are ciphertext; its XMP can still be in the clear
  d.encrypted = /\/Encrypt\s*(\d+\s+\d+\s+R|<<)/.test(pdf.text) || undefined;

  const infoRef = pdf.trailerRef("Info");
  const info = infoRef && !d.encrypted ? await pdf.resolve({ t: "ref", ...infoRef }) : undefined;
  if (info?.t === "dict") {
    const text = async (k: string) => {
      const v = await pdf.resolve(info.m.get(k));
      return v?.t === "str" ? pdfText(v.b) : undefined;
    };
    d.title = await text("Title");
    d.author = await text("Author");
    d.subject = await text("Subject");
    d.keywords = await text("Keywords");
    d.tool = await text("Creator");
    d.producer = await text("Producer");
    d.created = pdfDate(await text("CreationDate"));
    d.modified = pdfDate(await text("ModDate"));
  }

  const packets = await pdf.xmpPackets();
  // the document's own packet names the producer; packets of embedded pictures usually do not
  const best = packets.map((p) => ({ p, x: parseXmp(p) })).sort((a, b) => Number(/pdf:Producer/.test(b.p)) - Number(/pdf:Producer/.test(a.p)))[0];
  if (best?.x) {
    fromXmp(d, best.x);
    d.producer ??= clean(xmlField(best.p, "pdf:Producer"));
    d.keywords ??= clean(xmlField(best.p, "pdf:Keywords"));
  }

  const rootRef = pdf.trailerRef("Root");
  const root = rootRef ? await pdf.resolve({ t: "ref", ...rootRef }) : undefined;
  if (root?.t === "dict") {
    const pages = await pdf.resolve(root.m.get("Pages"));
    const count = pages?.t === "dict" ? await pdf.resolve(pages.m.get("Count")) : undefined;
    if (count?.t === "num" && count.n > 0 && count.n < 1e6) d.pages = String(count.n);
  }
  if (d.producer && d.producer === d.tool) delete d.producer;
  return dropEmpty(d);
}

// ------------------------------------------------------------------ ZIP (Office Open XML, OpenDocument)

interface ZipEntry {
  name: string;
  method: number;
  csize: number;
  usize: number;
  offset: number;
  encrypted: boolean;
}

export function zipEntries(b: Uint8Array): ZipEntry[] {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return [];
  const total = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out: ZipEntry[] = [];
  for (let i = 0; i < Math.min(total, 5000) && p + 46 <= b.length; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const flags = dv.getUint16(p + 8, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    out.push({
      name: new TextDecoder("utf-8").decode(b.subarray(p + 46, p + 46 + nameLen)),
      method: dv.getUint16(p + 10, true),
      csize: dv.getUint32(p + 20, true),
      usize: dv.getUint32(p + 24, true),
      offset: dv.getUint32(p + 42, true),
      encrypted: (flags & 1) === 1,
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

export async function zipRead(b: Uint8Array, e: ZipEntry, limit = MAX_PART): Promise<Uint8Array | null> {
  if (e.encrypted || e.offset + 30 > b.length) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (dv.getUint32(e.offset, true) !== 0x04034b50) return null;
  const start = e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true);
  const data = b.subarray(start, Math.min(b.length, start + e.csize));
  if (e.method === 0) return data.subarray(0, limit);
  if (e.method === 8) return inflate(data, "deflate-raw", limit);
  return null;
}

async function zipText(b: Uint8Array, entries: ZipEntry[], name: string): Promise<string | undefined> {
  const e = entries.find((x) => x.name === name);
  if (!e) return undefined;
  const data = await zipRead(b, e, MAX_XML);
  return data ? new TextDecoder("utf-8").decode(data) : undefined;
}

const OOXML_KIND: [RegExp, string][] = [
  [/wordprocessingml/, "Word document"],
  [/spreadsheetml/, "Excel workbook"],
  [/presentationml/, "PowerPoint presentation"],
  [/ms-visio/, "Visio drawing"],
];

const ODF_KIND: Record<string, string> = {
  text: "OpenDocument text",
  spreadsheet: "OpenDocument spreadsheet",
  presentation: "OpenDocument presentation",
  graphics: "OpenDocument drawing",
};

async function readZipDoc(b: Uint8Array, name: string): Promise<DocMeta | null> {
  const entries = zipEntries(b);
  if (!entries.length) return null;
  const types = await zipText(b, entries, "[Content_Types].xml");
  const core = await zipText(b, entries, "docProps/core.xml");
  if (types || core) {
    const app = await zipText(b, entries, "docProps/app.xml");
    const kind = OOXML_KIND.find(([re]) => re.test(types ?? ""))?.[1] ?? officeKindByName(name) ?? "Office document";
    const d: DocMeta = { format: kind };
    if (core) {
      d.title = xmlField(core, "dc:title");
      d.subject = xmlField(core, "dc:subject");
      d.author = xmlField(core, "dc:creator");
      d.keywords = xmlField(core, "cp:keywords");
      d.comments = xmlField(core, "dc:description");
      d.lastModifiedBy = xmlField(core, "cp:lastModifiedBy");
      d.revision = xmlField(core, "cp:revision");
      d.created = plausible(xmpDate(xmlField(core, "dcterms:created")));
      d.modified = plausible(xmpDate(xmlField(core, "dcterms:modified")));
      d.printed = plausible(xmpDate(xmlField(core, "cp:lastPrinted")));
    }
    if (app) {
      const appName = xmlField(app, "Application");
      const ver = xmlField(app, "AppVersion");
      d.tool = appName ? (ver ? `${appName} ${ver}` : appName) : undefined;
      d.company = xmlField(app, "Company");
      d.manager = xmlField(app, "Manager");
      d.template = xmlField(app, "Template");
      d.editingTime = minutes(Number(xmlField(app, "TotalTime")));
      d.pages = xmlField(app, "Pages") ?? xmlField(app, "Slides");
    }
    return dropEmpty(d);
  }
  const mime = (await zipText(b, entries, "mimetype"))?.trim();
  const meta = await zipText(b, entries, "meta.xml");
  if (mime?.startsWith("application/vnd.oasis.opendocument.") || meta) {
    const kind = ODF_KIND[mime?.split(".").pop() ?? ""] ?? "OpenDocument file";
    const d: DocMeta = { format: kind };
    if (meta) {
      d.title = xmlField(meta, "dc:title");
      d.subject = xmlField(meta, "dc:subject");
      d.keywords = xmlField(meta, "meta:keyword");
      d.comments = xmlField(meta, "dc:description");
      d.author = xmlField(meta, "meta:initial-creator");
      d.lastModifiedBy = xmlField(meta, "dc:creator");
      d.tool = xmlField(meta, "meta:generator");
      d.created = plausible(xmpDate(xmlField(meta, "meta:creation-date")));
      d.modified = plausible(xmpDate(xmlField(meta, "dc:date")));
      d.printed = plausible(xmpDate(xmlField(meta, "meta:print-date")));
      d.revision = xmlField(meta, "meta:editing-cycles");
      const dur = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?/.exec(xmlField(meta, "meta:editing-duration") ?? "");
      if (dur) d.editingTime = minutes(Number(dur[1] ?? 0) * 60 + Number(dur[2] ?? 0) + Number(dur[3] ?? 0) / 60);
      d.pages = /meta:page-count="(\d+)"/.exec(meta)?.[1];
    }
    if (d.author && d.author === d.lastModifiedBy) delete d.lastModifiedBy;
    return dropEmpty(d);
  }
  return null;
}

const KIND_BY_EXT: Record<string, string> = {
  doc: "Word 97-2003 document",
  dot: "Word 97-2003 document",
  docx: "Word document",
  docm: "Word document",
  dotx: "Word document",
  dotm: "Word document",
  xls: "Excel 97-2003 workbook",
  xlt: "Excel 97-2003 workbook",
  xlsx: "Excel workbook",
  xlsm: "Excel workbook",
  xltx: "Excel workbook",
  xltm: "Excel workbook",
  xlsb: "Excel workbook",
  ppt: "PowerPoint 97-2003 presentation",
  pps: "PowerPoint 97-2003 presentation",
  pot: "PowerPoint 97-2003 presentation",
  pptx: "PowerPoint presentation",
  pptm: "PowerPoint presentation",
  ppsx: "PowerPoint presentation",
  ppsm: "PowerPoint presentation",
  potx: "PowerPoint presentation",
  potm: "PowerPoint presentation",
};

function officeKindByName(name: string): string | undefined {
  return KIND_BY_EXT[name.toLowerCase().split(".").pop() ?? ""];
}

// ------------------------------------------------------------------ Compound File (Office 97-2003)

const FREE = 0xffffffff;
const END = 0xfffffffe;

/** Read the summary property sets of a legacy Office file (OLE2 compound file). */
export function readCfb(b: Uint8Array, name: string): DocMeta | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u16 = (o: number) => (o + 2 <= b.length ? dv.getUint16(o, true) : 0);
  const u32 = (o: number) => (o + 4 <= b.length ? dv.getUint32(o, true) : FREE);
  const shift = u16(0x1e);
  if (shift !== 9 && shift !== 12) return null;
  if (u16(0x20) !== 6) return null;
  const size = 1 << shift;
  const miniSize = 64;
  // the format fixes the cut-off at 4096; a larger one would send every stream through the mini stream
  const cutoff = 4096;
  const sectorAt = (s: number) => (s + 1) * size;
  // every chain, table and buffer below is bounded by the sectors the file really has
  const sectors = Math.max(0, Math.ceil(b.length / size) - 1);

  // the FAT: sector numbers from the header's DIFAT, then any DIFAT sectors chained after it
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) {
    const s = u32(0x4c + i * 4);
    if (s === FREE || s === END) break;
    fatSectors.push(s);
  }
  let difat = u32(0x44);
  for (let guard = 0; guard < 1024 && difat !== END && difat !== FREE; guard++) {
    const at = sectorAt(difat);
    if (at + size > b.length) break;
    for (let i = 0; i < size / 4 - 1; i++) {
      const s = u32(at + i * 4);
      if (s !== FREE && s !== END) fatSectors.push(s);
    }
    difat = u32(at + size - 4);
  }
  const fat: number[] = [];
  for (const s of fatSectors) {
    if (fat.length >= sectors || s >= sectors) break;
    const at = sectorAt(s);
    for (let i = 0; i < size / 4 && fat.length < sectors; i++) fat.push(u32(at + i * 4));
  }

  const chain = (start: number, table: number[], limit = 1 << 16): number[] => {
    const out: number[] = [];
    const seen = new Set<number>();
    for (let s = start; s !== END && s !== FREE && s < table.length && !seen.has(s) && out.length < limit; s = table[s]) {
      seen.add(s);
      out.push(s);
    }
    return out;
  };
  const readChain = (start: number, len: number): Uint8Array => {
    const parts = chain(start, fat, Math.ceil(len / size));
    const out = new Uint8Array(Math.min(len, parts.length * size));
    let at = 0;
    for (const s of parts) {
      if (at >= out.length) break;
      const src = b.subarray(sectorAt(s), Math.min(b.length, sectorAt(s) + size));
      const take = src.subarray(0, out.length - at);
      out.set(take, at);
      at += take.length;
    }
    return out;
  };

  // directory entries: 128 bytes each
  const dir = readChain(u32(0x30), 1 << 22);
  const ddv = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
  interface DirEntry {
    name: string;
    type: number;
    start: number;
    size: number;
  }
  const entries: DirEntry[] = [];
  for (let at = 0; at + 128 <= dir.length && entries.length < 4096; at += 128) {
    const nameLen = Math.min(64, ddv.getUint16(at + 0x40, true));
    let n = "";
    for (let i = 0; i + 1 < nameLen - 1; i += 2) n += String.fromCharCode(ddv.getUint16(at + i, true));
    entries.push({ name: n, type: dir[at + 0x42], start: ddv.getUint32(at + 0x74, true), size: ddv.getUint32(at + 0x78, true) });
  }
  const root = entries.find((e) => e.type === 5);
  if (!root) return null;

  const miniFat: number[] = [];
  for (const s of chain(u32(0x3c), fat)) {
    const at = sectorAt(s);
    for (let i = 0; i < size / 4; i++) miniFat.push(u32(at + i * 4));
  }
  // the mini stream is read in place through the root's chain rather than copied out whole
  const rootChain = chain(root.start, fat, Math.ceil(Math.min(root.size, b.length) / size));
  const miniBytes = (s: number): Uint8Array => {
    const off = s * miniSize;
    if (off >= root.size) return new Uint8Array(0);
    const sector = rootChain[Math.floor(off / size)];
    if (sector === undefined) return new Uint8Array(0);
    const at = sectorAt(sector) + (off % size);
    return b.subarray(at, Math.min(b.length, at + miniSize));
  };
  const readStream = (e: DirEntry): Uint8Array => {
    if (e.size >= cutoff) return readChain(e.start, Math.min(e.size, MAX_PART));
    const parts = chain(e.start, miniFat, Math.ceil(e.size / miniSize));
    const out = new Uint8Array(Math.min(e.size, parts.length * miniSize));
    let at = 0;
    for (const s of parts) {
      if (at >= out.length) break;
      const take = miniBytes(s).subarray(0, out.length - at);
      out.set(take, at);
      at += take.length;
    }
    return out;
  };

  const summary = entries.find((e) => e.type === 2 && e.name === "\u0005SummaryInformation");
  const docSummary = entries.find((e) => e.type === 2 && e.name === "\u0005DocumentSummaryInformation");
  const names = new Set(entries.map((e) => e.name));
  const kind = names.has("WordDocument")
    ? "Word 97-2003 document"
    : names.has("Workbook") || names.has("Book")
      ? "Excel 97-2003 workbook"
      : names.has("PowerPoint Document")
        ? "PowerPoint 97-2003 presentation"
        : (officeKindByName(name) ?? "Office 97-2003 file");
  const d: DocMeta = { format: kind };
  const si = summary ? propertySet(readStream(summary)) : new Map<number, PropVal>();
  const dsi = docSummary ? propertySet(readStream(docSummary)) : new Map<number, PropVal>();
  const s = (m: Map<number, PropVal>, id: number) => {
    const v = m.get(id);
    return typeof v === "string" ? clean(v) : undefined;
  };
  const t = (id: number) => {
    const v = si.get(id);
    return v instanceof Date && v.getUTCFullYear() >= 1980 ? v.toISOString().replace(/\.000Z$/, "Z") : undefined;
  };
  d.title = s(si, 2);
  d.subject = s(si, 3);
  d.author = s(si, 4);
  d.keywords = s(si, 5);
  d.comments = s(si, 6);
  d.template = s(si, 7);
  d.lastModifiedBy = s(si, 8);
  d.revision = s(si, 9);
  const edit = si.get(10);
  // the editing time is a duration written as a FILETIME: 100 ns ticks since 1601
  if (edit instanceof Date) d.editingTime = minutes((edit.getTime() + 11644473600000) / 60000);
  d.printed = t(11);
  d.created = t(12);
  d.modified = t(13);
  const pages = si.get(14);
  if (typeof pages === "number" && pages > 0) d.pages = String(pages);
  d.tool = s(si, 18);
  d.manager = s(dsi, 0x0e);
  d.company = s(dsi, 0x0f);
  return dropEmpty(d);
}

type PropVal = string | number | Date;

/** The first section of an OLE property set stream: property id to value. */
function propertySet(b: Uint8Array): Map<number, PropVal> {
  const out = new Map<number, PropVal>();
  if (b.length < 48) return out;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u32 = (o: number) => (o + 4 <= b.length ? dv.getUint32(o, true) : 0);
  if (dv.getUint16(0, true) !== 0xfffe) return out;
  const section = u32(44);
  const count = Math.min(u32(section + 4), 256);
  // code page 1 tells how 8-bit strings are encoded
  let codepage = 1252;
  const props: [number, number][] = [];
  for (let i = 0; i < count; i++) props.push([u32(section + 8 + i * 8), u32(section + 12 + i * 8)]);
  for (const [id, off] of props) {
    const at = section + off;
    if (at + 4 > b.length) continue;
    const type = u32(at);
    if (id === 1 && type === 2) codepage = dv.getUint16(at + 4, true);
  }
  const decoder = (() => {
    try {
      return new TextDecoder(codepage === 65001 ? "utf-8" : codepage === 1200 ? "utf-16le" : `windows-${codepage}`);
    } catch {
      return new TextDecoder("windows-1252");
    }
  })();
  for (const [id, off] of props) {
    const at = section + off;
    if (at + 8 > b.length) continue;
    const type = u32(at);
    if (type === 0x1e) {
      const len = Math.min(u32(at + 4), 4096);
      out.set(id, decoder.decode(b.subarray(at + 8, Math.min(b.length, at + 8 + len))).replace(/\0+$/, ""));
    } else if (type === 0x1f) {
      const len = Math.min(u32(at + 4), 2048);
      out.set(id, new TextDecoder("utf-16le").decode(b.subarray(at + 8, Math.min(b.length, at + 8 + len * 2))).replace(/\0+$/, ""));
    } else if (type === 0x40) {
      const lo = u32(at + 4);
      const hi = u32(at + 8);
      const ms = (hi * 4294967296 + lo) / 10000 - 11644473600000;
      if (Number.isFinite(ms)) out.set(id, new Date(ms));
    } else if (type === 3) out.set(id, dv.getInt32(at + 4, true));
    else if (type === 2) out.set(id, dv.getInt16(at + 4, true));
  }
  return out;
}
