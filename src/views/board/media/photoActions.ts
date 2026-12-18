// What can be done with a photo on the board: save a copy without its metadata, and search
// the web for it. Shared by the board's menu, the inspector and the command palette.

import { useApp } from "../../../store/app";
import type { PhotoItem } from "../../../store/merge";
import { pickFile, saveBytes } from "../../../report/files";
import { confirmAsk } from "../../../ui/ask";
import { openExternal } from "../../../lib/pivot";
import { fileBytes, sha256Hex } from "./bytes";
import { originalOf } from "./originals";
import { cleanName, redrawAsPng, stripMetadata, type Stripped } from "./strip";

const MAX = 80 * 1024 * 1024;
const PICTURES = [{ name: "Pictures", extensions: ["jpg", "jpeg", "png", "webp", "gif", "bmp", "avif"] }];

async function clean(file: File): Promise<Stripped> {
  const bytes = await fileBytes(file, MAX);
  return stripMetadata(bytes) ?? (await redrawAsPng(file));
}

async function save(file: File): Promise<void> {
  const { toast } = useApp.getState();
  const s = await clean(file);
  const name = cleanName(file.name, s.mime);
  const ext = name.split(".").pop()!;
  const path = await saveBytes(name, s.bytes, s.mime, [{ name: "Picture", extensions: [ext] }]);
  if (!path) return;
  toast(
    s.redrawn
      ? `Saved ${name} as a fresh PNG, which carries no metadata.`
      : s.removed.length
        ? `Saved ${name} without its camera, GPS, author and editing details. The picture itself is unchanged.`
        : `Saved ${name}. The photo carried no metadata to take out.`,
    "good"
  );
}

/** Save a copy of a photo on the board without its metadata, from the original file. */
export async function saveCleanCopy(img: PhotoItem): Promise<void> {
  const { toast } = useApp.getState();
  try {
    let file = originalOf(img.id);
    if (!file) {
      const ok = await confirmAsk({
        title: "Pick the original photo",
        body: `The case keeps only a small preview of ${img.name}. Pick the original file and Vantage saves a copy of it without the metadata. The original is not changed.`,
        confirmLabel: "Pick the photo",
      });
      if (!ok) return;
      file = (await pickFile(PICTURES, MAX)) ?? undefined;
      if (!file) return;
      if (img.sha256 && (await sha256Hex(await fileBytes(file, MAX))) !== img.sha256) {
        const go = await confirmAsk({
          title: "That is a different file",
          body: `${file.name} is not byte for byte the photo on the board. Save a copy of it without metadata anyway?`,
          confirmLabel: "Save the copy",
        });
        if (!go) return;
      }
    }
    await save(file);
  } catch (e) {
    toast(e instanceof Error ? `The copy could not be saved: ${e.message}` : "The copy could not be saved.", "bad");
  }
}

/** Pick any picture on this machine and save a copy of it without metadata. Nothing is added to the case. */
export async function cleanAnyPhoto(): Promise<void> {
  const { toast } = useApp.getState();
  try {
    const file = await pickFile(PICTURES, MAX);
    if (file) await save(file);
  } catch (e) {
    toast(e instanceof Error ? `The copy could not be saved: ${e.message}` : "The copy could not be saved.", "bad");
  }
}

/** Open a reverse image search page. For a local photo, say what to do once it is open. */
export async function openReverse(url: string, local: boolean): Promise<void> {
  const { toast } = useApp.getState();
  const ok = await openExternal(url);
  if (!ok) toast("Vantage could not open that link. Copy it and paste it into your browser instead.", "bad");
  else if (local) toast("Drop the photo on the page that opened. Vantage does not upload it for you.", "neutral");
}
