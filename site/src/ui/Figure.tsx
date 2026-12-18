// A screenshot in a frame, optionally cropped to the part that matters. The
// crop is a window onto the full image, so the image keeps its natural size
// ratio and the browser can pick the 1440 or 2880 file.

import { useRef } from "react";
import { cn } from "@app/lib/cn";
import { FULL, SHOTS, shotUrl, type Crop, type ShotName } from "../data/shots";
import { useReveal } from "../motion/reveal";

interface Props {
  name: ShotName;
  /** CSS width the frame is drawn at, used to pick the file */
  width: string;
  crop?: Crop;
  caption?: boolean;
  className?: string;
  /** rises into place once, as it comes into view */
  rise?: boolean;
  /** the shot rises out of a slot, like paper out of a printer */
  slot?: boolean;
}

export function Shot({ name, width, crop = FULL, className }: Omit<Props, "caption">) {
  const shot = SHOTS[name];
  return (
    <div className={cn("shot", className)} style={{ aspectRatio: `${crop.w * 1440} / ${crop.h * 900}` }}>
      <img
        src={shotUrl(name, 1440)}
        srcSet={`${shotUrl(name, 1440)} 1440w, ${shotUrl(name, 2880)} 2880w`}
        sizes={`calc((${width}) / ${crop.w})`}
        width={1440}
        height={900}
        alt={shot.alt}
        loading="lazy"
        decoding="async"
        style={{ width: `${100 / crop.w}%`, left: `${(-crop.x / crop.w) * 100}%`, top: `${(-crop.y / crop.h) * 100}%` }}
      />
    </div>
  );
}

export function Figure({ name, width, crop, caption = true, className, rise, slot }: Props) {
  const shot = SHOTS[name];
  const ref = useRef<HTMLElement>(null);
  const slotRef = useRef<HTMLDivElement>(null);
  useReveal(ref);
  useReveal(slotRef, { dwell: 150 });
  const frame = <Shot name={name} width={width} crop={crop ?? shot.crop ?? FULL} />;
  return (
    <figure className={cn("fig", rise && "rv-fig", className)} ref={rise ? ref : undefined} data-rv={rise || undefined}>
      {slot ? (
        <div className="shot-slot" ref={slotRef} data-rv>
          {frame}
          <span className="shot-slot-line" aria-hidden />
        </div>
      ) : (
        frame
      )}
      {caption && <figcaption className="small fig-cap">{shot.caption}</figcaption>}
    </figure>
  );
}
