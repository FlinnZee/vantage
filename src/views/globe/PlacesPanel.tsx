import { memo } from "react";
import { motion } from "motion/react";
import { X } from "@phosphor-icons/react";
import type { Entity, EntityType } from "../../engine/types";
import { cn } from "../../lib/cn";
import { isAlarm, topSeverity } from "../../lib/entity";
import { IconButton } from "../../ui/controls";
import { TypeTile, tileState } from "../../ui/entity-bits";
import { formatCoord, placeName, PRECISION_LABEL, precisionOf } from "./places";

const IDENT_TYPES: EntityType[] = ["ip", "email", "crypto", "wallet", "discord", "phone", "domain", "username"];

interface Props {
  places: Entity[];
  selectedId: string | null;
  hoverId: string | null;
  arcCount: number;
  onHover: (id: string | null) => void;
  onPick: (id: string) => void;
  /** shown when the list is laid over the globe instead of docked beside it */
  onClose?: () => void;
}

export const PlacesPanel = memo(function PlacesPanel({ places, selectedId, hoverId, arcCount, onHover, onPick, onClose }: Props) {
  return (
    <motion.aside
      initial={{ opacity: 0, x: -14 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: -14 }}
      transition={{ type: "spring", stiffness: 380, damping: 34 }}
      className="absolute left-3 top-3 z-30 flex max-h-[calc(100%-24px)] w-[296px] flex-col overflow-hidden rounded-panel floating"
      aria-label="Places in this case"
    >
      <header className="flex items-center gap-2 px-4 pb-2.5 pt-3.5">
        <h2 className="text-lead font-[620] text-ink">Places in this case</h2>
        <span className="ml-auto text-small tabular-nums text-ink-3">{places.length}</span>
        {onClose && (
          <span className="-my-1 -mr-2">
            <IconButton icon={X} label="Hide the list" size={26} tipSide="bottom" onClick={onClose} />
          </span>
        )}
      </header>

      <ul className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-1.5" onMouseLeave={() => onHover(null)}>
        {places.map((e) => (
          <PlaceRow key={e.id} e={e} selected={e.id === selectedId} hovered={e.id === hoverId} onHover={onHover} onPick={onPick} />
        ))}
      </ul>

      <footer className="border-t border-wire px-4 py-3">
        <div className="flex items-center gap-4 text-micro text-ink-3">
          <Legend kind="exact" label="Exact" />
          <Legend kind="city" label="City" />
          <Legend kind="area" label="Region or country" />
        </div>
        {arcCount > 0 && (
          <p className="mt-2 flex items-center gap-2 text-micro text-ink-3">
            <svg width="18" height="8" viewBox="0 0 18 8" aria-hidden className="flex-none">
              <path d="M1 7 Q9 -3 17 7" fill="none" stroke="var(--mint-2)" strokeWidth="1" strokeDasharray="2 2" />
            </svg>
            {arcCount === 1 ? "One line joins places the case links together" : `${arcCount} lines join places the case links together`}
          </p>
        )}
      </footer>
    </motion.aside>
  );
});

const PlaceRow = memo(function PlaceRow({
  e,
  selected,
  hovered,
  onHover,
  onPick,
}: {
  e: Entity;
  selected: boolean;
  hovered: boolean;
  onHover: (id: string | null) => void;
  onPick: (id: string) => void;
}) {
  const g = e.geo!;
  const sev = topSeverity(e);
  const name = placeName(e);
  const place = name && name !== e.label ? name : null;
  return (
    <li>
      <button
        type="button"
        onClick={() => onPick(e.id)}
        onMouseEnter={() => onHover(e.id)}
        onFocus={() => onHover(e.id)}
        onBlur={() => onHover(null)}
        aria-current={selected || undefined}
        className={cn(
          "group relative flex w-full items-start gap-3 rounded-tile px-2.5 py-2.5 text-left transition-colors duration-150",
          selected ? "bg-plate-top" : hovered ? "bg-plate-hi" : "hover:bg-plate-hi"
        )}
      >
        {selected && (
          <motion.span
            layoutId="globe-place-active"
            className="absolute -left-[3px] top-[22px] h-[6px] w-[6px] rounded-[2px] bg-mint shadow-[0_0_10px_var(--mint-3)]"
            transition={{ type: "spring", stiffness: 500, damping: 36 }}
          />
        )}
        <TypeTile type={e.type} size={30} state={tileState(e, selected)} />
        <span className="min-w-0 flex-1">
          <span className={cn("block truncate text-body", selected ? "text-ink" : "text-ink-2 group-hover:text-ink", IDENT_TYPES.includes(e.type) && "ident")}>
            {e.label}
          </span>
          {place && <span className="block truncate text-small text-ink-2">{place}</span>}
          <span className="ident mt-0.5 block truncate text-micro text-ink-3">{formatCoord(g.lat, g.lon)}</span>
          <span className="mt-1 flex items-center gap-2 text-micro text-ink-3">
            <span className="rounded-[5px] border border-wire-hi px-1 leading-[15px] text-ink-2">{PRECISION_LABEL[precisionOf(e)]}</span>
            {e.source && <span className="truncate">{e.source}</span>}
          </span>
        </span>
        {sev && isAlarm(e) && (
          <span
            className="mt-1.5 h-[7px] w-[7px] flex-none rounded-[2px]"
            style={{ background: `var(--sev-${sev})`, boxShadow: `0 0 8px -1px var(--sev-${sev})` }}
            title={`Has a ${sev} finding`}
          />
        )}
      </button>
    </li>
  );
});

function Legend({ kind, label }: { kind: "exact" | "city" | "area"; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
        {kind === "exact" && <rect x="1.5" y="1.5" width="7" height="7" rx="1.6" fill="var(--ink-2)" />}
        {kind === "city" && <rect x="2" y="2" width="6" height="6" rx="1.4" fill="none" stroke="var(--ink-2)" strokeWidth="1.2" />}
        {kind === "area" && (
          <>
            <circle cx="5" cy="5" r="3.9" fill="none" stroke="var(--ink-2)" strokeWidth="1.1" strokeDasharray="1.8 1.3" />
            <rect x="4" y="4" width="2" height="2" rx="0.5" fill="var(--ink-2)" />
          </>
        )}
      </svg>
      {label}
    </span>
  );
}
