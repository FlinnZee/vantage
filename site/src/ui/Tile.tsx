// Ported from src/ui/entity-bits.tsx (TypeTile) without the motion dependency.
// Same classes of state and the same proportions as the app.

import type { EntityType } from "@app/engine/types";
import { TYPE_META } from "@app/lib/entity";
import { cn } from "@app/lib/cn";

export type TileState = "idle" | "seed" | "selected" | "alarm" | "muted";

export function TypeTile({ type, size = 36, state = "idle", className }: { type: EntityType; size?: number; state?: TileState; className?: string }) {
  const I = TYPE_META[type].icon;
  return (
    <span className={cn("tt", `tt-${state}`, className)} style={{ width: size, height: size, borderRadius: Math.max(6, size * 0.27) }}>
      <I size={Math.round(size * 0.5)} weight={state === "seed" ? "bold" : "regular"} aria-hidden />
    </span>
  );
}
