// A copy of a photo with its metadata taken out, made on this machine without re-encoding:
// JPEG, PNG and WebP files are rewritten segment by segment, so the picture itself is the same
// bytes. Anything else is redrawn and saved as PNG, which carries no metadata at all.

export interface Stripped {
  bytes: Uint8Array;
  mime: string;
  /** what was taken out, in plain words */
  removed: string[];
  /** the picture had to be redrawn (a format that cannot be cleaned in place) */
  redrawn?: boolean;
}

const enc = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
const ascii = (b: Uint8Array, at: number, len: number) => String.fromCharCode(...b.subarray(at, Math.min(b.length, at + len)));

/** Clean JPEG, PNG or WebP bytes in place. Returns null for anything else or a file it cannot follow. */
export function stripMetadata(b: Uint8Array): Stripped | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8) return stripJpeg(b);
  if (b.length > 8 && b[0] === 0x89 && ascii(b, 1, 3) === "PNG") return stripPng(b);
  if (b.length > 12 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return stripWebp(b);
  return null;
}

// ------------------------------------------------------------------ JPEG

/** A tiny EXIF block holding only the orientation, so a portrait photo still stands up. */
function orientationApp1(o: number): Uint8Array {
  const tiff = [0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0, 0, 0, 0, 0];
  const body = [...enc("Exif\0\0"), ...tiff];
  const len = body.length + 2;
  return Uint8Array.from([0xff, 0xe1, len >> 8, len & 0xff, ...body]);
}

function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The orientation tag of the EXIF block in an APP1 payload, if it has one other than 1. */
function orientationOf(b: Uint8Array, at: number, len: number): number | undefined {
  const t = at + 6; // after "Exif\0\0"
  if (len < 14) return undefined;
  const little = b[t] === 0x49;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const end = at + len;
  const u16 = (o: number) => (o + 2 <= end ? dv.getUint16(o, little) : undefined);
  const u32 = (o: number) => (o + 4 <= end ? dv.getUint32(o, little) : undefined);
  const ifd = u32(t + 4);
  if (ifd == null) return undefined;
  const count = u16(t + ifd);
  if (count == null || count > 512) return undefined;
  for (let i = 0; i < count; i++) {
    const e = t + ifd + 2 + i * 12;
    if (u16(e) === 0x0112) {
      const v = u16(e + 8);
      return v && v >= 2 && v <= 8 ? v : undefined;
    }
  }
  return undefined;
}

function stripJpeg(b: Uint8Array): Stripped | null {
  const out: Uint8Array[] = [b.subarray(0, 2)];
  const removed = new Set<string>();
  let off = 2;
  let inScan = false;
  for (let guard = 0; guard < 100000; guard++) {
    if (inScan) {
      // entropy-coded data runs until a marker that is not a stuffed byte or a restart marker
      let p = off;
      while (p + 1 < b.length && !(b[p] === 0xff && b[p + 1] !== 0x00 && !(b[p + 1] >= 0xd0 && b[p + 1] <= 0xd7) && b[p + 1] !== 0xff)) p++;
      if (p + 1 >= b.length) return null; // the file ends inside the picture: not one this can follow
      out.push(b.subarray(off, p));
      off = p;
      inScan = false;
      continue;
    }
    if (off + 2 > b.length || b[off] !== 0xff) return null;
    const marker = b[off + 1];
    if (marker === 0xff) {
      off += 1;
      continue;
    }
    if (marker === 0xd9) {
      out.push(b.subarray(off, off + 2));
      // phones append more pictures after the end (depth maps, previews) and some carry their own EXIF
      if (off + 2 < b.length) removed.add("pictures appended after the photo");
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      out.push(b.subarray(off, off + 2));
      off += 2;
      continue;
    }
    if (off + 4 > b.length) return null;
    const len = (b[off + 2] << 8) | b[off + 3];
    if (len < 2 || off + 2 + len > b.length) return null;
    const seg = b.subarray(off, off + 2 + len);
    const payload = off + 4;
    let keep = true;
    if (marker === 0xe0) {
      keep = ascii(b, payload, 5) === "JFIF\0";
      if (!keep) removed.add("embedded previews");
    } else if (marker === 0xe1) {
      keep = false;
      if (ascii(b, payload, 6) === "Exif\0\0") {
        removed.add("EXIF (camera, serial numbers, GPS, times)");
        const o = orientationOf(b, payload, len - 2);
        if (o) out.push(orientationApp1(o));
      } else removed.add("XMP (authors, editing history)");
    } else if (marker === 0xe2) {
      keep = ascii(b, payload, 12) === "ICC_PROFILE\0";
      if (!keep) removed.add(ascii(b, payload, 4) === "MPF\0" ? "pictures appended after the photo" : "maker data");
    } else if (marker === 0xed) {
      keep = false;
      removed.add("IPTC (captions, credits, places)");
    } else if (marker === 0xee) {
      keep = ascii(b, payload, 5) === "Adobe"; // colour transform flags the decoder needs
    } else if (marker >= 0xe3 && marker <= 0xef) {
      keep = false;
      removed.add("maker data");
    } else if (marker === 0xfe) {
      keep = false;
      removed.add("comments");
    }
    if (keep) out.push(seg);
    off += 2 + len;
    if (marker === 0xda) inScan = true;
  }
  return { bytes: join(out), mime: "image/jpeg", removed: [...removed] };
}

// ------------------------------------------------------------------ PNG

// ancillary chunks that only describe how to draw the picture; everything else optional goes
const PNG_KEEP = new Set(["tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "sBIT", "pHYs", "bKGD", "hIST", "sPLT", "acTL", "fcTL", "fdAT", "cICP", "mDCv", "cLLi"]);
const PNG_TEXT = new Set(["tEXt", "zTXt", "iTXt"]);

function stripPng(b: Uint8Array): Stripped | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  const removed = new Set<string>();
  let off = 8;
  for (let guard = 0; guard < 100000; guard++) {
    if (off + 12 > b.length) return null;
    const len = dv.getUint32(off, false);
    const type = ascii(b, off + 4, 4);
    if (off + 12 + len > b.length) return null;
    const critical = type.charCodeAt(0) >= 65 && type.charCodeAt(0) <= 90;
    if (critical || PNG_KEEP.has(type)) parts.push(b.subarray(off, off + 12 + len));
    else removed.add(type === "eXIf" ? "EXIF (camera, serial numbers, GPS, times)" : type === "tIME" ? "the last-modified time" : PNG_TEXT.has(type) ? "text fields (authors, software, comments)" : "other metadata");
    off += 12 + len;
    if (type === "IEND") break;
  }
  if (off < b.length) removed.add("data appended after the picture");
  return { bytes: join(parts), mime: "image/png", removed: [...removed] };
}

// ------------------------------------------------------------------ WebP

const WEBP_KEEP = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF", "ICCP"]);

function stripWebp(b: Uint8Array): Stripped | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const parts: Uint8Array[] = [];
  const removed = new Set<string>();
  let off = 12;
  const end = Math.min(b.length, 8 + dv.getUint32(4, true));
  for (let guard = 0; guard < 100000 && off + 8 <= end; guard++) {
    const type = ascii(b, off, 4);
    const len = dv.getUint32(off + 4, true);
    const size = 8 + len + (len % 2);
    if (off + 8 + len > b.length) return null;
    if (WEBP_KEEP.has(type)) {
      const chunk = b.slice(off, Math.min(b.length, off + size));
      // the extended header says which optional chunks follow; EXIF and XMP no longer do
      if (type === "VP8X" && chunk.length > 8) chunk[8] &= ~0x0c;
      parts.push(chunk);
    } else removed.add(type === "EXIF" ? "EXIF (camera, serial numbers, GPS, times)" : type === "XMP " ? "XMP (authors, editing history)" : "other metadata");
    off += size;
  }
  const body = parts.reduce((n, p) => n + p.length, 0);
  const bytes = new Uint8Array(12 + body);
  bytes.set(enc("RIFF"), 0);
  new DataView(bytes.buffer).setUint32(4, 4 + body, true);
  bytes.set(enc("WEBP"), 8);
  let at = 12;
  for (const p of parts) {
    bytes.set(p, at);
    at += p.length;
  }
  return { bytes, mime: "image/webp", removed: [...removed] };
}

// ------------------------------------------------------------------ anything else

/** Redraw a picture the browser can open and save it as PNG. Loses animation; keeps nothing but pixels. */
export async function redrawAsPng(file: Blob): Promise<Stripped> {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const canvas = document.createElement("canvas");
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This picture could not be redrawn here.");
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
  if (!blob) throw new Error("This picture could not be redrawn here.");
  return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: "image/png", removed: ["all metadata"], redrawn: true };
}

/** The name for the cleaned copy: "IMG_0042 without metadata.jpg". */
export function cleanName(name: string, mime: string): string {
  const ext = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
  const base = name.replace(/\.[^.]+$/, "") || "photo";
  return `${base} without metadata.${ext}`;
}
