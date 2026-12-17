// A tiny shared store for the few things more than one part of the page cares
// about: the input type picked in the hero probe or the Sources section, the
// view shown in Views, the route drawn in Privacy, and the latest release.

import { useSyncExternalStore } from "react";
import type { InputType } from "../data/sources";

export type Selected = InputType | "all";
export type ViewId = "board" | "profile" | "globe" | "timeline" | "table";
export type Route = "direct" | "tor";

export interface Release {
  version: string;
  /** already formatted for en-GB, e.g. "17 December 2026" */
  published: string;
  exe?: { name: string; size: string };
  msi?: string;
}

interface State {
  selected: Selected;
  /** bumped to ask the Sources section to move focus to the selected chip */
  chipFocus: number;
  view: ViewId;
  route: Route;
  release: Release | null;
}

let state: State = { selected: "all", chipFocus: 0, view: "board", route: "direct", release: null };
const listeners = new Set<() => void>();

export function getState(): State {
  return state;
}

export function setState(patch: Partial<State>): void {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Select a primitive or a stable reference from the store. */
export function useStore<T>(select: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => select(state));
}
