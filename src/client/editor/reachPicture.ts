import type { Point } from '@shared/polygonGeometry';
import { SoldierGround, type SoldierMap } from '@shared/soldierMotion';
import { REACH_CELL, reachOfTeams, type TeamReach } from '@shared/soldierReach';

export interface ReachRequest {
  map: SoldierMap;
  /** Undefined: from all starts */
  from?: Point;
}
/** Bits of a cell in `cells` */
export const REACHED_BY_ALPHA = 1, REACHED_BY_BRAVO = 2;

export interface ReachPicture {
  /** One byte for each square of REACH_CELL units, row by row: who can be there */
  cells: Uint8Array;
  columns: number;
  rows: number;
  left: number;
  top: number;
  /** Without `missedFlags` when the search began at one point: that says nothing about the flags of the map */
  teams: Array<Pick<TeamReach, 'team' | 'everybody' | 'missedFlags'>>;
  /** False when the search ended before everything was looked at, so nothing can be said about the rest */
  complete: boolean;
}

/** The answer of the search as a small picture, cut to the part somebody gets to */
export function drawReach({ map, from }: ReachRequest): ReachPicture {
  const found = reachOfTeams(new SoldierGround(map), { from });
  const teams = found.map(({ team, everybody, missedFlags }) => ({ team, everybody, missedFlags: from ? [] : missedFlags }));
  const complete = found.every(({ reach }) => reach.complete);
  if (!found.length) return { cells: new Uint8Array(0), columns: 0, rows: 0, left: 0, top: 0, teams, complete };

  const { columns, rows, left, top } = found[0].reach, all = new Uint8Array(columns * rows);
  let west = columns, east = -1, north = rows, south = -1;
  for (const { reach, team, everybody } of found) {
    const bit = everybody ? REACHED_BY_ALPHA | REACHED_BY_BRAVO : team === 1 ? REACHED_BY_ALPHA : REACHED_BY_BRAVO, known = reach.joined?.cells;
    for (let cell = 0; cell < all.length; cell++) {
      if (reach.cells[cell] < 0 && !(known && known[cell] >= 0)) continue;
      const column = cell % columns, row = Math.floor(cell / columns);
      // The middle of the body is in this cell, his head and his feet are in the ones above and below
      for (let y = Math.max(0, row - 1); y <= Math.min(rows - 1, row + 1); y++) all[y * columns + column] |= bit;
      west = Math.min(west, column);
      east = Math.max(east, column);
      north = Math.min(north, Math.max(0, row - 1));
      south = Math.max(south, Math.min(rows - 1, row + 1));
    }
  }
  const width = Math.max(0, east - west + 1), height = Math.max(0, south - north + 1), cells = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) cells.set(all.subarray((north + y) * columns + west, (north + y) * columns + west + width), y * width);
  return { cells, columns: width, rows: height, left: left + west * REACH_CELL, top: top + north * REACH_CELL, teams, complete };
}
