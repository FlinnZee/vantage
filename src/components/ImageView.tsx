import { useRef, useState } from "react";
import { useGraph } from "../store/graph";
import { ENTITY_COLOR, ENTITY_LABEL } from "../lib/entityStyle";
import { Image, Graph } from "./Icons";

export default function ImageView() {
  const runImage = useGraph((s) => s.runImage);
  const setScreen = useGraph((s) => s.setScreen);
  const status = useGraph((s) => s.status);
  const entities = useGraph((s) => s.entities);
  const fileRef = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [name, setName] = useState<string | null>(null);

  const seed = entities.find((e) => e.id === "seed");
  const isImage = seed?.source === "EXIF";
  const results = isImage ? entities.filter((e) => e.type !== "seed") : [];
  const hasGps = results.some((e) => e.type === "location");

  const handle = (f: File | undefined) => {
    if (!f) return;
    setName(f.name);
    runImage(f);
  };

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="glass flex items-center gap-4 rounded-2xl px-5 py-4">
        <div className="neu flex h-12 w-12 items-center justify-center rounded-2xl">
          <Image className="h-6 w-6 text-accent" />
        </div>
        <div className="min-w-0">
          <div className="text-[16px] font-semibold text-ink">Image / EXIF geoint</div>
          <div className="text-[12.5px] text-ink-dim">
            GPS and camera data are parsed in-browser. Nothing is uploaded.
          </div>
        </div>
        {isImage && (
          <button
            onClick={() => setScreen("investigation")}
            className="neu ml-auto flex items-center gap-2 rounded-xl px-3.5 py-2 text-[12.5px] text-accent transition-all hover:shadow-glow"
          >
            <Graph className="h-[16px] w-[16px]" />
            Open in graph
          </button>
        )}
      </div>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          handle(e.dataTransfer.files?.[0]);
        }}
        onClick={() => fileRef.current?.click()}
        className={
          "flex min-h-[180px] cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl neu-inset p-6 text-center transition-all " +
          (drag ? "ring-2 ring-accent" : "")
        }
      >
        <div className="neu flex h-14 w-14 items-center justify-center rounded-2xl">
          <Image className="h-7 w-7 text-accent" />
        </div>
        <div className="text-[13px] text-ink">
          {name ? <span className="font-mono text-ink-dim">{name}</span> : "Drop a photo here, or click to choose"}
        </div>
        <div className="text-[11.5px] text-ink-faint">JPEG with embedded EXIF/GPS</div>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => handle(e.target.files?.[0])}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto rounded-2xl neu-inset p-4">
        {!isImage ? (
          <div className="flex h-full items-center justify-center text-[13px] text-ink-dim">
            Drop a photo to extract its camera and GPS metadata.
          </div>
        ) : status === "running" ? (
          <div className="flex h-full items-center justify-center text-[13px] text-ink-dim">Reading EXIF…</div>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-3 text-[12px] text-ink-dim">
              <span className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full bg-accent dot-glow" />
                {hasGps ? "GPS coordinates recovered" : "No GPS embedded"}
              </span>
            </div>
            {results.length === 0 ? (
              <div className="text-[12.5px] text-ink-faint">
                No camera or location metadata found in this image.
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                {results.map((e) => {
                  const color = ENTITY_COLOR[e.type] ?? "var(--ink-dim)";
                  return (
                    <div key={e.id} className="glass flex flex-col gap-2 rounded-xl px-3.5 py-3">
                      <div className="flex items-center gap-2">
                        <span className="h-2.5 w-2.5 rounded-full" style={{ background: color }} />
                        <span className="truncate text-[13px] text-ink">{e.label}</span>
                        <span className="ml-auto rounded-md px-1.5 py-0.5 text-[10px]" style={{ background: "rgba(255,255,255,.04)", color }}>
                          {ENTITY_LABEL[e.type] ?? e.type}
                        </span>
                      </div>
                      {Object.entries(e.props ?? {}).map(([k, v]) => (
                        <div key={k} className="flex gap-2 text-[11px]">
                          <span className="text-ink-faint">{k}</span>
                          <span className="truncate font-mono text-ink-dim">{String(v)}</span>
                        </div>
                      ))}
                      {e.type === "location" && (
                        <button
                          onClick={() => openMap(e.value)}
                          className="mt-1 self-start text-[11px] text-accent hover:underline"
                        >
                          open in maps →
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

async function openMap(coord: string) {
  const { openExternal } = await import("../engine/update");
  openExternal(`https://www.google.com/maps?q=${encodeURIComponent(coord)}`);
}
