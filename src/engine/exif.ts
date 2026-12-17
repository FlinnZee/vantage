// Minimal client-side EXIF reader — pulls GPS coordinates, camera make/model and
// capture time straight out of a JPEG's APP1/TIFF block. No dependency, no upload:
// the file never leaves the machine. Real geoint, free.

export interface ExifResult {
  lat?: number;
  lon?: number;
  make?: string;
  model?: string;
  dateTime?: string;
}

const TAG_MAKE = 0x010f;
const TAG_MODEL = 0x0110;
const TAG_DATETIME = 0x0132;
const TAG_GPS_IFD = 0x8825;
const GPS_LAT_REF = 1;
const GPS_LAT = 2;
const GPS_LON_REF = 3;
const GPS_LON = 4;

export async function readExif(file: File): Promise<ExifResult> {
  const buf = await file.arrayBuffer();
  const view = new DataView(buf);
  if (view.getUint16(0) !== 0xffd8) return {}; // not a JPEG

  // walk JPEG markers to find APP1 (Exif)
  let offset = 2;
  const len = view.byteLength;
  while (offset < len - 1) {
    if (view.getUint8(offset) !== 0xff) break;
    const marker = view.getUint8(offset + 1);
    const size = view.getUint16(offset + 2);
    if (marker === 0xe1) {
      // "Exif\0\0"
      if (view.getUint32(offset + 4) === 0x45786966) {
        return parseTiff(view, offset + 10);
      }
    }
    if (marker === 0xda) break; // start of scan — no more metadata
    offset += 2 + size;
  }
  return {};
}

function parseTiff(view: DataView, tiffStart: number): ExifResult {
  const little = view.getUint16(tiffStart) === 0x4949; // "II" = little-endian
  const u16 = (o: number) => view.getUint16(o, little);
  const u32 = (o: number) => view.getUint32(o, little);

  const ifd0 = tiffStart + u32(tiffStart + 4);
  const result: ExifResult = {};

  const readEntries = (ifdOffset: number) => {
    const count = u16(ifdOffset);
    const entries: { tag: number; type: number; num: number; valOff: number }[] = [];
    for (let i = 0; i < count; i++) {
      const e = ifdOffset + 2 + i * 12;
      entries.push({
        tag: u16(e),
        type: u16(e + 2),
        num: u32(e + 4),
        valOff: e + 8,
      });
    }
    return entries;
  };

  const readString = (e: { num: number; valOff: number }) => {
    const total = e.num;
    const start = total > 4 ? tiffStart + u32(e.valOff) : e.valOff;
    let s = "";
    for (let i = 0; i < total; i++) {
      const c = view.getUint8(start + i);
      if (c === 0) break;
      s += String.fromCharCode(c);
    }
    return s.trim();
  };

  // rational = two u32 (numerator / denominator)
  const readRationals = (e: { num: number; valOff: number }): number[] => {
    const start = tiffStart + u32(e.valOff);
    const out: number[] = [];
    for (let i = 0; i < e.num; i++) {
      const n = u32(start + i * 8);
      const d = u32(start + i * 8 + 4);
      out.push(d === 0 ? 0 : n / d);
    }
    return out;
  };

  const ifd0Entries = readEntries(ifd0);
  let gpsOffset = 0;
  for (const e of ifd0Entries) {
    if (e.tag === TAG_MAKE) result.make = readString(e);
    else if (e.tag === TAG_MODEL) result.model = readString(e);
    else if (e.tag === TAG_DATETIME) result.dateTime = readString(e);
    else if (e.tag === TAG_GPS_IFD) gpsOffset = tiffStart + u32(e.valOff);
  }

  if (gpsOffset) {
    const gpsEntries = readEntries(gpsOffset);
    let latRef = "N", lonRef = "E";
    let lat: number[] = [], lon: number[] = [];
    for (const e of gpsEntries) {
      if (e.tag === GPS_LAT_REF) latRef = readString(e) || "N";
      else if (e.tag === GPS_LAT) lat = readRationals(e);
      else if (e.tag === GPS_LON_REF) lonRef = readString(e) || "E";
      else if (e.tag === GPS_LON) lon = readRationals(e);
    }
    if (lat.length === 3) {
      let d = lat[0] + lat[1] / 60 + lat[2] / 3600;
      if (latRef === "S") d = -d;
      result.lat = +d.toFixed(6);
    }
    if (lon.length === 3) {
      let d = lon[0] + lon[1] / 60 + lon[2] / 3600;
      if (lonRef === "W") d = -d;
      result.lon = +d.toFixed(6);
    }
  }

  return result;
}
