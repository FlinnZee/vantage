// The card a tile opens on hover, focus or tap: what it is, how it was found,
// how far to trust it, and what needs a look.

import { useLayoutEffect, useRef, useState } from "react";
import type { Entity } from "@app/engine/types";
import { TYPE_META } from "@app/lib/entity";
import { cn } from "@app/lib/cn";
import { LEADS, methodLine, sourceName } from "../data/demo";
import { ConfidenceBadge } from "../ui/Badge";
import { SevPill } from "../ui/SevPill";
import { TypeTile } from "../ui/Tile";

const IDENT = new Set(["email", "username", "domain", "ip"]);

interface Props {
  e: Entity;
  /** the tile's button; the card is placed from where it is drawn, tilt and all */
  tile: HTMLElement;
  /** the board's container, which the card is positioned in */
  host: HTMLElement;
  showFindings: boolean;
}

export function TileCard({ e, tile, host, showFindings }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; below: boolean } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const zone = host.getBoundingClientRect();
    const face = (tile.querySelector(".hb-face") ?? tile).getBoundingClientRect();
    const name = tile.querySelector(".hb-label")?.getBoundingClientRect();
    // the card never covers the tile or its name
    const top = Math.min(face.top, name?.top ?? Infinity) - zone.top;
    const bottom = Math.max(face.bottom, name?.bottom ?? -Infinity) - zone.top;
    const cx = face.left + face.width / 2 - zone.left;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const gap = 10;
    const below = top - gap - h < 8;
    setPos({
      left: Math.max(8, Math.min(zone.width - w - 8, cx - w / 2)),
      top: below ? bottom + gap : top - gap - h,
      below,
    });
  }, [tile, host, e.label, showFindings]);

  const lead = LEADS.has(e.label);
  const tone = e.seed ? "seed" : undefined;
  return (
    <div
      ref={ref}
      className="hb-card floating"
      data-tone={tone}
      data-below={pos?.below || undefined}
      style={pos ? { left: pos.left, top: pos.top } : { left: 0, top: 0, visibility: "hidden" }}
      aria-hidden
    >
      <div className="hb-card-head">
        <TypeTile type={e.type} size={24} state={e.seed ? "seed" : "idle"} />
        <span className="hb-card-kind">{TYPE_META[e.type].one}</span>
        {!e.seed && <ConfidenceBadge value={e.confidence} compact />}
      </div>
      <div className={cn("hb-card-label", IDENT.has(e.type) && "ident")}>{e.label}</div>
      {e.seed ? (
        <p className="hb-card-line">What you searched</p>
      ) : (
        <>
          {e.method && <p className="hb-card-line">{methodLine(e.method)}</p>}
          {e.source && <p className="hb-card-line hb-card-src">Found by {sourceName(e.source)}</p>}
        </>
      )}
      {showFindings && e.findings?.length ? (
        <ul className="hb-card-findings">
          {e.findings.map((f) => (
            <li key={f.label}>
              <SevPill value={f.severity} />
              <span>
                {f.label} {f.value}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {lead && <p className="hb-card-lead">A lead nobody has followed yet. In the app, click its square to follow it.</p>}
    </div>
  );
}
