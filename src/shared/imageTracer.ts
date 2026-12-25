import earcut from 'earcut';
import {
  computeWorldAlignedUv,
  createPolygonFromPoints,
  earClipTriangulate,
  polygonSignedArea2,
  segmentsIntersect,
} from './pmsCompiler';
import { pointInRing, simplifyPolylineRdp, type Point } from './polygonGeometry';
import { PmsPolygon, PmsVertex } from './pmsParser';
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
  while (changed && maxSwaps > 0) {
    changed = false;
    for (let i = 0; i < n; i++) {
      for (let j = i + 2; j < n && maxSwaps > 0; j++) {
        const jNext = (j + 1) % n;
        if (i === jNext) continue;
        const a1 = pts[i], a2 = pts[i + 1], b1 = pts[j], b2 = pts[jNext];
        if (Math.max(a1.x, a2.x) < Math.min(b1.x, b2.x) || Math.max(b1.x, b2.x) < Math.min(a1.x, a2.x) ||
          Math.max(a1.y, a2.y) < Math.min(b1.y, b2.y) || Math.max(b1.y, b2.y) < Math.min(a1.y, a2.y)) continue;
        const sA1 = shrink(a1, a2), sA2 = shrink(a2, a1), sB1 = shrink(b1, b2), sB2 = shrink(b2, b1);
        if (!segmentsIntersect(sA1.x, sA1.y, sA2.x, sA2.y, sB1.x, sB1.y, sB2.x, sB2.y)) continue;
        for (let l = i + 1, r = j; l < r; l++, r--) [pts[l], pts[r]] = [pts[r], pts[l]];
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

/** Whether a ring lies in another one it does not cross. The corners may touch, so the middles of its sides are asked. */
function ringInside(inner: ReadonlyArray<Point>, ring: ReadonlyArray<Point>): boolean {
  const middles = inner.filter((a, k) => {
    const b = inner[(k + 1) % inner.length], x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
    return pointInRing(x, y, ring);
  });
  return middles.length * 2 > inner.length;
}

/** True when two outlines really cross; touching in a point is allowed. */
function ringsCross(a: ReadonlyArray<Point>, b: ReadonlyArray<Point>): boolean {
  for (let i = 0; i < a.length; i++) {
    const p = a[i], q = a[(i + 1) % a.length];
    const left = Math.min(p.x, q.x), right = Math.max(p.x, q.x), top = Math.min(p.y, q.y), bottom = Math.max(p.y, q.y);
    for (let j = 0; j < b.length; j++) {
      const r = b[j], s = b[(j + 1) % b.length];
      if ((r.x < left && s.x < left) || (r.x > right && s.x > right) || (r.y < top && s.y < top) || (r.y > bottom && s.y > bottom)) continue;
      if (polygonSignedArea2(p, q, r) * polygonSignedArea2(p, q, s) < 0 && polygonSignedArea2(r, s, p) * polygonSignedArea2(r, s, q) < 0) return true;
    }
  }
  return false;
}

/** The outer line of a shape and its holes, both simplified. A hole that would then cross another line is left out. */
function simplifyShape(outerRaw: Point[], holesRaw: Point[][], epsilon: number, smoothPasses: number) {
  const outline = (ring: Point[]) => smoothWithoutCrossings(simplifyClosedContourRdp(ring, epsilon), smoothPasses);
  const outer = outline(outerRaw), holes: Point[][] = [];
  let lost = 0;
  for (const raw of holesRaw) {
    const hole = outline(raw);
    const fits = !ringsCross(outer, hole) && ringInside(hole, outer) &&
      holes.every((other) => !ringsCross(other, hole) && !ringInside(hole, other));
    if (fits) holes.push(hole);
    else lost -= ringArea2(raw);
  }
  return { outer, holes, lost };
}

/**
 * Vectorizes an RGBA bitmap buffer into clockwise Soldat `.pms` polygons.
 * Uses connected-component filtering + exact directed grid-edge contour chaining + RDP simplification + earcut with holes.
 */
export function traceImageToPolygons(
  rgba: Uint8Array | Uint8ClampedArray,
  imgWidth: number,
  imgHeight: number,
  options?: ImageTraceOptions
): ImageTraceResult {
  if (imgWidth <= 0 || imgHeight <= 0 || rgba.length < imgWidth * imgHeight * 4) {
    return { polygons: [], islandCount: 0, islandsFound: 0 };
  }

  const mode = options?.mode ?? 'alpha';
  const threshold = Math.max(1, Math.min(254, options?.threshold ?? 128));
  const gw = imgWidth;
  const gh = imgHeight;

  // 1. Build binary foreground mask
  const mask = new Uint8Array(gw * gh);
  const isPixelSolid = (px: number, py: number): boolean => {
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

  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      if (isPixelSolid(x, y)) mask[y * gw + x] = 1;
    }
  }

  // 2. 4-connected BFS to extract clean foreground islands sorted by pixel area
  const visited = new Uint8Array(gw * gh);
  const islands: number[][] = [];
  const minIslandPixels = Math.max(1, options?.minIslandPixels ?? 6);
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
  const keptIslands = islands.slice(0, Math.max(1, options?.maxIslands ?? 24));

  const worldScale = options?.worldScale && options.worldScale > 0 ? options.worldScale : 2;
  const centerX = options?.centerX ?? 0;
  const centerY = options?.centerY ?? 0;
  const simplifyEps = Math.max(0.4, options?.simplifyEpsilonPx ?? 1.5);
  const smoothPasses = options?.smoothPasses ?? 0;
  const sampleColors = options?.sampleImageColors !== false;
  const flatColor = options?.flatColor ?? { r: 255, g: 255, b: 255, a: 255 };
  const tw = options?.texWidth ?? 128;
  const th = options?.texHeight ?? 128;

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

  const polygons: PmsPolygon[] = [];
  let islandCount = 0;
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
    const outerLoop = cornersOnly(bySize[bySize.length - 1].loop);
    const holeLoops = bySize.filter(({ area2 }) => -area2 >= minIslandPixels * 2).map(({ loop }) => cornersOnly(loop));

    // On a thin ring both lines can move across each other. Finer lines keep a hole that matters.
    let shape = simplifyShape(outerLoop, holeLoops, simplifyEps, smoothPasses);
    for (let eps = simplifyEps / 2; eps >= 0.2 && shape.lost > cells.length * 0.1; eps /= 2) {
      shape = simplifyShape(outerLoop, holeLoops, eps, smoothPasses);
    }
    const points = [shape.outer, ...shape.holes].flat().map((p) => gridToWorld(p.x, p.y));
    const holeStarts: number[] = [];
    for (let at = shape.outer.length, h = 0; h < shape.holes.length; at += shape.holes[h++].length) holeStarts.push(at);
    islandCount++;

    const ids = earcut(points.flatMap((p) => [p.x, p.y]), holeStarts);
    const tris: [Point, Point, Point][] = [];
    for (let i = 0; i < ids.length; i += 3) tris.push([points[ids[i]], points[ids[i + 1]], points[ids[i + 2]]]);
    for (const tri of tris) {
      if (Math.abs(polygonSignedArea2(...tri)) < 1.0) continue;
      if (polygons.length >= 4800) break; // Stay safely under Soldat's 5000 polygon limit!

      const basePoly = createPolygonFromPoints(tri, {
        polyType: options?.polyType ?? 0,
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

  return {
    polygons,
    islandCount,
    islandsFound: islands.length,
  };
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
  let simplifyEpsilonPx = options.simplifyEpsilonPx ?? 1.5, minIslandPixels = options.minIslandPixels ?? 6, smoothPasses = options.smoothPasses ?? 0;
  let islandsFound: number | undefined;
  for (;;) {
    const result = traceImageToPolygons(rgba, imgWidth, imgHeight, { ...options, simplifyEpsilonPx, minIslandPixels, smoothPasses });
    result.islandsFound = islandsFound ??= result.islandsFound;
    if (result.polygons.length <= most) return result;
    // Rounded corners cost twice the points and show less than the outline itself
    if (smoothPasses > 0) smoothPasses--;
    else if (simplifyEpsilonPx < COARSEST_PX) simplifyEpsilonPx *= 1.3;
    else if (minIslandPixels < imgWidth * imgHeight * 0.05) minIslandPixels *= 2;
    else return result;
  }
}
