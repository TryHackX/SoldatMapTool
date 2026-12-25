/** Faults of a map that its picture does not show, and their repair in the bytes of its file. */
import { compileMapSectors, computePolygonNormals, triangleOverlapsBox } from './pmsCompiler';
import { facesOutward } from './mapValidator';
import {
  computePropAabb, isBottomless, isGround, isPropRenderable, parsePmsFull, patchPmsSectorLists, PROP_COORD_LIMIT, sectorTableUsable, unusableRawRecords,
  type PmsMapData, type PmsPolygon,
} from './pmsParser';
import { pointInTriInclusive, polygonSignedArea2, triangleCentre } from './polygonGeometry';
import { doesPolyCollideSoldier } from './soldatConstants';

/** `walls`: polygons that look solid and stop nobody. `gaps`: cells of the collision grid that lie wholly inside the ground and do
 * not name it. `bots`: waypoints with links that lead nowhere. `scenery`: objects at places nobody can ever see. */
export const FAULT_KINDS = ['walls', 'gaps', 'bots', 'scenery'] as const;
export type FaultKind = (typeof FAULT_KINDS)[number];

/** What is repaired together with a kind. The others change nothing where a soldier can be, so they always go along; walls that
 * stop nobody become solid only when that is what was asked for, because one of them may hide a way. */
export const repairedWith = (kind: FaultKind): FaultKind[] => FAULT_KINDS.filter((one) => one !== 'walls' || kind === 'walls');

/** How many of each kind a map has; a kind it does not have is left out */
export type MapFaults = Partial<Record<FaultKind, number>> & {
  /** The collision grid names no ground at all: players fall through the whole map */
  bottomless?: true;
};

/** A cell of the grid, by its place in the table, and a polygon it should name, by its row */
type Entry = [cell: number, polygon: number];

/** What the game finds in the collision grid, against the ground that is drawn */
export interface GroundFaults {
  /** Polygons with collision normals that point outward: the game never finds a soldier inside */
  outward: number[];
  /** Polygons no cell names, where no other ground stops a soldier either */
  unlisted: number[];
  /** The polygons missing in cells that lie wholly inside the ground */
  gaps: Entry[];
}

/** Smaller or thinner than this (map units) nobody notices that a polygon is not solid: old tools left out many a splinter */
const SMALLEST_AREA = 100, SMALLEST_WIDTH = 6;
/** Ground in which no soldier can be, whatever his team and whether he carries a flag */
const STOPS_EVERYBODY = new Set(Array.from({ length: 26 }, (_, type) => type).filter((type) =>
  ([1, 2, 3, 4] as const).every((team) => doesPolyCollideSoldier(type, team, false) && doesPolyCollideSoldier(type, team, true))));
/** So many points to a side, or one every so many units, tell whether a cell lies wholly inside the ground */
const FEWEST_POINTS = 8, POINT_STEP = 4;
/** The cells of real maps are smaller. In a larger one, which a single far point makes, the points would be millions. */
const LARGEST_CELL = 2000;

const inside = (x: number, y: number, { vertices: [a, b, c] }: PmsPolygon) => pointInTriInclusive(x, y, a, b, c);

function isNoticed({ vertices: [a, b, c] }: PmsPolygon): boolean {
  const area2 = Math.abs(polygonSignedArea2(a, b, c)), longest = Math.max(Math.hypot(b.x - a.x, b.y - a.y), Math.hypot(c.x - b.x, c.y - b.y), Math.hypot(a.x - c.x, a.y - c.y));
  return area2 >= 2 * SMALLEST_AREA && area2 / longest >= SMALLEST_WIDTH;
}

/** The faults of the ground. A hole inside a wall is none when somebody can be in it: a start or a waypoint lies there, or the
 * wall is open to it on the outside. Map makers have hidden ways like that. */
export function groundFaults(map: Pick<PmsMapData, 'polygons' | 'sectorsDivision' | 'sectorsNum' | 'sectorsPolys' | 'spawnpoints' | 'waypoints'>): GroundFaults {
  const { polygons, sectorsDivision: size, sectorsNum: n, sectorsPolys: cells } = map, side = 2 * n + 1;
  const ground = polygons.map(isGround), outward = polygons.flatMap((poly, i) => (ground[i] && facesOutward(poly) ? [i] : []));
  const found: GroundFaults = { outward, unlisted: [], gaps: [] };
  if (!sectorTableUsable(map)) return found;
  const wrong = new Set(outward), solid = (i: number) => ground[i] && !wrong.has(i), closed = (i: number) => solid(i) && STOPS_EVERYBODY.has(polygons[i].polyType);
  const cellsOf = polygons.map((): number[] => []);
  cells!.forEach((list, cell) => { for (const row of list) cellsOf[row - 1].push(cell); });
  // The game looks into the cell a position is rounded to, and never into those of the outer rim
  const first = (v: number) => Math.max(1 - n, Math.ceil(v / size - 0.5)), last = (v: number) => Math.min(n - 1, Math.floor(v / size + 0.5));
  const cellAt = (x: number, y: number) => {
    const kx = Math.round(x / size), ky = Math.round(y / size);
    return Math.abs(kx) < n && Math.abs(ky) < n ? (kx + n) * side + ky + n : -1;
  };
  const named = new Int32Array(side * side).fill(-1), missing = new Map<number, number[]>(), nowhere: number[] = [];
  polygons.forEach((poly, i) => {
    if (!solid(i) || (cellsOf[i].length && !closed(i))) return;
    for (const cell of cellsOf[i]) named[cell] = i;
    const [a, b, c] = poly.vertices, right = last(Math.max(a.x, b.x, c.x)), bottom = last(Math.max(a.y, b.y, c.y)), top = first(Math.min(a.y, b.y, c.y));
    for (let kx = first(Math.min(a.x, b.x, c.x)); kx <= right; kx++) for (let ky = top; ky <= bottom; ky++) {
      const cell = (kx + n) * side + ky + n, x = (kx - 0.5) * size, y = (ky - 0.5) * size;
      if (named[cell] === i || !triangleOverlapsBox(a, b, c, x + 0.01, y + 0.01, x + size - 0.01, y + size - 0.01)) continue;
      if (!cellsOf[i].length) {
        nowhere.push(i);
        return;
      }
      const list = missing.get(cell);
      if (list) list.push(i); else missing.set(cell, [i]);
    }
  });
  for (const i of nowhere) {
    const { x, y } = triangleCentre(polygons[i].vertices), cell = cellAt(x, y);
    if (cell < 0 || !cells![cell].some((row) => solid(row - 1) && inside(x, y, polygons[row - 1]))) found.unlisted.push(i);
  }
  if (size > LARGEST_CELL) return found;

  const points = Math.max(FEWEST_POINTS, Math.ceil(size / POINT_STEP)), holes = new Set<number>(), open: number[] = [];
  for (const [cell, absent] of missing) {
    const left = (Math.floor(cell / side) - n - 0.5) * size, top = ((cell % side) - n - 0.5) * size;
    const here = [...cells![cell]].flatMap((row) => (closed(row - 1) ? [polygons[row - 1]] : []));
    // Mostly one large triangle lies over the whole cell, and then the first point nothing stops at is enough
    const covered = absent.some((row) => [0, size].every((x) => [0, size].every((y) => inside(left + x, top + y, polygons[row]))));
    let hole = false, air = false;
    for (let at = 0; at < (points + 1) ** 2 && !(hole && (covered || air)); at++) {
      const x = left + (Math.floor(at / (points + 1)) / points) * size, y = top + ((at % (points + 1)) / points) * size;
      if (here.some((poly) => inside(x, y, poly))) continue;
      if (absent.some((row) => inside(x, y, polygons[row]))) hole = true;
      else air = true;
    }
    if (hole && !air) holes.add(cell);
    else if (hole) open.push(cell);
  }
  const beside = (cell: number) => [-side - 1, -side, -side + 1, -1, 1, side - 1, side, side + 1].map((by) => cell + by);
  const entered = [...open.flatMap(beside), ...[...map.spawnpoints, ...map.waypoints].flatMap(({ active, x, y }) => (active ? [cellAt(x, y)] : []))];
  for (let cell = entered.pop(); cell !== undefined; cell = entered.pop()) if (holes.delete(cell)) entered.push(...beside(cell));
  for (const cell of holes) for (const row of missing.get(cell)!) found.gaps.push([cell, row]);
  return found;
}

/** Objects that are drawn at no place at all, or farther out than any map */
function lostScenery(map: PmsMapData): number[] {
  const broken = new Set(unusableRawRecords(map).props);
  return map.props.flatMap((prop, i) => {
    if (!isPropRenderable(prop, map.scenery.length)) return [];
    const { left, right, top, bottom } = computePropAabb(prop);
    return broken.has(i) || left > PROP_COORD_LIMIT || top > PROP_COORD_LIMIT || right < -PROP_COORD_LIMIT || bottom < -PROP_COORD_LIMIT ? [i] : [];
  });
}

const LINKS = 28, SLOTS = 20, SLOT = LINKS + 4;
/** Active waypoints with an impossible number of links, or with a link to a waypoint that does not exist */
const lostWaypoints = (map: PmsMapData): number[] => map.waypoints.flatMap(({ active, raw, x, y }, i) => {
  if (!active || !raw || Math.abs(x) >= 2_000_000 || Math.abs(y) >= 2_000_000) return [];
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength), links = view.getInt32(LINKS, true);
  if (links < 0 || links > SLOTS) return [i];
  for (let slot = 0; slot < links; slot++) {
    const target = view.getInt32(SLOT + slot * 4, true);
    if (target < 0 || target > map.waypoints.length) return [i];
  }
  return [];
});

/** What is wrong with a map, or nothing */
export function mapFaults(map: PmsMapData): MapFaults | undefined {
  const { outward, unlisted, gaps } = groundFaults(map);
  const bottomless = unlisted.length > 0 && isBottomless(map);
  const counts = { walls: outward.length + (bottomless ? unlisted.length : unlisted.filter((i) => isNoticed(map.polygons[i])).length),
    gaps: new Set(gaps.map(([cell]) => cell)).size, bots: lostWaypoints(map).length, scenery: lostScenery(map).length };
  const faults: MapFaults = { ...Object.fromEntries(Object.entries(counts).filter(([, count]) => count)), ...(bottomless && { bottomless }) };
  return Object.keys(faults).length ? faults : undefined;
}

/**
 * The file with these kinds of faults repaired. Everything else keeps its bytes. A gap is filled only where the ground is all
 * around it, so nothing changes where a soldier can be; walls that stop nobody become solid, which can close a hidden way.
 */
export function repairFaults(source: Uint8Array, kinds: readonly FaultKind[]): Uint8Array {
  // The records of the parsed map are windows into these bytes
  const bytes = Uint8Array.from(source), map = parsePmsFull(bytes);
  const viewOf = (raw?: Uint8Array) => new DataView(raw!.buffer, raw!.byteOffset, raw!.byteLength);
  if (kinds.includes('scenery')) for (const i of lostScenery(map)) viewOf(map.props[i].raw).setUint8(0, 0);
  if (kinds.includes('bots')) for (const i of lostWaypoints(map)) {
    const view = viewOf(map.waypoints[i].raw), links = view.getInt32(LINKS, true);
    if (links < 0 || links > SLOTS) view.setInt32(LINKS, links < 0 ? 0 : SLOTS, true);
    for (let at = SLOT; at < SLOT + SLOTS * 4; at += 4) {
      const target = view.getInt32(at, true);
      if (target < 0 || target > map.waypoints.length) view.setInt32(at, 0, true);
    }
  }
  const add: Entry[] = [];
  /** The grid with these entries more. A list that is in order stays in order. */
  const withEntries = (entries: readonly Entry[]) => {
    const extra = new Map<number, number[]>();
    for (const [cell, row] of entries) extra.set(cell, [...extra.get(cell) ?? [], row + 1]);
    return map.sectorsPolys!.map((list, cell) => {
      const more = extra.get(cell);
      if (!more) return list;
      const inOrder = list.every((row, i) => !i || list[i - 1] <= row), all = [...list, ...more];
      return Uint16Array.from(inOrder ? all.sort((a, b) => a - b) : all);
    });
  };
  if (kinds.includes('walls')) {
    for (const i of groundFaults(map).outward) {
      const poly = map.polygons[i], view = viewOf(poly.raw), { normals } = computePolygonNormals(poly);
      normals.forEach((normal, k) => {
        view.setFloat32(84 + k * 12, normal.x, true);
        view.setFloat32(88 + k * 12, normal.y, true);
      });
      poly.normals = normals;
    }
    // Only now: ground that has just become solid can be missing in the grid as well
    const unlisted = new Set(groundFaults(map).unlisted);
    if (unlisted.size) compileMapSectors(map.polygons, { sectorsNum: map.sectorsNum, fixedDivision: map.sectorsDivision }).sectorsPolys
      .forEach((list, cell) => { for (const row of list) if (unlisted.has(row - 1)) add.push([cell, row - 1]); });
  }
  if (kinds.includes('gaps')) add.push(...groundFaults({ ...map, sectorsPolys: withEntries(add) }).gaps);
  return add.length ? patchPmsSectorLists(bytes, map, withEntries(add)) : bytes;
}

/** The file with the collision grid it was saved without; nothing for a map that has one */
export function withMissingGrid(bytes: Uint8Array): Uint8Array | undefined {
  if (!isBottomless(parsePmsFull(bytes))) return undefined;
  const repaired = repairFaults(bytes, ['walls']);
  return isBottomless(parsePmsFull(repaired)) ? undefined : repaired;
}
