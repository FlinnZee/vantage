import { memo } from "react";
import { motion } from "motion/react";
import { GlobeHemisphereWest } from "@phosphor-icons/react";
import type { Entity, GeoPoint } from "../../engine/types";
import { useApp } from "../../store/app";
import { cn } from "../../lib/cn";
import { TYPE_META } from "../../lib/entity";
import { Button } from "../../ui/controls";
import { Quiet } from "./AccountsPanel";
import { EntityRow } from "./EntityRow";
import { CopyButton, SectionTitle } from "./bits";
import { hasGeo, placeName, type Dossier } from "./dossier";
import { WorldDots } from "./WorldDots";

const PRECISION: Record<NonNullable<GeoPoint["precision"]>, string> = {
  exact: "Exact position",
  city: "City",
  region: "Region",
  country: "Country",
};

function coords(g: GeoPoint): string {
  return `${g.lat.toFixed(5)}, ${g.lon.toFixed(5)}`;
}

export const PlacesPanel = memo(function PlacesPanel({
  d,
  width,
  selectedId,
  onSelect,
}: {
  d: Dossier;
  width: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const setView = useApp((s) => s.setView);
  if (!d.places.length) {
    return (
      <Quiet>
        No places yet. Profile location fields, IP addresses, phone prefixes and GPS tags in photos all add places. Drop a photo on the board to read its position.
      </Quiet>
    );
  }
  const mapped = d.places.filter(hasGeo);
  const showOnGlobe = (e: Entity) => {
    onSelect(e.id);
    setView("globe");
  };

  return (
    <div className="flex flex-col gap-8">
      {mapped.length > 0 && width > 0 && <WorldDots width={Math.max(280, width - 64)} places={mapped} selectedId={selectedId} onSelect={onSelect} />}
      <section>
        <SectionTitle count={d.places.length}>Every place in this case</SectionTitle>
        <div className="-mx-2 flex flex-col">
          {d.places.map((p, i) => (
            <motion.div
              key={p.id}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ type: "spring", stiffness: 420, damping: 32, delay: Math.min(i, 14) * 0.03 }}
            >
              <EntityRow
                entity={p}
                selected={p.id === selectedId}
                onSelect={onSelect}
                copy={false}
                sub={
                  <span className="flex min-w-0 items-center gap-2">
                    {p.type !== "location" && <span className="text-ink-2">{placeName(p)}</span>}
                    {hasGeo(p) && p.geo.precision && (
                      <span
                        className={cn(
                          "flex-none rounded-[5px] border px-1 text-micro",
                          p.geo.precision === "exact" ? "border-[rgba(255,107,98,.4)] text-alarm" : "border-wire-hi text-ink-2"
                        )}
                      >
                        {PRECISION[p.geo.precision]}
                      </span>
                    )}
                    {hasGeo(p) ? <span className="ident truncate">{coords(p.geo)}</span> : <span>No coordinates</span>}
                    <span className="truncate">{p.type === "location" ? (p.method ?? p.source) : `from the ${TYPE_META[p.type].one.toLowerCase()}`}</span>
                  </span>
                }
                actions={
                  <span className="flex items-center gap-0.5">
                    {hasGeo(p) && (
                      <CopyButton value={coords(p.geo)} what="coordinates" className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100" />
                    )}
                    {hasGeo(p) && (
                      <Button
                        size="sm"
                        tone="quiet"
                        icon={GlobeHemisphereWest}
                        onClick={(e) => {
                          e.stopPropagation();
                          showOnGlobe(p);
                        }}
                      >
                        Show on globe
                      </Button>
                    )}
                  </span>
                }
              />
            </motion.div>
          ))}
        </div>
      </section>
    </div>
  );
});
