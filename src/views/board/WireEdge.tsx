import { memo, useState } from "react";
import { EdgeLabelRenderer, useInternalNode, useViewportStore, type EdgeProps, type InternalNode } from "@xyflow/react";
import { cn } from "../../lib/cn";
import { takeFreshEdge, useBoardUI } from "./boardStore";
import { LOD_ZOOM, type WireEdgeT } from "./types";

const JOINT = 5;
const GAP = 3;

interface Box {
  cx: number;
  cy: number;
  hw: number;
  hh: number;
}

function boxOf(n: InternalNode | undefined, fx: number, fy: number): Box {
  const w = n?.measured.width ?? 0;
  const h = n?.measured.height ?? 0;
  if (!n || !w || !h) return { cx: fx, cy: fy, hw: 0, hh: 0 };
  const p = n.internals.positionAbsolute;
  return { cx: p.x + w / 2, cy: p.y + h / 2, hw: w / 2, hh: h / 2 };
}

/** How far along a centre-to-centre line it leaves a box, as a fraction of the line. */
function exitAt(b: Box, dx: number, dy: number): number {
  if (!b.hw && !b.hh) return 0;
  const tx = dx ? (b.hw + GAP) / Math.abs(dx) : Infinity;
  const ty = dy ? (b.hh + GAP) / Math.abs(dy) : Infinity;
  return Math.min(tx, ty);
}

/**
 * A 1px straight wire from card to card. The line is clipped at the card edges so
 * the midpoint joint always sits on the visible part, between the two cards.
 */
function WireEdgeView({ id, source, target, sourceX, sourceY, targetX, targetY, data }: EdgeProps<WireEdgeT>) {
  const s = boxOf(useInternalNode(source), sourceX, sourceY);
  const t = boxOf(useInternalNode(target), targetX, targetY);
  const lit = useBoardUI((st) => st.sel != null && (st.sel === source || st.sel === target));
  const dim = useBoardUI((st) => {
    if (st.focus) return st.focus.has(source) && st.focus.has(target) ? 0 : 2;
    return st.sel != null && st.sel !== source && st.sel !== target ? 1 : 0;
  });
  const [fresh] = useState(() => takeFreshEdge(id));
  const [hover, setHover] = useState(false);
  const manual = !!data?.manual;
  const far = useViewportStore((st) => st.transform[2] < LOD_ZOOM);

  const dx = t.cx - s.cx;
  const dy = t.cy - s.cy;
  const a = exitAt(s, dx, dy);
  const b = 1 - exitAt(t, -dx, -dy);
  if (b - a <= 0.001) return null; // the cards overlap: nothing to draw between them

  const x1 = s.cx + dx * a;
  const y1 = s.cy + dy * a;
  const x2 = s.cx + dx * b;
  const y2 = s.cy + dy * b;
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const d = `M${x1},${y1}L${x2},${y2}`;
  const label = data?.label;
  // a link someone drew carries the words they gave it; up close they stay on show
  const showLabel = !!label && (hover || (manual && !far && label !== "linked by hand"));

  return (
    <>
      <g
        className={cn("wire", fresh && "wire-new")}
        data-hand={manual || undefined}
        data-lit={lit || undefined}
        data-hover={hover || undefined}
        data-dim={dim === 2 ? "hard" : dim === 1 ? "soft" : undefined}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
      >
        <path d={d} className="wire-hit" />
        {manual ? <path d={d} className="wire-path wire-hand" /> : <path d={d} className="wire-path" pathLength={1} />}
        <rect x={mx - JOINT / 2} y={my - JOINT / 2} width={JOINT} height={JOINT} rx={1.2} className="wire-joint" />
      </g>
      {showLabel && (
        <EdgeLabelRenderer>
          <div
            className={cn("wire-label rounded-chip px-2 py-[3px] text-small floating", manual ? "text-ink" : "text-ink-2")}
            style={{ transformOrigin: "0 0", transform: `translate(${mx}px, ${my}px) scale(calc(1 / var(--z, 1))) translate(-50%, calc(-100% - 10px))` }}
          >
            {label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export const WireEdge = memo(WireEdgeView);
