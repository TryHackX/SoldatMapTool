import type { PmsMapData } from '@shared/pmsParser';
import { pointInTriInclusive } from '@shared/polygonGeometry';
import { SOLDIER_COLLIDABLE_TYPES } from '@shared/soldatConstants';

/**
 * Height of the first floor a soldier dropped at (x, y) lands on: the nearest player-solid polygon edge crossed by
 * the vertical line below the point, within `maxDrop`. Null when there is none or the point is inside such a
 * polygon (then the soldier is drawn exactly at the point).
 */
export function findFloorBelow(map: PmsMapData, x: number, y: number, maxDrop: number): number | null {
  let best: number | null = null;
  for (const poly of map.polygons) {
    if (!SOLDIER_COLLIDABLE_TYPES.has(poly.polyType)) continue;
    const [a, b, c] = poly.vertices;
    if (x < Math.min(a.x, b.x, c.x) || x > Math.max(a.x, b.x, c.x)) continue;
    if (pointInTriInclusive(x, y, a, b, c)) return null;
    for (const [p, q] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      if ((p.x < x && q.x < x) || (p.x > x && q.x > x) || p.x === q.x) continue;
      const yi = p.y + ((q.y - p.y) * (x - p.x)) / (q.x - p.x);
      if (yi >= y && yi <= y + maxDrop && (best === null || yi < best)) best = yi;
    }
  }
  return best;
}
