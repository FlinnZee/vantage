// Ported from src/ui/entity-bits.tsx (SeverityPill).

import type { Severity } from "@app/engine/types";
import { SEVERITY_LABEL } from "@app/lib/entity";

export function SevPill({ value }: { value: Severity }) {
  return (
    <span className="sev" data-sev={value}>
      <span className="sev-glyph" aria-hidden />
      {SEVERITY_LABEL[value]}
    </span>
  );
}
