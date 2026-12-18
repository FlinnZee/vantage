// A section's heading and lead. The heading's lines rise into place and the
// lead fades in where it stands, once, as the block comes into view.

import { useRef, type ReactNode } from "react";
import { Ln } from "../motion/Ln";
import { useReveal } from "../motion/reveal";

export function SecHead({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useReveal(ref);
  return (
    <div className="sec-head" ref={ref} data-rv>
      <h2 className="h2" id={`${id}-title`}>
        <Ln>{title}</Ln>
      </h2>
      <p className="lead rv-in">{children}</p>
    </div>
  );
}
