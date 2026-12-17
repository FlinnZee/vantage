import { memo, type ReactNode } from "react";
import type { Entity } from "../../engine/types";
import { cn } from "../../lib/cn";
import { topSeverity } from "../../lib/entity";
import { ConfidenceBadge, SeverityPill, TypeTile, tileState } from "../../ui/entity-bits";
import { CopyButton } from "./bits";

const IDENT_TYPES = new Set(["email", "username", "phone", "domain", "ip", "crypto", "wallet", "discord", "url"]);

export function isIdentifier(e: Entity): boolean {
  return IDENT_TYPES.has(e.type);
}

/**
 * One selectable result. The mint joint on the left marks the row the inspector
 * is showing; everything else is grey because it is just data.
 */
export const EntityRow = memo(function EntityRow({
  entity: e,
  selected,
  onSelect,
  sub,
  meta,
  actions,
  copy = true,
}: {
  entity: Entity;
  selected: boolean;
  onSelect: (id: string) => void;
  /** replaces the default second line */
  sub?: ReactNode;
  /** extra content before the confidence badge */
  meta?: ReactNode;
  actions?: ReactNode;
  copy?: boolean;
}) {
  const sev = topSeverity(e);
  const showValue = e.value !== e.label && !/^https?:\/\//i.test(e.value);
  const srcCount = new Set([...(e.sources ?? []), ...(e.source ? [e.source] : [])]).size;
  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      onClick={() => onSelect(e.id)}
      onKeyDown={(ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          onSelect(e.id);
        }
      }}
      className={cn(
        "group relative flex min-h-[52px] cursor-default items-center gap-3 rounded-tile py-2 pl-5 pr-2 transition-colors duration-150",
        selected ? "bg-plate-hi" : "hover:bg-plate"
      )}
    >
      <span
        className={cn(
          "absolute left-1.5 top-1/2 h-[7px] w-[7px] -translate-y-1/2 rounded-joint transition-all duration-200",
          selected ? "scale-100 bg-mint shadow-[0_0_10px_-1px_var(--mint-3)]" : "scale-0"
        )}
        aria-hidden="true"
      />
      <TypeTile type={e.type} size={30} state={tileState(e, selected)} />
      <div className="min-w-0 flex-1">
        <div className={cn("truncate text-body", selected ? "text-ink" : "text-ink", isIdentifier(e) && e.label === e.value && "ident")}>{e.label}</div>
        <div className="truncate text-small text-ink-3">
          {sub ?? (
            <>
              {showValue && <span className={cn(isIdentifier(e) && "ident", "mr-2 text-ink-2")}>{e.value}</span>}
              {e.source === "input" ? "What you searched" : (e.method ?? e.source)}
              {srcCount > 1 && <span className="ml-2">{srcCount} sources</span>}
            </>
          )}
        </div>
      </div>
      {meta}
      {sev && <SeverityPill value={sev} />}
      <ConfidenceBadge value={e.confidence} />
      {actions}
      {copy && (
        <CopyButton
          value={e.value}
          what={e.type === "email" ? "email" : e.type === "phone" ? "number" : "value"}
          className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
        />
      )}
    </div>
  );
});
