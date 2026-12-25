import type { PmsPolygon } from './pmsParser';
import { doesPolyCollideSoldier } from './soldatConstants';

export interface Point { x: number; y: number }

/**
 * Twice the signed area of triangle (v0, v1, v2) in Soldat's Y-down world space (+X right, +Y down).
 * Positive (> 0) means Clockwise (CW), which is what Soldat / OpenSoldat expects for valid collision normals.
 */
export function polygonSignedArea2(v0: Point, v1: Point, v2: Point): number {
  return (v1.x - v0.x) * (v2.y - v0.y) - (v1.y - v0.y) * (v2.x - v0.x);
}

export function triangleCentre([a, b, c]: readonly Point[]): Point {
  return { x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3 };
}

/** True when the point lies inside or on the edge of the triangle (either winding) */
export function pointInTriInclusive(px: number, py: number, a: Point, b: Point, c: Point): boolean {
  const d1 = (px - b.x) * (a.y - b.y) - (a.x - b.x) * (py - b.y);
  const d2 = (px - c.x) * (b.y - c.y) - (b.x - c.x) * (py - c.y);
  const d3 = (px - a.x) * (c.y - a.y) - (c.x - a.x) * (py - a.y);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

export function pointInRing(x: number, y: number, ring: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const p = ring[i], q = ring[j];
    if ((p.y > y) !== (q.y > y) && x < ((q.x - p.x) * (y - p.y)) / (q.y - p.y) + p.x) inside = !inside;
  }
  return inside;
}

/** The point of the segment a-b nearest to (px, py); `t` says how far along it lies, from 0 at a to 1 at b */
export function closestOnSegment(px: number, py: number, a: Point, b: Point): { x: number; y: number; t: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return { x: a.x, y: a.y, t: 0 };
  const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / lenSq));
  return { x: a.x + dx * t, y: a.y + dy * t, t };
}

/** Leaves out the points of a line that lie within `epsilon` of the simpler one (Ramer-Douglas-Peucker) */
export function simplifyPolylineRdp(points: readonly Point[], epsilon: number): Point[] {
  if (points.length <= 2 || epsilon <= 0) return points.map((p) => ({ x: p.x, y: p.y }));
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const segments: [number, number][] = [[0, points.length - 1]];
  while (segments.length) {
    const [first, last] = segments.pop()!;
    let farthest = -1, maxDist = epsilon;
    for (let i = first + 1; i < last; i++) {
      const p = points[i], on = closestOnSegment(p.x, p.y, points[first], points[last]);
      const distance = Math.hypot(p.x - on.x, p.y - on.y);
      if (distance > maxDist) { maxDist = distance; farthest = i; }
    }
    if (farthest !== -1) {
      keep[farthest] = 1;
      segments.push([first, farthest], [farthest, last]);
    }
  }
  return points.filter((_, i) => keep[i]).map(p => ({x:p.x, y:p.y}));
}

function orient2d(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number
): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function onSegment(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  px: number,
  py: number
): boolean {
  return (
    px >= Math.min(ax, bx) - 1e-6 &&
    px <= Math.max(ax, bx) + 1e-6 &&
    py >= Math.min(ay, by) - 1e-6 &&
    py <= Math.max(ay, by) + 1e-6
  );
}

export function segmentsIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number
): boolean {
  const o1 = orient2d(ax, ay, bx, by, cx, cy);
  const o2 = orient2d(ax, ay, bx, by, dx, dy);
  const o3 = orient2d(cx, cy, dx, dy, ax, ay);
  const o4 = orient2d(cx, cy, dx, dy, bx, by);

  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) {
    return true;
  }
  if (Math.abs(o1) <= 1e-6 && onSegment(ax, ay, bx, by, cx, cy)) return true;
  if (Math.abs(o2) <= 1e-6 && onSegment(ax, ay, bx, by, dx, dy)) return true;
  if (Math.abs(o3) <= 1e-6 && onSegment(cx, cy, dx, dy, ax, ay)) return true;
  if (Math.abs(o4) <= 1e-6 && onSegment(cx, cy, dx, dy, bx, by)) return true;
  return false;
}

/**
 * Triangulates a simple closed 2D polygon into Clockwise (CW) triangles in Soldat Y-down space.
 * Returns clockwise point triples. A crossing or degenerate outline returns an empty mesh.
 */
export function earClipTriangulate(points: readonly Point[]): Array<[Point, Point, Point]> {
  // 1. Remove consecutive duplicate points
  const ring: Point[] = [];
  for (const pt of points) {
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
    const prev = ring[ring.length - 1];
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 0.05) {
      ring.push({ x: pt.x, y: pt.y });
    }
  }
  if (ring.length >= 2) {
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (Math.hypot(first.x - last.x, first.y - last.y) <= 0.05) {
      ring.pop();
    }
  }
  if (ring.length < 3) return [];
  // A crossing or touching outline has ambiguous solid space. Never fill its convex hull.
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    area += a.x * b.y - b.x * a.y;
    for (let j = i + 2; j < ring.length; j++) {
      if (i === 0 && j === ring.length - 1) continue;
      const c = ring[j], d = ring[(j + 1) % ring.length];
      if (segmentsIntersect(a.x, a.y, b.x, b.y, c.x, c.y, d.x, d.y)) return [];
    }
  }
  if (Math.abs(area) < 1e-5) return [];
  if (area < 0) ring.reverse();

  const indices = ring.map((_, i) => i);
  const uses = ring.map(() => 0);
  const triangles: Array<[Point, Point, Point]> = [];
  while (indices.length > 3) {
    const candidates = indices.map((curr, i) => {
      const prev = indices[(i + indices.length - 1) % indices.length];
      const next = indices[(i + 1) % indices.length];
      const a = ring[prev], b = ring[curr], c = ring[next];
      const cross = polygonSignedArea2(a, b, c);
      const diagonal2 = (a.x - c.x) ** 2 + (a.y - c.y) ** 2;
      // Prefer compact triangles and distribute internal edges across different corners.
      const score = cross / ((1 + diagonal2) * (1 + uses[prev] + uses[next]));
      return { i, prev, curr, next, cross, score };
    }).filter(ear => ear.cross > 1e-5).sort((a, b) => b.score - a.score);

    const ear = candidates.find(({ prev, curr, next }) => !indices.some(index => {
      if (index === prev || index === curr || index === next) return false;
      const p = ring[index];
      return pointInTriInclusive(p.x, p.y, ring[prev], ring[curr], ring[next]);
    }));
    if (!ear) return [];
    triangles.push([ring[ear.prev], ring[ear.curr], ring[ear.next]]);
    uses[ear.prev]++;
    uses[ear.next]++;
    indices.splice(ear.i, 1);
  }
  const [a, b, c] = indices.map(index => ring[index]);
  if (polygonSignedArea2(a, b, c) <= 1e-5) return [];
  triangles.push([a, b, c]);

  return triangles;
}

/** Intersect the actual exported mesh, merging the internal diagonals of adjacent faces. */
export function surfacesAt(polygons: readonly PmsPolygon[], x: number) {
  const solids: {top:number;bottom:number}[]=[];
  for (const p of polygons) {
    if (!doesPolyCollideSoldier(p.polyType,1,false)) continue;
    const hits:number[]=[];
    for (let i=0;i<3;i++) {
      const a=p.vertices[i],b=p.vertices[(i+1)%3];
      if ((a.x<=x && x<b.x) || (b.x<=x && x<a.x)) hits.push(a.y+(b.y-a.y)*(x-a.x)/(b.x-a.x));
    }
    if (hits.length===2) solids.push({top:Math.min(...hits),bottom:Math.max(...hits)});
  }
  const layers:typeof solids=[];
  for (const cell of solids.sort((a,b)=>a.top-b.top)) {
    const previous=layers.at(-1);
    if (previous && cell.top<=previous.bottom+0.001) previous.bottom=Math.max(previous.bottom,cell.bottom);
    else layers.push({...cell});
  }
  return layers;
}
