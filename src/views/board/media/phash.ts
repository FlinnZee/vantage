// Perceptual hash (pHash) of a picture, so the same photo dropped twice, or a resized or
// recompressed copy of it, is recognised. The method follows imagehash's `phash` with its
// defaults: a 32 x 32 greyscale copy, a 2D DCT, and the 8 x 8 lowest frequencies compared with
// their median, giving 64 bits written as 16 hex characters. Resampling differs a little between
// a browser canvas and Pillow, so a hash from here can be a bit or two away from imagehash's.

const N = 32;
const K = 8;

/** Rows k = 0..K-1 of the DCT-II basis for N samples. Scale factors do not matter for a median split. */
const BASIS: Float64Array[] = Array.from({ length: K }, (_, k) => {
  const row = new Float64Array(N);
  for (let n = 0; n < N; n++) row[n] = Math.cos((Math.PI * k * (2 * n + 1)) / (2 * N));
  return row;
});

/** pHash from a 32 x 32 greyscale image, row by row (1024 values). */
export function phashFromGray(gray: ArrayLike<number>): string {
  if (gray.length !== N * N) throw new Error("phash needs a 32 x 32 image");
  // along the columns first (axis 0 in scipy), then along the rows (axis 1)
  const cols = new Float64Array(K * N); // [k1][x]
  for (let k = 0; k < K; k++) {
    const b = BASIS[k];
    for (let x = 0; x < N; x++) {
      let s = 0;
      for (let y = 0; y < N; y++) s += b[y] * gray[y * N + x];
      cols[k * N + x] = s;
    }
  }
  const low = new Float64Array(K * K); // [k1][k2]
  for (let k1 = 0; k1 < K; k1++) {
    for (let k2 = 0; k2 < K; k2++) {
      const b = BASIS[k2];
      let s = 0;
      for (let x = 0; x < N; x++) s += b[x] * cols[k1 * N + x];
      low[k1 * K + k2] = s;
    }
  }
  const sorted = Array.from(low).sort((a, b) => a - b);
  const median = (sorted[K * K / 2 - 1] + sorted[K * K / 2]) / 2;
  let out = "";
  for (let i = 0; i < K * K; i += 4) {
    let nib = 0;
    for (let j = 0; j < 4; j++) nib = (nib << 1) | (low[i + j] > median ? 1 : 0);
    out += nib.toString(16);
  }
  return out;
}

/** Luma the way Pillow's convert("L") computes it. */
export function grayFromRgba(rgba: ArrayLike<number>): Float64Array {
  const out = new Float64Array(rgba.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = (rgba[i * 4] * 299 + rgba[i * 4 + 1] * 587 + rgba[i * 4 + 2] * 114) / 1000;
  return out;
}

/** pHash of anything a canvas can draw. Transparent parts sit on the board colour, as in the preview. */
export function phashOf(src: CanvasImageSource): string | undefined {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = N;
    canvas.height = N;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return undefined;
    ctx.fillStyle = "#0e0e0e";
    ctx.fillRect(0, 0, N, N);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(src, 0, 0, N, N);
    return phashFromGray(grayFromRgba(ctx.getImageData(0, 0, N, N).data));
  } catch {
    return undefined;
  }
}

/** pHash of an image given as a data URL (the preview kept in a case). */
export async function phashOfDataUrl(url: string): Promise<string | undefined> {
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return phashOf(img);
  } catch {
    return undefined;
  }
}

/** How many of the 64 bits differ. */
export function hamming(a: string, b: string): number {
  if (a.length !== b.length) return 64;
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) {
      d += x & 1;
      x >>= 1;
    }
  }
  return d;
}

/** At or below this many differing bits, two photos are treated as the same picture. */
export const NEAR = 8;

export const PHASH_RE = /^[0-9a-f]{16}$/;

export interface Twin {
  /** the other photo */
  id: string;
  /** differing bits; 0 for the same file */
  distance: number;
  /** byte for byte the same file */
  sameFile: boolean;
}

/** For every photo, the closest other photo in the case that looks like it, if any does. */
export function findTwins(images: { id: string; phash?: string; sha256?: string }[]): Map<string, Twin> {
  const out = new Map<string, Twin>();
  for (let i = 0; i < images.length; i++) {
    const a = images[i];
    for (let j = i + 1; j < images.length; j++) {
      const b = images[j];
      const sameFile = !!a.sha256 && a.sha256 === b.sha256;
      const distance = sameFile ? 0 : a.phash && b.phash ? hamming(a.phash, b.phash) : 64;
      if (distance > NEAR) continue;
      const better = (t: Twin | undefined) => !t || distance < t.distance || (distance === t.distance && sameFile && !t.sameFile);
      if (better(out.get(a.id))) out.set(a.id, { id: b.id, distance, sameFile });
      if (better(out.get(b.id))) out.set(b.id, { id: a.id, distance, sameFile });
    }
  }
  return out;
}
