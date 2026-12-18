// One line of a heading, in its own mask, so it can rise into place.

import type { CSSProperties, ReactNode } from "react";

export function Ln({ children, i = 0 }: { children: ReactNode; i?: number }) {
  return (
    <span className="ln" style={i ? ({ "--ln": i } as CSSProperties) : undefined}>
      <span>{children}</span>
    </span>
  );
}
