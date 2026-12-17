import { useRef } from "react";
import { useGraph } from "../store/graph";
import { Owl, Image } from "./Icons";

const EXAMPLES = ["example.com", "8.8.8.8", "torvalds"];

export default function EmptyState() {
  const { setQuery, run, runImage } = useGraph();
  const fileRef = useRef<HTMLInputElement>(null);

  const tryExample = (v: string) => {
    setQuery(v);
    setTimeout(run, 0);
  };

  return (
    <div className="flex h-full flex-col items-center justify-center text-center animate-rise">
      <div className="neu mb-6 flex h-16 w-16 items-center justify-center rounded-3xl">
        <Owl className="h-8 w-8 text-accent" />
      </div>
      <h1 className="text-[26px] font-semibold tracking-tight text-ink">Start an investigation</h1>
      <p className="mt-2 max-w-md text-[14px] leading-relaxed text-ink-dim">
        Enter a domain, IP, e-mail, username, phone or crypto address above.
        Results from every configured source link into one graph.
      </p>
      <div className="mt-6 flex items-center gap-2.5">
        {EXAMPLES.map((ex) => (
          <button
            key={ex}
            onClick={() => tryExample(ex)}
            className="neu rounded-xl px-3.5 py-2 font-mono text-[12.5px] text-ink-dim transition-all hover:text-accent hover:shadow-glow"
          >
            {ex}
          </button>
        ))}
      </div>

      <div className="mt-8 flex items-center gap-2 text-[12.5px] text-ink-faint">
        <span className="h-px w-8 bg-white/10" />
        or
        <span className="h-px w-8 bg-white/10" />
      </div>
      <button
        onClick={() => fileRef.current?.click()}
        className="mt-4 flex items-center gap-2.5 rounded-xl neu px-4 py-2.5 text-[13px] text-ink-dim transition-all hover:text-accent hover:shadow-glow"
      >
        <Image className="h-[18px] w-[18px]" />
        Drop a photo for EXIF geoint
      </button>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) runImage(f);
        }}
      />
    </div>
  );
}
