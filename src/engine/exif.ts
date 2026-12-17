// Client-side EXIF reader. Pulls GPS, camera, lens, capture time and a few exposure
// fields out of JPEG (APP1), PNG (eXIf), WebP (EXIF chunk) and bare TIFF files.
// No dependency and no upload: the file never leaves the machine.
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
}

// IFD0 / Exif IFD tags
const T = {
  make: 0x010f,
  model: 0x0110,
  orientation: 0x0112,
  software: 0x0131,
  dateTime: 0x0132,
  artist: 0x013b,
  exifIfd: 0x8769,
  gpsIfd: 0x8825,
  exposureTime: 0x829a,
  fNumber: 0x829d,
  iso: 0x8827,
  dateTimeOriginal: 0x9003,
  focalLength: 0x920a,
  pixelX: 0xa002,
  pixelY: 0xa003,
  bodySerial: 0xa431,
  lensMake: 0xa433,
  lensModel: 0xa434,
} as const;

// GPS IFD tags
const G = { latRef: 1, lat: 2, lonRef: 3, lon: 4, altRef: 5, alt: 6 } as const;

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

/** Parse EXIF out of raw file bytes. Never throws. */
export function parseExif(buf: ArrayBuffer): ExifResult {
  try {
    const r = new Reader(new DataView(buf));
    const tiff = findTiff(r);
    return tiff == null ? {} : parseTiff(r, tiff);
  } catch {
    return {};
  }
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
  const readIfd = (rel: number | undefined): Map<number, Entry> => {
    const map = new Map<number, Entry>();
    if (rel == null || rel === 0) return map;
    const at = base + rel;
    if (visited.has(at)) return map; // a loop in the IFD chain
    visited.add(at);
    const count = r.u16(at);
    if (count == null || count > MAX_ENTRIES) return map;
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

  const ifd0 = readIfd(r.u32(base + 4));
  const exif = readIfd(num(ifd0.get(T.exifIfd)));
  const gps = readIfd(num(ifd0.get(T.gpsIfd)));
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

  const when = str(exif.get(T.dateTimeOriginal)) ?? str(ifd0.get(T.dateTime));
  out.dateTime = when ? exifDate(when) : undefined;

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
  return out;
}
