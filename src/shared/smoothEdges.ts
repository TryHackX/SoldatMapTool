import type { PmsMapData, PmsVertex } from './pmsParser';

/** A side of a triangle that the game softens with the edge picture of the texture. */
export interface SmoothEdge {
  a: PmsVertex;
  b: PmsVertex;
  /** Row number of the triangle it belongs to */
  polygon: number;
  /** Drawn with the background polygons */
  back: boolean;
}

// Exact OpenSoldat PolyMap.pas CollisionTestExcept EXCLUDED polygon types
const SMOOTH_EDGE_EXCLUDED_POLY_TYPES = new Set<number>([1, 2, 3, 11, 24, 25]);

/**
 * Exact port of OpenSoldat TPolyMap.PointInPoly (shared/PolyMap.pas)
 */
function pointInPoly(
  px: number,
  py: number,
  a: PmsVertex,
  b: PmsVertex,
  c: PmsVertex
): boolean {
  const apX = px - a.x;
  const apY = py - a.y;
  const pAb = (b.x - a.x) * apY - (b.y - a.y) * apX > 0;
  const pAc = (c.x - a.x) * apY - (c.y - a.y) * apX > 0;
  if (pAc === pAb) return false;
  if (((c.x - b.x) * (py - b.y) - (c.y - b.y) * (px - b.x) > 0) !== pAb) return false;
  return true;
}

/**
 * Pascal Round() — banker's rounding (half to even), used by PolyMap.pas sector lookups.
 */
function pascalRound(v: number): number {
  const f = Math.floor(v);
  const diff = v - f;
  if (diff > 0.5) return f + 1;
  if (diff < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

/**
 * Returns the smooth-edge "is this edge midpoint covered by another polygon" test.
 * Uses the map's own PMS sector table exactly like TPolyMap.CollisionTestExcept (Round()-based sector,
 * 1-based polygon numbers, EXCLUDED types); falls back to a spatial grid when the table is unusable.
 */
function createEdgeCoverageTest(
  map: PmsMapData,
  forceDynamicSpatialGrid = false
): (mx: number, my: number, selfIdx: number) => boolean {
  const n = map.sectorsNum;
  const div = map.sectorsDivision;
  const side = 2 * n + 1;
  const sectors = map.sectorsPolys;
  const polys = map.polygons;

  if (!forceDynamicSpatialGrid && sectors && div > 0 && n >= 0 && sectors.length === side * side) {
    return (mx, my, selfIdx) => {
      const kx = pascalRound(mx / div);
      const ky = pascalRound(my / div);
      if (!(kx > -n && kx < n && ky > -n && ky < n)) return false;
      const list = sectors[(kx + n) * side + (ky + n)];
      for (let j = 0; j < list.length; j++) {
        const w = list[j] - 1;
        if (w === selfIdx || w < 0 || w >= polys.length) continue;
        const pw = polys[w];
        if (SMOOTH_EDGE_EXCLUDED_POLY_TYPES.has(pw.polyType)) continue;
        if (pointInPoly(mx, my, pw.vertices[0], pw.vertices[1], pw.vertices[2])) return true;
      }
      return false;
    };
  }

  // Triangles by place. The cells follow the size of the triangles, because a drag asks this for every side in each frame
  const reach = Math.max(64, div || 128);
  const box = new Float64Array(polys.length * 4);
  const solid: number[] = [];
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (let i = 0; i < polys.length; i++) {
    const poly = polys[i];
    if (SMOOTH_EDGE_EXCLUDED_POLY_TYPES.has(poly.polyType)) continue;
    const [v0, v1, v2] = poly.vertices;
    const x0 = Math.min(v0.x, v1.x, v2.x);
    const y0 = Math.min(v0.y, v1.y, v2.y);
    const x1 = Math.max(v0.x, v1.x, v2.x);
    const y1 = Math.max(v0.y, v1.y, v2.y);
    const sectorsX = Math.floor(x1 / reach) - Math.floor(x0 / reach) + 1;
    const sectorsY = Math.floor(y1 / reach) - Math.floor(y0 / reach) + 1;
    if (!(sectorsX * sectorsY <= 4096)) continue; // degenerate giant polygon, or a corner that is no number
    box[i * 4] = x0;
    box[i * 4 + 1] = y0;
    box[i * 4 + 2] = x1;
    box[i * 4 + 3] = y1;
    solid.push(i);
    left = Math.min(left, x0);
    top = Math.min(top, y0);
    right = Math.max(right, x1);
    bottom = Math.max(bottom, y1);
  }
  if (!solid.length) return () => false;
  const width = right - left;
  const height = bottom - top;
  const cell = Math.max(16, Math.sqrt((width * height) / solid.length), width / 256, height / 256);
  const columns = Math.floor(width / cell) + 1;
  const rows = Math.floor(height / cell) + 1;
  const cells = Array.from({ length: columns * rows }, (): number[] => []);
  for (const i of solid) {
    const lastColumn = Math.floor((box[i * 4 + 2] - left) / cell);
    const lastRow = Math.floor((box[i * 4 + 3] - top) / cell);
    for (let r = Math.floor((box[i * 4 + 1] - top) / cell); r <= lastRow; r++) {
      for (let c = Math.floor((box[i * 4] - left) / cell); c <= lastColumn; c++) cells[r * columns + c].push(i);
    }
  }
  return (mx, my, selfIdx) => {
    if (!(mx >= left && mx <= right && my >= top && my <= bottom)) return false;
    const here = cells[Math.floor((my - top) / cell) * columns + Math.floor((mx - left) / cell)];
    for (let n = 0; n < here.length; n++) {
      const w = here[n];
      const b = w * 4;
      if (w === selfIdx || mx < box[b] || mx > box[b + 2] || my < box[b + 1] || my > box[b + 3]) continue;
      const pw = polys[w].vertices;
      if (pointInPoly(mx, my, pw[0], pw[1], pw[2])) return true;
    }
    return false;
  };
}

/** The sides the game softens: those of opaque triangles whose middle no other triangle covers. */
export function smoothEdges(map: PmsMapData, forceDynamicSpatialGrid = false): SmoothEdge[] {
  const isCovered = createEdgeCoverageTest(map, forceDynamicSpatialGrid);
  const edges: SmoothEdge[] = [];
  for (let i = 0; i < map.polygons.length; i++) {
    const poly = map.polygons[i];
    const back = poly.polyType === 24 || poly.polyType === 25;
    let j = 2;
    for (let k = 0; k < 3; k++) {
      const a = poly.vertices[k];
      const b = poly.vertices[j];
      j = k;
      if (Math.min(a.color.a, b.color.a) <= 128) continue;
      if (isCovered(a.x + (b.x - a.x) * 0.5, a.y + (b.y - a.y) * 0.5, i)) continue;
      edges.push({ a, b, polygon: i, back });
    }
  }
  return edges;
}
