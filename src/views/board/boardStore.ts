// Board-only UI state that many nodes and edges read. Kept out of the app store so
// that a selection change or a drag tick re-renders only the handful of nodes whose
// derived value actually changed, not every node on the board.

import { create } from "zustand";
import type { EntityType } from "../../engine/types";
import { useApp } from "../../store/app";

export interface BoardUI {
  /** mirror of the app selection, read by edges to light up */
  sel: string | null;
  /** more than one node is selected (box or ctrl-click) */
  multi: boolean;
  focusMode: boolean;
  /** ids that stay lit while focus mode is on: the selection and its neighbours */
  focus: Set<string> | null;
  /**
   * Per entity, the states of the sources a running lookup has planned for it,
   * joined with commas. A string so selectors compare by value.
   */
  runs: Record<string, string>;
  /** the node being dragged and how far it leans toward the drag direction, in degrees */
  drag: { id: string; tilt: number } | null;
  /** true while any node is being dragged, so floating chrome can step aside */
  dragging: boolean;
  /**
   * Zoomed out, labels that would run into a neighbour move above their tile or
   * wait for a hover. Nodes missing from the map keep their label underneath.
   */
  labels: Map<string, LabelPlace>;
  /** drawing a link by hand: the card it starts from, until another card is clicked */
  linking: { from: string } | null;
  /** the find bar: what it looks for and which types it keeps */
  find: { open: boolean; query: string; types: EntityType[] };
  /** cards the find bar matches, null while it has nothing to match against */
  hits: Set<string> | null;
}

export type LabelPlace = "above" | "hidden";
export const NO_LABELS: Map<string, LabelPlace> = new Map();

export const useBoardUI = create<BoardUI>(() => ({
  sel: null,
  multi: false,
  focusMode: false,
  focus: null,
  runs: {},
  drag: null,
  dragging: false,
  labels: NO_LABELS,
  linking: null,
  find: { open: false, query: "", types: [] },
  hits: null,
}));

/** Start drawing a link from this card; the next card clicked is the other end. */
export function startLinking(from: string) {
  const app = useApp.getState();
  // the link is drawn from the card itself, so a hidden one has to come back first
  if (app.doc.hidden?.includes(from)) {
    app.showOnBoard([from]);
    app.toast(`${app.doc.entities[from]?.label ?? "That card"} was hidden on the board. It is shown again so the link can be drawn from it.`, "neutral");
  }
  useBoardUI.setState({ linking: { from } });
}

export function openFind() {
  useBoardUI.setState((s) => ({ find: { ...s.find, open: true } }));
}

// Ids that should animate in when they first mount. Filled by the board when a
// stream of results arrives and drained by the node or edge on mount, so nodes
// that are already on the board when a case opens appear without a pop.
const freshNodes = new Set<string>();
const freshEdges = new Set<string>();

export function markFresh(nodes: Iterable<string>, edges: Iterable<string>) {
  for (const n of nodes) freshNodes.add(n);
  for (const e of edges) freshEdges.add(e);
}

export function takeFreshNode(id: string): boolean {
  return freshNodes.delete(id);
}

export function takeFreshEdge(id: string): boolean {
  return freshEdges.delete(id);
}

export function clearFresh() {
  freshNodes.clear();
  freshEdges.clear();
}
