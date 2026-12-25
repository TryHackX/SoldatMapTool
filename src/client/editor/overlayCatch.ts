import { fromOverlay, toOverlay, type MapOverlay } from '@shared/mapOverlay';
import { closestOnSegment } from '@shared/polygonGeometry';

type Point = { x: number; y: number };
/** The place on the lines of the overlay a corner jumps to, no farther away than `reach` */
export type OverlayCatch = (at: Point, reach: number) => (Point & { kind: 'vertex' | 'edge' }) | null;

/** Two lines that run on this straight make no corner where they meet (the sine of the angle) */
const STRAIGHT = 0.05;

/** Catches corners at the outline of the ground: at its corners first, then along its lines. */
export function outlineCatch(overlay: MapOverlay): OverlayCatch {
  const { outline = [], home } = overlay, kx = overlay.width / home.width, ky = overlay.height / home.height;
  const lines: Array<[Point, Point]> = [], ends = new Map<string, { at: Point; ways: Point[] }>();
  for (let i = 0; i < outline.length; i += 4) {
    const [a, b] = [0, 2].map((k) => fromOverlay(overlay, { x: outline[i + k] * kx, y: outline[i + k + 1] * ky }));
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (!length) continue;
    lines.push([a, b]);
    const way = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
    for (const at of [a, b]) {
      const key = Math.round(at.x * 4) + '/' + Math.round(at.y * 4), end = ends.get(key);
      if (end) end.ways.push(way); else ends.set(key, { at, ways: [way] });
    }
  }
  const corners = [...ends.values()].filter(({ ways: [first, ...others] }) =>
    !others.length || others.some((way) => Math.abs(first.x * way.y - first.y * way.x) > STRAIGHT)).map(({ at }) => at);
  return (at, reach) => {
    let nearest: Point | undefined, best = reach;
    for (const corner of corners) {
      const far = Math.hypot(corner.x - at.x, corner.y - at.y);
      if (far <= best) { best = far; nearest = corner; }
    }
    if (nearest) return { x: nearest.x, y: nearest.y, kind: 'vertex' };
    for (const [a, b] of lines) {
      const on = closestOnSegment(at.x, at.y, a, b), far = Math.hypot(on.x - at.x, on.y - at.y);
      if (far <= best) { best = far; nearest = on; }
    }
    return nearest ? { x: nearest.x, y: nearest.y, kind: 'edge' } : null;
  };
}

/** How much of each pixel of the overlay is covered, 0 to 255 */
export interface Ink { alpha: Uint8Array; width: number; height: number }
/** A line of a pen is at most this wide on the picture, in pixels; what is wider is a painted area */
const PEN = 12;

/** Catches corners in the middle of the drawn line that is nearest. In a painted area nothing is caught. */
export function inkCatch(overlay: MapOverlay, { alpha, width, height }: Ink): OverlayCatch {
  const kx = width / overlay.width, ky = height / overlay.height;
  return (at, reach) => {
    const from = toOverlay(overlay, at), px = from.x * kx + width / 2, py = from.y * ky + height / 2;
    const rx = Math.min(200, reach * kx), ry = Math.min(200, reach * ky);
    let line: Point | undefined, best = 1;
    for (let y = Math.max(0, Math.ceil(py - ry - 0.5)); y < Math.min(height, py + ry); y++) {
      for (let x = Math.max(0, Math.ceil(px - rx - 0.5)); x < Math.min(width, px + rx); x++) {
        if (alpha[y * width + x] < 128) continue;
        const far = ((x + 0.5 - px) / rx) ** 2 + ((y + 0.5 - py) / ry) ** 2;
        if (far <= best) { best = far; line = { x, y }; }
      }
    }
    if (!line) return null;
    // From the edge of the line to its middle
    for (let step = 0; step < 4; step++) {
      let sum = 0, sx = 0, sy = 0, all = 0;
      const { x: cx, y: cy }: Point = line;
      for (let y = Math.round(cy) - PEN; y <= Math.round(cy) + PEN; y++) for (let x = Math.round(cx) - PEN; x <= Math.round(cx) + PEN; x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 > PEN * PEN) continue;
        all++;
        const ink = x < 0 || y < 0 || x >= width || y >= height ? 0 : alpha[y * width + x];
        sum += ink; sx += ink * x; sy += ink * y;
      }
      if (sum > all * 255 * 0.8) return null;
      line = { x: sx / sum, y: sy / sum };
    }
    return { ...fromOverlay(overlay, { x: (line.x + 0.5 - width / 2) / kx, y: (line.y + 0.5 - height / 2) / ky }), kind: 'edge' };
  };
}
