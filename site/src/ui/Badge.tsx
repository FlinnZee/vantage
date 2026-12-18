// Ported from src/ui/entity-bits.tsx (ConfidenceBadge).

import type { Confidence } from "@app/engine/types";
import { cn } from "@app/lib/cn";
import { CONFIDENCE_META } from "../data/types";

export function ConfidenceBadge({ value, compact }: { value?: Confidence; compact?: boolean }) {
  if (!value) return null;
  return (
    <span className={cn("badge", `badge-${value}`, compact && "badge-compact")}>
      <span className="badge-glyph" aria-hidden />
      {CONFIDENCE_META[value].label}
    </span>
  );
}
