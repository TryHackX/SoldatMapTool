import { hasInwardNormals, rebuildPolygonGeometry } from './pmsCompiler';
import { SOLDAT_MAP_LIMITS, type PmsPolygon, type PmsVertex } from './pmsParser';
import { closestOnSegment, type Point } from './polygonGeometry';
import { doesPolyCollideSoldier } from './soldatConstants';
import { ContactGround, FEET, Walker } from './soldierContact';
import { shallow, triangulate } from './mapgen/mesh';

/** Units between two columns in which the floors of a map are looked for. */
const STEP = 2;
/** Room a soldier needs above a floor, and the highest step between two columns that still is the same floor. */
const HEADROOM = 20, LEDGE = 5;
/** Shorter floors are not run over, and none steeper than this: there he is slow on any ground. */
const LEAST_FLOOR = 60, STEEPEST = 0.8;
/** Deadly ground is no floor, and on bouncy ground nobody runs. */
const NO_FLOOR = new Set([5, 6, 7, 9, 18, 19]);

interface Floor { x: number; y: Float64Array }

/** Walls that stop nobody or let him through in one direction only, by their normals, are no ground and stay as they are. */
const solid = (p: PmsPolygon) => doesPolyCollideSoldier(p.polyType, 1, false) && hasInwardNormals(p);

/** The floors of a map: the tops of its solid ground with room for a soldier above, followed from column to column. */
function floorsOf(polygons: readonly PmsPolygon[]): Floor[] {
  const columns = new Map<number, [top: number, bottom: number, deadly: boolean][]>();
  for (const p of polygons) {
    if (!solid(p)) continue;
    const v = p.vertices, left = Math.min(v[0].x, v[1].x, v[2].x), right = Math.max(v[0].x, v[1].x, v[2].x);
    if (!(right - left < 20000)) continue;
    for (let c = Math.ceil(left / STEP - 0.5); c <= right / STEP - 0.5; c++) {
      // A little beside the round number on which mappers put their corners
      const x = (c + 0.5) * STEP + 0.01;
      let top = Infinity, bottom = -Infinity;
      v.forEach((a, k) => {
        const b = v[(k + 1) % 3];
        if (a.x > x === b.x > x) return;
        const y = a.y + (b.y - a.y) * (x - a.x) / (b.x - a.x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      });
      if (!(bottom > top)) continue;
      const column = columns.get(c);
      if (column) column.push([top, bottom, NO_FLOOR.has(p.polyType)]);
      else columns.set(c, [[top, bottom, NO_FLOOR.has(p.polyType)]]);
    }
  }
  const chains: { first: number; y: number[] }[] = [];
  let open: typeof chains = [], last = NaN;
  for (const c of [...columns.keys()].sort((a, b) => a - b)) {
    if (c !== last + 1) open = [];
    last = c;
    const next: typeof chains = [];
    let end = -Infinity;
    for (const [top, bottom, deadly] of columns.get(c)!.sort((a, b) => a[0] - b[0])) {
      if (top - end > HEADROOM && !deadly) {
        const near = open.filter((f) => !next.includes(f)).sort((a, b) => Math.abs(a.y.at(-1)! - top) - Math.abs(b.y.at(-1)! - top))[0];
        const floor = near && Math.abs(near.y.at(-1)! - top) < LEDGE ? near : { first: c, y: [] };
        if (floor !== near) chains.push(floor);
        floor.y.push(top);
        next.push(floor);
      }
      end = Math.max(end, bottom);
    }
    open = next;
  }
  // Cut where they are too steep over sixteen units
  return chains.flatMap(({ first, y }) => {
    const floors: Floor[] = [];
    for (let i = 0, from = 0; i <= y.length; i++) {
      const a = Math.max(0, i - 4), b = Math.min(y.length - 1, i + 4);
      if (i < y.length && Math.abs(y[b] - y[a]) <= STEEPEST * STEP * (b - a)) continue;
      if ((i - from) * STEP >= LEAST_FLOOR) floors.push({ x: (first + from + 0.5) * STEP, y: Float64Array.from(y.slice(from, i)) });
      from = i + 1;
    }
    return floors;
  });
}

/** Ticks in which a runner has to come six units further, and the speed he may lose in one tick where the ground is even. */
const PATIENCE = 36, JERK = 0.8;
/** Starts of the runs over a floor in each direction, in columns from its end: his feet meet the corners in another rhythm each time. */
const STARTS = [3, 7, 12];
/** Two stops this near to each other are at the same place, and as many runs as this have to stop there. */
const SAME_PLACE = 16, RUNS = 2;
/** He jumps down every so many columns, to both sides. As many spots in a row as this make a place when LANDINGS of the jumps
 * there take nearly all his speed. On rated maps that is one place at most in half the maps, on ground of thin triangles dozens. */
const JUMPS = 6, SPOTS = 5, LANDINGS = 0.8;
/** Slopes up to this one can be landed on without a stop on any ground. */
const LEVEL = 0.35;

/** What came of walking over a map. `floor`: units of floor. `stops`: how often he was stopped or lost his speed in one run over
 * all of it, the mean of all runs. `stopped`: those of the `jumps` that ended in a stop. */
export interface Walk { places: Point[]; floor: number; stops: number; jumps: number; stopped: number }

/** The places of a map where the ground holds a soldier although the floor goes on: he runs over every floor to both sides,
 * and lands on it from a jump. `near`: only what lies within this distance of a point is looked at. */
export const stuckPlaces = (polygons: readonly PmsPolygon[], near?: Point & { radius: number }): Point[] => walkOver(polygons, near).places;

export function walkOver(polygons: readonly PmsPolygon[], near?: Point & { radius: number }): Walk {
  polygons = polygons.filter(solid);
  if (near) polygons = polygons.filter(({ vertices: v }) => Math.min(v[0].x, v[1].x, v[2].x) < near.x + near.radius && Math.max(v[0].x, v[1].x, v[2].x) > near.x - near.radius);
  const ground = new ContactGround(polygons), soldier = new Walker(ground, 0, 0), walk: Walk = { places: [], floor: 0, stops: 0, jumps: 0, stopped: 0 };
  for (const whole of floorsOf(polygons)) {
    const from = near ? Math.max(0, Math.floor((near.x - near.radius - whole.x) / STEP)) : 0, to = near ? Math.ceil((near.x + near.radius - whole.x) / STEP) : whole.y.length;
    const floor = { x: whole.x + from * STEP, y: whole.y.subarray(from, Math.max(from, to)) };
    if (near && !floor.y.some((y) => Math.abs(y - near.y) < near.radius)) continue;
    walk.floor += STEP * floor.y.length;
    for (const p of [...landings(floor, ground, soldier, walk), ...runs(floor, soldier, walk)])
      if (!walk.places.some((other) => Math.hypot(p.x - other.x, p.y - other.y) < 2 * SAME_PLACE)) walk.places.push(p);
  }
  return walk;
}

/** The column of a floor at a place, and how much it falls over some columns to both sides. */
const columnAt = ({ x, y }: Floor, at: number) => Math.max(0, Math.min(y.length - 1, Math.round((at - x) / STEP)));
const slopeOf = ({ y }: Floor, i: number, width: number) => {
  const a = Math.max(0, i - width), b = Math.min(y.length - 1, i + width);
  return (y[b] - y[a]) / STEP / Math.max(1, b - a);
};

function runs(floor: Floor, soldier: Walker, walk: Walk): Point[] {
  const n = floor.y.length, stops: (Point & { runs: number })[] = [], at = (x: number) => columnAt(floor, x), slope = (x: number) => Math.atan(slopeOf(floor, at(x), 4));
  const note = (x: number) => {
    walk.stops += 1 / STARTS.length / 2;
    const known = stops.find((p) => Math.abs(p.x - x) < SAME_PLACE);
    if (known) known.runs++;
    else stops.push({ x, y: floor.y[at(x)], runs: 1 });
  };
  for (const start of STARTS) for (const move of [1, -1] as const) {
    if (n < start + 12) continue;
    const put = (i: number) => soldier.place(floor.x + i * STEP, floor.y[i] - FEET - 0.5);
    put(move > 0 ? start : n - 1 - start);
    const goal = floor.x + STEP * (move > 0 ? n - 4 : 3);
    let best = soldier.x, waited = 0, jerked = NaN;
    for (let ticks = 3 * n * STEP + 400; ticks > 0 && (goal - soldier.x) * move > 0; ticks--) {
      const speed = soldier.vx * move;
      soldier.tick({ move });
      const y = floor.y[at(soldier.x)];
      if ((soldier.x - best) * move >= 6) {
        best = soldier.x;
        waited = 0;
      } else if (++waited > PATIENCE || soldier.y > y + 14 || soldier.y < y - 60) {
        note(best);
        const next = at(best + 14 * move);
        if ((goal - (floor.x + next * STEP)) * move <= 0) break;
        put(next);
        best = soldier.x;
        waited = 0;
      }
      if (speed - soldier.vx * move > JERK && Math.abs(slope(soldier.x + 6 * move) - slope(soldier.x - 10 * move)) < LEVEL && !(Math.abs(soldier.x - jerked) < 8)) {
        jerked = soldier.x;
        note(jerked);
      }
    }
  }
  return stops.filter((p) => p.runs >= RUNS);
}

function landings(floor: Floor, ground: ContactGround, soldier: Walker, walk: Walk): Point[] {
  const { y } = floor, n = y.length, places: Point[] = [], level = (i: number) => Math.abs(slopeOf(floor, i, 6)) <= LEVEL;
  let shares: number[] = [];
  for (let i = JUMPS; i < n - JUMPS; i += JUMPS) {
    const x = floor.x + i * STEP;
    let jumps = 0, stopped = 0;
    for (const move of [1, -1] as const) {
      const free = [4, 10, 16, 22, 28, 34, 40].every((up) => ground.at(x, y[i] - up) < 0 && ground.at(x + 8 * move, y[i] - up) < 0);
      if (!free || !level(i) || !level(columnAt(floor, x + 16 * move))) continue;
      soldier.place(x - 14 * move, y[i] - 26);
      soldier.vx = 2.9 * move;
      soldier.vy = 4;
      let since = 0, slowest = Infinity;
      for (let ticks = 0; ticks < 40 && since < 14; ticks++) {
        soldier.tick({ move });
        const { feet, body, corner } = soldier.touched;
        if (since || feet >= 0 || body >= 0 || corner >= 0) {
          since++;
          slowest = Math.min(slowest, soldier.vx * move);
        }
      }
      if (!since || soldier.x < floor.x || soldier.x > floor.x + n * STEP) continue;
      jumps++;
      if (slowest < JERK) stopped++;
    }
    if (!jumps) { shares = []; continue; }
    walk.jumps += jumps;
    walk.stopped += stopped;
    shares.push(stopped / jumps);
    if (shares.length < SPOTS) continue;
    if (shares.slice(-SPOTS).reduce((sum, share) => sum + share, 0) < LANDINGS * SPOTS) continue;
    const middle = i - JUMPS * (SPOTS - 1) / 2;
    places.push({ x: floor.x + middle * STEP, y: y[middle] });
    shares = [];
  }
  return places;
}

type Face = [number, number, number];
/** The same outline with triangles that carry a soldier: edges inside are turned while that leaves less shallow floor. */
function carrying(points: readonly Point[], faces: readonly Face[], floor: (a: number, b: number) => boolean): Face[] {
  const all = [...faces], cross = (a: Point, b: Point, c: Point) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const lost = (...t: Face) => t.reduce((sum, a, i) => sum + (floor(a, t[(i + 1) % 3]) ? shallow(points[a], points[t[(i + 1) % 3]], points[t[(i + 2) % 3]], [1, 1]) : 0), 0);
  for (let turned = true; turned;) {
    turned = false;
    for (let s = 0; s < all.length; s++) for (let t = 0; t < s; t++) for (let i = 0; i < 3; i++) {
      const a = all[s][i], b = all[s][(i + 1) % 3], c = all[s][(i + 2) % 3], k = [0, 1, 2].findIndex((k) => all[t][k] === b && all[t][(k + 1) % 3] === a);
      if (k < 0) continue;
      const d = all[t][(k + 2) % 3];
      if (cross(points[c], points[d], points[b]) <= 0 || cross(points[d], points[c], points[a]) <= 0 || lost(c, d, b) + lost(d, c, a) >= lost(a, b, c) + lost(b, a, d)) continue;
      all[s] = [c, d, b];
      all[t] = [d, c, a];
      turned = true;
      break;
    }
  }
  return all;
}

const side = (a: Point, b: Point) => `${a.x},${a.y},${b.x},${b.y}`;
const turn = ([a, b, c]: PmsPolygon['vertices']) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
/** The corners of a polygon the way round the mesh wants them. */
const wound = ({ vertices }: PmsPolygon) => turn(vertices) < 0 ? [vertices[0], vertices[2], vertices[1]] as const : vertices;

/** The outline of polygons that share edges, as rings with the ground on the same side, or nothing when it touches itself. */
function outlineOf(group: readonly PmsPolygon[]): PmsVertex[][] | undefined {
  const edges = new Map<string, readonly [PmsVertex, PmsVertex]>();
  for (const v of group.map(wound)) v.forEach((a, k) => edges.set(side(a, v[(k + 1) % 3]), [a, v[(k + 1) % 3]]));
  const next = new Map<string, readonly [PmsVertex, PmsVertex]>();
  for (const [a, b] of edges.values()) {
    if (edges.has(side(b, a))) continue;
    if (next.has(`${a.x},${a.y}`)) return;
    next.set(`${a.x},${a.y}`, [a, b]);
  }
  const rings: PmsVertex[][] = [];
  while (next.size) {
    const ring: PmsVertex[] = [];
    let [key, edge] = next.entries().next().value!;
    for (;;) {
      ring.push(edge[0]);
      next.delete(key);
      key = `${edge[1].x},${edge[1].y}`;
      const on = next.get(key);
      if (!on) break;
      edge = on;
    }
    if (key !== `${ring[0].x},${ring[0].y}`) return;
    rings.push(ring);
  }
  return rings;
}

/** What a polygon shows at a point: colour and place of the texture. */
function valueAt(v: readonly PmsVertex[], { x, y }: Point) {
  const [a, b, c] = v, all = turn([a, b, c]), m = ((x - a.x) * (c.y - a.y) - (y - a.y) * (c.x - a.x)) / all, k = ((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x)) / all;
  const mix = (of: (v: PmsVertex) => number) => of(a) * (1 - m - k) + of(b) * m + of(c) * k;
  return [mix((v) => v.color.r), mix((v) => v.color.g), mix((v) => v.color.b), mix((v) => v.color.a), 256 * mix((v) => v.u), 256 * mix((v) => v.v)];
}
const holds = (v: readonly PmsVertex[], p: Point) => [0, 1, 2].every((k) => turn([v[k], v[(k + 1) % 3], p as PmsVertex]) >= -1e-3);
/** How far a polygon is from a point: 0 inside. */
const distance = (v: readonly PmsVertex[], p: Point) => holds(v, p) ? 0 : Math.min(...v.map((a, k) => {
  const on = closestOnSegment(p.x, p.y, a, v[(k + 1) % 3]);
  return Math.hypot(p.x - on.x, p.y - on.y);
}));

export interface FloorsToSmooth {
  polygons: readonly PmsPolygon[];
  /** The places in the list of the polygons that may be changed, and only what lies on them counts. All when left out. */
  selected?: readonly number[];
  /** The texture has transparent places: what lies on each other must not show twice. */
  seeThrough?: boolean;
}
export interface SmoothedFloors {
  /** The new list: a polygon that stayed by its place in the old one. */
  polygons: (number | PmsPolygon)[];
  /** The places nothing holds him at any more, and how many there were before and are left. The rest is due to the shape of the ground. */
  places: Point[];
  before: number;
  after: number;
}
/** How far around a place the ground is laid anew: the smallest that helps. */
const REACHES = [16, 40, 80, 140], PASSES = 3;
/** Levels of colour (of 255) or 256ths of the texture by which the new ground may look different without the old one over it. */
const SEEN = 3;

/**
 * Lays the ground anew where a runner gets stuck, with triangles that carry him: the outline stays, only the edges inside it
 * change. Where that would show, the old polygons stay over the new ones without collision. Every place is run over again, and
 * what does not help is left out. When the whole map has no fewer places in the end, nothing changes.
 */
export function smoothFloors({ polygons, selected: chosen, seeThrough = false }: FloorsToSmooth): SmoothedFloors {
  let now = [...polygons];
  const selected = chosen && new Set(chosen.map((i) => polygons[i])), index = new Map(polygons.map((p, i) => [p, i]));
  // `under`: new ground with old polygons over it, which is not seen
  const made = new Set<PmsPolygon>(), under = new Set<PmsPolygon>(), ours = (p: PmsPolygon) => !selected || selected.has(p) || made.has(p);
  const placesOf = (list: readonly PmsPolygon[]) => stuckPlaces(list).filter((place) => !selected || list.some((p) => solid(p) && ours(p) && distance(wound(p), place) < 4));
  const before = placesOf(now), places: Point[] = [];
  let left = before;
  // New ground can hold him at a place beside the old one, so what is left gets another try
  for (let pass = 0; pass < PASSES; pass++) {
    let helped = 0;
    for (const place of left) {
      const near = { ...place, radius: 160 }, stuck = (list: readonly PmsPolygon[]) => stuckPlaces(list, near).some((p) => Math.hypot(p.x - place.x, p.y - place.y) < 2 * SAME_PLACE);
      for (const reach of REACHES) {
        const next = laidAnew(now, place, reach, under, ours, seeThrough);
        if (!next || next.list.length > SOLDAT_MAP_LIMITS.maxPolys || stuck(next.list)) continue;
        now = next.list;
        for (const p of next.ground) {
          made.add(p);
          if (next.looks) under.add(p);
        }
        helped++;
        if (!pass) places.push(place);
        break;
      }
    }
    if (!helped) break;
    left = placesOf(now);
  }
  // A run over a whole floor meets a place in another rhythm than one that starts beside it
  const free = places.filter((place) => !left.some((p) => Math.hypot(p.x - place.x, p.y - place.y) < 2 * SAME_PLACE));
  if (!free.length || left.length >= before.length) return { polygons: polygons.map((_, i) => i), places: [], before: before.length, after: before.length };
  return { polygons: now.map((p) => index.get(p) ?? p), places: free, before: before.length, after: left.length };
}

function laidAnew(list: readonly PmsPolygon[], place: Point, reach: number, under: ReadonlySet<PmsPolygon>, ours: (p: PmsPolygon) => boolean, seeThrough: boolean) {
  const close = list.filter((p) => solid(p) && ours(p) && distance(wound(p), place) <= reach);
  const first = close.sort((a, b) => distance(wound(a), place) - distance(wound(b), place))[0];
  if (!first || distance(wound(first), place) > 4) return;
  // The polygons of one kind that hang together
  const byEdge = new Map(close.filter((p) => p.polyType === first.polyType && p.group === first.group).flatMap((p) => wound(p).map((a, k, v) => [side(a, v[(k + 1) % 3]), p] as const)));
  const group = new Set([first]);
  for (const p of group) wound(p).forEach((a, k, v) => { const beside = byEdge.get(side(v[(k + 1) % 3], a)); if (beside) group.add(beside); });
  const rings = outlineOf([...group]);
  if (!rings || group.size < 2) return;
  const area = (r: readonly Point[]) => r.reduce((sum, a, i) => { const b = r[(i + 1) % r.length]; return sum + a.x * b.y - a.y * b.x; }, 0);
  const outer = rings.filter((r) => area(r) > 0);
  if (outer.length !== 1) return;
  const { points, faces } = triangulate({ id: 0, label: 0, outer: outer[0], holes: rings.filter((r) => r !== outer[0]) });
  const sides = new Set(list.filter(solid).flatMap((p) => wound(p).map((a, k, v) => side(a, v[(k + 1) % 3]))));
  const corners = points as PmsVertex[];
  const floor = (i: number, k: number) => {
    const a = corners[i], b = corners[k];
    return b.x - a.x > 0.8 * Math.abs(b.y - a.y) && sides.has(side(a, b)) && !sides.has(side(b, a));
  };
  const laid = carrying(corners, faces, floor).map((face) => face.map((i) => corners[i]) as unknown as PmsPolygon['vertices']).filter((v) => turn(v) > 1e-3);
  const old = [...group], shades = old.filter((p) => !under.has(p));
  const looks = shades.some((p) => [...p.vertices, { x: (p.vertices[0].x + p.vertices[1].x + p.vertices[2].x) / 3, y: (p.vertices[0].y + p.vertices[1].y + p.vertices[2].y) / 3 }].some((at) => {
    const over = laid.find((v) => holds(v, at)), was = valueAt(p.vertices, at);
    return !over || valueAt(over, at).some((value, k) => Math.abs(value - was[k]) > SEEN);
  })) || shades.length < old.length;
  const clear = looks && (seeThrough || old.some((p) => p.vertices.some((v) => v.color.a < 255)));
  const ground = laid.map((v) => rebuildPolygonGeometry({ ...first, vertices: v.map((c) => ({ ...c, color: clear ? { ...c.color, a: 0 } : c.color })) as unknown as PmsPolygon['vertices'] }));
  let put = false;
  return { ground, looks, list: list.flatMap((p) => {
    if (!group.has(p)) return [p];
    const before = put ? [] : ground;
    put = true;
    return [...before, ...(looks && !under.has(p) ? [rebuildPolygonGeometry({ ...p, polyType: 3 })] : [])];
  }) };
}
