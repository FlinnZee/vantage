import { useEffect, useRef, useState } from "react";
import cytoscape, { Core, ElementDefinition } from "cytoscape";
import { useGraph } from "../store/graph";
import { ENTITY_COLOR } from "../lib/entityStyle";
import type { Entity } from "../engine/types";

function buildElements(entities: Entity[], edges: { id: string; source: string; target: string; label?: string }[]): ElementDefinition[] {
  const nodes: ElementDefinition[] = entities.map((e) => ({
    data: {
      id: e.id,
      label: e.label,
      etype: e.type,
      color: ENTITY_COLOR[e.type],
      seed: e.seed ? 1 : 0,
      findings: e.findings?.length ?? 0,
    },
  }));
  const links: ElementDefinition[] = edges.map((ed) => ({
    data: { id: ed.id, source: ed.source, target: ed.target, label: ed.label ?? "" },
  }));
  return [...nodes, ...links];
}

// radial tree: seed at center, direct hits on the first ring, each hit's own
// children fanning out past it — the ctv.gg sub-cluster look.
function runLayout(cy: Core) {
  const hasSeed = cy.getElementById("seed").nonempty();
  const opts = {
    name: "breadthfirst",
    circle: true,
    roots: hasSeed ? ["#seed"] : undefined,
    spacingFactor: 1.35,
    avoidOverlap: true,
    animate: true,
    animationDuration: 520,
    animationEasing: "ease-out-cubic",
  } as cytoscape.BreadthFirstLayoutOptions;
  cy.layout(opts).run();
}

export default function GraphCanvas() {
  const containerRef = useRef<HTMLDivElement>(null);
  const cyRef = useRef<Core | null>(null);
  const entities = useGraph((s) => s.entities);
  const edges = useGraph((s) => s.edges);
  const select = useGraph((s) => s.select);
  const expand = useGraph((s) => s.expand);
  const selectedId = useGraph((s) => s.selectedId);
  const runImage = useGraph((s) => s.runImage);
  const [menu, setMenu] = useState<{ x: number; y: number; id: string; label: string } | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const zoomBy = (f: number) => {
    const cy = cyRef.current;
    if (!cy) return;
    cy.zoom({ level: cy.zoom() * f, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } });
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const file = Array.from(e.dataTransfer.files).find((f) => f.type.startsWith("image/"));
    if (file) runImage(file);
  };

  // init once
  useEffect(() => {
    if (!containerRef.current) return;
    const cy = cytoscape({
      container: containerRef.current,
      wheelSensitivity: 0.25,
      minZoom: 0.1,
      maxZoom: 3,
      style: [
        {
          selector: "node",
          style: {
            "background-color": "data(color)",
            width: 12,
            height: 12,
            label: "data(label)",
            color: "#7f8884",
            "font-size": 8,
            "font-family": "Geist, Inter, system-ui, sans-serif",
            "text-margin-y": -5,
            "min-zoomed-font-size": 5,
            "text-max-width": "110px",
            "text-wrap": "ellipsis",
            "overlay-opacity": 0,
            "transition-property": "background-color, width, height, border-width",
            "transition-duration": 150,
          },
        },
        { selector: 'node[etype = "breach"]', style: { width: 18, height: 18, color: "#c98a90" } },
        { selector: 'node[etype = "location"]', style: { width: 17, height: 17 } },
        { selector: 'node[etype = "org"]', style: { width: 17, height: 17 } },
        { selector: 'node[etype = "email"]', style: { width: 16, height: 16, color: "#8fb8a3" } },
        { selector: 'node[etype = "person"]', style: { width: 16, height: 16 } },
        {
          selector: 'node[seed = 1]',
          style: {
            width: 30,
            height: 30,
            "background-color": "#5bffab",
            "border-width": 10,
            "border-color": "#5bffab",
            "border-opacity": 0.18,
            color: "#e8ece9",
            "font-size": 13,
            "font-weight": 600,
            "text-margin-y": -12,
            "z-index": 100,
          },
        },
        {
          selector: 'node[findings > 0]',
          style: {
            "border-width": 6,
            "border-color": "#ff4d5e",
            "border-opacity": 0.3,
          },
        },
        {
          selector: "node:selected",
          style: {
            "border-width": 8,
            "border-color": "#5bffab",
            "border-opacity": 0.5,
            width: 20,
            height: 20,
          },
        },
        {
          selector: "edge",
          style: {
            width: 1,
            "line-color": "rgba(255,255,255,0.10)",
            "curve-style": "bezier",
            "target-arrow-shape": "none",
            "overlay-opacity": 0,
          },
        },
        {
          selector: "edge:selected",
          style: { "line-color": "rgba(91,255,171,0.5)", width: 1.5 },
        },
        {
          selector: ".dim",
          style: { opacity: 0.12 },
        },
        {
          selector: ".hl",
          style: { opacity: 1, "line-color": "rgba(91,255,171,0.6)" },
        },
      ],
    });
    cyRef.current = cy;

    cy.on("tap", "node", (evt) => {
      select(evt.target.id());
      setMenu(null);
    });
    cy.on("tap", (evt) => {
      if (evt.target === cy) {
        select(null);
        setMenu(null);
      }
    });
    cy.on("cxttap", "node", (evt) => {
      const pos = evt.renderedPosition;
      setMenu({ x: pos.x, y: pos.y, id: evt.target.id(), label: evt.target.data("label") });
    });
    cy.on("mouseover", "node", (evt) => {
      const n = evt.target;
      cy.elements().addClass("dim");
      n.removeClass("dim");
      n.neighborhood().removeClass("dim").addClass("hl");
      n.connectedEdges().removeClass("dim").addClass("hl");
    });
    cy.on("mouseout", "node", () => {
      cy.elements().removeClass("dim").removeClass("hl");
    });

    const onFit = () => cy.fit(undefined, 60);
    const onRelayout = () => {
      runLayout(cy);
      setTimeout(() => cy.fit(undefined, 60), 560);
    };
    window.addEventListener("vantage:fit", onFit);
    window.addEventListener("vantage:relayout", onRelayout);

    return () => {
      window.removeEventListener("vantage:fit", onFit);
      window.removeEventListener("vantage:relayout", onRelayout);
      cy.destroy();
      cyRef.current = null;
    };
  }, [select]);

  // sync elements + radial layout on data change
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;
    cy.elements().remove();
    cy.add(buildElements(entities, edges));
    if (entities.length === 0) return;
    runLayout(cy);
    setTimeout(() => cy.fit(undefined, 60), 560);
  }, [entities, edges]);

  // reflect external selection
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;
    cy.nodes().unselect();
    if (selectedId) {
      const n = cy.getElementById(selectedId);
      if (n.nonempty()) n.select();
    }
  }, [selectedId]);

  return (
    <div
      className="relative h-full w-full"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={onDrop}
    >
      <div ref={containerRef} className="h-full w-full" />

      {/* zoom controls */}
      <div className="absolute bottom-3 right-3 z-50 flex flex-col gap-1.5">
        <ZoomBtn onClick={() => zoomBy(1.3)} label="Zoom in">+</ZoomBtn>
        <ZoomBtn onClick={() => zoomBy(0.77)} label="Zoom out">&minus;</ZoomBtn>
        <ZoomBtn onClick={() => cyRef.current?.fit(undefined, 60)} label="Fit">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 9V5a1 1 0 0 1 1-1h4M20 9V5a1 1 0 0 0-1-1h-4M4 15v4a1 1 0 0 0 1 1h4M20 15v4a1 1 0 0 1-1 1h-4" />
          </svg>
        </ZoomBtn>
      </div>

      {/* drag-drop geoint hint */}
      {dragOver && (
        <div className="pointer-events-none absolute inset-3 z-40 flex items-center justify-center rounded-2xl border-2 border-dashed border-accent/50 bg-accent/[0.04] backdrop-blur-sm">
          <div className="glass-strong rounded-2xl px-5 py-3.5 text-[13px] text-accent">
            Drop image — extract EXIF GPS &amp; camera
          </div>
        </div>
      )}

      {menu && (
        <div
          className="glass-strong absolute z-50 min-w-[180px] rounded-xl p-1.5 text-sm shadow-neu"
          style={{ left: menu.x + 6, top: menu.y + 6 }}
          onMouseLeave={() => setMenu(null)}
        >
          <div className="truncate px-2.5 py-1.5 text-xs text-ink-faint">{menu.label}</div>
          <button
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-ink transition-colors hover:bg-white/5"
            onClick={() => {
              expand(menu.id);
              setMenu(null);
            }}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-accent dot-glow" />
            Run transforms — expand
          </button>
          <button
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-ink transition-colors hover:bg-white/5"
            onClick={() => {
              select(menu.id);
              setMenu(null);
            }}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-ink-faint" />
            Inspect details
          </button>
        </div>
      )}
    </div>
  );
}

function ZoomBtn({
  children,
  onClick,
  label,
}: {
  children: React.ReactNode;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      onClick={onClick}
      aria-label={label}
      className="neu flex h-8 w-8 items-center justify-center rounded-xl text-[16px] text-ink-dim transition-all hover:text-accent"
    >
      {children}
    </button>
  );
}
