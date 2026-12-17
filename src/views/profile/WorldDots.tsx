// A flat dotted world for the Places tab. The land is drawn once into a small
// equirectangular mask; each frame of the map then lays an even screen-space
// lattice over it and keeps the dots that land on land, so the dots line up with
// the dot field used elsewhere instead of bunching toward the poles.

import { memo, useEffect, useMemo, useRef } from "react";
import { motion } from "motion/react";
import { geoEquirectangular, geoNaturalEarth1, geoPath } from "d3-geo";
import { feature } from "topojson-client";
import type { Topology } from "topojson-specification";
import landTopo from "world-atlas/land-110m.json";
import type { Entity } from "../../engine/types";
import { isAlarm } from "../../lib/entity";
import { hasGeo, placeName } from "./dossier";

const MASK_W = 720;
const MASK_H = 360;
let mask: Uint8ClampedArray | null = null;

function landMask(): Uint8ClampedArray | null {
  if (mask) return mask;
  const c = document.createElement("canvas");
  c.width = MASK_W;
  c.height = MASK_H;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  const topo = landTopo as unknown as Topology;
  const land = feature(topo, topo.objects.land);
  const proj = geoEquirectangular()
    .scale(MASK_W / (2 * Math.PI))
    .translate([MASK_W / 2, MASK_H / 2]);
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  geoPath(proj, ctx)(land);
  ctx.fill();
  mask = ctx.getImageData(0, 0, MASK_W, MASK_H).data;
  return mask;
}

function onLand(m: Uint8ClampedArray, lon: number, lat: number): boolean {
  const x = Math.floor(((lon + 180) / 360) * MASK_W);
  const y = Math.floor(((90 - lat) / 180) * MASK_H);
  if (x < 0 || y < 0 || x >= MASK_W || y >= MASK_H) return false;
  return m[(y * MASK_W + x) * 4 + 3] > 120;
}

const STEP = 6;
const MAX_LABELS = 12;
const LABEL_MAX_W = 180;

export const WorldDots = memo(function WorldDots({
  width,
  places,
  selectedId,
  onSelect,
}: {
  width: number;
  places: Entity[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const height = Math.round(Math.min(330, Math.max(200, width * 0.44)));
  const canvas = useRef<HTMLCanvasElement>(null);
  const projection = useMemo(
    () =>
      geoNaturalEarth1().fitExtent(
        [
          [8, 8],
          [width - 8, height + 26],
        ],
        { type: "Sphere" }
      ),
    [width, height]
  );

  useEffect(() => {
    const el = canvas.current;
    const m = landMask();
    if (!el || !m || width < 10) return;
    const dpr = window.devicePixelRatio || 1;
    el.width = Math.round(width * dpr);
    el.height = Math.round(height * dpr);
    const ctx = el.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "#3a3a3a";
    for (let y = STEP / 2; y < height; y += STEP) {
      for (let x = STEP / 2; x < width; x += STEP) {
        const ll = projection.invert?.([x, y]);
        if (!ll || !Number.isFinite(ll[0]) || !Number.isFinite(ll[1])) continue;
        // invert() happily answers outside the sphere; round-trip to reject those
        const back = projection(ll);
        if (!back || Math.abs(back[0] - x) > 0.5 || Math.abs(back[1] - y) > 0.5) continue;
        if (!onLand(m, ll[0], ll[1])) continue;
        ctx.fillRect(x - 1, y - 1, 2, 2);
      }
    }
  }, [projection, width, height]);

  // quiet pins first so a lit pin on the same spot is drawn on top
  const rank = (e: Entity) => (e.id === selectedId ? 3 : isAlarm(e) ? 2 : e.confidence === "confirmed" ? 1 : 0);
  const pins: { e: Entity; x: number; y: number }[] = [];
  for (const p of [...places].sort((a, b) => rank(a) - rank(b))) {
    if (!hasGeo(p)) continue;
    const xy = projection([p.geo.lon, p.geo.lat]);
    if (xy && Number.isFinite(xy[0]) && Number.isFinite(xy[1])) pins.push({ e: p, x: xy[0], y: xy[1] });
  }

  // Labels are placed most important first (selected, alarming, confirmed) and a
  // label that would collide with one already placed is left off; that pin still
  // names itself on hover. Each label goes on the side with more room.
  const labels = new Map<string, { left: boolean; lx: number; ly: number }>();
  const boxes: { x0: number; y0: number; x1: number; y1: number }[] = [];
  for (const p of [...pins].reverse()) {
    if (labels.size >= MAX_LABELS) break;
    const left = p.x > width - 190;
    const lx = left ? p.x - 26 : p.x + 26;
    const ly = p.y - 22;
    const w = Math.min(LABEL_MAX_W, placeName(p.e).length * 6.6 + 18);
    const box = { x0: left ? lx - w : lx, y0: ly - 13, x1: left ? lx : lx + w, y1: ly + 13 };
    if (box.y0 < 0 || boxes.some((b) => box.x0 < b.x1 + 4 && box.x1 + 4 > b.x0 && box.y0 < b.y1 && box.y1 > b.y0)) continue;
    boxes.push(box);
    labels.set(p.e.id, { left, lx, ly });
  }

  return (
    <div className="relative overflow-hidden rounded-panel border border-wire bg-ground" style={{ height }}>
      <canvas ref={canvas} style={{ width, height }} className="block" aria-hidden="true" />
      {/* the list under the map carries the same places for keyboard and screen readers */}
      <svg width={width} height={height} className="absolute inset-0 overflow-visible" aria-hidden="true">
        {pins.map((p, i) => {
          const sel = p.e.id === selectedId;
          const alarm = isAlarm(p.e);
          const label = labels.get(p.e.id);
          const fill = sel ? "var(--mint)" : alarm ? "var(--alarm)" : p.e.confidence === "confirmed" ? "var(--mint-2)" : "var(--ground)";
          const stroke = sel ? "var(--mint)" : alarm ? "var(--alarm)" : p.e.confidence === "confirmed" ? "var(--mint-2)" : "var(--ink-2)";
          return (
            <motion.g
              key={p.e.id}
              initial={{ opacity: 0, scale: 0.2 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ type: "spring", stiffness: 420, damping: 22, delay: 0.2 + Math.min(i, 16) * 0.05 }}
              style={{ transformOrigin: `${p.x}px ${p.y}px`, cursor: "pointer" }}
              onClick={() => onSelect(p.e.id)}
            >
              <title>{placeName(p.e)}</title>
              {sel && <circle cx={p.x} cy={p.y} r={14} fill="none" stroke="var(--mint-line)" />}
              {label && (
                <>
                  <path
                    d={`M ${p.x} ${p.y} L ${p.x} ${label.ly + 0.5} L ${label.lx} ${label.ly + 0.5}`}
                    fill="none"
                    stroke={sel ? "var(--mint-line)" : "var(--wire-hi)"}
                  />
                  <foreignObject x={label.left ? label.lx - LABEL_MAX_W : label.lx} y={label.ly - 12} width={LABEL_MAX_W} height={24} className="overflow-visible">
                    <div className={label.left ? "flex justify-end" : "flex"}>
                      <span
                        className="max-w-full truncate whitespace-nowrap rounded-[7px] border px-2 py-[3px] text-small"
                        style={{
                          background: "rgba(19,19,19,.92)",
                          borderColor: sel ? "var(--mint-line)" : alarm ? "rgba(255,107,98,.45)" : "var(--wire-hi)",
                          color: sel ? "var(--mint)" : "var(--ink)",
                        }}
                      >
                        {placeName(p.e)}
                      </span>
                    </div>
                  </foreignObject>
                </>
              )}
              <rect x={p.x - 4.5} y={p.y - 4.5} width={9} height={9} rx={2.2} fill={fill} stroke={stroke} strokeWidth={1.2} />
            </motion.g>
          );
        })}
      </svg>
    </div>
  );
});
