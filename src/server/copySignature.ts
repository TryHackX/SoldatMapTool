import { createHash } from 'node:crypto';
import { sceneryBaseName } from '../shared/mapChanges';
import type { PmsMapData } from '../shared/pmsParser';
import { POLY_TYPES } from '../shared/soldatConstants';
import { reachesScore } from '../shared/nearCopyTypes';

/**
 * Content signatures for finding near copies in the library: maps that differ only in their name, a few
 * bytes or the archive variant of a scenery file. (mapSimilarity.ts is the broader, slower pair search
 * with selectable criteria.)
 *
 * A signature holds a coarse occupancy raster of the polygons (normalised to the polygon bounds),
 * the bounds, the polygon count and the multiset of scenery files. Two maps are compared by the
 * overlap of their rasters (also mirrored left to right), their size, polygon count and scenery.
 */

export const RASTER_SIDE = 64;
const WORDS = (RASTER_SIDE * RASTER_SIDE) / 32;

export interface MapSignature {
  /** Occupancy raster, RASTER_SIDE × RASTER_SIDE bits, row by row */
  raster: Uint32Array;
  /** The same raster mirrored left to right */
  mirrored: Uint32Array;
  bits: number;
  width: number;
  height: number;
  polygons: number;
  /** Scenery base name (see sceneryBaseName) → number of active props using it */
  scenery: Record<string, number>;
  props: number;
  /** Polygon texture (lower case) and the two background colours as 0xRRGGBB */
  texture: string;
  background: [number, number];
  /** Active spawn points, bot waypoints and colliders: data a copy can add without changing its look */
  gameplay: [number, number, number];
  /** Digest of everything that decides how the map plays (see gameplayKey): equal counts do not mean the same flags */
  gameplayKey: string;
}

export function popcount32(value: number): number {
  let v = value - ((value >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function setBit(raster: Uint32Array, x: number, y: number) {
  const i = y * RASTER_SIDE + x;
  raster[i >>> 5] |= 1 << (i & 31);
}

type PlayRecords = Partial<Pick<PmsMapData, 'spawnpoints' | 'waypoints' | 'colliders' | 'polygons' | 'startJet' | 'grenadePacks' | 'medikits'>>;

export function mapSignature(map: Pick<PmsMapData, 'polygons' | 'props' | 'scenery' | 'polyBounds' | 'texture' | 'bgColorTop' | 'bgColorBtm'>
  & PlayRecords): MapSignature {
  const raster = new Uint32Array(WORDS);
  const { left, top, width, height } = map.polyBounds;
  const sx = width > 0 ? RASTER_SIDE / width : 0;
  const sy = height > 0 ? RASTER_SIDE / height : 0;
  const cell = (v: number) => Math.max(0, Math.min(RASTER_SIDE - 1, Math.floor(v)));
  for (const poly of map.polygons) {
    const pts = poly.vertices.map((v) => [(v.x - left) * sx, (v.y - top) * sy] as const);
    // Every vertex marks its cell, so thin polygons narrower than a cell still count
    for (const [x, y] of pts) setBit(raster, cell(x), cell(y));
    const [[ax, ay], [bx, by], [cx, cy]] = pts;
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-9) continue;
    const x0 = cell(Math.min(ax, bx, cx)), x1 = cell(Math.max(ax, bx, cx));
    const y0 = cell(Math.min(ay, by, cy)), y1 = cell(Math.max(ay, by, cy));
    for (let y = y0; y <= y1; y++) {
      const py = y + 0.5;
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5;
        const w0 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
        const w1 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
        const w2 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
        if ((w0 >= 0 && w1 >= 0 && w2 >= 0) || (w0 <= 0 && w1 <= 0 && w2 <= 0)) setBit(raster, x, y);
      }
    }
  }
  const mirrored = new Uint32Array(WORDS);
  let bits = 0;
  for (let y = 0; y < RASTER_SIDE; y++) {
    for (let x = 0; x < RASTER_SIDE; x++) {
      const i = y * RASTER_SIDE + x;
      if (raster[i >>> 5] & (1 << (i & 31))) { bits++; setBit(mirrored, RASTER_SIDE - 1 - x, y); }
    }
  }
  const scenery: Record<string, number> = {};
  let props = 0;
  for (const prop of map.props) {
    if (!prop.active) continue;
    const file = map.scenery[prop.style - 1]?.filename;
    if (!file) continue;
    const name = sceneryBaseName(file);
    scenery[name] = (scenery[name] ?? 0) + 1;
    props++;
  }
  const rgb = (c: { r: number; g: number; b: number }) => ((c.r & 255) << 16) | ((c.g & 255) << 8) | (c.b & 255);
  return {
    raster, mirrored, bits, width, height, polygons: map.polygons.length, scenery, props,
    texture: map.texture.toLowerCase(), background: [rgb(map.bgColorTop), rgb(map.bgColorBtm)],
    gameplay: [active(map.spawnpoints), active(map.waypoints), active(map.colliders)],
    gameplayKey: gameplayKey(map),
  };
}

const active = (list?: Array<{ active: boolean }>) => list?.filter((x) => x.active).length ?? 0;

/** The type of a polygon as far as the game goes: nothing touches either kind of background */
export const playType = (polyType: number) => (POLY_TYPES[polyType]?.isBackground ? 24 : polyType);

/**
 * Digest of the jet fuel, the kits, every polygon that is not normal ground (type, corners, bounce), and the active
 * spawn points (team, position), colliders (position, size) and bot waypoints (position, moves, path, action, links).
 * The records are sorted first, so only a change the game would notice counts.
 */
export function gameplayKey(map: PlayRecords): string {
  const r = (n: number) => Math.round(n * 100);
  const lines = [
    `k ${map.startJet} ${map.grenadePacks} ${map.medikits}`,
    ...(map.polygons ?? []).filter((p) => p.polyType).map((p) =>
      `p ${playType(p.polyType)} ${p.vertices.map((v) => `${Math.round(v.x)},${Math.round(v.y)}`).sort().join(' ')}` +
      (p.polyType === 18 ? ' ' + r(p.bounciness) : '')).sort(),
    ...(map.spawnpoints ?? []).filter((s) => s.active).map((s) => `s ${s.team} ${s.x} ${s.y}`).sort(),
    ...(map.colliders ?? []).filter((c) => c.active).map((c) => `c ${r(c.x)} ${r(c.y)} ${r(c.radius)}`).sort(),
    ...(map.waypoints ?? []).filter((w) => w.active).map((w) =>
      `w ${w.id} ${w.x} ${w.y} ${+w.left}${+w.right}${+w.up}${+w.down}${+w.jetpack} ${w.pathNum} ${w.action} ` +
      [...(w.connections ?? [])].sort((x, y) => x - y).join(',')).sort(),
  ];
  return createHash('sha1').update(lines.join('\n')).digest('hex');
}

/** 1 for equal colours, 0 for black against white */
function colourMatch(a: number, b: number): number {
  const d = Math.abs((a >> 16) - (b >> 16)) + Math.abs(((a >> 8) & 255) - ((b >> 8) & 255)) + Math.abs((a & 255) - (b & 255));
  return 1 - d / 765;
}

/** The part of the ground two maps share: 1 for the same, 0 for nothing in common */
export function overlap(a: Uint32Array, b: Uint32Array): number {
  let both = 0, either = 0;
  for (let i = 0; i < a.length; i++) {
    both += popcount32(a[i] & b[i]);
    either += popcount32(a[i] | b[i]);
  }
  return either ? both / either : 1;
}

const ratio = (a: number, b: number) => (a === b ? 1 : Math.min(a, b) / Math.max(a, b));

/** Weighted Jaccard index of two count maps; 1 when both are empty */
export function sceneryOverlap(a: Record<string, number>, b: Record<string, number>): number {
  let min = 0, max = 0;
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[key] ?? 0, y = b[key] ?? 0;
    min += Math.min(x, y);
    max += Math.max(x, y);
  }
  return max ? min / max : 1;
}

export interface SimilarityResult {
  /** 0–1. Copies score about 1; variants of one layout with another texture or scenery 0.8–0.95 */
  score: number;
  /** The terrain matches better when one map is mirrored left to right */
  mirrored: boolean;
  terrain: number;
  scenery: number;
}

export function mapSimilarity(a: MapSignature, b: MapSignature): SimilarityResult {
  const straight = overlap(a.raster, b.raster);
  const flipped = overlap(a.raster, b.mirrored);
  const mirrored = flipped > straight + 0.02;
  const terrain = Math.max(straight, flipped);
  const scenery = sceneryOverlap(a.scenery, b.scenery);
  const size = ratio(a.width, b.width) * ratio(a.height, b.height);
  const polygons = ratio(a.polygons, b.polygons);
  // Copies keep the texture and the background; a night or winter variant of a layout does not
  const look = ((a.texture === b.texture ? 2 : 0) + colourMatch(a.background[0], b.background[0]) + colourMatch(a.background[1], b.background[1])) / 4;
  // Whole-number weights divided once: 0.5 + 0.2 + 0.1 + 0.1 + 0.1 in floating point is a hair below 1, which
  // would hide even identical maps at 100 %
  const score = Math.min(1, (5 * terrain + 2 * scenery + size + polygons + look) / 10);
  return { score, mirrored, terrain, scenery };
}

interface SimilarityPair { a: number; b: number; score: number }

/** For long work on the one thread of the server: when `due` says so, `rest` lets the other requests in, and it ends the
 * work once `signal` says that nobody waits for the answer any more. */
export function pauses(signal?: AbortSignal) {
  let turn = performance.now();
  return {
    due: () => performance.now() - turn > 30,
    rest: async () => {
      await new Promise((resolve) => setImmediate(resolve));
      signal?.throwIfAborted();
      turn = performance.now();
    },
  };
}

/**
 * Finds every pair of maps with a similarity of at least `threshold` (0–1). A pair is scored only when its
 * best possible score still reaches the threshold: the terrain overlap can be at most the ratio of the two
 * filled areas (and of the filled cells row by row, which mirroring keeps), and the size and polygon terms
 * are known. Sorting by filled area ends each scan early, so a library of 16 000 maps takes about a quarter of
 * a second at 97 % and ten seconds at 80 %, in which the server goes on answering. Maps without polygons are left out.
 * `outside`: only pairs of one of the first so many maps with one of the others.
 */
export async function findSimilarPairs(signatures: MapSignature[], threshold: number, { signal, outside = 0 }: { signal?: AbortSignal; outside?: number } = {}): Promise<SimilarityPair[]> {
  const order = signatures.map((_, i) => i).filter((i) => signatures[i].polygons > 0)
    .sort((x, y) => signatures[x].bits - signatures[y].bits);
  const rows = signatures.map((s) => {
    const counts = new Uint8Array(RASTER_SIDE);
    for (let y = 0; y < RASTER_SIDE; y++) counts[y] = popcount32(s.raster[2 * y]) + popcount32(s.raster[2 * y + 1]);
    return counts;
  });
  const pairs: SimilarityPair[] = [];
  const need = 10 * threshold, pause = pauses(signal);
  for (let i = 0; i < order.length; i++) {
    if (pause.due()) await pause.rest();
    const a = signatures[order[i]], aRows = rows[order[i]];
    for (let j = i + 1; j < order.length; j++) {
      if (outside && order[i] < outside === order[j] < outside) continue;
      const b = signatures[order[j]];
      const area = ratio(a.bits, b.bits);
      // Even a perfect match in everything else cannot make up for this much terrain; later maps are larger still
      if (!reachesScore(5 * area + 5, need)) break;
      const rest = 2 + ratio(a.width, b.width) * ratio(a.height, b.height) + ratio(a.polygons, b.polygons) + 1;
      if (!reachesScore(5 * area + rest, need)) continue;
      const bRows = rows[order[j]];
      let low = 0, high = 0;
      for (let y = 0; y < RASTER_SIDE; y++) {
        low += Math.min(aRows[y], bRows[y]);
        high += Math.max(aRows[y], bRows[y]);
      }
      if (!reachesScore(5 * (high ? low / high : 1) + rest, need)) continue;
      const { score } = mapSimilarity(a, b);
      if (reachesScore(score, threshold)) pairs.push({ a: order[i], b: order[j], score });
    }
  }
  return pairs;
}

/** Groups connected by pairs, largest first; each group lists signature indices */
export function groupPairs(count: number, pairs: SimilarityPair[]): number[][] {
  const parent = Array.from({ length: count }, (_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (const { a, b } of pairs) parent[find(a)] = find(b);
  const groups = new Map<number, number[]>();
  for (const { a, b } of pairs) {
    for (const i of [a, b]) {
      const root = find(i);
      const list = groups.get(root) ?? [];
      if (!list.includes(i)) list.push(i);
      groups.set(root, list);
    }
  }
  return [...groups.values()].sort((x, y) => y.length - x.length || x[0] - y[0]);
}
