import type { PmsPolygon } from '@shared/pmsParser';
import { polygonSignedArea2 } from '@shared/polygonGeometry';
import { SOLDIER_COLLIDABLE_TYPES } from '@shared/soldatConstants';

/** A gap narrower than this many world units is a crack between two triangles that do not quite meet, not an opening */
const CRACK = 2;
/** The two sides of a crack run almost along each other: they draw apart by at most this much of their length */
const ALONG = 0.1;
/** The coordinates of a map are 32-bit numbers, so triangles that share a side may miss each other by this much */
const TOUCH = 0.01;
/** A piece of a side up to this long may lie in a tiny gap inside the terrain, where corners do not quite meet */
const SHORT = 4;

const outlines = new WeakMap<readonly PmsPolygon[], Map<number, number[]>>();

/** The outline of the terrain a soldier can collide with, worked out once for every set of polygons */
export function terrainOutline(polygons: readonly PmsPolygon[]): Map<number, number[]> {
  let outline = outlines.get(polygons);
  if (!outline) outlines.set(polygons, outline = findOutline(polygons));
  return outline;
}

/**
 * Which polygons to outline while a drag changes them in every frame. On a heavy map the outline takes far longer than a
 * frame, so it follows only as often as it stays under a tenth of the time; `wait` says when a skipped one is due.
 */
export function outlineFollower(clock = () => performance.now()) {
  let shown: readonly PmsPolygon[] | null = null, until = 0;
  return (polygons: readonly PmsPolygon[]): { polygons: readonly PmsPolygon[]; wait: number } => {
    const now = clock();
    if (shown && shown !== polygons && now < until) return { polygons: shown, wait: until - now };
    if (shown !== polygons) {
      terrainOutline(polygons);
      shown = polygons;
      until = now + (clock() - now) * 10;
    }
    return { polygons, wait: 0 };
  };
}

/** The solid triangles: x and y of their three corners, all turning the same way, and their types */
function solidTriangles(polygons: readonly PmsPolygon[]) {
  const corners: number[] = [], types: number[] = [];
  for (const { polyType, vertices: [a, b, c] } of polygons) {
    if (!SOLDIER_COLLIDABLE_TYPES.has(polyType)) continue;
    const area = polygonSignedArea2(a, b, c);
    const longest = Math.max(Math.hypot(b.x - a.x, b.y - a.y), Math.hypot(c.x - b.x, c.y - b.y), Math.hypot(a.x - c.x, a.y - c.y));
    // A flat triangle has no body to outline. Some maps hold hundreds of them on one spot.
    if (!(Math.abs(area) > 2 * TOUCH * longest)) continue;
    if (area > 0) corners.push(a.x, a.y, b.x, b.y, c.x, c.y);
    else corners.push(a.x, a.y, c.x, c.y, b.x, b.y);
    types.push(polyType);
  }
  return { xy: new Float64Array(corners), types };
}

/** The corners of one triangle as seen from a side: how far along it, and how far out from it */
const along = new Float64Array(3), out = new Float64Array(3);
/** The stretch of the side that the triangle hides */
let hiddenFrom = 0, hiddenTo = 0;

/**
 * Finds the stretch of a side that the triangle at `other` hides: where it has a part right on the outer side.
 * The side begins at (ax, ay) and runs in the direction (dx, dy).
 */
function hide(xy: Float64Array, other: number, ax: number, ay: number, dx: number, dy: number): void {
  for (let k = 0; k < 3; k++) {
    const px = xy[other + k * 2] - ax, py = xy[other + k * 2 + 1] - ay;
    along[k] = px * dx + py * dy;
    out[k] = px * dy - py * dx;
  }
  // Terrain hides the side where it touches it. Across a crack it does so too, but not from the other wall of a
  // sharp corner: there both walls belong to the outline up to their common point.
  let reach = 2 * TOUCH;
  for (let k = 0; k < 3; k++) {
    const next = k === 2 ? 0 : k + 1;
    if ((out[k] < CRACK || out[next] < CRACK) && Math.abs(out[next] - out[k]) < ALONG * Math.abs(along[next] - along[k])) reach = CRACK;
  }
  hiddenFrom = Infinity;
  hiddenTo = -Infinity;
  for (let k = 0; k < 3; k++) {
    const next = k === 2 ? 0 : k + 1, here = along[k], near = out[k], far = out[next];
    if (near > TOUCH && near < reach) { hiddenFrom = Math.min(hiddenFrom, here); hiddenTo = Math.max(hiddenTo, here); }
    if ((near < TOUCH) !== (far < TOUCH)) {
      const at = here + (along[next] - here) * (TOUCH - near) / (far - near);
      hiddenFrom = Math.min(hiddenFrom, at); hiddenTo = Math.max(hiddenTo, at);
    }
    if ((near < reach) !== (far < reach)) {
      const at = here + (along[next] - here) * (reach - near) / (far - near);
      hiddenFrom = Math.min(hiddenFrom, at); hiddenTo = Math.max(hiddenTo, at);
    }
  }
}

/**
 * The pieces of the outline, x0, y0, x1, y1 one after another: the sides of all solid triangles, except where other
 * solid terrain lies right on their outer side. So nothing runs through the inside, whether triangles share a whole
 * side, a part of it or overlap. No-collision and background faces, and those that stop only bullets, do not count.
 * They come by polygon type, normal terrain first.
 */
export function findOutline(polygons: readonly PmsPolygon[]): Map<number, number[]> {
  const { xy, types } = solidTriangles(polygons), count = types.length;
  const outline = new Map([...new Set(types)].sort((a, b) => a - b).map((type): [number, number[]] => [type, []]));
  if (!count) return outline;

  // The box around every triangle, and the triangles by place: square cells, each with those that reach into it
  const box = new Float64Array(count * 4);
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (let i = 0; i < count; i++) {
    const t = i * 6;
    left = Math.min(left, box[i * 4] = Math.min(xy[t], xy[t + 2], xy[t + 4]));
    top = Math.min(top, box[i * 4 + 1] = Math.min(xy[t + 1], xy[t + 3], xy[t + 5]));
    right = Math.max(right, box[i * 4 + 2] = Math.max(xy[t], xy[t + 2], xy[t + 4]));
    bottom = Math.max(bottom, box[i * 4 + 3] = Math.max(xy[t + 1], xy[t + 3], xy[t + 5]));
  }
  const cell = Math.max(16, Math.sqrt((right - left) * (bottom - top) / count), (right - left) / 128, (bottom - top) / 128);
  const columns = Math.floor((right - left) / cell) + 1, rows = Math.floor((bottom - top) / cell) + 1;
  const cells = Array.from({ length: columns * rows }, (): number[] => []);
  for (let i = 0; i < count; i++) {
    const c1 = Math.floor((box[i * 4 + 2] - left) / cell), r1 = Math.floor((box[i * 4 + 3] - top) / cell);
    for (let r = Math.floor((box[i * 4 + 1] - top) / cell); r <= r1; r++) {
      for (let c = Math.floor((box[i * 4] - left) / cell); c <= c1; c++) cells[r * columns + c].push(i);
    }
  }

  const solidAt = (x: number, y: number): boolean => {
    const c = Math.floor((x - left) / cell), r = Math.floor((y - top) / cell);
    return c >= 0 && c < columns && r >= 0 && r < rows && cells[r * columns + c].some((i) => {
      for (let k = i * 6; k < i * 6 + 6; k += 2) {
        const next = k === i * 6 + 4 ? i * 6 : k + 2;
        if ((xy[next] - xy[k]) * (y - xy[k + 1]) < (xy[next + 1] - xy[k + 1]) * (x - xy[k])) return false;
      }
      return true;
    });
  };
  /** Is there solid terrain on every side of this place, one unit away? One of the eight directions may meet a crack. */
  const surrounded = (x: number, y: number): boolean => {
    let solid = 0;
    for (let a = 1; a < 16; a += 2) if (solidAt(x + Math.cos(a * Math.PI / 8), y + Math.sin(a * Math.PI / 8))) solid++;
    return solid > 6;
  };

  const checked = new Int32Array(count).fill(-1);
  for (let side = 0; side < count * 3; side++) {
    const triangle = Math.floor(side / 3), corner = side % 3, from = triangle * 6 + corner * 2, to = triangle * 6 + (corner === 2 ? 0 : corner + 1) * 2;
    const ax = xy[from], ay = xy[from + 1], bx = xy[to], by = xy[to + 1];
    const length = Math.hypot(bx - ax, by - ay), dx = (bx - ax) / length, dy = (by - ay) / length;
    const x0 = Math.min(ax, bx) - CRACK, x1 = Math.max(ax, bx) + CRACK, y0 = Math.min(ay, by) - CRACK, y1 = Math.max(ay, by) + CRACK;
    const hidden: number[][] = [];
    let whole = false;
    const lastRow = Math.min(rows - 1, Math.floor((y1 - top) / cell));
    for (let r = Math.max(0, Math.floor((y0 - top) / cell)); r <= lastRow && !whole; r++) {
      // The part of the side in this row of cells
      let first = x0, last = x1;
      if (Math.abs(by - ay) > 1e-9) {
        const slope = (bx - ax) / (by - ay);
        const upper = ax + (top + r * cell - CRACK - ay) * slope, lower = ax + (top + (r + 1) * cell + CRACK - ay) * slope;
        first = Math.max(first, Math.min(upper, lower) - CRACK);
        last = Math.min(last, Math.max(upper, lower) + CRACK);
      }
      const lastColumn = Math.min(columns - 1, Math.floor((last - left) / cell));
      for (let c = Math.max(0, Math.floor((first - left) / cell)); c <= lastColumn && !whole; c++) {
        const here = cells[r * columns + c];
        for (let n = 0; n < here.length; n++) {
          const other = here[n];
          if (other === triangle || checked[other] === side) continue;
          checked[other] = side;
          const b = other * 4;
          if (box[b] > x1 || box[b + 2] < x0 || box[b + 1] > y1 || box[b + 3] < y0) continue;
          hide(xy, other * 6, ax, ay, dx, dy);
          if (hiddenFrom <= 0 && hiddenTo >= length) { whole = true; break; }
          if (hiddenTo > 0 && hiddenFrom < length) hidden.push([hiddenFrom, hiddenTo]);
        }
      }
    }
    if (whole) continue;
    // What is left between the hidden stretches. Short pieces with terrain all around them would be dots inside it.
    hidden.sort((p, q) => p[0] - q[0]).push([length, length]);
    let seen = 0;
    for (const [start, end] of hidden) {
      const until = Math.min(start, length), middle = (seen + until) / 2;
      if (until - seen > 2 * TOUCH && (until - seen > SHORT || !surrounded(ax + dx * middle, ay + dy * middle))) {
        outline.get(types[triangle])!.push(ax + dx * seen, ay + dy * seen, ax + dx * until, ay + dy * until);
      }
      seen = Math.max(seen, end);
    }
  }
  return outline;
}
