import "@xyflow/react/dist/base.css";
import "./board.css";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Background,
  BackgroundVariant,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type EdgeTypes,
  type NodeTypes,
  type OnNodeDrag,
  type OnNodesChange,
  type OnSelectionChangeFunc,
  type Viewport,
} from "@xyflow/react";
import { ImageSquare } from "@phosphor-icons/react";
import { detectKind } from "../../lib/detect";
import type { Entity } from "../../engine/types";
import { SEVERITY_RANK } from "../../engine/types";
import { canPivot, isAlarm, topSeverity } from "../../lib/entity";
import { useApp } from "../../store/app";
import { promptAsk } from "../../ui/ask";
import { ContextMenu, type MenuEntry } from "../../ui/overlays";
import { entityMenu, imageMenu, noteMenu, paneMenu, removeFromCase, selectionMenu, copyText } from "./actions";
import { clearFresh, markFresh, NO_LABELS, useBoardUI } from "./boardStore";
import { Dock } from "./Dock";
import { EntityNode, farLabelText, farTileSize } from "./EntityNode";
import { ImageNode } from "./ImageNode";
import { ALWAYS, placeLabels, sameLabels, type LabelItem } from "./labels";
import { layoutMissing, type XY } from "./layout";
import { NoteNode, noteFarText } from "./NoteNode";
import { isPhoto, readPhoto } from "./photos";
import { SearchHub, type LaunchInfo } from "./SearchHub";
import { SearchPill, type SearchPillHandle } from "./SearchPill";
import { SelectionBar } from "./SelectionBar";
import { LOD_ZOOM, type BoardNode, type EntityNodeT, type ImageNodeT, type NoteNodeT, type WireEdgeT } from "./types";
import { WireEdge } from "./WireEdge";

const nodeTypes: NodeTypes = { entity: EntityNode, note: NoteNode, image: ImageNode };
const edgeTypes: EdgeTypes = { wire: WireEdge };
const NODE_ORIGIN: [number, number] = [0.5, 0.5];
const PRO = { hideAttribution: true };
const MULTI_KEYS = ["Control", "Meta"];
const MINI_SIZE = { width: 176, height: 116 };
const ARIA = { "node.a11yDescription.default": "Press Enter to select, then use the arrow keys to move it." };
const SPAWN_MS = 560;
const STAGGER_MS = 22;
const STAGGER_MAX = 340;
const FIT_THROTTLE_MS = 700;
const PILL_SPACE = 56;
// positions are saved once the board has been still this long, and at least this often while it is not
const PERSIST_MS = 240;
const PERSIST_MAX_MS = 500;

// where each case was last looked at, so coming back to the board does not jump
const viewports = new Map<string, Viewport>();

/** An underdamped spring, normalised to land on 1: overshoots a touch and settles. */
const springEase = (t: number) => 1 - Math.exp(-6.2 * t) * Math.cos(9.4 * t);
const viewEase = (t: number) => 1 - Math.pow(1 - t, 4);

const SIZE_GUESS: Record<string, [number, number]> = { entity: [220, 88], note: [236, 110], image: [216, 196] };
const LABEL_MS = 110;

// the overview uses the same severity tint as the nodes, a shade darker so it does not shout
const MINI_SEV: Record<string, string> = { critical: "#c4524b", high: "#c47843", medium: "#b49f52" };

function miniColor(n: BoardNode): string {
  if (n.type === "entity") {
    const e = n.data.entity;
    if (n.selected) return "#8fe3b0";
    if (e.seed) return "#c5fdda";
    if (isAlarm(e)) return MINI_SEV[topSeverity(e) ?? "high"] ?? MINI_SEV.high;
    return "#3a3a3a";
  }
  return n.type === "note" ? "#2c2c2c" : "#454545";
}

// seeds sit above their results, so a burst of new results slides out from underneath them
const seedZ = (e: Entity): number | undefined => (e.seed ? 1 : undefined);

const finite = (p: { x: number; y: number } | undefined): p is XY => !!p && Number.isFinite(p.x) && Number.isFinite(p.y);

/** How much a node's label deserves the space when labels compete for it. */
function labelPriority(e: Entity, degree: number, selected: boolean, pinned: boolean): number {
  if (selected) return ALWAYS * 2;
  if (e.seed) return ALWAYS;
  let p = 100 + Math.min(degree, 40) * 4;
  const sev = topSeverity(e);
  if (sev && SEVERITY_RANK[sev] >= SEVERITY_RANK.medium) p += 1000 + SEVERITY_RANK[sev] * 100;
  if (e.type === "person") p += 600;
  else if (e.type === "org" || e.type === "location") p += 300;
  if (pinned) p += 400;
  return p;
}

/** The nearest spot to `at` where a note-sized card would not cover anything already on the board. */
function clearSpotNear(at: XY, nodes: BoardNode[]): XY {
  const [w, h] = SIZE_GUESS.note;
  const hits = (p: XY) =>
    nodes.some((n) => {
      // zoomed out, nodes measure as small tiles; the note is read up close, among full cards
      const guess = SIZE_GUESS[n.type ?? "entity"] ?? SIZE_GUESS.entity;
      const nw = Math.max(n.measured?.width ?? 0, guess[0]);
      const nh = Math.max(n.measured?.height ?? 0, guess[1]);
      return Math.abs(n.position.x - p.x) < (nw + w) / 2 + 16 && Math.abs(n.position.y - p.y) < (nh + h) / 2 + 16;
    });
  if (!hits(at)) return at;
  // walk outward on a spiral until something is free
  for (let i = 1; i < 120; i++) {
    const a = i * 0.9;
    const r = 40 + i * 14;
    const p = { x: at.x + Math.cos(a) * r * 1.4, y: at.y + Math.sin(a) * r };
    if (!hits(p)) return p;
  }
  return at;
}

function typing(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
}

interface Tween {
  from: XY;
  to: XY;
  t0: number;
  dur: number;
}

interface Session {
  caseId: string;
  initialized: boolean;
  /** the last position this board wrote for (or read from) each node */
  known: Map<string, XY>;
  /** placed automatically this session and never dragged, so the layout may tidy them */
  loose: Set<string>;
  parentOf: Map<string, string>;
  edgeIds: Set<string>;
  /** where a node that arrives with a stored position should fly in from (a dropped photo's location) */
  hints: Map<string, XY>;
  /** fit the whole board as results stream in (set when a search starts from the hub) */
  fitArmed: boolean;
  /** the person moved the view since the latest run started; stop following new results */
  userMoved: boolean;
  /** the hub already showed the seed card; let the real one appear without a second pop */
  quietSeed: boolean;
  seenRuns: Set<string>;
  lastFit: number;
  /** the case had no entities the last time the board looked */
  empty: boolean;
}

function newSession(caseId: string): Session {
  return {
    caseId,
    initialized: false,
    known: new Map(),
    loose: new Set(),
    parentOf: new Map(),
    edgeIds: new Set(),
    hints: new Map(),
    fitArmed: false,
    userMoved: false,
    quietSeed: false,
    seenRuns: new Set(),
    lastFit: 0,
    empty: true,
  };
}

export default function Board() {
  return (
    <ReactFlowProvider>
      <BoardCanvas />
    </ReactFlowProvider>
  );
}

function BoardCanvas() {
  const rf = useReactFlow<BoardNode, WireEdgeT>();
  const wrap = useRef<HTMLDivElement>(null);
  const pill = useRef<SearchPillHandle>(null);

  const caseId = useApp((s) => s.doc.id);
  const entities = useApp((s) => s.doc.entities);
  const docEdges = useApp((s) => s.doc.edges);
  const positions = useApp((s) => s.doc.positions);
  const notes = useApp((s) => s.doc.notes);
  const images = useApp((s) => s.doc.images);
  const pinned = useApp((s) => s.doc.pinned);
  const seedId = useApp((s) => s.doc.seedId);
  const selectedId = useApp((s) => s.selectedId);
  const fitTick = useApp((s) => s.fitTick);
  const runs = useApp((s) => s.runs);
  const reduceMotion = useApp((s) => s.prefs.reduceMotion);
  const autoLayout = useApp((s) => s.prefs.autoLayout);
  const focusMode = useBoardUI((s) => s.focusMode);

  const [nodes, setNodes] = useState<BoardNode[]>([]);
  // coming back to a case: start the very first frame where it was left
  const [mountViewport] = useState(() => viewports.get(useApp.getState().doc.id));
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null);
  const [dropping, setDropping] = useState(false);
  // the overview map only earns its corner when part of the board is out of sight
  const [overview, setOverview] = useState(false);

  const nodesRef = useRef(nodes);
  const session = useRef<Session>(newSession(""));
  const pendingPos = useRef<Record<string, XY>>({});
  const persistTimer = useRef<number | undefined>(undefined);
  const pendingSince = useRef<number | undefined>(undefined);
  const tweens = useRef(new Map<string, Tween>());
  const raf = useRef(0);
  const boardSel = useRef<string | null>(null);
  const zRaf = useRef(0);
  /** the pointer drag in progress; `ids` is everything it moves, alt-dragged children included */
  const drag = useRef<{ id: string; last: XY; lastT: number; tilt: number; start: XY; kids: Map<string, XY>; ids: Set<string> } | null>(null);
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;

  const entityCount = useMemo(() => Object.keys(entities).length, [entities]);

  // ---------- edges ----------
  const edgeCache = useRef(new Map<string, WireEdgeT>());
  const edgeList = useMemo(() => {
    const cache = edgeCache.current;
    const next = new Map<string, WireEdgeT>();
    const make = (id: string, source: string, target: string, label?: string) => {
      const prev = cache.get(id);
      const e: WireEdgeT =
        prev && prev.source === source && prev.target === target && prev.data?.label === label
          ? prev
          : { id, source, target, type: "wire", data: { label }, selectable: false, focusable: false };
      next.set(id, e);
    };
    // an imported case can carry links to things it no longer has; there is nothing to draw for those
    for (const ed of Object.values(docEdges)) if (entities[ed.source] && entities[ed.target]) make(ed.id, ed.source, ed.target, ed.label);
    for (const img of Object.values(images)) if (img.locationId && entities[img.locationId]) make(`${img.id}>${img.locationId}`, img.id, img.locationId, "GPS position");
    edgeCache.current = next;
    return [...next.values()];
  }, [docEdges, images, entities]);

  // ---------- motion: spawn and move tweens ----------
  const tick = useRef<(now: number) => void>(() => {});
  tick.current = (now: number) => {
    const map = tweens.current;
    const pos = new Map<string, XY>();
    for (const [id, t] of map) {
      const k = (now - t.t0) / t.dur;
      if (k <= 0) pos.set(id, t.from);
      else if (k >= 1) {
        pos.set(id, t.to);
        map.delete(id);
      } else {
        const e = springEase(k);
        pos.set(id, { x: t.from.x + (t.to.x - t.from.x) * e, y: t.from.y + (t.to.y - t.from.y) * e });
      }
    }
    if (pos.size) setNodes((nds) => nds.map((n) => (pos.has(n.id) ? { ...n, position: pos.get(n.id)! } : n)));
    raf.current = map.size ? requestAnimationFrame((t) => tick.current(t)) : 0;
  };

  const startTweens = useCallback((list: { id: string; from: XY; to: XY; delay: number }[]) => {
    if (!list.length) return;
    const now = performance.now();
    for (const t of list) tweens.current.set(t.id, { from: t.from, to: t.to, t0: now + t.delay, dur: SPAWN_MS });
    if (!raf.current) raf.current = requestAnimationFrame((t) => tick.current(t));
  }, []);

  // ---------- persistence ----------
  /** Write the positions still waiting to the case this board is showing, now. */
  const flushPositions = useCallback(() => {
    window.clearTimeout(persistTimer.current);
    persistTimer.current = undefined;
    pendingSince.current = undefined;
    const batch = pendingPos.current;
    pendingPos.current = {};
    // named rather than left to the store: on a case switch the store has already moved on
    const caseId = session.current.caseId;
    if (caseId) useApp.getState().setPositions(batch, caseId);
  }, []);

  /**
   * Remember where nodes are and save it soon. Results streaming in keep pushing the save back,
   * so it also goes out at least every PERSIST_MAX_MS. `now` saves at once, for things the person placed.
   */
  const persist = useCallback(
    (upd: Record<string, XY>, now = false) => {
      const ids = Object.keys(upd);
      if (!ids.length) return;
      for (const id of ids) session.current.known.set(id, upd[id]);
      Object.assign(pendingPos.current, upd);
      if (now) {
        flushPositions();
        return;
      }
      const t = performance.now();
      pendingSince.current ??= t;
      window.clearTimeout(persistTimer.current);
      persistTimer.current = window.setTimeout(flushPositions, Math.max(0, Math.min(PERSIST_MS, pendingSince.current + PERSIST_MAX_MS - t)));
    },
    [flushPositions]
  );

  useEffect(
    () => () => {
      // reset the handles as well: StrictMode remounts with these same refs, and a stale
      // handle would make the next caller believe a frame or a save is still on its way
      cancelAnimationFrame(raf.current);
      raf.current = 0;
      cancelAnimationFrame(zRaf.current);
      lastZ.current = "";
      flushPositions();
      useBoardUI.setState({ sel: null, multi: false, focus: null, runs: {}, drag: null, dragging: false, labels: NO_LABELS });
    },
    [flushPositions]
  );

  // ---------- labels when zoomed out ----------
  const degree = useMemo(() => {
    const m = new Map<string, number>();
    for (const ed of edgeList) {
      m.set(ed.source, (m.get(ed.source) ?? 0) + 1);
      m.set(ed.target, (m.get(ed.target) ?? 0) + 1);
    }
    return m;
  }, [edgeList]);
  const degreeRef = useRef(degree);
  degreeRef.current = degree;

  const labelTimer = useRef<number | undefined>(undefined);
  const layoutLabels = useCallback(() => {
    labelTimer.current = undefined;
    const z = rf.getZoom();
    const ui = useBoardUI.getState();
    if (z >= LOD_ZOOM) {
      if (ui.labels.size) useBoardUI.setState({ labels: NO_LABELS });
      return;
    }
    const app = useApp.getState();
    const pins = new Set(app.doc.pinned);
    const items: LabelItem[] = [];
    for (const n of nodesRef.current) {
      // lay labels out for where nodes are heading, not where a spawn animation has them right now
      const at = tweens.current.get(n.id)?.to ?? n.position;
      if (n.type === "entity") {
        const e = n.data.entity;
        const sel = n.id === app.selectedId || !!n.selected;
        items.push({
          id: n.id,
          x: at.x,
          y: at.y,
          tile: farTileSize(e),
          text: farLabelText(e),
          priority: labelPriority(e, degreeRef.current.get(n.id) ?? 0, sel, pins.has(n.id)),
          strong: !!e.seed,
          // run joints, or the action bar of the selection, already take the space above
          busyAbove: sel || !!ui.runs[n.id],
        });
      } else if (n.type === "note") {
        items.push({ id: n.id, x: at.x, y: at.y, tile: 46, text: noteFarText(n.data.note.text ?? ""), priority: 450 });
      } else {
        items.push({ id: n.id, x: at.x, y: at.y, tile: 56, text: n.data.image.name ?? "", priority: 450 });
      }
    }
    const next = placeLabels(items, z);
    if (!sameLabels(ui.labels, next)) useBoardUI.setState({ labels: next });
  }, [rf]);

  /** Re-run the label layout soon. Calls in between are folded into one. */
  const queueLabels = useCallback(() => {
    if (labelTimer.current == null) labelTimer.current = window.setTimeout(layoutLabels, LABEL_MS);
  }, [layoutLabels]);
  useEffect(
    () => () => {
      window.clearTimeout(labelTimer.current);
      labelTimer.current = undefined;
    },
    []
  );

  // ---------- viewport ----------
  // labels and tiles read the zoom from a CSS variable; stepping it keeps style recalculation rare while zooming
  const lastZ = useRef("");
  const writeZoom = useCallback((z: number) => {
    const v = String(Math.round(z * 40) / 40);
    if (v === lastZ.current) return;
    lastZ.current = v;
    cancelAnimationFrame(zRaf.current);
    zRaf.current = requestAnimationFrame(() => {
      const el = wrap.current;
      if (!el) return;
      el.style.setProperty("--z", v);
      // far enough out that ordinary labels are noise; seeds and findings keep theirs
      el.dataset.tiny = z < 0.26 ? "1" : "";
    });
  }, []);

  /** Bring a set of nodes (or everything) into view. `gentle` only ever zooms out to include them. */
  const fitTo = useCallback(
    (ids: string[] | null, opts: { duration?: number; maxZoom?: number; gentle?: boolean } = {}) => {
      const el = wrap.current;
      if (!el) return;
      const W = el.clientWidth;
      const H = el.clientHeight;
      if (!W || !H) return;
      const want = ids ? new Set(ids) : null;
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const n of nodesRef.current) {
        if (want && !want.has(n.id)) continue;
        const p = tweens.current.get(n.id)?.to ?? n.position;
        const guess = SIZE_GUESS[n.type ?? "entity"] ?? SIZE_GUESS.entity;
        const w = n.measured?.width ?? guess[0];
        const h = n.measured?.height ?? guess[1];
        x0 = Math.min(x0, p.x - w / 2);
        y0 = Math.min(y0, p.y - h / 2);
        x1 = Math.max(x1, p.x + w / 2);
        y1 = Math.max(y1, p.y + h / 2 + 22); // room for labels and run joints under a node
      }
      if (!Number.isFinite(x0)) return;
      const vp = rf.getViewport();
      const topSpace = entityCount ? PILL_SPACE : 0;
      if (opts.gentle) {
        const vx0 = -vp.x / vp.zoom;
        const vy0 = (topSpace - vp.y) / vp.zoom;
        const vx1 = vx0 + W / vp.zoom;
        const vy1 = (H - vp.y) / vp.zoom;
        const m = 24 / vp.zoom;
        if (x0 >= vx0 + m && y0 >= vy0 + m && x1 <= vx1 - m && y1 <= vy1 - m) return;
        x0 = Math.min(x0, vx0);
        y0 = Math.min(y0, vy0);
        x1 = Math.max(x1, vx1);
        y1 = Math.max(y1, vy1);
      }
      const pad = 56;
      const zoom = Math.max(0.15, Math.min((W - pad * 2) / (x1 - x0), (H - pad * 2 - topSpace) / (y1 - y0), opts.maxZoom ?? 1.05));
      const cx = (x0 + x1) / 2;
      const cy = (y0 + y1) / 2;
      session.current.lastFit = performance.now();
      void rf.setViewport({ x: W / 2 - cx * zoom, y: (H + topSpace) / 2 - cy * zoom, zoom }, { duration: reduceMotion ? 0 : (opts.duration ?? 600), ease: viewEase });
    },
    [rf, entityCount, reduceMotion]
  );

  const fitLater = useRef<number | undefined>(undefined);
  const scheduleFit = useCallback(
    (ids: string[] | null, gentle: boolean) => {
      window.clearTimeout(fitLater.current);
      const wait = Math.max(0, FIT_THROTTLE_MS - (performance.now() - session.current.lastFit));
      fitLater.current = window.setTimeout(() => fitTo(ids, { duration: 720, gentle }), wait + 30);
    },
    [fitTo]
  );
  useEffect(() => () => window.clearTimeout(fitLater.current), []);

  // ---------- doc -> board ----------
  useLayoutEffect(() => {
    // StrictMode replays this with the first, empty state after the layout below has already
    // filled the ref; the layout is the only thing that empties the board, and it sets the ref itself
    if (nodes.length || !nodesRef.current.length) nodesRef.current = nodes;
  }, [nodes]);

  useLayoutEffect(() => {
    let ses = session.current;
    const switched = ses.caseId !== caseId;
    if (switched) {
      // what is still waiting belongs to the case being left, so it goes there before the session moves on
      flushPositions();
      ses = session.current = newSession(caseId);
      tweens.current.clear();
      clearFresh();
    }
    // xyflow drops a drag without a word when the node in hand goes away (removed, or the case
    // switched); forget it too, or the nodes it held would never be laid out or saved by key again
    if (drag.current && (switched || (!entities[drag.current.id] && !notes[drag.current.id] && !images[drag.current.id]))) {
      drag.current = null;
      useBoardUI.setState({ dragging: false, drag: null });
    }
    // the person has these in hand: they stay under the pointer and go wherever they are dropped
    const held = drag.current?.ids;
    const first = !ses.initialized;
    const calm = first || reduceMotion;
    const prev = switched ? new Map<string, BoardNode>() : new Map(nodesRef.current.map((n) => [n.id, n]));
    const outSet = new Set(edgeList.map((e) => e.source));
    const pinSet = new Set(pinned);
    const current = (id: string): XY | undefined => prev.get(id)?.position;
    const heading = (id: string): XY | undefined => tweens.current.get(id)?.to ?? current(id);

    // 1. where everything is, or is already heading
    const placed = new Map<string, XY>();
    const missing: string[] = [];
    const moves: { id: string; to: XY }[] = [];
    const isNew = new Set<string>();
    for (const e of Object.values(entities)) {
      const id = e.id;
      const docPos = finite(positions[id]) ? positions[id] : undefined;
      const pend = pendingPos.current[id];
      if (prev.has(id)) {
        const k = ses.known.get(id);
        if (held?.has(id)) placed.set(id, current(id)!);
        else if (pend) placed.set(id, pend);
        else if (docPos && (!k || k.x !== docPos.x || k.y !== docPos.y)) {
          // moved by something other than this board (undo, another view)
          moves.push({ id, to: docPos });
          ses.known.set(id, docPos);
          ses.loose.delete(id);
          placed.set(id, docPos);
        } else if (!docPos && k) {
          // positions were cleared: the person asked for a tidy layout
          ses.known.delete(id);
          ses.loose.delete(id);
          missing.push(id);
        } else placed.set(id, heading(id)!);
      } else {
        isNew.add(id);
        if (docPos) {
          placed.set(id, docPos);
          ses.known.set(id, docPos);
        } else missing.push(id);
      }
    }
    const kinds = new Map<string, "note" | "image">();
    for (const n of Object.values(notes)) {
      placed.set(n.id, { x: n.x, y: n.y });
      kinds.set(n.id, "note");
    }
    for (const img of Object.values(images)) {
      placed.set(img.id, { x: img.x, y: img.y });
      kinds.set(img.id, "image");
    }

    // 2. spots for everything new
    const { targets, parents } = missing.length
      ? layoutMissing({ entities, edges: Object.values(docEdges), seedId, placed, loose: ses.loose, parentOf: ses.parentOf, missing, relax: autoLayout, kinds })
      : { targets: new Map<string, XY>(), parents: new Map<string, string>() };

    // new results grow out of the node that found them
    const origins = new Map<string, XY>();
    const originOf = (id: string, guard = 0): XY => {
      const known = origins.get(id);
      if (known) return known;
      const par = parents.get(id);
      let o: XY;
      if (par && isNew.has(par) && guard < 12) o = originOf(par, guard + 1);
      else if (par) o = current(par) ?? placed.get(par) ?? targets.get(par) ?? targets.get(id)!;
      else o = ses.hints.get(id) ?? targets.get(id) ?? placed.get(id)!;
      origins.set(id, o);
      return o;
    };

    const tw: { id: string; from: XY; to: XY; delay: number }[] = [];
    const start = new Map<string, XY>();
    let order = 0;
    for (const [id, to] of targets) {
      const par = parents.get(id);
      if (par) ses.parentOf.set(id, par);
      ses.loose.add(id);
      if (isNew.has(id)) {
        const from = calm ? to : originOf(id);
        start.set(id, from);
        if (!calm) tw.push({ id, from, to, delay: Math.min(order++ * STAGGER_MS, STAGGER_MAX) });
      } else {
        const from = current(id) ?? to;
        if (calm) start.set(id, to);
        else tw.push({ id, from, to, delay: 0 });
      }
    }
    for (const m of moves) {
      if (calm) start.set(m.id, m.to);
      else tw.push({ id: m.id, from: current(m.id) ?? m.to, to: m.to, delay: 0 });
    }
    for (const id of isNew) {
      const hint = ses.hints.get(id);
      if (!targets.has(id) && hint) {
        ses.hints.delete(id);
        if (!calm) {
          start.set(id, hint);
          tw.push({ id, from: hint, to: placed.get(id)!, delay: 160 });
        }
      }
    }

    // 3. the node list, reusing every node object that did not change
    const fresh: string[] = [];
    const next: BoardNode[] = [];
    for (const e of Object.values(entities)) {
      const id = e.id;
      const lead = canPivot(e) && !outSet.has(id);
      const pin = pinSet.has(id);
      const p = prev.get(id);
      if (p && p.type === "entity") {
        const d = p.data;
        let n: EntityNodeT = d.entity === e && d.lead === lead && d.pinned === pin ? p : { ...p, data: { entity: e, lead, pinned: pin }, zIndex: seedZ(e) };
        if (calm && start.has(id)) n = { ...n, position: start.get(id)! };
        next.push(n);
      } else {
        const position = start.get(id) ?? targets.get(id) ?? placed.get(id) ?? { x: 0, y: 0 };
        next.push({ id, type: "entity", position, data: { entity: e, lead, pinned: pin }, selected: id === selectedRef.current, deletable: false, zIndex: seedZ(e) });
        if (!calm) {
          if (e.seed && ses.quietSeed) ses.quietSeed = false;
          else fresh.push(id);
        }
      }
    }
    for (const note of Object.values(notes)) {
      const p = prev.get(note.id);
      const k = ses.known.get(note.id);
      const pos = { x: note.x, y: note.y };
      ses.known.set(note.id, pos);
      if (p && p.type === "note") {
        let n: NoteNodeT = p.data.note === note ? p : { ...p, data: { note, caseId } };
        if (!k || k.x !== pos.x || k.y !== pos.y) n = { ...n, position: pos };
        next.push(n);
      } else {
        next.push({ id: note.id, type: "note", position: pos, data: { note, caseId }, deletable: false });
        if (!calm) fresh.push(note.id);
      }
    }
    for (const img of Object.values(images)) {
      const p = prev.get(img.id);
      const k = ses.known.get(img.id);
      const pos = { x: img.x, y: img.y };
      ses.known.set(img.id, pos);
      if (p && p.type === "image") {
        let n: ImageNodeT = p.data.image === img ? p : { ...p, data: { image: img } };
        if (!k || k.x !== pos.x || k.y !== pos.y) n = { ...n, position: pos };
        next.push(n);
      } else {
        next.push({ id: img.id, type: "image", position: pos, data: { image: img }, deletable: false });
        if (!calm) fresh.push(img.id);
      }
    }

    const freshEdges: string[] = [];
    for (const ed of edgeList) {
      if (!ses.edgeIds.has(ed.id)) {
        ses.edgeIds.add(ed.id);
        if (!calm) freshEdges.push(ed.id);
      }
    }
    markFresh(fresh, freshEdges);

    for (const id of tweens.current.keys()) if (!entities[id] && !notes[id] && !images[id]) tweens.current.delete(id);

    // prev is empty after a case switch, so an empty case would look unchanged and keep the old cards
    const same = !switched && next.length === prev.size && next.every((n) => prev.get(n.id) === n);
    if (!same) {
      nodesRef.current = next;
      setNodes(next);
    }
    startTweens(tw);
    const upd: Record<string, XY> = {};
    for (const [id, p] of targets) upd[id] = p;
    persist(upd);

    // 4. keep the work in view
    const wasEmpty = ses.empty;
    ses.empty = !Object.keys(entities).length;
    if (first) {
      ses.initialized = true;
      const saved = viewports.get(caseId);
      const el = wrap.current;
      // on the board's first render xyflow has not set up its pan and zoom yet and would drop the call
      const place = (vp: Viewport) => (rf.viewportInitialized ? void rf.setViewport(vp) : requestAnimationFrame(() => void rf.setViewport(vp)));
      if (saved) {
        place(saved);
        writeZoom(saved.zoom);
      } else if (next.length) {
        requestAnimationFrame(() => fitTo(null, { duration: 0 }));
      } else if (el) {
        place({ x: el.clientWidth / 2, y: el.clientHeight / 2, zoom: 1 });
        writeZoom(1);
      }
    } else if (wasEmpty && !ses.empty && !ses.fitArmed) {
      // the board was empty and things came back without a search (undo, an import, a hand-added entity)
      scheduleFit(null, false);
    } else if (targets.size && !ses.userMoved) {
      if (ses.fitArmed && Object.keys(entities).length > 1) scheduleFit(null, false);
      else {
        const around = new Set<string>();
        for (const id of targets.keys()) {
          around.add(id);
          const par = parents.get(id);
          if (par) around.add(par);
        }
        scheduleFit([...around], true);
      }
    }
  }, [caseId, entities, docEdges, edgeList, positions, notes, images, pinned, seedId, autoLayout, reduceMotion, rf, fitTo, scheduleFit, startTweens, persist, flushPositions, writeZoom]);

  // fit when the store asks for it (case opened, layout tidied)
  const lastFitTick = useRef(fitTick);
  useEffect(() => {
    if (fitTick === lastFitTick.current) return;
    lastFitTick.current = fitTick;
    const t = window.setTimeout(() => fitTo(null, { duration: 650 }), 60);
    return () => window.clearTimeout(t);
  }, [fitTick, fitTo]);

  // ---------- selection ----------
  useEffect(() => {
    useBoardUI.setState({ sel: selectedId });
    const external = selectedId !== boardSel.current;
    setNodes((nds) => {
      if (!selectedId) {
        // cleared from outside (Escape, another view): clear everything; cleared by clicking a note: keep the note
        const drop = (n: BoardNode) => n.selected && (external || n.type === "entity");
        return nds.some(drop) ? nds.map((n) => (drop(n) ? { ...n, selected: false } : n)) : nds;
      }
      const target = nds.find((n) => n.id === selectedId);
      if (!target || target.selected) return nds;
      return nds.map((n) => (n.id === selectedId ? { ...n, selected: true } : n.selected ? { ...n, selected: false } : n));
    });
    // picked somewhere else (palette, inspector, another view): make sure it is on screen
    if (selectedId && external) {
      const t = window.setTimeout(() => fitTo([selectedId], { gentle: true, duration: 500 }), 40);
      boardSel.current = selectedId;
      return () => window.clearTimeout(t);
    }
    boardSel.current = selectedId;
  }, [selectedId, fitTo]);

  const pick = useCallback((id: string | null) => {
    boardSel.current = id;
    useApp.getState().select(id);
  }, []);

  useEffect(() => {
    if (!focusMode || !selectedId) {
      useBoardUI.setState({ focus: null });
      return;
    }
    const set = new Set([selectedId]);
    for (const ed of edgeList) {
      if (ed.source === selectedId) set.add(ed.target);
      if (ed.target === selectedId) set.add(ed.source);
    }
    useBoardUI.setState({ focus: set });
  }, [focusMode, selectedId, edgeList]);

  // ---------- live runs ----------
  useEffect(() => {
    const ses = session.current;
    const out: Record<string, string[]> = {};
    let anyRunning = false;
    for (const r of Object.values(runs)) {
      if (r.caseId !== caseId || r.status !== "running") continue;
      anyRunning = true;
      if (!ses.seenRuns.has(r.id)) {
        ses.seenRuns.add(r.id);
        ses.userMoved = false;
      }
      const srcs = Object.values(r.sources);
      if (!srcs.length && r.entityId) (out[r.entityId] ??= []).push("running");
      for (const s of srcs) (out[s.entity_id] ??= []).push(s.state);
    }
    if (!anyRunning) {
      ses.fitArmed = false;
      ses.quietSeed = false;
    }
    const sig: Record<string, string> = {};
    for (const [k, v] of Object.entries(out)) sig[k] = v.join(",");
    const cur = useBoardUI.getState().runs;
    const ck = Object.keys(cur);
    if (ck.length !== Object.keys(sig).length || ck.some((k) => cur[k] !== sig[k])) useBoardUI.setState({ runs: sig });
  }, [runs, caseId]);

  // ---------- xyflow callbacks ----------
  /**
   * Keep spots the person chose by hand: entities are saved and no longer tidied by the layout,
   * notes and photos are moved in the case. `now` skips the save delay.
   */
  const placeByHand = useCallback(
    (all: Map<string, XY>, now: boolean) => {
      const ses = session.current;
      const s = useApp.getState();
      const ents: Record<string, XY> = {};
      for (const [id, p] of all) {
        ses.loose.delete(id);
        if (s.doc.entities[id]) ents[id] = p;
        else if (s.doc.notes[id]) {
          ses.known.set(id, p);
          s.updateNote(id, p, ses.caseId);
        } else if (s.doc.images[id]) {
          ses.known.set(id, p);
          s.updateImage(id, p, ses.caseId);
        }
      }
      persist(ents, now);
    },
    [persist]
  );

  const onNodesChange: OnNodesChange<BoardNode> = useCallback(
    (changes) => {
      // the arrow keys move selected nodes through here alone, with no drag events, as a settled
      // move; the last move of a pointer drag looks the same and is left to onNodeDragStop
      const keyed = new Map<string, XY>();
      const held = drag.current?.ids;
      for (const c of changes) {
        if (c.type === "position" && c.position && c.dragging === false && !held?.has(c.id)) keyed.set(c.id, { x: Math.round(c.position.x), y: Math.round(c.position.y) });
      }
      setNodes((nds) => changes.applyTo(nds));
      if (keyed.size) placeByHand(keyed, false);
    },
    [placeByHand]
  );

  const onSelectionChange: OnSelectionChangeFunc<BoardNode> = useCallback(
    ({ nodes: sel }) => {
      useBoardUI.setState({ multi: sel.length > 1 });
      const ents = sel.filter((n) => n.type === "entity");
      const cur = useApp.getState().selectedId;
      if (ents.length && !ents.some((n) => n.id === cur)) pick(ents[0].id);
    },
    [pick]
  );

  const onNodeClick = useCallback((_: ReactMouseEvent, node: BoardNode) => pick(node.type === "entity" ? node.id : null), [pick]);

  const onNodeDoubleClick = useCallback(
    (ev: ReactMouseEvent, node: BoardNode) => {
      if (typing(ev.target)) return;
      // notes and photos are read up close
      if (node.type !== "entity") return fitTo([node.id], { duration: 520, maxZoom: 1 });
      if (canPivot(node.data.entity)) useApp.getState().expand(node.id);
    },
    [fitTo]
  );

  const onPaneClick = useCallback(() => {
    setMenu(null);
    pick(null);
  }, [pick]);

  const onNodeDragStart: OnNodeDrag<BoardNode> = useCallback(
    (ev, node, dragged) => {
      const ids = new Set([node.id, ...dragged.map((n) => n.id)]);
      const kids = new Map<string, XY>();
      if (ev.altKey && node.type === "entity") {
        const moving = new Set(dragged.map((n) => n.id));
        const byId = new Map(nodesRef.current.map((n) => [n.id, n]));
        for (const ed of edgeList) {
          if (ed.source !== node.id || moving.has(ed.target)) continue;
          const k = byId.get(ed.target);
          if (k) {
            kids.set(k.id, { ...k.position });
            ids.add(k.id);
          }
        }
      }
      // from here on these are placed by hand: a batch arriving mid-drag must not tidy them away from the pointer
      for (const id of ids) {
        tweens.current.delete(id);
        session.current.loose.delete(id);
      }
      drag.current = { id: node.id, last: { ...node.position }, lastT: performance.now(), tilt: 0, start: { ...node.position }, kids, ids };
      useBoardUI.setState({ dragging: true, drag: { id: node.id, tilt: 0 } });
    },
    [edgeList]
  );

  const onNodeDrag: OnNodeDrag<BoardNode> = useCallback((_, node) => {
    const d = drag.current;
    if (!d || d.id !== node.id) return;
    const now = performance.now();
    const dt = Math.max(8, now - d.lastT);
    const vx = (node.position.x - d.last.x) / dt;
    // lean into the direction of travel, eased so it does not flicker
    const target = Math.max(-7, Math.min(7, vx * 9));
    d.tilt = d.tilt * 0.72 + target * 0.28;
    d.last = { ...node.position };
    d.lastT = now;
    const tilt = Math.round(d.tilt * 2) / 2;
    if (useBoardUI.getState().drag?.tilt !== tilt) useBoardUI.setState({ drag: { id: node.id, tilt } });
    if (d.kids.size) {
      const dx = node.position.x - d.start.x;
      const dy = node.position.y - d.start.y;
      setNodes((nds) => nds.map((n) => (d.kids.has(n.id) ? { ...n, position: { x: d.kids.get(n.id)!.x + dx, y: d.kids.get(n.id)!.y + dy } } : n)));
    }
  }, []);

  const onNodeDragStop: OnNodeDrag<BoardNode> = useCallback(
    (_, node, dragged) => {
      const d = drag.current;
      drag.current = null;
      useBoardUI.setState({ dragging: false, drag: null });
      const all = new Map<string, XY>();
      for (const n of dragged.length ? dragged : [node]) all.set(n.id, { x: Math.round(n.position.x), y: Math.round(n.position.y) });
      if (d?.kids.size) {
        const dx = node.position.x - d.start.x;
        const dy = node.position.y - d.start.y;
        for (const [id, p] of d.kids) all.set(id, { x: Math.round(p.x + dx), y: Math.round(p.y + dy) });
      }
      // the person's own placement is saved at once rather than after the save delay
      placeByHand(all, true);
    },
    [placeByHand]
  );

  const onMoveStart = useCallback((ev: MouseEvent | TouchEvent | null) => {
    if (ev) session.current.userMoved = true;
  }, []);
  const onMove = useCallback(
    (_: MouseEvent | TouchEvent | null, vp: Viewport) => {
      writeZoom(vp.zoom);
      if (vp.zoom < LOD_ZOOM || useBoardUI.getState().labels.size) queueLabels();
    },
    [writeZoom, queueLabels]
  );
  const checkOverview = useCallback(() => {
    const el = wrap.current;
    if (!el) return;
    const vp = rf.getViewport();
    const x0 = -vp.x / vp.zoom;
    const y0 = -vp.y / vp.zoom;
    const x1 = x0 + el.clientWidth / vp.zoom;
    const y1 = y0 + el.clientHeight / vp.zoom;
    setOverview(
      nodesRef.current.some((n) => {
        const p = tweens.current.get(n.id)?.to ?? n.position;
        return p.x < x0 || p.x > x1 || p.y < y0 || p.y > y1;
      })
    );
  }, [rf]);

  const onMoveEnd = useCallback(
    (_: MouseEvent | TouchEvent | null, vp: Viewport) => {
      viewports.set(session.current.caseId, vp);
      checkOverview();
    },
    [checkOverview]
  );

  useEffect(() => {
    const t = window.setTimeout(checkOverview, 900);
    return () => window.clearTimeout(t);
  }, [nodes.length, checkOverview]);

  // positions, selection, links and run state all change who gets the space
  const runSigs = useBoardUI((s) => s.runs);
  useEffect(() => {
    if (rf.getZoom() < LOD_ZOOM || useBoardUI.getState().labels.size) queueLabels();
  }, [nodes, selectedId, degree, runSigs, rf, queueLabels]);

  // ---------- commands ----------
  const centerFlow = useCallback((): XY => {
    const el = wrap.current;
    if (!el) return { x: 0, y: 0 };
    const r = el.getBoundingClientRect();
    return rf.screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
  }, [rf]);

  const addNoteAt = useCallback(
    (at: XY) => {
      const x = Math.round(at.x);
      const y = Math.round(at.y);
      const id = useApp.getState().addNote(x, y);
      markFresh([id], []);
      // a note is written up close: bring the camera in if the board is zoomed out
      if (rf.getZoom() < LOD_ZOOM) void rf.setCenter(x, y, { zoom: 1, duration: reduceMotion ? 0 : 520, ease: viewEase });
    },
    [rf, reduceMotion]
  );

  const addEntityAt = useCallback(
    async (at: XY) => {
      const v = await promptAsk({
        title: "Add something you already know",
        body: "An email, handle, name, phone, domain, IP or wallet. Vantage works out which it is.",
        confirmLabel: "Add to board",
      });
      if (!v) return;
      const id = useApp.getState().addEntity(detectKind(v), v, { x: Math.round(at.x), y: Math.round(at.y) });
      markFresh([id], []);
      pick(id);
    },
    [pick]
  );

  const focusOn = useCallback(
    (id: string) => {
      pick(id);
      useBoardUI.setState({ focusMode: true });
      const ids = [id];
      for (const ed of edgeList) {
        if (ed.source === id) ids.push(ed.target);
        if (ed.target === id) ids.push(ed.source);
      }
      window.setTimeout(() => fitTo(ids, { duration: 650, maxZoom: 1.1 }), 30);
    },
    [edgeList, fitTo, pick]
  );

  const tidy = useCallback(() => useApp.getState().resetLayout(), []);
  const fitAll = useCallback(() => fitTo(null, { duration: 600 }), [fitTo]);

  const selectedIds = useCallback(() => nodesRef.current.filter((n) => n.selected).map((n) => n.id), []);

  const onNodeContextMenu = useCallback(
    (ev: ReactMouseEvent, node: BoardNode) => {
      ev.preventDefault();
      const sel = selectedIds();
      if (sel.length > 1 && sel.includes(node.id)) {
        setMenu({ x: ev.clientX, y: ev.clientY, items: selectionMenu(sel, { expandMany: (ids) => ids.forEach((id) => useApp.getState().expand(id)) }) });
        return;
      }
      if (!node.selected) setNodes((nds) => nds.map((n) => (n.id === node.id ? { ...n, selected: true } : n.selected ? { ...n, selected: false } : n)));
      let items: MenuEntry[];
      if (node.type === "entity") {
        pick(node.id);
        items = entityMenu(node.data.entity, { focus: focusOn });
      } else if (node.type === "note") {
        pick(null);
        items = noteMenu(node.data.note);
      } else {
        pick(null);
        items = imageMenu(node.data.image, { showLocation: (id) => pick(id) });
      }
      setMenu({ x: ev.clientX, y: ev.clientY, items });
    },
    [focusOn, pick, selectedIds]
  );

  const onSelectionContextMenu = useCallback((ev: ReactMouseEvent, sel: BoardNode[]) => {
    ev.preventDefault();
    setMenu({
      x: ev.clientX,
      y: ev.clientY,
      items: selectionMenu(
        sel.map((n) => n.id),
        { expandMany: (ids) => ids.forEach((id) => useApp.getState().expand(id)) }
      ),
    });
  }, []);

  const onPaneContextMenu = useCallback(
    (ev: ReactMouseEvent | MouseEvent) => {
      ev.preventDefault();
      const at = rf.screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
      setMenu({
        x: ev.clientX,
        y: ev.clientY,
        items: paneMenu({ addNote: () => addNoteAt(at), addEntity: () => void addEntityAt(at), fit: fitAll, reset: tidy, empty: !nodesRef.current.length }),
      });
    },
    [rf, addNoteAt, addEntityAt, fitAll, tidy]
  );

  // ---------- keyboard ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typing(e.target) || e.defaultPrevented) return;
      if (document.querySelector('[aria-modal="true"], [role="menu"]')) return;
      const app = useApp.getState();
      if (app.paletteOpen || app.settingsOpen || app.onboarding.open) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && k === "a") {
        e.preventDefault();
        setNodes((nds) => nds.map((n) => (n.selected ? n : { ...n, selected: true })));
        return;
      }
      if (mod && k === "c") {
        const sel = window.getSelection()?.toString();
        const ent = app.selectedId ? app.doc.entities[app.selectedId] : undefined;
        if (!sel && ent) {
          e.preventDefault();
          void copyText(ent.value, "Copied to the clipboard");
        }
        return;
      }
      if (mod || e.altKey) return;
      switch (e.key) {
        case "Delete":
        case "Backspace": {
          const ids = selectedIds();
          if (ids.length) {
            e.preventDefault();
            void removeFromCase(ids);
          }
          break;
        }
        case "f":
        case "F":
          e.preventDefault();
          fitAll();
          break;
        case "e":
        case "E": {
          const ent = app.selectedId ? app.doc.entities[app.selectedId] : undefined;
          if (ent && canPivot(ent)) {
            e.preventDefault();
            app.expand(ent.id);
          }
          break;
        }
        case "n":
        case "N":
          e.preventDefault();
          addNoteAt(clearSpotNear(centerFlow(), nodesRef.current));
          break;
        case "/":
          if (pill.current) {
            e.preventDefault();
            pill.current.focus();
          }
          break;
        case "+":
        case "=":
          void rf.zoomIn({ duration: 220 });
          break;
        case "-":
          void rf.zoomOut({ duration: 220 });
          break;
        case "Escape":
          setNodes((nds) => (nds.some((n) => n.selected) ? nds.map((n) => (n.selected ? { ...n, selected: false } : n)) : nds));
          pick(null);
          setMenu(null);
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fitAll, addNoteAt, centerFlow, selectedIds, pick, rf]);

  // ---------- search hand-offs ----------
  const onLaunch = useCallback(
    (info: LaunchInfo) => {
      const el = wrap.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const ses = session.current;
      ses.fitArmed = true;
      ses.userMoved = false;
      ses.quietSeed = true;
      // put the board's origin exactly under the lens, so the seed lands where the lens was
      void rf.setViewport({ x: info.at.x - r.left, y: info.at.y - r.top, zoom: 1 });
      writeZoom(1);
    },
    [rf, writeZoom]
  );

  const onPillRun = useCallback(() => {
    session.current.userMoved = false;
  }, []);

  // ---------- dropping photos ----------
  const dragDepth = useRef(0);
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");

  const onDragEnter = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth.current++;
    setDropping(true);
  };
  const onDragOver = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  };
  const onDragLeave = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (!dragDepth.current) setDropping(false);
  };
  const onDrop = async (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth.current = 0;
    setDropping(false);
    const files = Array.from(e.dataTransfer.files);
    const photos = files.filter(isPhoto);
    const app = useApp.getState();
    if (!photos.length) {
      app.toast("Only photos can be dropped on the board. Vantage reads their location and camera details.", "bad");
      return;
    }
    const base = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    // reading a photo takes a while; the photos belong to the case they were dropped on (and
    // `base` is in its coordinates) even if another case is opened in the meantime
    const caseId = app.doc.id;
    // the latest look at that case, for whether a location is on it already; it is not refreshed
    // once the case is closed, so locations added after that are remembered here
    let seen = app.doc;
    const added = new Set<string>();
    for (const [i, file] of photos.entries()) {
      const at = { x: Math.round(base.x + i * 36), y: Math.round(base.y + i * 36) };
      try {
        const photo = await readPhoto(file);
        const st = useApp.getState();
        const here = st.doc.id === caseId;
        // once the case is closed, its entry in the list of cases; it has none if it was deleted,
        // or left while still empty, which does not keep it
        const away = here ? undefined : st.index.find((m) => m.id === caseId);
        if (!here && !away) {
          st.toast("Stopped adding photos because the case they were dropped on no longer exists.", "bad");
          return;
        }
        if (here) seen = st.doc;
        const loc = photo.location;
        const existed = loc ? !!seen.entities[loc.id] || added.has(loc.id) : false;
        const imageId = st.addImage({ ...photo.image, x: at.x, y: at.y }, loc, caseId);
        if (loc) added.add(loc.id);
        if (loc && !existed && !seen.positions[loc.id]) {
          // the fly-in from the photo only means something on the board showing that case
          if (here) session.current.hints.set(loc.id, at);
          st.setPositions({ [loc.id]: { x: at.x + 290, y: at.y } }, caseId);
        }
        if (away) st.toast(`${file.name} was added to ${away.name}, where it was dropped.`, "neutral");
        else {
          markFresh([imageId], []);
          if (loc) st.toast(`${file.name} carries a GPS position. It is pinned on the board and the globe.`, "good");
          else st.toast(`${file.name} has no GPS position. Its camera details were read.`, "neutral");
        }
      } catch (err) {
        useApp.getState().toast(err instanceof Error ? err.message : `${file.name} could not be read.`, "bad");
      }
    }
  };

  // ---------- render ----------
  const hub = entityCount === 0;
  const single = selectedId && nodes.some((n) => n.id === selectedId) ? selectedId : null;

  return (
    <div ref={wrap} className="absolute inset-0" onDragEnter={onDragEnter} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={(e) => void onDrop(e)} data-tour="board">
      <ReactFlow<BoardNode, WireEdgeT>
        className="board-flow"
        nodes={nodes}
        edges={edgeList}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onSelectionChange={onSelectionChange}
        onNodeClick={onNodeClick}
        onNodeDoubleClick={onNodeDoubleClick}
        onNodeContextMenu={onNodeContextMenu}
        onSelectionContextMenu={onSelectionContextMenu}
        onPaneClick={onPaneClick}
        onPaneContextMenu={onPaneContextMenu}
        onNodeDragStart={onNodeDragStart}
        onNodeDrag={onNodeDrag}
        onNodeDragStop={onNodeDragStop}
        onMoveStart={onMoveStart}
        onMove={onMove}
        onMoveEnd={onMoveEnd}
        nodeOrigin={NODE_ORIGIN}
        defaultViewport={mountViewport}
        minZoom={0.12}
        maxZoom={2.2}
        proOptions={PRO}
        nodesConnectable={false}
        edgesFocusable={false}
        edgesReconnectable={false}
        deleteKeyCode={null}
        selectionKeyCode="Shift"
        multiSelectionKeyCode={MULTI_KEYS}
        zoomOnDoubleClick={false}
        onlyRenderVisibleElements={nodes.length > 400}
        nodeDragThreshold={2}
        elevateEdgesOnSelect={false}
        forceColorMode="dark"
        ariaLabelConfig={ARIA}
      >
        <Background id="board-dots" variant={BackgroundVariant.Dots} gap={18} size={1.25} color="#262626" />
        {!hub && <Dock onFit={fitAll} onTidy={tidy} empty={!nodes.length} />}
        {!hub && overview && (
          <MiniMap<BoardNode>
            className="board-mini"
            position="bottom-right"
            pannable
            zoomable
            nodeColor={miniColor}
            nodeStrokeWidth={0}
            nodeBorderRadius={4}
            bgColor="transparent"
            maskColor="rgba(9,9,9,.72)"
            style={MINI_SIZE}
            ariaLabel="Overview of the board"
          />
        )}
        {single && <SelectionBar id={single} />}
      </ReactFlow>

      <AnimatePresence>{hub && <SearchHub key={`hub-${caseId}`} onLaunch={onLaunch} />}</AnimatePresence>
      {!hub && <SearchPill ref={pill} onRun={onPillRun} />}

      <AnimatePresence>
        {dropping && (
          <motion.div
            className="board-drop pointer-events-none absolute inset-3 z-20 flex flex-col items-center justify-center gap-3"
            initial={{ opacity: 0, scale: 0.985 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.99 }}
            transition={{ type: "spring", stiffness: 420, damping: 32 }}
          >
            <motion.span
              className="flex h-16 w-16 items-center justify-center rounded-[18px] border border-mint-3 bg-[rgba(197,253,218,.06)] text-mint shadow-bloom"
              initial={{ y: 8 }}
              animate={{ y: 0 }}
              transition={{ type: "spring", stiffness: 300, damping: 18 }}
            >
              <ImageSquare size={30} />
            </motion.span>
            <div className="display-soft text-h3 text-ink">Drop a photo to read its location</div>
            <div className="max-w-[380px] text-center text-body text-ink-3">GPS, camera and capture time are read on this machine. Only a small preview is kept in the case.</div>
          </motion.div>
        )}
      </AnimatePresence>

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
}
