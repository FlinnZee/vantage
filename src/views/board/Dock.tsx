import { memo } from "react";
import { Panel, useReactFlow, useViewportStore } from "@xyflow/react";
import { ArrowsClockwise, CornersOut, Crosshair, MagnifyingGlass, Minus, Plus } from "@phosphor-icons/react";
import { IconButton, Tip } from "../../ui/controls";
import { openFind, useBoardUI } from "./boardStore";

const ZOOM_MS = { duration: 260 };

/** Zoom, fit, tidy and focus, stacked in the bottom-left corner. */
function DockView({ onFit, onTidy, empty }: { onFit: () => void; onTidy: () => void; empty: boolean }) {
  const rf = useReactFlow();
  const zoom = useViewportStore((s) => Math.round(s.transform[2] * 100));
  const focusMode = useBoardUI((s) => s.focusMode);
  const finding = useBoardUI((s) => s.find.open);

  return (
    <Panel position="bottom-left" className="!m-3.5">
      <div className="flex flex-col items-center gap-0.5 rounded-[14px] p-1 floating" role="toolbar" aria-label="Board view" aria-orientation="vertical" data-tour="dock">
        <IconButton icon={Plus} label="Zoom in" hint="+" tipSide="right" size={30} onClick={() => void rf.zoomIn(ZOOM_MS)} />
        <Tip label="Back to 100%" side="right">
          <button
            type="button"
            aria-label={`Zoom ${zoom}%. Reset to 100%`}
            onClick={() => void rf.zoomTo(1, ZOOM_MS)}
            className="h-5 w-[30px] rounded-[6px] text-[10px] font-[560] tabular-nums text-ink-3 transition-colors hover:bg-plate-hi hover:text-ink"
          >
            {zoom}%
          </button>
        </Tip>
        <IconButton icon={Minus} label="Zoom out" hint="-" tipSide="right" size={30} onClick={() => void rf.zoomOut(ZOOM_MS)} />
        <span className="my-1 h-px w-5 bg-wire" />
        <IconButton icon={CornersOut} label="Fit to screen" hint="F" tipSide="right" size={30} disabled={empty} onClick={onFit} />
        <IconButton icon={ArrowsClockwise} label="Tidy the layout" tipSide="right" size={30} disabled={empty} onClick={onTidy} />
        <span className="my-1 h-px w-5 bg-wire" />
        <IconButton
          icon={MagnifyingGlass}
          label={finding ? "Close the find bar" : "Find on this board"}
          hint="Ctrl F"
          tipSide="right"
          size={30}
          active={finding}
          onClick={() => (finding ? useBoardUI.setState({ find: { open: false, query: "", types: [] }, hits: null }) : openFind())}
        />
        <div className="relative">
          <IconButton
            icon={Crosshair}
            label={focusMode ? "Focus mode is on: only what touches the selection stays lit" : "Focus mode: dim what does not touch the selection"}
            tipSide="right"
            size={30}
            active={focusMode}
            onClick={() => useBoardUI.setState((s) => ({ focusMode: !s.focusMode }))}
          />
          {focusMode && <span className="joint pointer-events-none absolute right-[3px] top-[3px]" data-state="done" style={{ width: 5, height: 5 }} />}
        </div>
      </div>
    </Panel>
  );
}

export const Dock = memo(DockView);
