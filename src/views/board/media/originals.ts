// The original files of photos dropped in this session. A case keeps only a small preview of
// a photo, so saving a clean copy needs the file itself; while the app stays open it is here,
// afterwards the person picks it again. A File is a handle to the file on disk, not a copy.

const MAX = 256;
const originals = new Map<string, File>();

export function keepOriginal(imageId: string, file: File) {
  originals.delete(imageId);
  originals.set(imageId, file);
  while (originals.size > MAX) originals.delete(originals.keys().next().value!);
}

export function originalOf(imageId: string): File | undefined {
  return originals.get(imageId);
}
