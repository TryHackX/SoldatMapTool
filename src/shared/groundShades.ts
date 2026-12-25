import { pointInTriInclusive, triangleCentre, type Point } from './polygonGeometry';
import type { PmsPolygon } from './pmsParser';
import { SOLDIER_COLLIDABLE_TYPES } from './soldatConstants';

const NO_COLLISION = 3, CELL = 256;
/** A polygon over more cells is looked at everywhere: a damaged map can hold one as wide as the numbers go. */
const MOST_CELLS = 1024;
const known = new WeakMap<readonly PmsPolygon[], ReadonlySet<PmsPolygon>>();

/** The polygons without collision that lie wholly on ground a soldier can touch: its shading, as the Map AI draws it (mapgen/mesh.ts).
 * Where types are shown in colours, what counts there is the ground. */
export function groundShades(polygons: readonly PmsPolygon[]): ReadonlySet<PmsPolygon> {
  const before = known.get(polygons);
  if (before) return before;
  const shades = new Set<PmsPolygon>(), over = polygons.filter(({ polyType }) => polyType === NO_COLLISION);
  known.set(polygons, shades);
  if (!over.length) return shades;
  const cells = new Map<number, PmsPolygon[]>(), wide: PmsPolygon[] = [], cell = (v: number) => Math.floor(v / CELL), key = (x: number, y: number) => x * 0x100000 + y;
  for (const polygon of polygons) if (SOLDIER_COLLIDABLE_TYPES.has(polygon.polyType)) {
    const xs = polygon.vertices.map(({ x }) => cell(x)), ys = polygon.vertices.map(({ y }) => cell(y));
    const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
    if (!((right - left + 1) * (bottom - top + 1) <= MOST_CELLS)) { wide.push(polygon); continue; }
    for (let x = left; x <= right; x++) for (let y = top; y <= bottom; y++) {
      const here = cells.get(key(x, y));
      if (here) here.push(polygon); else cells.set(key(x, y), [polygon]);
    }
  }
  const holds = (x: number, y: number) => ({ vertices: [a, b, c] }: PmsPolygon) => pointInTriInclusive(x, y, a, b, c);
  const onGround = ({ x, y }: Point) => !!cells.get(key(cell(x), cell(y)))?.some(holds(x, y)) || wide.some(holds(x, y));
  for (const polygon of over) {
    const centre = triangleCentre(polygon.vertices);
    // A little inside the corners, which may lie on the outline of the ground
    if (onGround(centre) && polygon.vertices.every(({ x, y }) => onGround({ x: x + (centre.x - x) * 0.1, y: y + (centre.y - y) * 0.1 }))) shades.add(polygon);
  }
  return shades;
}
