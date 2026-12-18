import { describe, expect, it } from "vitest";
import { CELL_W, LEAD_DX, dropGrid } from "./dropGrid";
import type { XY } from "./layout";

const W = 236;
const H = 110;
const overlaps = (a: XY, b: XY) => a.x < b.x + W && b.x < a.x + W && a.y < b.y + H && b.y < a.y + H;

describe("dropping several files", () => {
  it("gives every file and every card read from it a spot of its own", () => {
    const cards: XY[] = [];
    const grid = dropGrid({ x: 100, y: 50 }, () => cards);
    // eight documents naming up to four people or companies each, and two photos with a position
    for (const leads of [4, 1, 0, 3, 4, 2, 1, 0, 1, 1]) {
      const spot = grid.place(leads);
      cards.push(spot.at, ...spot.leads);
      expect(spot.leads).toHaveLength(leads);
      for (const l of spot.leads) expect(l.x).toBe(spot.at.x + LEAD_DX);
    }
    for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) expect(overlaps(cards[i], cards[j]), `${i} and ${j}`).toBe(false);
  });

  it("starts at the drop point and goes three across", () => {
    const grid = dropGrid({ x: 0, y: 0 }, () => []);
    expect([grid.place(0).at, grid.place(0).at, grid.place(0).at, grid.place(0).at]).toEqual([
      { x: 0, y: 0 },
      { x: CELL_W, y: 0 },
      { x: CELL_W * 2, y: 0 },
      { x: 0, y: 270 },
    ]);
  });

  it("skips cells where cards already lie", () => {
    const board: XY[] = [{ x: 40, y: 30 }];
    const grid = dropGrid({ x: 0, y: 0 }, () => board);
    const spot = grid.place(2);
    expect(spot.at).toEqual({ x: CELL_W, y: 0 });
    for (const p of [spot.at, ...spot.leads]) expect(overlaps(p, board[0])).toBe(false);
  });
});
