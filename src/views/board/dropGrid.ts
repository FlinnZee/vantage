// Where files dropped on the board go. Each file gets a cell: its card (or the photo) on the left
// and a column beside it for the cards read out of it (authors, company, the GPS position). Cells
// run in rows of three from the drop point and skip any spot where cards already lie, so a
// handful of files dropped at once never land on each other or on what is there.

import type { XY } from "./layout";

const COLS = 3;
export const CELL_W = 620;
export const LEAD_DX = 290;
export const LEAD_DY = 124;
const CARD_W = 236;
const CARD_H = 200;
const ROW_GAP = 70;
const MARGIN = 24;

export interface DropSpot {
  /** the dropped file's own card */
  at: XY;
  /** one spot per card read from it, in a column to its right */
  leads: XY[];
}

/** `occupied` gives the top-left corners of the cards on the board, asked afresh for every file. */
export function dropGrid(base: XY, occupied: () => Iterable<XY>) {
  let col = 0;
  let rowY = base.y;
  let rowH = CARD_H;
  const busy = (at: XY, h: number) => {
    for (const p of occupied()) {
      if (p.x < at.x + LEAD_DX + CARD_W + MARGIN && p.x + CARD_W + MARGIN > at.x && p.y < at.y + h + MARGIN && p.y + CARD_H + MARGIN > at.y) return true;
    }
    return false;
  };
  return {
    /** The next free cell for a file that brings `leads` new cards with it. */
    place(leads: number): DropSpot {
      const h = Math.max(CARD_H, leads * LEAD_DY);
      let at: XY = { x: base.x, y: rowY };
      for (let guard = 0; guard < 60; guard++) {
        if (col >= COLS) {
          rowY += rowH + ROW_GAP;
          rowH = CARD_H;
          col = 0;
        }
        at = { x: Math.round(base.x + col * CELL_W), y: Math.round(rowY) };
        col++;
        if (!busy(at, h)) break;
      }
      rowH = Math.max(rowH, h);
      return { at, leads: Array.from({ length: leads }, (_, k) => ({ x: at.x + LEAD_DX, y: at.y + k * LEAD_DY })) };
    },
  };
}
