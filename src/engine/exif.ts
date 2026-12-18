// Client-side EXIF reader. Pulls GPS, camera, lens, serial numbers, capture and edit times,
// authorship, the editing software, the embedded preview and a few exposure fields out of
// JPEG (APP1), PNG (eXIf), WebP (EXIF chunk) and bare TIFF files, plus the XMP packet those
// formats carry. No dependency and no upload: the file never leaves the machine.
//
// Files in the wild are often truncated or hand-edited, so every read is bounds
// checked and the reader returns whatever it managed to collect instead of throwing.

export interface ExifResult {
  lat?: number;
  lon?: number;
  /** metres, negative below sea level */
  altitude?: number;
  make?: string;
  model?: string;
  lens?: string;
  serial?: string;
  software?: string;
  artist?: string;
  /** ISO 8601 local time (no zone), from DateTimeOriginal when present */
  dateTime?: string;
  width?: number;
  height?: number;
  orientation?: number;
  exposure?: string;
  fNumber?: number;
  iso?: number;
  focalLength?: number;
  // 2.1
  description?: string;
  copyright?: string;
  /** CameraOwnerName */
  owner?: string;
  lensSerial?: string;
  /** ImageUniqueID */
  uniqueId?: string;
  hostComputer?: string;
  /** when the file was last changed (IFD0 DateTime), only when it differs from the capture time */
  modified?: string;
  digitized?: string;
  /** the camera's UTC offset at capture, e.g. "+02:00" */
  offset?: string;
  comment?: string;
  /** Windows "XP" fields (Explorer's Properties tab) */
  title?: string;
  subject?: string;
  keywords?: string;
  author?: string;
  /** compass heading the camera faced, degrees */
  direction?: number;
  directionRef?: "true" | "magnetic";
  /** satellite time of the GPS fix, ISO 8601 UTC */
  gpsTime?: string;
  /** the small JPEG preview stored inside the file (IFD1), when there is one */
  thumbnail?: Uint8Array;
  xmp?: XmpInfo;
}

/** The few XMP fields that say who made or edited a file, and with what. */
export interface XmpInfo {
  tool?: string;
  creator?: string;
  rights?: string;
  title?: string;
  description?: string;
  created?: string;
  modified?: string;
  /** every program the editing history names, oldest first */
  history?: string[];
}

// IFD0 / Exif IFD tags
const T = {
  description: 0x010e,
  make: 0x010f,
  model: 0x0110,
  orientation: 0x0112,
  software: 0x0131,
  dateTime: 0x0132,
  artist: 0x013b,
  hostComputer: 0x013c,
  thumbOffset: 0x0201,
  thumbLength: 0x0202,
  copyright: 0x8298,
  exifIfd: 0x8769,
  gpsIfd: 0x8825,
  exposureTime: 0x829a,
  fNumber: 0x829d,
  iso: 0x8827,
  dateTimeOriginal: 0x9003,
  dateTimeDigitized: 0x9004,
  offsetTime: 0x9010,
  offsetTimeOriginal: 0x9011,
  focalLength: 0x920a,
  userComment: 0x9286,
  xpTitle: 0x9c9b,
  xpComment: 0x9c9c,
  xpAuthor: 0x9c9d,
  xpKeywords: 0x9c9e,
  xpSubject: 0x9c9f,
  pixelX: 0xa002,
  pixelY: 0xa003,
  uniqueId: 0xa420,
  ownerName: 0xa430,
  bodySerial: 0xa431,
  lensMake: 0xa433,
  lensModel: 0xa434,
  lensSerial: 0xa435,
} as const;

// GPS IFD tags
const G = { latRef: 1, lat: 2, lonRef: 3, lon: 4, altRef: 5, alt: 6, timeStamp: 7, dirRef: 0x10, dir: 0x11, dateStamp: 0x1d } as const;

// an APP1 segment holds at most 64 KB, so a real embedded preview is never bigger
const MAX_THUMB = 65535;

// bytes per component for each TIFF field type
const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };

const MAX_ENTRIES = 512;
const MAX_STRING = 256;

/** A DataView wrapper whose reads return undefined instead of throwing past the end. */
class Reader {
  constructor(
    readonly view: DataView,
    public little = false
  ) {}
  get size() {
    return this.view.byteLength;
  }
  ok(off: number, len: number) {
    return Number.isInteger(off) && off >= 0 && len >= 0 && off + len <= this.view.byteLength;
  }
  u8(off: number) {
    return this.ok(off, 1) ? this.view.getUint8(off) : undefined;
  }
  u16(off: number, little = this.little) {
    return this.ok(off, 2) ? this.view.getUint16(off, little) : undefined;
  }
  u32(off: number, little = this.little) {
    return this.ok(off, 4) ? this.view.getUint32(off, little) : undefined;
  }
  i32(off: number) {
    return this.ok(off, 4) ? this.view.getInt32(off, this.little) : undefined;
  }
  ascii(off: number, len: number) {
    if (!this.ok(off, len)) return undefined;
    let s = "";
    for (let i = 0; i < len; i++) s += String.fromCharCode(this.view.getUint8(off + i));
    return s;
  }
}

interface Entry {
  tag: number;
  type: number;
  count: number;
  /** absolute offset of the value bytes (inline or pointed to) */
  at: number;
}

export async function readExif(file: Blob): Promise<ExifResult> {
  try {
    return parseExif(await file.arrayBuffer());
  } catch {
    return {};
  }
}

/** Parse EXIF (and the XMP packet next to it) out of raw file bytes. Never throws. */
export function parseExif(buf: ArrayBuffer | Uint8Array): ExifResult {
  // a view is read in place: copying a 100 MB file just to look at its first segments is waste
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let out: ExifResult = {};
  try {
    const r = new Reader(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    const tiff = findTiff(r);
    if (tiff != null) out = parseTiff(r, tiff);
  } catch {
    out = {};
  }
  try {
    const packet = findXmp(bytes);
    const xmp = packet ? parseXmp(packet) : undefined;
    if (xmp) out.xmp = xmp;
  } catch {
    /* EXIF alone is still worth having */
  }
  return out;
}

/** Absolute offset of the TIFF header inside a JPEG, PNG, WebP or TIFF file. */
function findTiff(r: Reader): number | undefined {
  const sig = r.u16(0, false);
  // JPEG: walk the marker segments until APP1 "Exif\0\0" or the start of scan
  if (sig === 0xffd8) {
    let off = 2;
    for (let guard = 0; guard < 256 && off + 4 <= r.size; guard++) {
      if (r.u8(off) !== 0xff) return undefined;
      const marker = r.u8(off + 1);
      if (marker === 0xff) {
        off += 1; // fill byte
        continue;
      }
      if (marker === 0xda || marker === 0xd9) return undefined;
      const len = r.u16(off + 2, false);
      if (len == null || len < 2) return undefined;
      if (marker === 0xe1 && r.ascii(off + 4, 6) === "Exif\0\0") return off + 10;
      off += 2 + len;
    }
    return undefined;
  }
  // TIFF on its own ("II*\0" or "MM\0*")
  if (sig === 0x4949 || sig === 0x4d4d) return 0;
  // PNG: eXIf chunk holds a bare TIFF block
  if (r.u32(0, false) === 0x89504e47) {
    let off = 8;
    for (let guard = 0; guard < 4096 && off + 8 <= r.size; guard++) {
      const len = r.u32(off, false);
      const type = r.ascii(off + 4, 4);
      if (len == null || type == null) return undefined;
      if (type === "eXIf") return off + 8;
      if (type === "IEND") return undefined;
      off += 12 + len;
    }
    return undefined;
  }
  // WebP: RIFF container with an EXIF chunk (some writers keep the "Exif\0\0" prefix)
  if (r.ascii(0, 4) === "RIFF" && r.ascii(8, 4) === "WEBP") {
    let off = 12;
    for (let guard = 0; guard < 4096 && off + 8 <= r.size; guard++) {
      const type = r.ascii(off, 4);
      const len = r.u32(off + 4, true);
      if (len == null || type == null) return undefined;
      if (type === "EXIF") return r.ascii(off + 8, 6) === "Exif\0\0" ? off + 14 : off + 8;
      off += 8 + len + (len % 2);
    }
  }
  return undefined;
}

function parseTiff(r: Reader, base: number): ExifResult {
  const order = r.u16(base, false);
  if (order === 0x4949) r.little = true;
  else if (order === 0x4d4d) r.little = false;
  else return {};
  if (r.u16(base + 2) !== 42) return {};

  const visited = new Set<number>();
  // where each IFD read so far points next (IFD0 points to IFD1, the embedded preview)
  const nextOf = new Map<Map<number, Entry>, number>();
  const readIfd = (rel: number | undefined): Map<number, Entry> => {
    const map = new Map<number, Entry>();
    if (rel == null || rel === 0) return map;
    const at = base + rel;
    if (visited.has(at)) return map; // a loop in the IFD chain
    visited.add(at);
    const count = r.u16(at);
    if (count == null || count > MAX_ENTRIES) return map;
    const next = r.u32(at + 2 + count * 12);
    if (next) nextOf.set(map, next);
    for (let i = 0; i < count; i++) {
      const e = at + 2 + i * 12;
      const tag = r.u16(e);
      const type = r.u16(e + 2);
      const num = r.u32(e + 4);
      if (tag == null || type == null || num == null) break;
      const size = (TYPE_SIZE[type] ?? 0) * num;
      if (!size) continue;
      let valueAt = e + 8;
      if (size > 4) {
        const ptr = r.u32(e + 8);
        if (ptr == null) continue;
        valueAt = base + ptr;
      }
      if (!r.ok(valueAt, Math.min(size, 8))) continue;
      map.set(tag, { tag, type, count: num, at: valueAt });
    }
    return map;
  };

  const str = (e?: Entry): string | undefined => {
    if (!e) return undefined;
    const len = Math.min(e.count, MAX_STRING);
    const raw = r.ascii(e.at, len);
    if (raw == null) return undefined;
    // stop at the first NUL and drop control characters some cameras pad with
    const clean = raw
      .split("\0")[0]
      .replace(/[\x00-\x1f\x7f]/g, "")
      .trim();
    return clean || undefined;
  };

  const num = (e?: Entry, i = 0): number | undefined => {
    if (!e || i >= e.count) return undefined;
    const sz = TYPE_SIZE[e.type] ?? 0;
    const o = e.at + i * sz;
    switch (e.type) {
      case 1:
      case 7:
        return r.u8(o);
      case 3:
        return r.u16(o);
      case 4:
        return r.u32(o);
      case 9:
        return r.i32(o);
      case 5: {
        const n = r.u32(o);
        const d = r.u32(o + 4);
        return n == null || d == null || d === 0 ? undefined : n / d;
      }
      case 10: {
        const n = r.i32(o);
        const d = r.i32(o + 4);
        return n == null || d == null || d === 0 ? undefined : n / d;
      }
      default:
        return undefined;
    }
  };

  /** Windows writes its XP tags as UCS-2 little endian bytes, whatever the file's own byte order. */
  const ucs2 = (e?: Entry): string | undefined => {
    if (!e || (e.type !== 1 && e.type !== 7)) return undefined;
    const len = Math.min(e.count, MAX_STRING * 2);
    let s = "";
    for (let i = 0; i + 1 < len; i += 2) {
      const c = r.u16(e.at + i, true);
      if (c == null || c === 0) break;
      s += String.fromCharCode(c);
    }
    return cleanText(s);
  };

  /** UserComment: an 8-byte character code, then the text. */
  const comment = (e?: Entry): string | undefined => {
    if (!e || e.count <= 8) return undefined;
    const code = r.ascii(e.at, 8) ?? "";
    const len = Math.min(e.count - 8, MAX_STRING * 2);
    if (code.startsWith("UNICODE")) {
      let s = "";
      for (let i = 0; i + 1 < len; i += 2) {
        const c = r.u16(e.at + 8 + i);
        if (c == null || c === 0) break;
        s += String.fromCharCode(c);
      }
      return cleanText(s);
    }
    if (code.startsWith("ASCII") || code === "\0\0\0\0\0\0\0\0") return cleanText(r.ascii(e.at + 8, Math.min(len, MAX_STRING)) ?? "");
    return undefined;
  };

  const ifd0 = readIfd(r.u32(base + 4));
  const exif = readIfd(num(ifd0.get(T.exifIfd)));
  const gps = readIfd(num(ifd0.get(T.gpsIfd)));
  const ifd1 = readIfd(nextOf.get(ifd0));
  const pick = (tag: number) => exif.get(tag) ?? ifd0.get(tag);

  const out: ExifResult = {};
  out.make = str(ifd0.get(T.make));
  out.model = str(ifd0.get(T.model));
  out.software = str(ifd0.get(T.software));
  out.artist = str(ifd0.get(T.artist));
  out.serial = str(exif.get(T.bodySerial));
  const lensMake = str(exif.get(T.lensMake));
  const lensModel = str(exif.get(T.lensModel));
  out.lens = lensModel ? (lensMake && !lensModel.startsWith(lensMake) ? `${lensMake} ${lensModel}` : lensModel) : undefined;
  out.lensSerial = str(exif.get(T.lensSerial));
  out.owner = str(exif.get(T.ownerName));
  out.uniqueId = str(exif.get(T.uniqueId));
  out.hostComputer = str(ifd0.get(T.hostComputer));
  out.description = str(ifd0.get(T.description));
  out.copyright = str(ifd0.get(T.copyright));
  out.comment = comment(exif.get(T.userComment)) ?? ucs2(ifd0.get(T.xpComment));
  out.title = ucs2(ifd0.get(T.xpTitle));
  out.subject = ucs2(ifd0.get(T.xpSubject));
  out.keywords = ucs2(ifd0.get(T.xpKeywords));
  out.author = ucs2(ifd0.get(T.xpAuthor));

  const original = str(exif.get(T.dateTimeOriginal));
  const changed = str(ifd0.get(T.dateTime));
  const when = original ?? changed;
  out.dateTime = when ? exifDate(when) : undefined;
  // DateTime is when the file was last written; editors update it and leave the capture time alone
  const modified = original && changed ? exifDate(changed) : undefined;
  if (modified && modified !== out.dateTime) out.modified = modified;
  const digitized = str(exif.get(T.dateTimeDigitized));
  const dig = digitized ? exifDate(digitized) : undefined;
  if (dig && dig !== out.dateTime) out.digitized = dig;
  const offset = str(exif.get(T.offsetTimeOriginal)) ?? str(exif.get(T.offsetTime));
  if (offset && /^[+-]\d{2}:\d{2}$/.test(offset)) out.offset = offset;

  const o = num(ifd0.get(T.orientation));
  if (o != null && o >= 1 && o <= 8) out.orientation = o;
  const w = num(pick(T.pixelX));
  const h = num(pick(T.pixelY));
  if (w && h) {
    out.width = w;
    out.height = h;
  }

  const exp = num(pick(T.exposureTime));
  if (exp && exp > 0) out.exposure = exp >= 1 ? `${round(exp, 1)} s` : `1/${Math.round(1 / exp)} s`;
  const f = num(pick(T.fNumber));
  if (f && f > 0) out.fNumber = round(f, 1);
  const iso = num(pick(T.iso));
  if (iso && iso > 0) out.iso = iso;
  const fl = num(pick(T.focalLength));
  if (fl && fl > 0) out.focalLength = round(fl, 1);

  const lat = dms(gps.get(G.lat), num);
  const lon = dms(gps.get(G.lon), num);
  if (lat != null && lon != null) {
    const latRef = (str(gps.get(G.latRef)) ?? "N").toUpperCase();
    const lonRef = (str(gps.get(G.lonRef)) ?? "E").toUpperCase();
    const la = latRef.startsWith("S") ? -lat : lat;
    const lo = lonRef.startsWith("W") ? -lon : lon;
    // phones without a fix sometimes write 0,0; that is not a place anyone took a photo
    const valid = Number.isFinite(la) && Number.isFinite(lo) && Math.abs(la) <= 90 && Math.abs(lo) <= 180 && !(la === 0 && lo === 0);
    if (valid) {
      out.lat = round(la, 6);
      out.lon = round(lo, 6);
      const alt = num(gps.get(G.alt));
      if (alt != null && Number.isFinite(alt)) out.altitude = round(num(gps.get(G.altRef)) === 1 ? -alt : alt, 1);
    }
  }
  const dir = num(gps.get(G.dir));
  if (dir != null && Number.isFinite(dir) && dir >= 0 && dir <= 360) {
    out.direction = round(dir, 1);
    out.directionRef = (str(gps.get(G.dirRef)) ?? "T").toUpperCase().startsWith("M") ? "magnetic" : "true";
  }
  const day = str(gps.get(G.dateStamp));
  const ts = gps.get(G.timeStamp);
  if (day && ts) {
    const [h, m, sec] = [num(ts, 0), num(ts, 1), num(ts, 2)];
    if (h != null && m != null && sec != null) {
      const p2 = (n: number) => String(Math.floor(n)).padStart(2, "0");
      const iso = exifDate(`${day} ${p2(h)}:${p2(m)}:${p2(sec)}`);
      if (iso) out.gpsTime = `${iso}Z`;
    }
  }

  // the preview the camera wrote into IFD1; a JPEG that must start with its SOI marker
  const thumbAt = num(ifd1.get(T.thumbOffset));
  const thumbLen = num(ifd1.get(T.thumbLength));
  if (thumbAt && thumbLen && thumbLen > 4 && thumbLen <= MAX_THUMB && r.ok(base + thumbAt, thumbLen) && r.u16(base + thumbAt, false) === 0xffd8) {
    const v = r.view;
    out.thumbnail = new Uint8Array(v.buffer, v.byteOffset + base + thumbAt, thumbLen).slice();
  }

  for (const k of Object.keys(out) as (keyof ExifResult)[]) if (out[k] === undefined) delete out[k];
  return out;
}

function dms(e: Entry | undefined, num: (e?: Entry, i?: number) => number | undefined): number | undefined {
  if (!e) return undefined;
  const d = num(e, 0);
  if (d == null) return undefined;
  const m = num(e, 1) ?? 0;
  const s = num(e, 2) ?? 0;
  return d + m / 60 + s / 3600;
}

/**
 * "2024:08:03 17:42:00" becomes "2024-08-03T17:42:00". The value ends up on the
 * timeline, so anything that is not a real date and time is dropped rather than
 * passed through.
 */
function exifDate(v: string): string | undefined {
  const m = v.match(/^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return undefined;
  const [y, mo, d, h, mi, sec = "00"] = m.slice(1).map((x) => x ?? "00");
  const n = (x: string) => Number(x);
  // an unset camera clock writes zeros
  if (n(y) < 1900) return undefined;
  // a hand-edited one can write anything, such as 31 February or second 60; Date.UTC rolls
  // those over into another moment, so only a value that comes back unchanged is real
  const iso = `${y}-${mo}-${d}T${h}:${mi}:${sec}`;
  const t = Date.UTC(n(y), n(mo) - 1, n(d), n(h), n(mi), n(sec));
  return Number.isFinite(t) && new Date(t).toISOString().startsWith(iso) ? iso : undefined;
}

function round(n: number, digits: number): number {
  const p = 10 ** digits;
  return Math.round(n * p) / p;
}

/** Text from a file, with control characters dropped and space collapsed. */
function cleanText(s: string): string | undefined {
  const t = s
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_STRING);
  return t || undefined;
}

// ------------------------------------------------------------------ XMP

const XMP_JPEG = "http://ns.adobe.com/xap/1.0/\0";

function latin1(b: Uint8Array, from: number, len: number): string {
  let s = "";
  const end = Math.min(b.length, from + len);
  for (let i = from; i < end; i++) s += String.fromCharCode(b[i]);
  return s;
}

/** The XMP packet of a JPEG (APP1), PNG (iTXt "XML:com.adobe.xmp") or WebP ("XMP " chunk), as text. */
export function findXmp(b: Uint8Array): string | undefined {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u16 = (o: number) => (o + 2 <= b.length ? dv.getUint16(o, false) : undefined);
  const u32 = (o: number, little = false) => (o + 4 <= b.length ? dv.getUint32(o, little) : undefined);
  const utf8 = (from: number, len: number) => new TextDecoder("utf-8", { fatal: false }).decode(b.subarray(from, Math.min(b.length, from + Math.min(len, MAX_XML))));
  if (u16(0) === 0xffd8) {
    let off = 2;
    for (let guard = 0; guard < 256 && off + 4 <= b.length; guard++) {
      if (b[off] !== 0xff) return undefined;
      const marker = b[off + 1];
      if (marker === 0xff) {
        off += 1;
        continue;
      }
      if (marker === 0xda || marker === 0xd9) return undefined;
      const len = u16(off + 2);
      if (len == null || len < 2) return undefined;
      if (marker === 0xe1 && latin1(b, off + 4, XMP_JPEG.length) === XMP_JPEG) return utf8(off + 4 + XMP_JPEG.length, len - 2 - XMP_JPEG.length);
      off += 2 + len;
    }
    return undefined;
  }
  if (u32(0) === 0x89504e47) {
    let off = 8;
    for (let guard = 0; guard < 4096 && off + 8 <= b.length; guard++) {
      const len = u32(off);
      const type = latin1(b, off + 4, 4);
      if (len == null) return undefined;
      if (type === "iTXt" && latin1(b, off + 8, 18) === "XML:com.adobe.xmp\0") {
        // keyword, NUL, compression flag, method, language tag NUL, translated keyword NUL, text
        let p = off + 8 + 18;
        if (b[p] !== 0) return undefined; // compressed XMP: rare, and not worth an inflater here
        p += 2;
        for (let k = 0; k < 2; k++) {
          while (p < off + 8 + len && b[p] !== 0) p++;
          p++;
        }
        return utf8(p, off + 8 + len - p);
      }
      if (type === "IEND") return undefined;
      off += 12 + len;
    }
    return undefined;
  }
  if (latin1(b, 0, 4) === "RIFF" && latin1(b, 8, 4) === "WEBP") {
    let off = 12;
    for (let guard = 0; guard < 4096 && off + 8 <= b.length; guard++) {
      const type = latin1(b, off, 4);
      const len = u32(off + 4, true);
      if (len == null) return undefined;
      if (type === "XMP ") return utf8(off + 8, len);
      off += 8 + len + (len % 2);
    }
  }
  return undefined;
}

// Every XML helper below scans with indexOf and moves forward only, so a crafted file costs time
// in proportion to its size. Lazy regexes over unclosed tags were quadratic and froze the board.
export const MAX_XML = 256 * 1024;
const MAX_FIELD = 16 * 1024;
const MAX_ITEMS = 64;

const isSpace = (c: number) => c === 32 || c === 9 || c === 10 || c === 13;

// one-entry memo: parseXmp and the document readers ask for many fields of the same text
let lowerMemo: { text: string; lower: string } | undefined;

/** The text capped to MAX_XML, with a copy where only A-Z are lowercased, so positions match. */
function xmlText(xml: string): { text: string; lower: string } {
  const text = xml.length > MAX_XML ? xml.slice(0, MAX_XML) : xml;
  if (lowerMemo?.text !== text) lowerMemo = { text, lower: text.replace(/[A-Z]+/g, (m) => m.toLowerCase()) };
  return lowerMemo;
}

/** Start and end of the content of each `<q ...>content</q>`, in order. `q` is lowercase. */
function elements(lower: string, q: string, limit: number): [number, number][] {
  const out: [number, number][] = [];
  const open = `<${q}`;
  const close = `</${q}`;
  let p = 0;
  while (out.length < limit) {
    const at = lower.indexOf(open, p);
    if (at < 0) break;
    const after = at + open.length;
    const c = lower.charCodeAt(after);
    if (c !== 62 && c !== 47 && !isSpace(c)) {
      p = after;
      continue;
    }
    const gt = lower.indexOf(">", after);
    if (gt < 0) break;
    if (lower.charCodeAt(gt - 1) === 47) {
      p = gt + 1; // <q/> holds nothing
      continue;
    }
    let end = lower.indexOf(close, gt + 1);
    while (end >= 0) {
      const k = lower.charCodeAt(end + close.length);
      if (k === 62 || isSpace(k)) break;
      end = lower.indexOf(close, end + 1);
    }
    // no closing tag after this one means none after any later opening tag either
    if (end < 0) break;
    out.push([gt + 1, end]);
    p = end + close.length;
  }
  return out;
}

/** The values of each ` q="value"` attribute, in order. `q` is lowercase. */
function attributes(text: string, lower: string, q: string, limit: number): string[] {
  const out: string[] = [];
  const unclosed = { '"': false, "'": false };
  let p = 0;
  while (out.length < limit) {
    const at = lower.indexOf(q, p);
    if (at < 0) break;
    p = at + q.length;
    if (!isSpace(lower.charCodeAt(at - 1))) continue;
    let i = p;
    while (isSpace(lower.charCodeAt(i))) i++;
    if (lower[i] !== "=") continue;
    i++;
    while (isSpace(lower.charCodeAt(i))) i++;
    const quote = text[i];
    if (quote !== '"' && quote !== "'") continue;
    if (unclosed[quote]) continue;
    const end = text.indexOf(quote, i + 1);
    if (end < 0) {
      unclosed[quote] = true;
      continue;
    }
    out.push(text.slice(i + 1, Math.min(end, i + 1 + MAX_FIELD)));
    p = end + 1;
  }
  return out;
}

/** Markup dropped (CDATA kept as text) and character references decoded, in one pass. */
function xmlDecode(s: string): string {
  let out = "";
  let p = 0;
  while (p < s.length) {
    const lt = s.indexOf("<", p);
    if (lt < 0) {
      out += s.slice(p);
      break;
    }
    out += s.slice(p, lt);
    if (s.startsWith("<![CDATA[", lt)) {
      const end = s.indexOf("]]>", lt + 9);
      if (end < 0) {
        out += s.slice(lt + 9);
        break;
      }
      out += s.slice(lt + 9, end);
      p = end + 3;
      continue;
    }
    const gt = s.indexOf(">", lt + 1);
    if (gt < 0) {
      out += s.slice(lt);
      break;
    }
    out += " ";
    p = gt + 1;
  }
  return out.replace(/&(?:#[xX]([0-9a-fA-F]{1,6})|#(\d{1,7})|(lt|gt|quot|apos|amp));/g, (m, h?: string, d?: string, n?: string) =>
    h ? safeChar(parseInt(h, 16)) : d ? safeChar(parseInt(d, 10)) : (NAMED[n ?? ""] ?? m)
  );
}

const NAMED: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };

function safeChar(n: number): string {
  return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
}

/**
 * One XMP or XML property by its qualified name ("dc:creator"), whether it is written as an
 * element (with rdf:Seq / rdf:Alt lists inside, joined with commas) or as an attribute.
 * Names match without regard to ASCII case.
 */
export function xmlField(xml: string, qname: string): string | undefined {
  const { text, lower } = xmlText(xml);
  const q = qname.toLowerCase();
  const el = elements(lower, q, 1)[0];
  if (el) {
    const end = Math.min(el[1], el[0] + MAX_FIELD);
    const body = text.slice(el[0], end);
    const items = elements(lower.slice(el[0], end), "rdf:li", MAX_ITEMS)
      .map(([a, b]) => cleanText(xmlDecode(body.slice(a, b))))
      .filter((v): v is string => !!v);
    const value = items.length ? [...new Set(items)].join(", ") : cleanText(xmlDecode(body));
    if (value) return value;
  }
  const attr = attributes(text, lower, q, 1)[0];
  return attr != null ? cleanText(xmlDecode(attr)) : undefined;
}

/** An XMP date as ISO 8601, or undefined when it is not a real date. */
export function xmpDate(v: string | undefined): string | undefined {
  if (!v) return undefined;
  const m = v.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/);
  if (!m) return undefined;
  const [, y, mo, d, h, mi, s = "00", z] = m;
  if (Number(y) < 1900) return undefined;
  const local = h != null ? `${y}-${mo}-${d}T${h}:${mi}:${s}` : `${y}-${mo}-${d}`;
  const t = Date.parse(h != null ? `${local}Z` : `${local}T00:00:00Z`);
  if (!Number.isFinite(t) || !new Date(t).toISOString().startsWith(local)) return undefined;
  const zone = z ? (z === "Z" ? "Z" : z.length === 5 ? `${z.slice(0, 3)}:${z.slice(3)}` : z) : "";
  return h != null ? `${local}${zone}` : local;
}

/** The authorship and tool fields of an XMP packet. */
export function parseXmp(xml: string): XmpInfo | undefined {
  if (!/<x:xmpmeta|<rdf:RDF/i.test(xml.slice(0, MAX_XML))) return undefined;
  const out: XmpInfo = {
    tool: xmlField(xml, "xmp:CreatorTool"),
    creator: xmlField(xml, "dc:creator"),
    rights: xmlField(xml, "dc:rights"),
    title: xmlField(xml, "dc:title"),
    description: xmlField(xml, "dc:description"),
    created: xmpDate(xmlField(xml, "xmp:CreateDate") ?? xmlField(xml, "photoshop:DateCreated")),
    modified: xmpDate(xmlField(xml, "xmp:ModifyDate")),
  };
  const { text, lower } = xmlText(xml);
  const q = "stevt:softwareagent";
  const agents = [...attributes(text, lower, q, MAX_ITEMS), ...elements(lower, q, MAX_ITEMS).map(([a, b]) => text.slice(a, Math.min(b, a + MAX_FIELD)))]
    .map((a) => cleanText(xmlDecode(a)))
    .filter((a): a is string => !!a);
  if (agents.length) out.history = [...new Set(agents)].slice(0, 12);
  for (const k of Object.keys(out) as (keyof XmpInfo)[]) if (out[k] === undefined) delete out[k];
  return Object.keys(out).length ? out : undefined;
}

/** The embedded preview as a data URL the board can show, or undefined. */
export function thumbnailDataUrl(x: ExifResult): string | undefined {
  if (!x.thumbnail?.length) return undefined;
  let bin = "";
  for (let i = 0; i < x.thumbnail.length; i += 0x8000) bin += String.fromCharCode(...x.thumbnail.subarray(i, i + 0x8000));
  return `data:image/jpeg;base64,${btoa(bin)}`;
}

/** The fields worth showing a person, in reading order, as plain label/value pairs. */
export function exifSummary(x: ExifResult): Record<string, string> {
  const out: Record<string, string> = {};
  const camera = [x.make, x.model && x.make && x.model.startsWith(x.make) ? x.model.slice(x.make.length).trim() : x.model].filter(Boolean).join(" ");
  if (camera) out.Camera = camera;
  if (x.lens) out.Lens = x.lens;
  if (x.dateTime) out.Taken = x.dateTime.replace("T", " ").slice(0, 16);
  if (x.lat != null && x.lon != null) out.GPS = `${x.lat.toFixed(5)}, ${x.lon.toFixed(5)}`;
  if (x.altitude != null) out.Altitude = `${x.altitude} m`;
  const exposure = [x.exposure, x.fNumber ? `f/${x.fNumber}` : "", x.iso ? `ISO ${x.iso}` : "", x.focalLength ? `${x.focalLength} mm` : ""].filter(Boolean).join(", ");
  if (exposure) out.Exposure = exposure;
  if (x.width && x.height) out.Size = `${x.width} × ${x.height}`;
  if (x.software) out.Software = x.software;
  if (x.serial) out.Serial = x.serial;
  if (x.artist) out.Artist = x.artist;
  // 2.1: who the camera or file belongs to, when it was changed, and with what
  if (x.lensSerial) out["Lens serial"] = x.lensSerial;
  if (x.owner) out.Owner = x.owner;
  const author = x.author ?? x.xmp?.creator;
  if (author && author !== x.artist) out.Author = author;
  const rights = x.copyright ?? x.xmp?.rights;
  if (rights) out.Copyright = rights;
  const title = x.title ?? x.xmp?.title;
  if (title) out.Title = title;
  const description = x.description ?? x.xmp?.description;
  if (description) out.Description = description;
  if (x.subject) out.Subject = x.subject;
  if (x.keywords) out.Keywords = x.keywords;
  if (x.comment) out.Comment = x.comment;
  if (x.offset) out["Time zone"] = `UTC${x.offset}`;
  if (x.digitized) out.Digitized = x.digitized.replace("T", " ").slice(0, 16);
  const modified = x.modified ?? (x.xmp?.modified && x.xmp.modified.slice(0, 16) !== x.dateTime?.slice(0, 16) ? x.xmp.modified : undefined);
  if (modified) out.Modified = modified.replace("T", " ").slice(0, 16);
  if (x.direction != null) out.Facing = `${x.direction}° from ${x.directionRef === "magnetic" ? "magnetic" : "true"} north`;
  if (x.gpsTime) out["GPS time"] = `${x.gpsTime.replace("T", " ").slice(0, 19)} UTC`;
  if (x.uniqueId) out["Image ID"] = x.uniqueId;
  if (x.hostComputer) out["Host computer"] = x.hostComputer;
  const tools = [...new Set([x.xmp?.tool, ...(x.xmp?.history ?? [])].filter((t): t is string => !!t && t !== x.software))];
  if (tools.length) out["Edited with"] = tools.join(", ");
  if (x.thumbnail?.length) out.Preview = "Embedded in the file";
  return out;
}
