// What the board does once the run is over: tiles can be dragged about, a
// signal now and then runs out to a lead nobody has followed, and on a phone the
// board leans as the phone tilts. Its own chunk, fetched when the run is done.

import type { Preset } from "../data/layouts";
import type { BoardHandle } from "./Board";
import { startAmbient } from "./ambient";
import { startDrag } from "./drag";
import { startTilt } from "./tilt";

export interface AfterContext {
  /** the board's box */
  host: HTMLElement;
  board: BoardHandle;
  p: Preset;
  /** the lean's spring: a target from -1 to 1 on each axis, and how many degrees that is */
  aim: (x: number, y: number, degX: number, degY: number) => void;
  /** a tile is held: the card hides and the lean holds still */
  dragging: (on: boolean) => void;
  /** a card is open, the pointer is on a tile, a tile is held, or the board is fading for a replay */
  busy: () => boolean;
}

export function startAfter(ctx: AfterContext): () => void {
  const stops = [startDrag(ctx), startAmbient(ctx), startTilt(ctx)];
  return () => stops.forEach((stop) => stop());
}
