import { memo } from "react";
import { cn } from "../../lib/cn";
import { SeverityPill, TypeTile, tileState } from "../../ui/entity-bits";
import type { FindingRow } from "./dossier";

/** One finding: how bad, what it is, and which result it is attached to. */
export const FindingLine = memo(function FindingLine({
  row,
  selected,
  onSelect,
  showSource,
}: {
  row: FindingRow;
  selected: boolean;
  onSelect: (id: string) => void;
  showSource?: boolean;
}) {
  const { finding: f, entity: e } = row;
  return (
    <button
      onClick={() => onSelect(e.id)}
      aria-pressed={selected}
      className={cn(
        "group relative grid w-full grid-cols-[70px_minmax(0,1fr)_auto] items-start gap-3 rounded-tile px-3 py-2.5 text-left transition-colors duration-150",
        selected ? "bg-plate-hi" : "hover:bg-plate"
      )}
    >
      <span className="pt-px">
        <SeverityPill value={f.severity} />
      </span>
      <span className="min-w-0">
        <span className="block text-body text-ink">{f.label}</span>
        <span className="selectable block truncate text-small text-ink-2">{f.value}</span>
        {showSource && <span className="block truncate text-micro text-ink-3">Reported by {f.source}</span>}
      </span>
      <span className="flex max-w-[200px] items-center gap-2 pt-px text-small text-ink-3 transition-colors group-hover:text-ink-2">
        <TypeTile type={e.type} size={20} state={tileState(e, selected)} />
        <span className="truncate">{e.label}</span>
      </span>
    </button>
  );
});
