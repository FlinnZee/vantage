import type { ReactNode } from "react";
import { cn } from "@app/lib/cn";

export function Kbd({ children, lit, className }: { children: ReactNode; lit?: boolean; className?: string }) {
  return <kbd className={cn("kbd", className)} data-lit={lit || undefined}>{children}</kbd>;
}
