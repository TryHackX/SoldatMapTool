import { isHiddenByGroup } from '@shared/objectGroups';
import { rebuildPolygonGeometry } from '@shared/pmsCompiler';
import type { PmsMapData, PmsPolygon } from '@shared/pmsParser';
import { polygonSignedArea2 } from '@shared/polygonGeometry';

type Point = { x: number; y: number };
type MovedCorner = Point & { polygons: number[] };

/** So close, in units of the map, that two pieces put together were meant to share the corner */
const SAME_CORNER = 2;
/** Corners of a moved piece that lie this close belong together, although an editor has rounded them differently */
const SEAM = 0.5;
const CELL = 64;

const cellOf = (x: number, y: number) => Math.floor(x / CELL) * 0x200000 + Math.floor(y / CELL);

/** The corners of a moved piece of ground and those of the ground that stays, for the length of one drag */
export class MeetingCorners {
  /** Each place once, as it was before the drag */
  private readonly moved: MovedCorner[];
  private twins?: Map<MovedCorner, MovedCorner[]>;
  private readonly standing = new Map<number, Point[]>();

  constructor(private readonly before: PmsMapData, private readonly polygons: readonly number[]) {
    const chosen = new Set(polygons), places = new Map<string, MovedCorner>();
    before.polygons.forEach((polygon, i) => {
      if (!chosen.has(i) && isHiddenByGroup(before, polygon)) return;
      for (const { x, y } of polygon.vertices) {
        // A broken corner far outside: stepping through the cells around it would never end
        if (!(Math.abs(x) < 1e7 && Math.abs(y) < 1e7)) continue;
        if (chosen.has(i)) {
          const place = places.get(x + ',' + y);
          if (place) place.polygons.push(i);
          else places.set(x + ',' + y, { x, y, polygons: [i] });
          continue;
        }
        const cell = cellOf(x, y), there = this.standing.get(cell);
        if (!there) this.standing.set(cell, [{ x, y }]);
        else if (!there.some((p) => p.x === x && p.y === y)) there.push({ x, y });
      }
    });
    this.moved = [...places.values()];
  }

  /** The standing corner nearest to a moved one. The corner it shared before the drag does not hold it. */
  private meet(from: MovedCorner, dx: number, dy: number, reach: number): { from: MovedCorner; to: Point; distance: number } | null {
    const x = from.x + dx, y = from.y + dy;
    let best: ReturnType<MeetingCorners['meet']> = null;
    for (let gx = Math.floor((x - reach) / CELL); gx <= Math.floor((x + reach) / CELL); gx++) {
      for (let gy = Math.floor((y - reach) / CELL); gy <= Math.floor((y + reach) / CELL); gy++) {
        for (const to of this.standing.get(gx * 0x200000 + gy) ?? []) {
          const distance = Math.hypot(to.x - x, to.y - y);
          if (distance > reach || (best && distance >= best.distance) || (to.x === from.x && to.y === from.y)) continue;
          best = { from, to, distance };
        }
      }
    }
    return best;
  }

  /** The shift that puts the closest pair of corners on each other */
  catch(dx: number, dy: number, reach: number): { dx: number; dy: number; at: Point } | null {
    let best: ReturnType<MeetingCorners['meet']> = null;
    for (const from of this.moved) {
      const pair = this.meet(from, dx, dy, best?.distance ?? reach);
      if (pair) best = pair;
    }
    return best && { dx: best.to.x - best.from.x, dy: best.to.y - best.from.y, at: best.to };
  }

  /** The moved corners that lie on this one but for a hair */
  private twinsOf(corner: MovedCorner): MovedCorner[] {
    if (!this.twins) {
      this.twins = new Map();
      const sorted = [...this.moved].sort((a, b) => a.x - b.x);
      const add = (a: MovedCorner, b: MovedCorner) => this.twins!.set(a, [...this.twins!.get(a) ?? [], b]);
      sorted.forEach((a, i) => {
        for (let k = i + 1; k < sorted.length && sorted[k].x - a.x <= SEAM; k++) {
          const b = sorted[k];
          if (Math.hypot(b.x - a.x, b.y - a.y) > SEAM) continue;
          add(a, b);
          add(b, a);
        }
      });
    }
    return this.twins.get(corner) ?? [];
  }

  /**
   * After one pair has met: the other corners that all but lie on a standing one are put on it, so that no gap stays
   * between the pieces. The map as it is when that would flatten a polygon.
   */
  weld(after: PmsMapData, dx: number, dy: number, texture: { w: number; h: number }): PmsMapData {
    const shifts = new Map<string, Point>(), taken = new Map<Point, MovedCorner[]>(), put = new Set<MovedCorner>();
    const pairs = this.moved.flatMap((from) => this.meet(from, dx, dy, SAME_CORNER) ?? []).sort((a, b) => a.distance - b.distance);
    for (const { from, to, distance } of pairs) {
      if (taken.has(to)) continue;
      taken.set(to, [from]);
      put.add(from);
      if (distance > 0) shifts.set(from.x + ',' + from.y, to);
    }
    // What lay beside a corner that was put on a place goes there too, or a seam would open inside the piece. Two corners of
    // one polygon stay apart.
    for (const [to, there] of taken) for (const from of there) for (const twin of this.twinsOf(from)) {
      if (put.has(twin) || there.some(({ polygons }) => polygons.some((i) => twin.polygons.includes(i)))) continue;
      there.push(twin);
      put.add(twin);
      shifts.set(twin.x + ',' + twin.y, to);
    }
    if (!shifts.size) return after;
    const polygons = [...after.polygons];
    for (const i of this.polygons) {
      const was = this.before.polygons[i], now = after.polygons[i];
      if (!was || !was.vertices.some((v) => shifts.has(v.x + ',' + v.y))) continue;
      const vertices = now.vertices.map((v, k) => {
        const to = shifts.get(was.vertices[k].x + ',' + was.vertices[k].y);
        return to ? { ...v, x: to.x, y: to.y, u: v.u + (to.x - v.x) / Math.max(1, texture.w), v: v.v + (to.y - v.y) / Math.max(1, texture.h) } : v;
      }) as PmsPolygon['vertices'];
      const area = polygonSignedArea2(...now.vertices), next = polygonSignedArea2(...vertices);
      if (Math.abs(area) >= 1 && (Math.abs(next) < 1 || Math.sign(next) !== Math.sign(area))) return after;
      polygons[i] = rebuildPolygonGeometry({ ...now, vertices, raw: undefined }, { enforceCw: false });
    }
    return { ...after, polygons };
  }
}
