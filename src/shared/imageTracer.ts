import earcut from 'earcut';
import {
  computeWorldAlignedUv,
  createPolygonFromPoints,
  earClipTriangulate,
  polygonSignedArea2,
  segmentsIntersect,
} from './pmsCompiler';
import { simplifyPolylineRdp, type Point } from './polygonGeometry';
import { SOLDAT_MAP_LIMITS, type PmsPolygon, type PmsVertex } from './pmsParser';
import { RgbaColor } from './soldatConstants';

/**
 * Ramer–Douglas–Peucker closed ring simplification.
 * Splits at the two maximally separated vertices so closed loops never collapse prematurely.
 */
function simplifyClosedContourRdp(ring: ReadonlyArray<Point>, epsilon: number): Point[] {
  if (ring.length <= 3 || epsilon <= 0) return ring.map((p) => ({ x: p.x, y: p.y }));

  // Find anchor 0 and farthest vertex from anchor 0
  let iA = 0;
  let maxFrom0 = -1;
  for (let i = 1; i < ring.length; i++) {
    const d = (ring[i].x - ring[0].x) ** 2 + (ring[i].y - ring[0].y) ** 2;
    if (d > maxFrom0) {
      maxFrom0 = d;
      iA = i;
    }
  }
  // Find farthest vertex from iA
  let iB = (iA + Math.floor(ring.length / 2)) % ring.length;
  let maxFromA = -1;
  for (let i = 0; i < ring.length; i++) {
    if (i === iA) continue;
    const d = (ring[i].x - ring[iA].x) ** 2 + (ring[i].y - ring[iA].y) ** 2;
    if (d > maxFromA) {
      maxFromA = d;
      iB = i;
    }
  }

  const ordered = (from: number, to: number): Point[] => {
    const out: Point[] = [];
    let cur = from;
    while (cur !== to) {
      out.push(ring[cur]);
      cur = (cur + 1) % ring.length;
    }
    out.push(ring[to]);
    return out;
  };

  const half1 = simplifyPolylineRdp(ordered(iA, iB), epsilon);
  const half2 = simplifyPolylineRdp(ordered(iB, iA), epsilon);
  const combined = [...half1.slice(0, -1), ...half2.slice(0, -1)];
  return combined.length >= 3 ? combined : ring.slice(0, 3).map((p) => ({ x: p.x, y: p.y }));
}

/**
 * Chaikin corner-smoothing on a closed polygon contour.
 */
function smoothClosedContour(ring: ReadonlyArray<Point>, passes: number): Point[] {
  let cur = ring.map((p) => ({ x: p.x, y: p.y }));
  const nPasses = Math.max(0, Math.min(3, Math.floor(passes)));
  for (let pass = 0; pass < nPasses; pass++) {
    if (cur.length < 3 || cur.length > 512) break;
    const next: Point[] = [];
    for (let i = 0; i < cur.length; i++) {
      const a = cur[i];
      const b = cur[(i + 1) % cur.length];
      next.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 });
      next.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
    }
    cur = next;
  }
  return cur;
}

/** Above this many points the search for crossings would stall the live preview. */
const MAX_UNTANGLED = 1000;
/** An outline that touches itself can swap the same sides for ever. */
const MAX_UNTANGLE_ROUNDS = 40;

/**
 * Untangles minor self-crossings in freehand loops via 2-opt segment uncrossing.
 */
function untangleClosedContour(ring: ReadonlyArray<Point>): Point[] {
  const pts = ring.map((p) => ({ x: p.x, y: p.y }));
  const n = pts.length;
  if (n < 4 || n > MAX_UNTANGLED) return pts;

  // Shrink segments slightly so shared endpoints don't count as crossings
  const shrink = (p: Point, q: Point) => ({ x: p.x + (q.x - p.x) * 1e-4, y: p.y + (q.y - p.y) * 1e-4 });
  let maxSwaps = n * 2;
  let changed = true;
  for (let round = 0; changed && maxSwaps > 0 && round < MAX_UNTANGLE_ROUNDS; round++) {
    changed = false;
    for (let i = 0; i < n; i++) {
      // Of the side at i only its end can change while the others are looked through
      const a1 = pts[i];
      let a2 = pts[i + 1], left = 0, right = 0, top = 0, bottom = 0;
      const measure = () => {
        a2 = pts[i + 1];
        [left, right, top, bottom] = [Math.min(a1.x, a2.x), Math.max(a1.x, a2.x), Math.min(a1.y, a2.y), Math.max(a1.y, a2.y)];
      };
      if (i + 2 < n) measure();
      for (let j = i + 2; j < n && maxSwaps > 0; j++) {
        const jNext = j + 1 < n ? j + 1 : 0;
        if (i === jNext) continue;
        const b1 = pts[j], b2 = pts[jNext];
        if ((b1.x < left && b2.x < left) || (b1.x > right && b2.x > right) || (b1.y < top && b2.y < top) || (b1.y > bottom && b2.y > bottom)) continue;
        const sA1 = shrink(a1, a2), sA2 = shrink(a2, a1), sB1 = shrink(b1, b2), sB2 = shrink(b2, b1);
        if (!segmentsIntersect(sA1.x, sA1.y, sA2.x, sA2.y, sB1.x, sB1.y, sB2.x, sB2.y)) continue;
        for (let l = i + 1, r = j; l < r; l++, r--) [pts[l], pts[r]] = [pts[r], pts[l]];
        measure();
        changed = true;
        maxSwaps--;
      }
    }
  }
  return pts;
}

/** Smoothing doubles the points, so crossings are taken out while the outline is still short; a cut corner can add a last one. */
function smoothWithoutCrossings(ring: ReadonlyArray<Point>, passes: number): Point[] {
  const simple = untangleClosedContour(ring);
  return passes > 0 ? untangleClosedContour(smoothClosedContour(simple, passes)) : simple;
}

export interface LaserPolygonOptions {
  detailEpsilon?: number;
  smoothPasses?: number;
  polyType?: number;
  bounciness?: number;
  color?: RgbaColor;
  autoShadeDepth?: boolean;
  texWidth?: number;
  texHeight?: number;
}

/** The simplified closed contour of a Laser stroke. */
export function laserContour(
  rawPoints: ReadonlyArray<Point>,
  detailEpsilon = 10,
  smoothPasses = 0
): Point[] {
  if (rawPoints.length < 3) return rawPoints.map((p) => ({ x: p.x, y: p.y }));
  const deduped: Point[] = [rawPoints[0]];
  for (let i = 1; i < rawPoints.length; i++) {
    const prev = deduped[deduped.length - 1];
    if (Math.hypot(rawPoints[i].x - prev.x, rawPoints[i].y - prev.y) >= 1.5) {
      deduped.push(rawPoints[i]);
    }
  }
  if (deduped.length < 3) return deduped;
  return smoothWithoutCrossings(simplifyClosedContourRdp(deduped, Math.max(1, detailEpsilon)), smoothPasses);
}

/**
 * Converts a freehand "Laser" stroke into clean, clockwise Soldat `.pms` triangles.
 */
export function freehandLaserToPolygons(
  rawPoints: ReadonlyArray<Point>,
  options?: LaserPolygonOptions
): PmsPolygon[] {
  const contour = laserContour(
    rawPoints,
    options?.detailEpsilon ?? 10,
    options?.smoothPasses ?? 0
  );
  if (contour.length < 3) return [];

  const tris = earClipTriangulate(contour);
  if (tris.length === 0) return [];

  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of contour) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const spanY = Math.max(1, maxY - minY);
  const baseColor = options?.color ?? { r: 255, g: 255, b: 255, a: 255 };
  const tw = options?.texWidth ?? 128;
  const th = options?.texHeight ?? 128;

  const out: PmsPolygon[] = [];
  for (const tri of tris) {
    const poly = createPolygonFromPoints(tri, {
      polyType: options?.polyType ?? 0,
      bounciness: options?.bounciness ?? 1,
      color: baseColor,
      texWidth: tw,
      texHeight: th,
    });

    if (options?.autoShadeDepth) {
      const shadedVerts = poly.vertices.map((v) => {
        const t = Math.max(0, Math.min(1, (v.y - minY) / spanY));
        // Top sunlit rim ~1.08x brighter, bottom rock underside ~0.58x darker
        const mult = 1.06 - t * 0.48;
        return {
          ...v,
          color: {
            r: Math.max(0, Math.min(255, Math.round(baseColor.r * mult))),
            g: Math.max(0, Math.min(255, Math.round(baseColor.g * mult))),
            b: Math.max(0, Math.min(255, Math.round(baseColor.b * mult))),
            a: baseColor.a,
          },
        };
      }) as [PmsVertex, PmsVertex, PmsVertex];
      out.push({ ...poly, vertices: shadedVerts });
    } else {
      out.push(poly);
    }
  }
  return out;
}

export type ImageTraceMode = 'alpha' | 'luminance_dark' | 'luminance_light';

export interface ImageTraceOptions {
  mode?: ImageTraceMode;
  /** 0..255 alpha or luminance cutoff (default 128) */
  threshold?: number;
  /** RDP contour simplification tolerance in image pixels (default 1.5) */
  simplifyEpsilonPx?: number;
  /** Chaikin corner smoothing iterations 0..2 (default 0) */
  smoothPasses?: number;
  /** World units per source image pixel (default 2.0) */
  worldScale?: number;
  /** World X center where traced shape is placed (default 0) */
  centerX?: number;
  /** World Y center where traced shape is placed (default 0) */
  centerY?: number;
  /** Sample RGBA vertex colors directly from image pixels (default true) */
  sampleImageColors?: boolean;
  /** Fallback flat vertex color when sampleImageColors is false */
  flatColor?: RgbaColor;
  polyType?: number;
  texWidth?: number;
  texHeight?: number;
  /** Minimum pixels of an island or a hole to keep (default 6) */
  minIslandPixels?: number;
  /** Max islands to vectorize (default 24) */
  maxIslands?: number;
}

export interface ImageTraceResult {
  polygons: PmsPolygon[];
  islandCount: number;
  /** Shapes in the picture, also those above `maxIslands` */
  islandsFound: number;
  /** Nothing was made, because the openings alone take more polygons than a map can have */
  tooMany?: true;
}

/** The longest side of a picture the tracer is meant for; the window scales larger ones down to it. */
export const MAX_TRACE_DIM = 256;

/** How the shapes of a picture stand out: by transparency, or else against the brightness of its border. */
export function suggestTraceMode(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): ImageTraceMode {
  let border = 0, count = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4, r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
      if (rgba[i + 3] < 128 || (r === 0 && g === 255 && b === 0)) return 'alpha';
      if (x > 0 && y > 0 && x < width - 1 && y < height - 1) continue;
      border += luminance(r, g, b);
      count++;
    }
  }
  return border / count >= 128 ? 'luminance_dark' : 'luminance_light';
}

function luminance(r: number, g: number, b: number) {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function ringArea2(ring: ReadonlyArray<Point>): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    sum += p.x * q.y - q.x * p.y;
  }
  return sum;
}

/** An outline with its sides by the rows of pixels they pass, so that only those near a place are asked */
class TracedRing {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  private rows?: Map<number, number[]>;

  constructor(readonly points: ReadonlyArray<Point>) {
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (const { x, y } of points) {
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
    [this.left, this.right, this.top, this.bottom] = [left, right, top, bottom];
  }

  /** The sides that pass a row, each by the number of its first corner */
  private sides(row: number): readonly number[] {
    if (!this.rows) {
      this.rows = new Map();
      for (let i = 0, n = this.points.length; i < n; i++) {
        const a = this.points[i].y, b = this.points[(i + 1) % n].y;
        for (let at = Math.floor(Math.min(a, b)); at <= Math.max(a, b); at++) {
          const there = this.rows.get(at);
          if (there) there.push(i);
          else this.rows.set(at, [i]);
        }
      }
    }
    return this.rows.get(row) ?? [];
  }

  private apart(other: TracedRing): boolean {
    return other.right < this.left || other.left > this.right || other.bottom < this.top || other.top > this.bottom;
  }

  /** Whether it lies in another one it does not cross. The corners may touch, so the middles of its sides are asked. */
  inside(ring: TracedRing): boolean {
    if (this.apart(ring)) return false;
    const { points } = this, n = ring.points.length;
    let within = 0;
    points.forEach((a, k) => {
      const b = points[(k + 1) % points.length], x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
      let odd = false;
      for (const i of ring.sides(Math.floor(y))) {
        const p = ring.points[i], q = ring.points[(i + 1) % n];
        if ((q.y > y) !== (p.y > y) && x < ((p.x - q.x) * (y - q.y)) / (p.y - q.y) + q.x) odd = !odd;
      }
      if (odd) within++;
    });
    return within * 2 > points.length;
  }

  /** True when two outlines really cross; touching in a point is allowed. */
  crosses(ring: TracedRing): boolean {
    if (this.apart(ring)) return false;
    const { points } = this, n = ring.points.length;
    for (let i = 0; i < points.length; i++) {
      const p = points[i], q = points[(i + 1) % points.length];
      const left = Math.min(p.x, q.x), right = Math.max(p.x, q.x), top = Math.min(p.y, q.y), bottom = Math.max(p.y, q.y);
      if (right < ring.left || left > ring.right) continue;
      for (let row = Math.floor(top); row <= bottom; row++) for (const j of ring.sides(row)) {
        const r = ring.points[j], s = ring.points[(j + 1) % n];
        if ((r.x < left && s.x < left) || (r.x > right && s.x > right) || (r.y < top && s.y < top) || (r.y > bottom && s.y > bottom)) continue;
        if (polygonSignedArea2(p, q, r) * polygonSignedArea2(p, q, s) < 0 && polygonSignedArea2(r, s, p) * polygonSignedArea2(r, s, q) < 0) return true;
      }
    }
    return false;
  }
}

/** The outer line of a shape and its holes, both simplified. A hole that would then cross another line is left out. */
function simplifyShape(outerRaw: Point[], holesRaw: Point[][], epsilon: number, smoothPasses: number) {
  const outline = (ring: Point[]) => new TracedRing(smoothWithoutCrossings(simplifyClosedContourRdp(ring, epsilon), smoothPasses));
  const outer = outline(outerRaw), holes: TracedRing[] = [];
  let lost = 0;
  for (const raw of holesRaw) {
    const hole = outline(raw);
    if (!hole.crosses(outer) && hole.inside(outer) && holes.every((other) => !hole.crosses(other) && !hole.inside(other))) holes.push(hole);
    else lost -= ringArea2(raw);
  }
  return { outer: outer.points, holes: holes.map(({ points }) => points), lost };
}

/** Whether a pixel belongs to a shape */
function solidPixels(rgba: Uint8Array | Uint8ClampedArray, imgWidth: number, options: ImageTraceOptions): (px: number, py: number) => boolean {
  const mode = options.mode ?? 'alpha', threshold = Math.max(1, Math.min(254, options.threshold ?? 128));
  return (px, py) => {
    const idx = (py * imgWidth + px) * 4;
    const r = rgba[idx];
    const g = rgba[idx + 1];
    const b = rgba[idx + 2];
    const a = rgba[idx + 3];
    if (r === 0 && g === 255 && b === 0) return false; // the game draws pure green as transparent
    if (mode === 'alpha') {
      return a >= threshold;
    }
    if (a < 32) return false;
    const lum = luminance(r, g, b);
    return mode === 'luminance_dark' ? lum <= threshold : lum >= threshold;
  };
}

/** A shape as the pixels draw it. The size of a hole is twice its area. */
interface PixelShape { pixels: number; outer: Point[]; holes: Array<{ ring: Point[]; size: number }> }

/** The largest shapes of a picture with their holes, the largest first, and how many shapes there are. */
function findShapes(isPixelSolid: (px: number, py: number) => boolean, gw: number, gh: number, options: ImageTraceOptions): { shapes: PixelShape[]; found: number } {
  // 1. Build binary foreground mask
  const mask = new Uint8Array(gw * gh);
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      if (isPixelSolid(x, y)) mask[y * gw + x] = 1;
    }
  }

  // 2. 4-connected BFS to extract clean foreground islands sorted by pixel area
  const visited = new Uint8Array(gw * gh);
  const islands: number[][] = [];
  const minIslandPixels = Math.max(1, options.minIslandPixels ?? 6);
  const queue = new Int32Array(gw * gh);

  for (let start = 0; start < gw * gh; start++) {
    if (!mask[start] || visited[start]) continue;
    visited[start] = 1;
    let qHead = 0;
    let qTail = 0;
    queue[qTail++] = start;
    const cells: number[] = [];

    while (qHead < qTail) {
      const cur = queue[qHead++];
      cells.push(cur);
      const cx = cur % gw;
      const cy = (cur - cx) / gw;
      if (cx > 0) {
        const n = cur - 1;
        if (mask[n] && !visited[n]) {
          visited[n] = 1;
          queue[qTail++] = n;
        }
      }
      if (cx + 1 < gw) {
        const n = cur + 1;
        if (mask[n] && !visited[n]) {
          visited[n] = 1;
          queue[qTail++] = n;
        }
      }
      if (cy > 0) {
        const n = cur - gw;
        if (mask[n] && !visited[n]) {
          visited[n] = 1;
          queue[qTail++] = n;
        }
      }
      if (cy + 1 < gh) {
        const n = cur + gw;
        if (mask[n] && !visited[n]) {
          visited[n] = 1;
          queue[qTail++] = n;
        }
      }
    }

    if (cells.length >= minIslandPixels) {
      islands.push(cells);
    }
  }

  islands.sort((a, b) => b.length - a.length);
  const keptIslands = islands.slice(0, Math.max(1, options.maxIslands ?? 24));

  const shapes: PixelShape[] = [];
  const islandStamp = new Int32Array(gw * gh);
  let stampToken = 1;

  for (const cells of keptIslands) {
    const token = stampToken++;
    for (const c of cells) islandStamp[c] = token;

    // Emit directed CW boundary segments on the (gw+1) x (gh+1) corner lattice
    const stride = gw + 1;
    const outgoing = new Map<number, number[]>();
    const addEdge = (x1: number, y1: number, x2: number, y2: number) => {
      const u = y1 * stride + x1;
      const v = y2 * stride + x2;
      let list = outgoing.get(u);
      if (!list) {
        list = [];
        outgoing.set(u, list);
      }
      list.push(v);
    };

    for (const c of cells) {
      const gx = c % gw;
      const gy = (c - gx) / gw;
      // Top edge
      if (gy === 0 || islandStamp[c - gw] !== token) addEdge(gx, gy, gx + 1, gy);
      // Right edge
      if (gx + 1 === gw || islandStamp[c + 1] !== token) addEdge(gx + 1, gy, gx + 1, gy + 1);
      // Bottom edge
      if (gy + 1 === gh || islandStamp[c + gw] !== token) addEdge(gx + 1, gy + 1, gx, gy + 1);
      // Left edge
      if (gx === 0 || islandStamp[c - 1] !== token) addEdge(gx, gy + 1, gx, gy);
    }

    // Chain directed boundary segments into closed loops
    const loops: Point[][] = [];
    for (const [startVertex, startTargets] of outgoing.entries()) {
      while (startTargets.length > 0) {
        const loop: Point[] = [];
        let cur = startVertex;
        let safety = cells.length * 4 + 16;
        while (safety-- > 0) {
          const cx = cur % stride;
          const cy = (cur - cx) / stride;
          loop.push({ x: cx, y: cy });
          const nextList = outgoing.get(cur);
          if (!nextList || nextList.length === 0) break;
          const nxt = nextList.pop()!;
          if (nxt === startVertex) break;
          cur = nxt;
        }
        if (loop.length >= 4) {
          loops.push(loop);
        }
      }
    }

    // The outer boundary of a CW-traced island has positive signed double-area, its holes have negative area
    const cornersOnly = (loop: Point[]) => loop.filter((curr, i) =>
      Math.abs(polygonSignedArea2(loop[(i + loop.length - 1) % loop.length], curr, loop[(i + 1) % loop.length])) > 1e-5);
    const bySize = loops.map((loop) => ({ loop, area2: ringArea2(loop) })).sort((a, b) => a.area2 - b.area2);
    shapes.push({
      pixels: cells.length, outer: cornersOnly(bySize[bySize.length - 1].loop),
      holes: bySize.filter(({ area2 }) => -area2 >= minIslandPixels * 2).map(({ loop, area2 }) => ({ ring: cornersOnly(loop), size: -area2 })),
    });
  }
  return { shapes, found: islands.length };
}

/** The shapes and holes of at least so many pixels */
const largeShapes = (shapes: PixelShape[], minIslandPixels: number): PixelShape[] =>
  shapes.filter(({ pixels }) => pixels >= minIslandPixels).map((shape) => ({ ...shape, holes: shape.holes.filter(({ size }) => size >= minIslandPixels * 2) }));

/** So many polygons the shapes take however coarse they are: a hole has three corners at least, and two sides lead to it */
const fewestPolygons = (shapes: PixelShape[]) => shapes.reduce((sum, { holes }) => sum + 1 + 5 * holes.length, 0);

/** Fills shapes with clockwise triangles; nothing when they are more than `most`. */
function fillShapes(
  shapes: PixelShape[],
  isPixelSolid: (px: number, py: number) => boolean,
  rgba: Uint8Array | Uint8ClampedArray,
  imgWidth: number,
  imgHeight: number,
  options: ImageTraceOptions,
  most = Infinity
): PmsPolygon[] | undefined {
  const worldScale = options.worldScale && options.worldScale > 0 ? options.worldScale : 2;
  const centerX = options.centerX ?? 0;
  const centerY = options.centerY ?? 0;
  const simplifyEps = Math.max(0.4, options.simplifyEpsilonPx ?? 1.5);
  const smoothPasses = options.smoothPasses ?? 0;
  const sampleColors = options.sampleImageColors !== false;
  const flatColor = options.flatColor ?? { r: 255, g: 255, b: 255, a: 255 };
  const tw = options.texWidth ?? 128;
  const th = options.texHeight ?? 128;

  const gridToWorld = (gx: number, gy: number): Point => ({
    x: centerX + (gx - imgWidth * 0.5) * worldScale,
    y: centerY + (gy - imgHeight * 0.5) * worldScale,
  });

  const sampleColorAtWorld = (wx: number, wy: number): RgbaColor => {
    const px = Math.max(
      0,
      Math.min(imgWidth - 1, Math.round((wx - centerX) / worldScale + imgWidth * 0.5))
    );
    const py = Math.max(
      0,
      Math.min(imgHeight - 1, Math.round((wy - centerY) / worldScale + imgHeight * 0.5))
    );
    // Search tiny 3x3 neighborhood so boundary vertices sample interior foreground color instead of transparent edge
    let bestIdx = (py * imgWidth + px) * 4;
    for (let dy = 0; dy <= 2; dy = dy === 0 ? 1 : dy === 1 ? -1 : 3) {
      for (let dx = 0; dx <= 2; dx = dx === 0 ? 1 : dx === 1 ? -1 : 3) {
        const sx = Math.max(0, Math.min(imgWidth - 1, px + dx));
        const sy = Math.max(0, Math.min(imgHeight - 1, py + dy));
        if (isPixelSolid(sx, sy)) {
          bestIdx = (sy * imgWidth + sx) * 4;
          return {
            r: rgba[bestIdx],
            g: rgba[bestIdx + 1],
            b: rgba[bestIdx + 2],
            a: Math.max(64, rgba[bestIdx + 3]),
          };
        }
      }
    }
    return {
      r: rgba[bestIdx],
      g: rgba[bestIdx + 1],
      b: rgba[bestIdx + 2],
      a: 255,
    };
  };

  const outlines: Array<ReturnType<typeof simplifyShape>> = [];
  let triangles = 0;
  for (const { pixels, outer, holes } of shapes) {
    const rings = holes.map(({ ring }) => ring);
    // On a thin ring both lines can move across each other. Finer lines keep a hole that matters.
    let shape = simplifyShape(outer, rings, simplifyEps, smoothPasses);
    for (let eps = simplifyEps / 2; eps >= 0.2 && shape.lost > pixels * 0.1; eps /= 2) {
      shape = simplifyShape(outer, rings, eps, smoothPasses);
    }
    // Every corner makes a triangle, and every hole two more
    triangles += shape.outer.length - 2 + shape.holes.reduce((sum, hole) => sum + hole.length + 2, 0);
    if (triangles > most) return undefined;
    outlines.push(shape);
  }

  const polygons: PmsPolygon[] = [];
  for (const shape of outlines) {
    const points = [shape.outer, ...shape.holes].flat().map((p) => gridToWorld(p.x, p.y));
    const holeStarts: number[] = [];
    for (let at = shape.outer.length, h = 0; h < shape.holes.length; at += shape.holes[h++].length) holeStarts.push(at);

    const ids = earcut(points.flatMap((p) => [p.x, p.y]), holeStarts);
    const tris: [Point, Point, Point][] = [];
    for (let i = 0; i < ids.length; i += 3) tris.push([points[ids[i]], points[ids[i + 1]], points[ids[i + 2]]]);
    for (const tri of tris) {
      if (Math.abs(polygonSignedArea2(...tri)) < 1.0) continue;
      if (polygons.length >= 4800) break; // Stay safely under Soldat's 5000 polygon limit!

      const basePoly = createPolygonFromPoints(tri, {
        polyType: options.polyType ?? 0,
        color: flatColor,
        texWidth: tw,
        texHeight: th,
      });

      if (sampleColors) {
        const coloredVerts = basePoly.vertices.map((v) => {
          const uv = computeWorldAlignedUv(v.x, v.y, tw, th);
          return {
            ...v,
            u: uv.u,
            v: uv.v,
            color: sampleColorAtWorld(v.x, v.y),
          };
        }) as [PmsVertex, PmsVertex, PmsVertex];
        polygons.push({ ...basePoly, vertices: coloredVerts });
      } else {
        polygons.push(basePoly);
      }
    }
  }

  return polygons;
}

/**
 * Vectorizes an RGBA bitmap buffer into clockwise Soldat `.pms` polygons.
 * Uses connected-component filtering + exact directed grid-edge contour chaining + RDP simplification + earcut with holes.
 */
export function traceImageToPolygons(
  rgba: Uint8Array | Uint8ClampedArray,
  imgWidth: number,
  imgHeight: number,
  options: ImageTraceOptions = {}
): ImageTraceResult {
  return traceWithin(rgba, imgWidth, imgHeight, options, Infinity);
}

/** The coarsest outline tried, in pixels of the picture; beyond it a letter is no letter any more */
const COARSEST_PX = 16;

/**
 * Traces a picture into about `most` polygons at the most: the outline gets coarser until it fits, then the smallest shapes
 * and openings are left out. A shape that needs more all the same stays whole.
 */
export function traceWithin(
  rgba: Uint8Array | Uint8ClampedArray,
  imgWidth: number,
  imgHeight: number,
  options: ImageTraceOptions,
  most: number
): ImageTraceResult {
  if (imgWidth <= 0 || imgHeight <= 0 || rgba.length < imgWidth * imgHeight * 4) {
    return { polygons: [], islandCount: 0, islandsFound: 0 };
  }
  let simplifyEpsilonPx = options.simplifyEpsilonPx ?? 1.5, minIslandPixels = options.minIslandPixels ?? 6, smoothPasses = options.smoothPasses ?? 0;
  const isPixelSolid = solidPixels(rgba, imgWidth, options), { shapes, found } = findShapes(isPixelSolid, imgWidth, imgHeight, options);
  if (fewestPolygons(shapes) > SOLDAT_MAP_LIMITS.maxPolys) return { polygons: [], islandCount: 0, islandsFound: found, tooMany: true };
  for (;;) {
    const large = largeShapes(shapes, minIslandPixels), coarser = simplifyEpsilonPx < COARSEST_PX, fewer = minIslandPixels < imgWidth * imgHeight * 0.05;
    const last = !smoothPasses && !coarser && !fewer;
    if (last || fewestPolygons(large) <= most) {
      const polygons = fillShapes(large, isPixelSolid, rgba, imgWidth, imgHeight, { ...options, simplifyEpsilonPx, smoothPasses }, last ? Infinity : most);
      if (polygons) return { polygons, islandCount: large.length, islandsFound: found };
    }
    // Rounded corners cost twice the points and show less than the outline itself
    if (smoothPasses > 0) smoothPasses--;
    else if (coarser) simplifyEpsilonPx *= 1.3;
    else minIslandPixels *= 2;
  }
}
