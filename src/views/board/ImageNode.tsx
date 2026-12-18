import { memo, useState, type CSSProperties } from "react";
import { Handle, Position, useViewportStore, type NodeProps } from "@xyflow/react";
import { Copy, ImageBroken } from "@phosphor-icons/react";
import { cn } from "../../lib/cn";
import { takeFreshNode, useBoardUI } from "./boardStore";
import { LOD_ZOOM, type ImageNodeT } from "./types";

const ROWS = ["Camera", "Taken", "GPS", "Lens", "Software"];

function ImageNodeView({ id, data }: NodeProps<ImageNodeT>) {
  const img = data.image;
  const twin = data.twin;
  const [fresh] = useState(() => takeFreshNode(id));
  const dim = useBoardUI((s) => s.focus != null && !s.focus.has(id));
  const far = useViewportStore((s) => s.transform[2] < LOD_ZOOM);
  const place = useBoardUI((s) => s.labels.get(id));
  const exif = img.exif ?? {};
  const rows = ROWS.filter((k) => exif[k]).slice(0, 3);
  const hasGps = !!exif.GPS;
  const [broken, setBroken] = useState(false);
  const thumb = broken ? (
    <span className="flex h-full w-full items-center justify-center text-ink-4" aria-hidden>
      <ImageBroken size={far ? 22 : 28} />
    </span>
  ) : (
    <img src={img.thumb} alt={far ? "" : img.name} draggable={false} className="h-full w-full object-cover" onError={() => setBroken(true)} />
  );

  return (
    <div className={cn("vn", fresh && "vn-pop")} data-dim={dim || undefined}>
      <Handle type="target" position={Position.Top} className="vn-handle" isConnectable={false} />
      <Handle type="source" position={Position.Bottom} className="vn-handle" isConnectable={false} />
      {far ? (
        <div className="vn-body vn-far" style={{ "--t": "56px", "--r": "13px" } as CSSProperties}>
          <div className={cn("vn-far-tile overflow-hidden border bg-ground", hasGps ? "border-[color-mix(in_srgb,var(--sev-high)_55%,transparent)]" : "border-wire-hi")}>
            {thumb}
          </div>
          <div className="vn-far-label" data-place={place} title={img.name}>
            {img.name}
          </div>
        </div>
      ) : (
        <div className="vn-body vn-image">
          <div className="relative h-[132px] bg-ground">
            {thumb}
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-[rgba(14,14,14,.85)] to-transparent" />
            {hasGps && (
              <span className="absolute bottom-2 left-2.5 flex items-center gap-1.5 text-micro font-[600] text-sev-high">
                <span className="h-[6px] w-[6px] rounded-[2px] bg-sev-high shadow-[0_0_8px_-1px_var(--sev-high)]" />
                GPS position in image
              </span>
            )}
          </div>
          <div className="px-3 pb-2.5 pt-2">
            <div className="truncate text-body font-[560] text-ink" title={img.name}>
              {img.name}
            </div>
            {twin && (
              <div className="mt-1 flex items-center gap-1.5 text-micro font-[560] text-sev-low" title={twin.sameFile ? "The same file, byte for byte" : "The perceptual hashes are close: the same picture, maybe resized or recompressed"}>
                <Copy size={11} weight="bold" className="flex-none" />
                <span className="truncate">
                  {twin.sameFile ? "Same file as " : "Same picture as "}
                  {twin.name}
                </span>
              </div>
            )}
            {rows.length ? (
              <dl className="mt-1.5 grid grid-cols-[52px_1fr] gap-x-2 gap-y-[3px] text-micro">
                {rows.map((k) => (
                  <div key={k} className="contents">
                    <dt className="text-ink-3">{k}</dt>
                    <dd className={cn("truncate text-ink-2", k === "GPS" && "ident text-[10px]")}>{exif[k]}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="mt-1 text-micro text-ink-3">No camera data in this file</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export const ImageNode = memo(ImageNodeView);
