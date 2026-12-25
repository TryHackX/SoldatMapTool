import type { MapMove } from './mapMove';
import { computePropCorners, type PmsMapData, type PmsPolygon, type PmsProp } from './pmsParser';

/** The records of one kind in two maps, paired by their place. A pair holds the numbers of its records in the two lists. */
export interface RecordChanges {
  same: Array<[number, number]>;
  /** In the same place, with something else about it: another type, colour, picture, size, team … */
  changed: Array<[number, number]>;
  onlyLeft: number[];
  onlyRight: number[];
}

export interface MapChanges {
  /** The place in the right list of every scenery file of the left map, or -1 */
  files: number[];
  polygons: RecordChanges;
  scenery: RecordChanges;
  /** Spawn points, flags and bonuses */
  spawns: RecordChanges;
  colliders: RecordChanges;
  waypoints: RecordChanges;
}

interface Spot { x: number; y: number }

/** Saved again, a record may lie up to half a pixel aside. Of several there the one in the exact place is the same one. */
const EXACT = 0.06, NEAR = 0.5;

/**
 * Pairs the records of two maps, whatever their number and order. The rules go from strict to loose: the first two tell
 * the same record, in its exact place and near it, the others a changed one. A record that is switched off is left out,
 * since the game ignores it.
 */
function pairRecords<T>(left: readonly T[], right: readonly T[], used: (record: T) => boolean, spot: (record: T) => Spot, moved: (spot: Spot) => Spot,
  rules: Array<(p: T, q: T) => boolean>): RecordChanges {
  const numbers = (list: readonly T[]) => list.flatMap((record, i) => (used(record) ? [i] : []));
  const free = new Set(numbers(right)), cells = new Map<string, number[]>();
  for (const j of free) {
    const { x, y } = spot(right[j]), key = Math.round(x) + ',' + Math.round(y), cell = cells.get(key);
    if (cell) cell.push(j);
    else cells.set(key, [j]);
  }
  const partner = (i: number, fits: (p: T, q: T) => boolean) => {
    const fitting = (j: number) => free.has(j) && fits(left[i], right[j]);
    // Most records stand at the same number, and of several equal ones each keeps its own
    if (fitting(i)) return i;
    const { x, y } = moved(spot(left[i])), px = Math.round(x), py = Math.round(y);
    // Half a pixel aside may be the next whole one
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const j = cells.get((px + dx) + ',' + (py + dy))?.find(fitting);
      if (j !== undefined) return j;
    }
    return undefined;
  };
  const pairs = rules.map((): Array<[number, number]> => []);
  let open = numbers(left);
  rules.forEach((fits, rule) => {
    open = open.filter((i) => {
      const j = partner(i, fits);
      if (j === undefined) return true;
      pairs[rule].push([i, j]);
      free.delete(j);
      return false;
    });
  });
  const inOrder = (found: Array<Array<[number, number]>>) => found.flat().sort((x, y) => x[0] - y[0]);
  return { same: inOrder(pairs.slice(0, 2)), changed: inOrder(pairs.slice(2)), onlyLeft: open, onlyRight: [...free] };
}

/**
 * Scenery name without the extension and the archive suffix: map archives store every variant of a file
 * as `s_<name>_<13 characters>.<ext>`, so copies of one map often point at different variants of the
 * same art (`s_crate_3dt8zndavgb2o.png` and `s_crate_2s1hh7khp1g9y.bmp` are both `crate`).
 */
export function sceneryBaseName(file: string): string {
  return file.toLowerCase().replace(/\.[a-z0-9]{2,4}$/, '').replace(/^s_/, '').replace(/_[0-9a-z]{13}$/, '');
}

/**
 * The place in the right list of every scenery file of the left map, or -1: the same file wherever it stands, then
 * another archive variant of it, then the file at the same place, which was put in its stead.
 */
export function pairSceneryFiles(left: string[], right: string[]): number[] {
  const partner = left.map(() => -1), free = new Set(right.keys());
  const [a, b] = [left, right].map((list) => list.map((name) => ({ name: name.toLowerCase(), base: sceneryBaseName(name) })));
  const pairUp = (fits: (i: number, j: number) => boolean) => left.forEach((_, i) => {
    if (partner[i] >= 0) return;
    // A file listed twice keeps its own place
    const j = free.has(i) && fits(i, i) ? i : [...free].find((k) => fits(i, k));
    if (j === undefined) return;
    partner[i] = j;
    free.delete(j);
  });
  pairUp((i, j) => a[i].name === b[j].name);
  pairUp((i, j) => a[i].base === b[j].base);
  pairUp((i, j) => i === j);
  return partner;
}

const middle = ({ vertices }: PmsPolygon): Spot =>
  ({ x: vertices.reduce((sum, v) => sum + v.x, 0) / 3, y: vertices.reduce((sum, v) => sum + v.y, 0) / 3 });

/** The corners of the picture of a scenery, x and y in turn; a file without its size counts as 64 pixels, as everywhere in the application */
export const sceneryCorners = (p: PmsProp) => computePropCorners(p.x, p.y, p.width || 64, p.height || 64, p.scaleX, p.scaleY, p.rotation);

/**
 * What became of every polygon, scenery and gameplay record of the left map in the right one, and what the right one has on
 * top of it. Another editor may re-save a map moved, even by a fraction of a pixel, or with the corners of a triangle in
 * another order. Neither changes the map, so the places are compared after the move and the corners in any order.
 */
export function mapChanges(a: PmsMapData, b: PmsMapData, move: Pick<MapMove, 'dx' | 'dy'>, mirrored = false): MapChanges {
  const moved = ({ x, y }: Spot): Spot => ({ x: mirrored ? move.dx - x : x + move.dx, y: y + move.dy });
  const at = (p: Spot, q: Spot, reach = NEAR) => { const { x, y } = moved(p); return Math.abs(x - q.x) <= reach && Math.abs(y - q.y) <= reach; };
  const active = ({ active: on }: { active: boolean }) => on;
  const itself = (record: Spot) => record;
  /** The rules for records that are one point: the same in both places, then the same place alone */
  const rules = <T extends Spot>(same: (p: T, q: T) => boolean, ...loose: Array<(p: T, q: T) => boolean>) =>
    [EXACT, NEAR].map((reach) => (p: T, q: T) => at(p, q, reach) && same(p, q)).concat(loose, (p, q) => at(p, q));

  // Both ways: a triangle with two corners on one spot has all its corners in many others
  type Corner = PmsPolygon['vertices'][number];
  const sameCorners = (p: PmsPolygon, q: PmsPolygon, same: (v: Corner, w: Corner) => boolean) =>
    p.vertices.every((v) => q.vertices.some((w) => same(v, w))) && q.vertices.every((w) => p.vertices.some((v) => same(v, w)));
  // Terrain turned over takes its texture with it, or keeps it the right way round as our editor does
  const sameTexture = (v: Corner, w: Corner) => Math.abs(v.v - w.v) < 1e-3 && (Math.abs(v.u - w.u) < 1e-3 || (mirrored && Math.abs(v.u + w.u) < 1e-3));
  const samePolygon = (reach: number) => (p: PmsPolygon, q: PmsPolygon) => p.polyType === q.polyType && sameCorners(p, q, (v, w) =>
    at(v, w, reach) && sameTexture(v, w) &&
    v.color.r === w.color.r && v.color.g === w.color.g && v.color.b === w.color.b && v.color.a === w.color.a);

  const files = pairSceneryFiles(a.scenery.map((s) => s.filename), b.scenery.map((s) => s.filename));
  const sameFile = (p: PmsProp, q: PmsProp) => (files[p.style - 1] ?? p.style - 1) === q.style - 1;
  // Its size on the map: under one scale a file twice as large is drawn twice as large
  const across = (p: PmsProp) => (p.width || 64) * p.scaleX, down = (p: PmsProp) => (p.height || 64) * p.scaleY;
  // A scenery of a mirrored copy is turned over and leans the other way
  const side = mirrored ? -1 : 1;
  const sameScenery = (p: PmsProp, q: PmsProp) => sameFile(p, q) && Math.abs(p.rotation - side * q.rotation) <= 1e-4 &&
    Math.abs(across(p) - side * across(q)) <= NEAR && Math.abs(down(p) - down(q)) <= NEAR && p.alpha === q.alpha && p.level === q.level &&
    p.color.r === q.color.r && p.color.g === q.color.g && p.color.b === q.color.b;

  // A link is the number of a waypoint in the list. One waypoint more or less gives the others new numbers, so links
  // that lead to the same places are the same ones too.
  type Waypoint = PmsMapData['waypoints'][number];
  const numbers = (w: Waypoint) => [...w.connections].sort((x, y) => x - y).join();
  const linked = (map: PmsMapData, w: Waypoint) => w.connections.flatMap((n) => map.waypoints[n - 1] ?? []);
  const sameLinks = (p: Waypoint, q: Waypoint) => p.connections.length === q.connections.length &&
    (numbers(p) === numbers(q) || linked(a, p).every((from) => linked(b, q).some((to) => at(from, to))));
  // In a mirrored copy the bots walk the other way
  const sameWay = (p: Waypoint, q: Waypoint) => (mirrored ? p.left === q.right && p.right === q.left : p.left === q.left && p.right === q.right);

  return {
    files,
    polygons: pairRecords(a.polygons, b.polygons, () => true, middle, moved, [samePolygon(EXACT), samePolygon(NEAR), (p, q) => sameCorners(p, q, at)]),
    scenery: pairRecords(a.props, b.props, active, itself, moved, rules(sameScenery, (p, q) => at(p, q) && sameFile(p, q))),
    spawns: pairRecords(a.spawnpoints, b.spawnpoints, active, itself, moved, rules((p, q) => p.team === q.team)),
    colliders: pairRecords(a.colliders, b.colliders, active, itself, moved, rules((p, q) => Math.abs(p.radius - q.radius) < 1e-3)),
    waypoints: pairRecords(a.waypoints, b.waypoints, active, itself, moved, rules((p, q) => sameWay(p, q) &&
      p.up === q.up && p.down === q.down && p.jetpack === q.jetpack && p.pathNum === q.pathNum && p.action === q.action && sameLinks(p, q))),
  };
}
