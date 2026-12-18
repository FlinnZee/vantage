// Dropping a photo on the board: read its EXIF on this machine, keep a small
// thumbnail (never the original file) and, when the photo carries GPS tags, pin
// that position as a location linked to the photo. 2.1 adds the file's SHA-256, a
// perceptual hash for spotting the same picture twice, and the preview the camera
// stored inside the file.

import { exifSummary, parseExif, thumbnailDataUrl } from "../../engine/exif";
import type { Entity } from "../../engine/types";
import { entityId } from "../../lib/ids";
import type { PhotoItem } from "../../store/merge";
import { sha256Hex } from "./media/bytes";
import { phashOf } from "./media/phash";

const THUMB_PX = 360;
const MAX_BYTES = 80 * 1024 * 1024;

export interface Photo {
  image: Omit<PhotoItem, "id" | "x" | "y" | "createdAt" | "locationId">;
  /** the place in the GPS tags, as a location entity, when the photo has them */
  location?: Entity;
}

export function isPhoto(f: File): boolean {
  return f.type.startsWith("image/") || /\.(jpe?g|png|webp|tiff?|gif|bmp|avif)$/i.test(f.name);
}

async function decode(file: File): Promise<CanvasImageSource & { width: number; height: number }> {
  try {
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

/** A small JPEG data URL of the photo, longest side THUMB_PX, and its perceptual hash. */
export async function makeThumb(file: File): Promise<{ thumb: string; phash?: string }> {
  const src = await decode(file);
  const phash = phashOf(src);
  const scale = Math.min(1, THUMB_PX / Math.max(src.width, src.height));
  const w = Math.max(1, Math.round(src.width * scale));
  const h = Math.max(1, Math.round(src.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no canvas");
  ctx.fillStyle = "#0e0e0e"; // JPEG has no alpha, so transparent PNGs sit on the board colour
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, w, h);
  if ("close" in src && typeof src.close === "function") src.close();
  return { thumb: canvas.toDataURL("image/jpeg", 0.82), phash };
}

/** Read one dropped photo on this machine. Throws a readable message when it cannot be opened. */
export async function readPhoto(file: File): Promise<Photo> {
  if (file.size > MAX_BYTES) throw new Error(`${file.name} is larger than 80 MB.`);
  const buf = await file.arrayBuffer();
  const [made, sha256] = await Promise.all([makeThumb(file).catch(() => null), sha256Hex(new Uint8Array(buf)).catch(() => undefined)]);
  if (!made) throw new UnreadablePhoto(`${file.name} could not be opened. Vantage reads JPEG, PNG, WebP, GIF and BMP photos.`);
  const exif = parseExif(buf);
  const summary = exifSummary(exif);
  const embedded = thumbnailDataUrl(exif);

  let location: Entity | undefined;
  if (exif.lat != null && exif.lon != null) {
    const value = `${exif.lat},${exif.lon}`;
    location = {
      id: entityId("location", value),
      type: "location",
      value,
      label: "Photo location",
      source: "EXIF",
      sources: ["EXIF"],
      confidence: "confirmed",
      method: "GPS tags in an image",
      depth: 1,
      geo: { lat: exif.lat, lon: exif.lon, label: `GPS in ${file.name}`, precision: "exact" },
      findings: [{ label: "GPS position in image", value: `${exif.lat.toFixed(5)}, ${exif.lon.toFixed(5)}`, severity: "high", source: "EXIF" }],
      times: exif.dateTime ? [{ label: "Photo taken", at: exif.dateTime }] : undefined,
      props: {
        file: file.name,
        ...(summary.Camera ? { camera: summary.Camera } : {}),
        ...(exif.altitude != null ? { altitude: `${exif.altitude} m` } : {}),
      },
    };
  }
  return {
    image: { name: file.name, thumb: made.thumb, exif: summary, sha256, phash: made.phash, bytes: file.size, mime: file.type || undefined, embedded },
    location,
  };
}

/** The picture itself could not be decoded here (HEIC, TIFF); the caller can still keep it as a file. */
export class UnreadablePhoto extends Error {}
