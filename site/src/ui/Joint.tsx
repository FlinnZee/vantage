// Ported from src/ui/entity-bits.tsx (Joint): a junction square. Hollow while a
// source works, mint once it has answered.

import type { JointState } from "../data/script";

export function Joint({ state = "idle", size = 6 }: { state?: JointState; size?: number }) {
  return <span className="joint" data-state={state === "idle" ? undefined : state} style={{ width: size, height: size }} aria-hidden />;
}
