// A screenshot in a frame, optionally cropped to the part that matters. The
// crop is a window onto the full image, so the image keeps its natural size
// ratio and the browser can pick the 1440 or 2880 file.

import { cn } from "@app/lib/cn";
import { FULL, SHOTS, shotUrl, type Crop, type ShotName } from "../data/shots";

interface Props {
  name: ShotName;
  /** CSS width the frame is drawn at, used to pick the file */
  width: string;
  crop?: Crop;
  caption?: boolean;
  className?: string;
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

export function Figure({ name, width, crop, caption = true, className }: Props) {
  const shot = SHOTS[name];
  return (
    <figure className={cn("fig", className)}>
      <Shot name={name} width={width} crop={crop ?? shot.crop ?? FULL} />
      {caption && <figcaption className="small fig-cap">{shot.caption}</figcaption>}
    </figure>
  );
}
