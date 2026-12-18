// What the inspector shows for a photo on the board: everything read from the file, the
// preview the camera stored inside it, its hashes, the same picture elsewhere in the case,
// and the tools that work on it.

import { memo, useMemo, useState } from "react";
import { Copy, Eraser, ImageBroken, ImageSquare, MapPin, Trash } from "@phosphor-icons/react";
import { cn } from "../../lib/cn";
import { useApp } from "../../store/app";
import type { PhotoItem } from "../../store/merge";
import { removeFromCase } from "../../views/board/actions";
import { humanSize } from "../../views/board/media/bytes";
import { findTwins } from "../../views/board/media/phash";
import { openReverse, saveCleanCopy } from "../../views/board/media/photoActions";
import { reverseUploadPages } from "../../views/board/media/reverse";
import { Button, IconButton } from "../../ui/controls";
import { CopyGlyph, Section, looksLikeIdent } from "./bits";

// rows of the camera summary that carry identifiers rather than words
const MONO = new Set(["GPS", "Serial", "Lens serial", "Image ID"]);

export const PhotoDetails = memo(function PhotoDetails({ img }: { img: PhotoItem }) {
  const images = useApp((s) => s.doc.images);
  const location = useApp((s) => (img.locationId ? s.doc.entities[img.locationId] : undefined));
  const [broken, setBroken] = useState(false);
  const rows = useMemo(() => Object.entries(img.exif ?? {}).filter(([k]) => k !== "Preview"), [img.exif]);
  const twin = useMemo(() => {
    const t = findTwins(Object.values(images)).get(img.id);
    return t && images[t.id] ? { ...t, img: images[t.id] } : undefined;
  }, [images, img.id]);

  let i = 0;
  return (
    <div className="pb-6">
      <div className="px-4 pb-4 pt-4">
        <div className="flex h-5 items-center gap-1.5 text-small text-ink-3">
          <span>Photo</span>
          {img.bytes != null && <span className="text-ink-4">{humanSize(img.bytes)}</span>}
        </div>
        <h2 className="selectable display-soft mt-0.5 break-words text-h3 text-ink">{img.name}</h2>
        <div className="mt-3 overflow-hidden rounded-tile border border-wire bg-ground">
          {broken ? (
            <div className="flex h-40 items-center justify-center text-ink-4">
              <ImageBroken size={28} />
            </div>
          ) : (
            <img src={img.thumb} alt={img.name} className="block max-h-[220px] w-full object-contain" onError={() => setBroken(true)} draggable={false} />
          )}
        </div>
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {img.exif?.GPS && (
            <span className="inline-flex h-[22px] items-center gap-1.5 rounded-[6px] px-1.5 text-micro font-[600] text-sev-high" style={{ background: "color-mix(in srgb, var(--sev-high) 12%, transparent)" }}>
              <span className="h-[6px] w-[6px] rounded-[2px] bg-sev-high" />
              GPS position in image
            </span>
          )}
          {twin && (
            <button
              type="button"
              onClick={() => useApp.getState().selectPhoto(twin.id)}
              title={twin.sameFile ? "The same file, byte for byte" : `The perceptual hashes differ in ${twin.distance} of 64 bits: the same picture, maybe resized or recompressed`}
              className="inline-flex h-[22px] max-w-full items-center gap-1.5 rounded-[6px] px-1.5 text-micro font-[600] text-sev-low transition-colors hover:brightness-125"
              style={{ background: "color-mix(in srgb, var(--sev-low) 12%, transparent)" }}
            >
              <Copy size={11} weight="bold" className="flex-none" />
              <span className="truncate">
                {twin.sameFile ? "Same file as " : "Same picture as "}
                {twin.img.name}
              </span>
            </button>
          )}
        </div>
        <div className="mt-4 flex items-center gap-1.5">
          <Button tone="plain" icon={Eraser} className="flex-1" onClick={() => void saveCleanCopy(img)}>
            Save a copy without metadata
          </Button>
          <div className="flex items-center gap-0.5 rounded-tile border border-wire bg-plate p-[3px]">
            <IconButton
              icon={MapPin}
              label={location ? "Show the photo location" : "No GPS position in this photo"}
              size={26}
              disabled={!location}
              className="disabled:opacity-35"
              onClick={() => location && useApp.getState().select(location.id)}
            />
            <IconButton icon={Trash} label="Remove photo" size={26} className="hover:!text-alarm" onClick={() => void removeFromCase([img.id])} />
          </div>
        </div>
        <p className="mt-2 text-small leading-[17px] text-ink-3">The copy keeps the picture exactly as it is and leaves out the camera, GPS, author and editing details.</p>
      </div>

      <Section title="Read from the file" count={rows.length} index={i++}>
        {rows.length ? (
          <dl className="grid grid-cols-[minmax(76px,auto)_minmax(0,1fr)] gap-x-3 gap-y-2">
            {rows.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="pt-px text-small text-ink-3">{k}</dt>
                <dd className={cn("selectable min-w-0 text-small text-ink [overflow-wrap:anywhere]", (MONO.has(k) || looksLikeIdent(v)) && "ident")}>{v}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-small text-ink-3">This file carries no camera, GPS or author details.</p>
        )}
      </Section>

      {img.embedded && (
        <Section title="Preview stored in the file" index={i++}>
          <div className="flex items-start gap-3">
            <img src={img.embedded} alt="The preview the camera stored in the file" className="h-20 w-auto max-w-[120px] flex-none rounded-[8px] border border-wire object-contain" draggable={false} />
            <p className="text-small leading-[17px] text-ink-3">
              Cameras and phones store a small preview inside the photo. If it shows something the photo does not, the photo was cropped or edited after it was taken.
            </p>
          </div>
        </Section>
      )}

      {(img.sha256 || img.phash) && (
        <Section title="Hashes" index={i++}>
          <dl className="flex flex-col gap-2.5">
            {img.sha256 && <HashRow label="SHA-256 of the file" value={img.sha256} />}
            {img.phash && <HashRow label="Perceptual hash" value={img.phash} />}
          </dl>
          <p className="mt-2.5 text-micro leading-[15px] text-ink-3">The perceptual hash stays nearly the same when a picture is resized or recompressed, so copies of one photo are recognised.</p>
        </Section>
      )}

      <Section title="Search the web for this photo" index={i++}>
        <div className="flex flex-wrap gap-1.5">
          {reverseUploadPages().map((l) => (
            <button
              key={l.url}
              type="button"
              onClick={() => void openReverse(l.url, true)}
              title={l.url}
              className="inline-flex h-7 items-center gap-1.5 rounded-chip border border-wire bg-plate px-2 text-small text-ink-2 transition-[background,border-color,color] duration-150 hover:border-wire-hi hover:bg-plate-hi hover:text-ink active:scale-[0.97]"
            >
              <ImageSquare size={12} className="text-ink-3" />
              {l.label}
            </button>
          ))}
        </div>
        <p className="mt-2.5 text-micro leading-[15px] text-ink-3">
          Each opens the search page in your browser. Drop the photo there yourself: Vantage never uploads files. Save a copy without metadata first if the search should not see the camera or GPS details.
        </p>
      </Section>
    </div>
  );
});

function HashRow({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-micro text-ink-3">{label}</dt>
      <dd className="mt-0.5 flex items-start gap-1">
        <span className="ident selectable min-w-0 flex-1 break-all pt-[3px] text-small text-ink-2">{value}</span>
        <CopyGlyph value={value} what={label.toLowerCase()} size={22} />
      </dd>
    </div>
  );
}
