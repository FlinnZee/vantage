import type { ReactNode } from "react";
import { cn } from "@app/lib/cn";

/** A margin note in the figure's voice: a lead phrase in ink, then plain text. */
export function Annotation({ mark, title, children, className }: { mark?: ReactNode; title: ReactNode; children: ReactNode; className?: string }) {
  return (
    <p className={cn("anno", className)}>
      {mark && <span className="anno-mark">{mark}</span>}
      <b>{title}</b> {children}
    </p>
  );
}
