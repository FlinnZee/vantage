// The architecture as a flat drawing, for phones, tablets, reduced motion and
// browsers without WebGL. Drawn top-down in the board's language: tiles, 1px
// wires, joints, a dashed line for this computer and one lit path.

import { useEffect, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { useStore } from "../lib/store";
import { useMedia } from "../lib/motion";
import { draw } from "../motion/play";
import { onReveal } from "../motion/reveal";
import { disarm, useArm } from "../motion/useArm";
import { LABELS } from "./privacyCopy";

type Box = [x: number, y: number, w: number, h: number];
type Pt = [x: number, y: number];

interface Label {
  id: keyof typeof LABELS;
  at: Pt;
  /** width in drawing units */
  w: number;
  align?: "right";
  /** "bottom": the label ends at its anchor instead of starting there */
  anchor?: "bottom";
  /** shown only with this route */
  only?: "tor";
}

interface Layout {
  w: number;
  h: number;
  boundary: Box;
  window: Box;
  engine: Box;
  offline: Box[];
  route: Box;
  hops: Box[];
  panel: Box[];
  lit: number;
  /** GitHub, where the engine asks for the latest release, by the same route */
  update: Box;
  /** the update check's wire, from the route to GitHub */
  updateWire: [Pt, Pt];
  /** the window's own wire, which stops on the boundary */
  stop: [Pt, Pt];
  labels: Label[];
}

const grid = (x0: number, y0: number, cols: number, rows: number, size: number, gap: number): Box[] =>
  Array.from({ length: cols * rows }, (_, i) => [x0 + (i % cols) * (size + gap), y0 + Math.floor(i / cols) * (size + gap), size, size]);

const WIDE: Layout = {
  w: 880,
  h: 400,
  boundary: [40, 56, 400, 328],
  window: [76, 116, 170, 116],
  engine: [292, 128, 92, 92],
  offline: [
    [276, 290, 26, 26],
    [310, 290, 26, 26],
    [344, 290, 26, 26],
    [378, 290, 26, 26],
  ],
  route: [492, 146, 56, 56],
  hops: [
    [574, 150, 22, 22],
    [608, 206, 22, 22],
    [642, 160, 22, 22],
  ],
  panel: grid(704, 118, 6, 3, 21, 7),
  // the first source in the middle row, so the lit path never crosses another one
  lit: 6,
  update: [505, 290, 30, 30],
  updateWire: [
    [520, 202],
    [520, 290],
  ],
  stop: [
    [210, 116],
    [210, 56],
  ],
  labels: [
    { id: "boundary", at: [50, 34], w: 120 },
    { id: "window", at: [76, 246], w: 176 },
    { id: "engine", at: [276, 66], w: 156 },
    { id: "offline", at: [276, 326], w: 150 },
    { id: "route", at: [470, 136], w: 170, anchor: "bottom" },
    { id: "hops", at: [574, 236], w: 110, only: "tor" },
    { id: "update", at: [546, 290], w: 230 },
    { id: "online", at: [704, 214], w: 160 },
  ],
};

const TALL: Layout = {
  w: 340,
  h: 824,
  boundary: [12, 24, 316, 460],
  window: [32, 52, 176, 112],
  engine: [150, 254, 88, 88],
  offline: [
    [40, 376, 26, 26],
    [74, 376, 26, 26],
    [108, 376, 26, 26],
    [142, 376, 26, 26],
  ],
  route: [166, 524, 56, 56],
  hops: [
    [150, 598, 20, 20],
    [214, 612, 20, 20],
    [176, 634, 20, 20],
  ],
  panel: grid(40, 680, 6, 3, 30, 14),
  // a source in the top row, so the lit path never crosses another one
  lit: 3,
  update: [40, 539, 26, 26],
  updateWire: [
    [166, 552],
    [66, 552],
  ],
  stop: [
    [208, 108],
    [328, 108],
  ],
  labels: [
    { id: "boundary", at: [318, 4], w: 120, align: "right" },
    { id: "window", at: [32, 176], w: 156 },
    { id: "engine", at: [32, 256], w: 108 },
    { id: "offline", at: [40, 414], w: 140 },
    { id: "route", at: [236, 530], w: 100 },
    { id: "hops", at: [240, 640], w: 96, only: "tor" },
    { id: "update", at: [12, 572], w: 128 },
    { id: "online", at: [40, 800], w: 280 },
  ],
};

const centre = (b: Box): Pt => [b[0] + b[2] / 2, b[1] + b[3] / 2];

type Part = "window" | "engine" | "offline" | "route" | "hop" | "online" | "update";

function Tile({ b, lit, dashed, part, children }: { b: Box; lit?: boolean; dashed?: boolean; part: Part; children?: ReactNode }) {
  const r = b[2] > 60 ? 14 : Math.max(5, b[2] * 0.24);
  return (
    <g className="af-tile" data-lit={lit || undefined} data-dashed={dashed || undefined} data-part={part}>
      <rect x={b[0]} y={b[1]} width={b[2]} height={b[3]} rx={r} />
      {children}
    </g>
  );
}

export function ArchFallback() {
  const tor = useStore((s) => s.route) === "tor";
  const tall = useMedia("(max-width: 639px)");
  const L = tall ? TALL : WIDE;
  const [ex, ey, ew, eh] = L.engine;
  const [wx, wy, ww, wh] = L.window;
  const [rx, ry, rw, rh] = L.route;
  // one lookup: out of the window, through the engine and the route, to one source
  const flow: Pt[] = tall
    ? [
        [ex + ew / 2, wy + wh],
        [ex + ew / 2, ey],
        [ex + ew / 2, ey + eh],
        [rx + rw / 2, ry],
        [rx + rw / 2, ry + rh],
      ]
    : [
        [wx + ww, ey + eh / 2],
        [ex, ey + eh / 2],
        [ex + ew, ey + eh / 2],
        [rx, ry + rh / 2],
        [rx + rw, ry + rh / 2],
      ];
  const path: Pt[] = [...flow, ...(tor ? L.hops.map(centre) : []), centre(L.panel[L.lit])];
  // a packet on every stretch between two tiles
  const gaps = path.slice(0, -1).map((p, i) => [p, path[i + 1]] as const).filter((_, i) => i !== 1 && i !== 3);

  // once, in the order of the steps, as it comes into view (choreo.ts)
  const svg = useRef<SVGSVGElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const armed = useArm(box);
  const pathNow = useRef(path);
  pathNow.current = path;
  useEffect(() => {
    const el = svg.current;
    const wrap = box.current;
    if (!armed || !el || !wrap) return;
    let dead = false;
    const stop = onReveal(wrap, { rootMargin: "0px", threshold: 0.3, dwell: 150 }, () =>
      import("./choreo").then(({ drawFlat }) => {
        if (dead) return;
        drawFlat(el, pathNow.current);
        disarm(wrap);
      }),
    );
    return () => {
      dead = true;
      stop();
    };
  }, [armed]);

  // a new route lights itself out from the window again
  const first = useRef(true);
  useLayoutEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    draw(svg.current?.querySelector(".af-lit"), 0, 400);
  }, [tor]);

  return (
    <div className="af" style={{ aspectRatio: `${L.w} / ${L.h}` } as CSSProperties} ref={box}>
      <svg
        ref={svg}
        viewBox={`0 0 ${L.w} ${L.h}`}
        role="img"
        aria-label="How Vantage is built: the window and the lookup engine run on this computer. The engine answers only the window and sends each lookup through your route to the sources that answer it. The window itself reaches nothing outside this computer: even the update check to GitHub is sent by the engine, through your route, and you can switch it off."
      >
        {/* the dashed edge of this computer, drawn round through a mask so its dashes stay put */}
        <mask id="af-edge" maskUnits="userSpaceOnUse">
          <rect className="af-mask draw" pathLength={1} x={L.boundary[0]} y={L.boundary[1]} width={L.boundary[2]} height={L.boundary[3]} rx={18} />
        </mask>
        <rect className="af-boundary" mask="url(#af-edge)" x={L.boundary[0]} y={L.boundary[1]} width={L.boundary[2]} height={L.boundary[3]} rx={18} />
        {/* the window's own wire stops at the edge of this computer */}
        <line className="af-dash" x1={L.stop[0][0]} y1={L.stop[0][1]} x2={L.stop[1][0]} y2={L.stop[1][1]} />
        <rect className="af-joint" x={L.stop[1][0] - 4} y={L.stop[1][1] - 4} width={8} height={8} rx={2} />
        {/* the update check: the engine asks GitHub, by the same route */}
        <line className="af-dash" x1={L.updateWire[0][0]} y1={L.updateWire[0][1]} x2={L.updateWire[1][0]} y2={L.updateWire[1][1]} />
        <Tile b={L.update} dashed part="update" />
        {/* the offline sources answer the engine only */}
        {L.offline.map((b, i) => (
          <line key={i} className="af-wire" x1={centre(b)[0]} y1={b[1]} x2={centre(L.engine)[0]} y2={centre(L.engine)[1]} />
        ))}
        {/* the lit path of one lookup */}
        <polyline className="af-lit draw" pathLength={1} points={path.map((p) => p.join(",")).join(" ")} />
        {gaps.map(([p, q], i) => (
          <rect key={i} className="af-pkt" x={(p[0] + q[0]) / 2 - 3} y={(p[1] + q[1]) / 2 - 3} width={6} height={6} rx={1.5} />
        ))}
        {/* the window, with its board */}
        <Tile b={L.window} part="window">
          <line className="af-strip" x1={wx} y1={wy + 18} x2={wx + ww} y2={wy + 18} />
          <rect className="af-seed" x={wx + ww * 0.3 - 7} y={wy + wh * 0.58 - 7} width={14} height={14} rx={3.5} />
          {[
            [0.12, 0.42],
            [0.14, 0.78],
            [0.55, 0.4],
            [0.62, 0.78],
            [0.82, 0.52],
            [0.42, 0.86],
          ].map(([fx, fy], i) => (
            <g key={i}>
              <line className="af-wire" x1={wx + ww * 0.3} y1={wy + wh * 0.58} x2={wx + ww * fx} y2={wy + wh * fy} />
              <rect className="af-mini" x={wx + ww * fx - 5} y={wy + wh * fy - 5} width={10} height={10} rx={2.5} />
            </g>
          ))}
        </Tile>
        <Tile b={L.engine} lit part="engine">
          <rect className="af-chip" x={ex + ew * 0.3} y={ey + eh * 0.3} width={ew * 0.4} height={eh * 0.4} rx={4} />
        </Tile>
        {L.offline.map((b, i) => (
          <Tile key={i} b={b} part="offline" />
        ))}
        <Tile b={L.route} part="route">
          <path className="af-route" d={`M${rx + 14} ${ry + 40} C ${rx + rw / 2} ${ry + 40}, ${rx + rw / 2} ${ry + 16}, ${rx + 42} ${ry + 16}`} />
        </Tile>
        {tor && L.hops.map((b, i) => <Tile key={i} b={b} part="hop" />)}
        {L.panel.map((b, i) => (
          <Tile key={i} b={b} lit={i === L.lit} part="online" />
        ))}
      </svg>
      {L.labels
        .filter((l) => !l.only || (l.only === "tor") === tor)
        .map((l) => (
        <p
          key={l.id}
          className="anno af-label"
          data-id={l.id}
          data-align={l.align}
          data-anchor={l.anchor}
          style={{ left: `${(l.at[0] / L.w) * 100}%`, top: `${(l.at[1] / L.h) * 100}%`, width: `${(l.w / L.w) * 100}%` }}
        >
          {LABELS[l.id](tor)}
        </p>
      ))}
    </div>
  );
}
