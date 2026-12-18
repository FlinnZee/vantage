import { memo, useEffect, useState } from "react";
import { Panel, ViewportPortal, useInternalNode, useReactFlow } from "@xyflow/react";
import { LineSegment } from "@phosphor-icons/react";
import { truncateMiddle } from "../../lib/format";
import { useApp } from "../../store/app";
import { Kbd } from "../../ui/controls";
import type { XY } from "./layout";

/**
 * Drawing a link by hand: a line from the card it starts at to the pointer, and a line of
 * help at the bottom. The board ends it on the next card clicked, a click on the board or Esc.
 */
function LinkDraftView({ from }: { from: string }) {
  const rf = useReactFlow();
  const node = useInternalNode(from);
  const label = useApp((s) => s.doc.entities[from]?.label ?? "");
  const [at, setAt] = useState<XY | null>(null);

  useEffect(() => {
    const move = (e: PointerEvent) => setAt(rf.screenToFlowPosition({ x: e.clientX, y: e.clientY }));
    window.addEventListener("pointermove", move);
    return () => window.removeEventListener("pointermove", move);
  }, [rf]);

  const w = node?.measured.width ?? 0;
  const h = node?.measured.height ?? 0;
  const p = node?.internals.positionAbsolute;
  const start = p ? { x: p.x + w / 2, y: p.y + h / 2 } : null;

  return (
    <>
      {start && at && (
        <ViewportPortal>
          <svg className="link-draft" style={{ position: "absolute", left: 0, top: 0, overflow: "visible", pointerEvents: "none" }} width={1} height={1} aria-hidden>
            <line x1={start.x} y1={start.y} x2={at.x} y2={at.y} />
            <rect x={at.x - 3} y={at.y - 3} width={6} height={6} rx={1.5} />
          </svg>
        </ViewportPortal>
      )}
      <Panel position="bottom-center" className="!mb-16">
        <div role="status" className="flex items-center gap-2.5 rounded-tile px-3 py-2 text-small text-ink-2 floating">
          <LineSegment size={14} className="text-mint" />
          <span>
            Pick the card to link <span className="text-ink">{truncateMiddle(label, 36)}</span> to
          </span>
          <span className="flex items-center gap-1 text-ink-3">
            <Kbd>Esc</Kbd> stops
          </span>
        </div>
      </Panel>
    </>
  );
}

export const LinkDraft = memo(LinkDraftView);
