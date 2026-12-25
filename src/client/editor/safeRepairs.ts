import { polygonFaults } from '@shared/mapValidator';
import type { PmsMapData, PmsPolygon } from '@shared/pmsParser';
import { pointInTriInclusive, polygonSignedArea2 } from '@shared/polygonGeometry';
import { propsWithScenery, removeSceneryStyles } from '@shared/sceneryDependencies';
import { smoothEdges, type SmoothEdge } from '@shared/smoothEdges';
import { TriangleGrid } from '@shared/triangleGrid';
import { deleteSelection, emptySelection, repairPolygonNormals } from './EditorDocument';

export interface SafeRepairs {
  /** The repaired map, the same object when there is nothing to repair */
  map: PmsMapData;
  normals: number;
  empty: number;
  copies: number;
  scenery: number;
}

/** Thinner than this (map units) a triangle leaves no dot in the picture */
const INVISIBLE_WIDTH = 0.01;
/** The soft line along a side reaches this far to both sides: nearly all edge pictures are 1 to 8 units high */
const EDGE_REACH = 4;

const opaque = ({ vertices }: PmsPolygon) => vertices.every(v => v.color.a >= 255);

function widthOf({ vertices: [a, b, c] }: PmsPolygon): number {
  const longest = Math.max(Math.hypot(b.x - a.x, b.y - a.y), Math.hypot(c.x - b.x, c.y - b.y), Math.hypot(a.x - c.x, a.y - c.y));
  return longest && Math.abs(polygonSignedArea2(a, b, c)) / longest;
}

/** Tells whether opaque ground lies over the whole soft line of a side. The triangles that may go are no ground. */
function hiddenEdges(polygons: ReadonlyArray<PmsPolygon>, going: ReadonlySet<number>) {
  const ground = new TriangleGrid(polygons, polygons.flatMap((p, i) => (p.polyType !== 24 && p.polyType !== 25 && !going.has(i) && opaque(p) ? [i] : [])));
  // The next point mostly lies on the same triangle as the one before
  let last = -1;
  const covered = (x: number, y: number) => {
    if (last < 0 || !pointInTriInclusive(x, y, ...polygons[last].vertices)) last = ground.findContaining(x, y);
    return last >= 0;
  };
  return ({ a, b }: SmoothEdge): boolean => {
    const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy);
    if (length < 0.001) return true;
    const steps = Math.min(1000, Math.ceil(length));
    for (let side = -EDGE_REACH; side <= EDGE_REACH; side++) {
      for (let i = 0; i <= steps; i++) {
        if (!covered(a.x + (dx * i) / steps - (dy / length) * side, a.y + (dy * i) / steps + (dx / length) * side)) return false;
      }
    }
    return true;
  };
}

/** Those of `rows` that can go while every soft line that is seen stays as it is */
function removable(polygons: PmsPolygon[], map: PmsMapData, rows: number[], solidTexture: boolean): Set<number> {
  const gone = new Set(rows);
  if (!gone.size) return gone;
  // The game fits the colours of the sky to the outermost corner of the map
  const farthest = (i: number) => Math.max(...polygons[i].vertices.flatMap(v => [Math.abs(v.x), Math.abs(v.y)]));
  const outermost = polygons.reduce((most, _, i) => (gone.has(i) ? most : Math.max(most, farthest(i))), 0);
  for (const i of rows) if (farthest(i) > outermost) gone.delete(i);
  const hidden = solidTexture ? hiddenEdges(polygons, new Set(rows)) : () => false;
  const lines = (kept: number[]) => {
    const byPlace = new Map<string, SmoothEdge[]>();
    for (const edge of smoothEdges({ ...map, polygons: kept.map(i => polygons[i]) }, true)) {
      const { a, b, back } = edge;
      const place = [back, a.x, a.y, a.color.r, a.color.g, a.color.b, a.color.a, b.x, b.y, b.color.r, b.color.g, b.color.b, b.color.a].join();
      const line = { ...edge, polygon: kept[edge.polygon] };
      const same = byPlace.get(place);
      if (same) same.push(line); else byPlace.set(place, [line]);
    }
    return byPlace;
  };
  const before = lines(polygons.map((_, i) => i));
  for (let kept = -1; kept !== gone.size && gone.size;) {
    kept = gone.size;
    const after = lines(polygons.flatMap((_, i) => (gone.has(i) ? [] : [i])));
    for (const place of new Set([...before.keys(), ...after.keys()])) {
      const old = before.get(place) ?? [], next = after.get(place) ?? [];
      if (old.length === next.length || hidden(old[0] ?? next[0])) continue;
      if (old.length > next.length) old.forEach(edge => gone.delete(edge.polygon));
      else {
        // A line comes out where one of the triangles covered the middle of the side
        const [{ a, b }] = next, x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
        for (const i of gone) {
          const [p, q, r] = polygons[i].vertices;
          if (x >= Math.min(p.x, q.x, r.x) - 1 && x <= Math.max(p.x, q.x, r.x) + 1 && y >= Math.min(p.y, q.y, r.y) - 1 && y <= Math.max(p.y, q.y, r.y) + 1) gone.delete(i);
        }
      }
    }
  }
  return gone;
}

/** Repairs everything of a map that can be repaired without a change of its picture. */
export function safeRepairs(map: PmsMapData, missing: (file: string) => boolean, solidTexture = true): SafeRepairs {
  // Normals first: a wall and its copy with broken normals are the same afterwards
  const { nextMap, fixed } = repairPolygonNormals(map, polygonFaults(map.polygons).outwardNormals);
  const { polygons } = nextMap;
  const { degenerate, duplicates } = polygonFaults(polygons);
  const empty = new Set(degenerate.filter(i => widthOf(polygons[i]) < INVISIBLE_WIDTH));
  // A see-through triangle drawn twice looks denser than one
  const copies = solidTexture ? duplicates.filter(i => opaque(polygons[i])) : [];
  const gone = [...removable(polygons, map, [...empty, ...copies], solidTexture)];
  let repaired = gone.length ? deleteSelection(nextMap, { ...emptySelection(), polygons: gone }) : nextMap;
  const used = new Set(map.props.map(prop => prop.style));
  // With a placed scenery of a wrong picture number the list cannot be put in order
  const listInOrder = !propsWithScenery(map).lostCount;
  const unused = new Set(map.scenery.flatMap((entry, i) => (listInOrder && !used.has(i + 1) && missing(entry.filename) ? [i + 1] : [])));
  if (unused.size) repaired = { ...repaired, ...removeSceneryStyles(repaired, unused) };
  const emptyGone = gone.filter(i => empty.has(i)).length;
  return { map: repaired, normals: fixed, empty: emptyGone, copies: gone.length - emptyGone, scenery: unused.size };
}
