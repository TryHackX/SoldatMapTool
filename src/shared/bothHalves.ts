import { flipsX, flipsY, imagePoint, sideOf, uprightAxis, type HalvesMirror, type MirrorAxis, type SymmetrySide } from './mirrorAxis';
import { computeMapBounds, mirrorCollider, mirrorPolygon, mirrorProp, mirrorSpawn, mirrorWaypoint, rebuildPolygonGeometry,
  swapTeamPolyType, swapTeamSpawnType } from './pmsCompiler';
import { computePropCorners, type PmsCollider, type PmsMapData, type PmsPolygon, type PmsProp, type PmsSpawnpoint,
  type PmsVertex, type PmsWaypoint } from './pmsParser';
import { addMirroredGroups, groupsAmong, objectsOfGroup, OBJECT_LISTS, type ObjectPlaces } from './objectGroups';
import { polygonSignedArea2 } from './polygonGeometry';
import { clipPolygon, sendsBothWays } from './symmetrizeMap';

type Point = { x: number; y: number };
const LISTS = ['polygons', 'props', 'spawnpoints', 'colliders', 'waypoints'] as const;
type ListName = (typeof LISTS)[number];
type Item<L extends ListName> = PmsMapData[L][number];

/** How far a counterpart may lie from the exact mirror image, in map units: many halves were mirrored by hand. */
const TOLERANCE = 1;
/** Below this two places are the same: a file keeps fewer digits than the editor. */
const EXACT = 1e-3;

/** What the editing of both halves has to know about one kind of object. */
interface Kind<T> {
  at(item: T): Point;
  /** Lies on the axis and is its own mirror image: the map has it once. */
  own(item: T): boolean;
  /** How far `other` is from being the mirror image of `item`, and 2 more for each thing that looks different; Infinity when it is none. */
  misfit(item: T, other: T): number;
  /** Whether an edit changed it; its place in the list and the links of a waypoint do not count. */
  differs(a: T, b: T): boolean;
  /** The same for an object that only moved to another place in the list. */
  token(item: T): unknown;
  image(item: T): T;
  /** The counterpart after its original changed from `was` to `now`. What did not change stays as it is there. */
  follow(was: T, now: T, twin: T): T;
  /** How much of it an edit moved, the three corners of a polygon at most: of two counterparts that changed together the one that moved more leads. */
  moved(was: T, now: T): number;
  /** An object that is its own image, after an edit: still its own image */
  settle?(was: T, now: T): T;
  /** An object that changed together with its counterpart: what they share on the axis stays on it, unless one of `whole`,
   * the objects that were moved as they are, took it along. */
  meet?(was: T, now: T, other: T, whole: readonly T[]): T;
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const between = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const samePlace = (a: Point, b: Point) => a.x === b.x && a.y === b.y;
const sameColor = (a: PmsVertex['color'], b: PmsVertex['color']) => a === b || (a.r === b.r && a.g === b.g && a.b === b.b && a.a === b.a);
const sameTexture = (a: PmsVertex, b: PmsVertex) => a.u === b.u && a.v === b.v;
const sameValue = (a: unknown, b: unknown) => a === b || (typeof a === 'object' && JSON.stringify(a) === JSON.stringify(b));

type Corners = readonly [number, number, number];
const ORDERS: readonly Corners[] = [[0, 2, 1], [0, 1, 2], [1, 0, 2], [1, 2, 0], [2, 1, 0], [2, 0, 1]];

function polygonKind(mirror: HalvesMirror): Kind<PmsPolygon> {
  /** Which corner of `other` is the mirror image of each corner of `poly`, and how far the worst one is off. */
  const fit = (poly: PmsPolygon, other: PmsPolygon) => {
    const images = poly.vertices.map((v) => imagePoint(mirror, v));
    let order = ORDERS[0], off = Infinity;
    for (const next of ORDERS) {
      const worst = Math.max(...images.map((p, i) => distance(p, other.vertices[next[i]])));
      if (worst < off) [order, off] = [next, worst];
      if (off < EXACT) break;
    }
    return { order, off };
  };
  /** The corners after an edit in the order they had before: making a polygon clockwise swaps two of them. */
  const inOrder = (was: PmsPolygon, now: PmsPolygon): PmsPolygon['vertices'] => {
    const alike = (a: PmsVertex, b: PmsVertex) => Number(samePlace(a, b)) + Number(sameTexture(a, b)) + Number(sameColor(a.color, b.color));
    const [a, b, c] = now.vertices, [, p, q] = was.vertices;
    return alike(p, c) + alike(q, b) > alike(p, b) + alike(q, c) ? [a, c, b] : now.vertices;
  };
  const imageOf = (v: PmsVertex) => ({ ...imagePoint(mirror, v), u: flipsX(mirror) ? 0 - v.u : v.u, v: flipsY(mirror) ? 0 - v.v : v.v });
  /** A corner of the counterpart after its original changed. A texture that lies there otherwise is shifted by as much. */
  const followCorner = (was: PmsVertex, now: PmsVertex, twin: PmsVertex): PmsVertex => {
    const before = imageOf(was), after = imageOf(now);
    const shifted = (key: 'u' | 'v') => now[key] === was[key] ? twin[key]
      : Math.abs(twin[key] - before[key]) < 1e-6 ? after[key] : twin[key] + after[key] - before[key];
    return {
      ...twin,
      ...(!samePlace(was, now) && { x: after.x, y: after.y }),
      ...(now.z !== was.z && { z: now.z }),
      ...(now.rhw !== was.rhw && { rhw: now.rhw }),
      ...(!sameColor(was.color, now.color) && { color: now.color }),
      u: shifted('u'), v: shifted('v'),
    };
  };
  const shaped = (poly: PmsPolygon, corners: readonly PmsVertex[], now: PmsPolygon) =>
    rebuildPolygonGeometry({ ...poly, vertices: [...corners] as PmsPolygon['vertices'], raw: undefined },
      { enforceCw: polygonSignedArea2(...now.vertices) >= 0 });
  const onAxis = (v: PmsVertex) => distance(v, imagePoint(mirror, v)) <= 2 * TOLERANCE;
  const movedCorners = (was: PmsPolygon, now: PmsPolygon) => inOrder(was, now).map((v, i) => !samePlace(v, was.vertices[i]));

  return {
    at: ({ vertices: [a, b, c] }) => ({ x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3 }),
    own(poly) {
      const at = this.at(poly);
      return distance(at, imagePoint(mirror, at)) <= 2 * TOLERANCE && fit(poly, poly).off <= TOLERANCE;
    },
    misfit(poly, other) {
      const { order, off } = fit(poly, other);
      if (!(off <= TOLERANCE)) return Infinity;
      const type = mirror.swapTeams ? swapTeamPolyType(poly.polyType) : poly.polyType;
      return off + (other.polyType === type ? 0 : 2) + 2 * poly.vertices.filter((v, i) => !sameColor(v.color, other.vertices[order[i]].color)).length;
    },
    differs: (a, b) => a !== b && (a.polyType !== b.polyType || a.bounciness !== b.bounciness ||
      a.vertices.some((v, i) => !samePlace(v, b.vertices[i]) || !sameTexture(v, b.vertices[i]) || !sameColor(v.color, b.vertices[i].color) ||
        v.z !== b.vertices[i].z || v.rhw !== b.vertices[i].rhw) ||
      a.normals.some((n, i) => !samePlace(n, b.normals[i]) || n.z !== b.normals[i].z)),
    token: (poly) => poly,
    image: (poly) => mirrorPolygon(poly, mirror, mirror.swapTeams),
    follow(was, now, twin) {
      const { order } = fit(was, twin), corners = [...twin.vertices];
      inOrder(was, now).forEach((v, i) => { corners[order[i]] = followCorner(was.vertices[i], v, twin.vertices[order[i]]); });
      const type = now.polyType === was.polyType ? twin.polyType : mirror.swapTeams ? swapTeamPolyType(now.polyType) : now.polyType;
      const bounciness = now.bounciness === was.bounciness ? twin.bounciness : now.bounciness;
      // A new colour or texture alone keeps the record of the file, and with it the edges the game collides with
      const reshaped = type !== twin.polyType || bounciness !== twin.bounciness || movedCorners(was, now).some(Boolean) ||
        now.normals.some((n, i) => !samePlace(n, was.normals[i]));
      return reshaped ? shaped({ ...twin, polyType: type, bounciness }, corners, now) : { ...twin, vertices: corners as unknown as PmsPolygon['vertices'] };
    },
    moved: (was, now) => movedCorners(was, now).filter(Boolean).length,
    settle(was, now) {
      const { order } = fit(was, was), corners: PmsVertex[] = [...inOrder(was, now)], moved = movedCorners(was, now);
      for (const i of [0, 1, 2]) {
        const j = order[i], a = corners[i], b = corners[j];
        if (j < i) continue;
        if (j === i) {
          if (moved[i]) corners[i] = { ...a, ...between(a, imagePoint(mirror, a)) };
          continue;
        }
        const changed = (k: number) => moved[k] || !sameTexture(corners[k], was.vertices[k]) || !sameColor(corners[k].color, was.vertices[k].color);
        if (moved[i] && moved[j]) {
          const at = between(a, imagePoint(mirror, b));
          corners[i] = { ...a, ...at };
          corners[j] = { ...b, ...imagePoint(mirror, at), color: a.color };
        } else if (changed(i)) corners[j] = followCorner(was.vertices[i], a, b);
        else if (changed(j)) corners[i] = followCorner(was.vertices[j], b, a);
      }
      return moved.some(Boolean) ? shaped(now, corners, now) : { ...now, vertices: corners as unknown as PmsPolygon['vertices'] };
    },
    meet(was, now, other, whole) {
      const moved = movedCorners(was, now), corners: PmsVertex[] = [...inOrder(was, now)];
      // A polygon that is moved as a whole keeps its shape
      const lies = (poly: PmsPolygon, at: Point) => poly.vertices.some((v) => distance(v, at) <= TOLERANCE);
      const slides = moved.every(Boolean) ? [] : corners.flatMap((_, i) => moved[i] && onAxis(was.vertices[i]) &&
        !lies(other, was.vertices[i]) && !whole.some((poly) => lies(poly, was.vertices[i])) ? [i] : []);
      if (!slides.length) return now;
      for (const i of slides) corners[i] = { ...corners[i], ...between(corners[i], imagePoint(mirror, corners[i])) };
      return shaped(now, corners, now);
    },
  };
}

/** The kinds whose fields are plain values: what changed in the original is taken over from its mirror image. */
function plainKind<T extends { raw?: Uint8Array; index: number }>(
  kind: Pick<Kind<T>, 'at' | 'own' | 'misfit' | 'image'>, options: { ignored?: readonly string[]; follow?: Kind<T>['follow'] } = {}
): Kind<T> {
  const ignored = new Set<string>(['raw', 'index', 'group', ...(options.ignored ?? [])]);
  const fields = (item: T) => Object.entries(item).filter(([key, value]) => !ignored.has(key) && value !== undefined);
  return {
    ...kind,
    differs: (a, b) => a !== b && [...new Set([...Object.keys(a), ...Object.keys(b)])].some((key) =>
      !ignored.has(key) && !sameValue(a[key as keyof T], b[key as keyof T])),
    token: (item) => JSON.stringify(fields(item).sort(([a], [b]) => (a < b ? -1 : 1))),
    follow: options.follow ?? ((was, now, twin) => {
      const { raw: _raw, ...rest } = twin, before = kind.image(was);
      const changed = fields(kind.image(now)).filter(([key, value]) => !sameValue(value, before[key as keyof T]));
      return { ...rest, ...Object.fromEntries(changed) } as T;
    }),
    moved: (was, now) => (samePlace(kind.at(was), kind.at(now)) ? 0 : 1),
  };
}

const PROP_PLACE = ['x', 'y', 'width', 'height', 'rotation', 'scaleX', 'scaleY'] as const;
/** The order of the corners of a picture that is turned over in its place, across and upside down */
const FLIPS = [{ x: 1, y: 1, order: [0, 1, 2, 3] }, { x: -1, y: 1, order: [1, 0, 3, 2] }, { x: 1, y: -1, order: [3, 2, 1, 0] },
  { x: -1, y: -1, order: [2, 3, 0, 1] }] as const;

function propCorners(p: PmsProp): Point[] {
  const c = computePropCorners(p.x, p.y, p.width || 64, p.height || 64, p.scaleX, p.scaleY, p.rotation);
  return [0, 2, 4, 6].map((i) => ({ x: c[i], y: c[i + 1] }));
}

function propKind(mirror: HalvesMirror, scenery: PmsMapData['scenery']): Kind<PmsProp> {
  const pictures = scenery.map(({ filename }) => filename?.toLowerCase());
  const middle = (p: PmsProp) => { const [a, , c] = propCorners(p); return between(a, c); };
  /** Many authors copied a picture without turning it over: it covers the same place, and that is what counts. */
  const fit = (p: PmsProp, other: PmsProp) => {
    const images = propCorners(p).map((c) => imagePoint(mirror, c)), corners = propCorners(other);
    let flip: (typeof FLIPS)[number] = FLIPS[0], off = Infinity;
    for (const next of FLIPS) {
      // The corners of a mirrored picture come in the order of its original
      const worst = Math.max(...images.map((c, i) => distance(c, corners[next.order[i]])));
      if (worst < off - 1e-6) [flip, off] = [next, worst];
    }
    return { flip, off };
  };
  return plainKind<PmsProp>({
    at: middle,
    own: (p) => distance(middle(p), imagePoint(mirror, middle(p))) <= 2 * TOLERANCE,
    misfit(p, other) {
      if (p.style !== other.style && pictures[p.style - 1] !== pictures[other.style - 1]) return Infinity;
      const { flip, off } = fit(p, other);
      return off <= TOLERANCE ? off + (flip === FLIPS[0] ? 0 : 1) + (p.level === other.level ? 0 : 2) : Infinity;
    },
    image: (p) => mirrorProp(p, mirror),
  }, {
    follow(was, now, twin) {
      const { raw: _raw, ...next } = twin;
      const fields = next as unknown as Record<string, unknown>;
      for (const key of ['style', 'alpha', 'color', 'level', 'active'] as const) if (!sameValue(was[key], now[key])) fields[key] = now[key];
      if (PROP_PLACE.every((key) => was[key] === now[key])) return next;
      const { flip } = fit(was, twin), image = mirrorProp(now, mirror), at = middle(image);
      const turned = { ...image, scaleX: image.scaleX * flip.x, scaleY: image.scaleY * flip.y }, off = middle(turned);
      for (const key of PROP_PLACE) fields[key] = turned[key];
      return { ...next, x: next.x + at.x - off.x, y: next.y + at.y - off.y };
    },
  });
}

/** Start, flag and other things of two teams that take each other's place in a mirrored map */
const teamPair = (team: number) => Math.min(team, swapTeamSpawnType(team));

function kindsOf(map: PmsMapData, mirror: HalvesMirror): { [L in ListName]: Kind<Item<L>> } {
  const point = (p: Point) => p;
  const central = (p: Point) => distance(p, imagePoint(mirror, p)) <= 2 * TOLERANCE;
  // Starts and waypoints lie on whole units, so the image is rounded before it is compared
  const near = (a: Point, b: Point) => { const off = distance(a, b); return off <= TOLERANCE * 1.5 ? off : Infinity; };
  return {
    polygons: polygonKind(mirror),
    props: propKind(mirror, map.scenery),
    spawnpoints: plainKind<PmsSpawnpoint>({
      at: point,
      own: (s) => central(s) && (!mirror.swapTeams || swapTeamSpawnType(s.team) === s.team),
      misfit: (s, other) => {
        if (teamPair(s.team) !== teamPair(other.team)) return Infinity;
        const image = mirrorSpawn(s, mirror, mirror.swapTeams);
        return near(image, other) + (image.team === other.team ? 0 : 2);
      },
      image: (s) => mirrorSpawn(s, mirror, mirror.swapTeams),
    }),
    colliders: plainKind<PmsCollider>({
      at: point,
      own: central,
      misfit: (c, other) => near(imagePoint(mirror, c), other) + (Math.abs(c.radius - other.radius) <= 2 * TOLERANCE ? 0 : Infinity),
      image: (c) => mirrorCollider(c, mirror),
    }),
    waypoints: plainKind<PmsWaypoint>({
      at: point,
      own: (w) => central(w) && sendsBothWays(w, mirror),
      misfit: (w, other) => {
        const image = mirrorWaypoint(w, mirror, mirror.swapTeams);
        return near(image, other) + (['left', 'right', 'up', 'down', 'pathNum'] as const).filter((key) => image[key] !== other[key]).length * 2;
      },
      image: (w) => mirrorWaypoint(w, mirror, mirror.swapTeams),
    }, { ignored: ['id', 'connections'] }),
  };
}

const objectKinds = (map: PmsMapData, mirror: HalvesMirror) => kindsOf(map, mirror) as unknown as Record<ListName, Kind<object>>;

/** Finds the counterpart of an object among some of a list. */
class Finder<T> {
  private static readonly CELL = 8;
  private readonly cells = new Map<number, Array<{ i: number; at: Point }>>();
  constructor(private readonly list: readonly T[], among: Iterable<number>, private readonly kind: Kind<T>, private readonly mirror: MirrorAxis) {
    for (const i of among) {
      const at = kind.at(list[i]), key = Finder.key(Math.floor(at.x / Finder.CELL), Math.floor(at.y / Finder.CELL));
      const cell = this.cells.get(key);
      if (cell) cell.push({ i, at });
      else this.cells.set(key, [{ i, at }]);
    }
  }
  private static key(column: number, row: number) { return column * 2 ** 26 + row; }

  find(i: number, taken: (j: number) => boolean): number {
    const item = this.list[i], { x, y } = imagePoint(this.mirror, this.kind.at(item)), reach = TOLERANCE * 1.5;
    const columns = new Set([x - reach, x + reach].map((v) => Math.floor(v / Finder.CELL)));
    const rows = new Set([y - reach, y + reach].map((v) => Math.floor(v / Finder.CELL)));
    let best = -1, least = Infinity;
    for (const column of columns) for (const row of rows) for (const { i: j, at } of this.cells.get(Finder.key(column, row)) ?? []) {
      if (j === i || Math.abs(at.x - x) > reach || Math.abs(at.y - y) > reach || taken(j)) continue;
      const misfit = this.kind.misfit(item, this.list[j]);
      if (misfit < EXACT) return j;
      if (misfit < least) [best, least] = [j, misfit];
    }
    return best;
  }
}

/** For every object its counterpart on the other half, itself when it is its own mirror image, or -1. */
function pairUp<T>(list: readonly T[], kind: Kind<T>, mirror: MirrorAxis): Int32Array {
  const twins = new Int32Array(list.length).fill(-1);
  list.forEach((item, i) => { if (kind.own(item)) twins[i] = i; });
  const finder = new Finder(list, list.keys(), kind, mirror);
  for (let i = 0; i < list.length; i++) {
    if (twins[i] >= 0) continue;
    const j = finder.find(i, (k) => twins[k] >= 0);
    if (j >= 0) { twins[i] = j; twins[j] = i; }
  }
  return twins;
}

// The counterparts belong to a list of a map as it is; an edit hands them on, so that they do not change on the way
const known = new WeakMap<HalvesMirror, WeakMap<object, Int32Array>>();
function twinsOf<T>(list: readonly T[], kind: Kind<T>, mirror: HalvesMirror): Int32Array {
  let lists = known.get(mirror);
  if (!lists) known.set(mirror, (lists = new WeakMap()));
  let twins = lists.get(list);
  if (!twins) lists.set(list, (twins = pairUp(list, kind, mirror)));
  return twins;
}

interface Change {
  /** For every object after the edit its place before, or -1 for a new one; and the other way round */
  origin: Int32Array;
  back: Int32Array;
  changed: number[];
}

/** Which object of a list became which. A PMS has no ids: what stayed the same tells, and the gaps between it. */
function changeOf<T>(before: readonly T[], after: readonly T[], kind: Kind<T>): Change {
  const origin = new Int32Array(after.length).fill(-1), back = new Int32Array(before.length).fill(-1), changed: number[] = [];
  const match = (i: number, k: number) => { origin[k] = i; back[i] = k; };
  for (let k = 0; k < Math.min(before.length, after.length); k++) if (before[k] === after[k]) match(k, k);
  const unmatched = (places: Int32Array) => { const list: number[] = []; for (let i = 0; i < places.length; i++) if (places[i] < 0) list.push(i); return list; };

  const left = unmatched(origin), gone = unmatched(back);
  if (left.length && gone.length) {
    const places = new Map<unknown, number[]>();
    for (const i of gone.reverse()) {
      const token = kind.token(before[i]), found = places.get(token);
      if (found) found.push(i);
      else places.set(token, [i]);
    }
    const found = left.map((k) => places.get(kind.token(after[k]))?.pop() ?? -1);
    // In a list as long as before, copies in a row can move onto each other's places: only a new order of all is one
    if (typeof kind.token(after[left[0]]) === 'object' || before.length !== after.length || found.every((i) => i >= 0)) {
      left.forEach((k, n) => { if (found[n] >= 0) match(found[n], k); });
    }
  }
  // What lies between the same neighbours before and after was changed in its place
  let from = 0;
  for (let k = 0; k < after.length; k++) {
    if (origin[k] >= 0) { from = origin[k] + 1; continue; }
    let end = k;
    while (end < after.length && origin[end] < 0) end++;
    const to = end < after.length ? origin[end] : before.length, free: number[] = [];
    for (let i = from; i < to; i++) if (back[i] < 0) free.push(i);
    if (free.length <= end - k) free.forEach((i, n) => match(i, k + n));
    k = end - 1;
  }
  for (const k of left) if (origin[k] >= 0 && kind.differs(before[origin[k]], after[k])) changed.push(k);
  return { origin, back, changed };
}

/** The objects that lost their place when the others kept their order. */
function movedInOrder(origin: ArrayLike<number>): Set<number> {
  const matched: number[] = [];
  let rising = true, last = -1;
  for (let k = 0; k < origin.length; k++) if (origin[k] >= 0) {
    matched.push(k);
    if (origin[k] < last) rising = false;
    last = origin[k];
  }
  if (rising) return new Set();
  // The longest rising run stays
  const ends: number[] = [], previous = new Map<number, number>();
  for (const k of matched) {
    let low = 0, high = ends.length;
    while (low < high) { const middle = (low + high) >> 1; if (origin[ends[middle]] < origin[k]) low = middle + 1; else high = middle; }
    if (low) previous.set(k, ends[low - 1]);
    ends[low] = k;
  }
  const staying = new Set<number>();
  for (let k = ends.at(-1); k !== undefined; k = previous.get(k)) staying.add(k);
  return new Set(matched.filter((k) => !staying.has(k)));
}

interface Synced<T> {
  list: T[];
  twins: Int32Array;
  /** The place in the finished list of every object after the edit, or -1 */
  place: number[];
  origins: number[];
  /** The places of the mirror images that were made */
  images: number[];
}

function syncList<T extends object>(before: readonly T[], after: readonly T[], twins: Int32Array, kind: Kind<T>, change: Change, mirror: HalvesMirror,
  lead: 'left' | 'right', closed: (item: T) => boolean, finish: (items: T[], order: number[], place: number[], image: number[], dropped: Map<number, number>) => T[]): Synced<T> {
  const { origin, back, changed } = change, count = after.length;
  const items: T[] = [...after];
  /** For every object after the edit its counterpart there, itself, or -1 */
  const image: number[] = [];
  for (const o of origin) image.push(o >= 0 && twins[o] >= 0 ? back[twins[o]] : -1);
  /** What goes, and what stands there for it: the half of a pair that met on the axis, or -1 */
  const dropped = new Map<number, number>();
  for (let i = 0; i < before.length; i++) {
    const twin = back[i] < 0 && twins[i] !== i ? twins[i] : -1;
    if (twin >= 0 && back[twin] >= 0 && !closed(before[twin])) dropped.set(back[twin], -1);
  }

  let whole: T[] | undefined;
  const isChanged = new Set(changed), done = new Set<number>(), copied: number[] = [], seeking: number[] = [];
  for (let k = 0; k < count; k++) if (origin[k] < 0) seeking.push(k);
  for (const k of changed) {
    if (dropped.has(k) || done.has(k)) continue;
    let leader = k, other = image[k];
    if (other === k) {
      if (kind.settle) items[k] = kind.settle(before[origin[k]], items[k]);
      else if (!kind.own(items[k])) copied.push(k);
      continue;
    }
    if (other < 0) { seeking.push(k); continue; }
    if (isChanged.has(other)) {
      const more = kind.moved(before[origin[k]], after[k]) - kind.moved(before[origin[other]], after[other]);
      if (more < 0 || (!more && sideOf(kind.at(before[origin[k]]), mirror) !== lead)) [leader, other] = [other, leader];
      done.add(other).add(leader);
      if (kind.meet) {
        whole ??= changed.filter((n) => kind.moved(before[origin[n]], after[n]) === 3).map((n) => before[origin[n]]);
        items[leader] = kind.meet(before[origin[leader]], items[leader], after[other], whole);
      }
    }
    if (closed(before[origin[other]])) {
      // The two are no longer images of each other
      image[leader] = -1;
      image[other] = -1;
    } else if (kind.own(items[leader])) {
      dropped.set(other, leader);
      image[leader] = leader;
    } else items[other] = kind.follow(before[origin[leader]], items[leader], before[origin[other]]);
  }

  // What is new gets its image, unless that was put there too or lies there without a counterpart
  if (seeking.length) {
    const free = [...items.keys()].filter((k) => image[k] < 0 && !dropped.has(k)), finder = new Finder(items, free, kind, mirror);
    for (const k of seeking) {
      if (image[k] >= 0 || dropped.has(k)) continue;
      const twin = kind.own(items[k]) ? k : finder.find(k, (j) => image[j] >= 0);
      if (twin >= 0) { image[k] = twin; image[twin] = k; } else if (origin[k] < 0) copied.push(k);
    }
  }
  copied.sort((a, b) => a - b);
  for (const k of copied) {
    image[k] = items.length;
    image.push(k);
    items.push(kind.image(items[k]));
  }

  const order = drawOrder(items, count, origin, image, dropped, copied, kind, mirror, closed);
  const place: number[] = Array(items.length).fill(-1);
  order.forEach((id, n) => { place[id] = n; });
  const standing = (id: number) => (id >= 0 && dropped.has(id) ? dropped.get(id)! : id);
  return {
    list: finish(items, order, place, image, dropped),
    twins: new Int32Array(order.map((id) => { const twin = standing(image[id]); return twin < 0 ? -1 : place[twin]; })),
    place: place.slice(0, count).map((n, id) => (n < 0 && standing(id) >= 0 ? place[standing(id)] : n)),
    origins: order.map((id) => (id < count ? origin[id] : -1)),
    images: order.flatMap((id, n) => (id < count ? [] : [n])),
  };
}

/** The ids of all objects in the order they are drawn: what was put in front of something on one half is so on the other. */
function drawOrder<T>(items: readonly T[], count: number, origin: Int32Array, image: number[], dropped: Map<number, number>, copied: number[],
  kind: Kind<T>, mirror: MirrorAxis, closed: (item: T) => boolean): number[] {
  const order: number[] = [];
  for (let k = 0; k < count; k++) if (!dropped.has(k)) order.push(k);
  let tail = count;
  while (tail && origin[tail - 1] < 0) tail--;
  const moved = movedInOrder(origin);
  if (!copied.length && !moved.size) return order;
  const late = copied.filter((k) => k >= tail).map((k) => image[k]);
  const placed = [...copied.filter((k) => k < tail), ...[...moved].filter((k) => image[k] >= 0 && image[k] !== k && !moved.has(image[k]) && !dropped.has(k) && !closed(items[image[k]]))]
    .sort((a, b) => a - b);
  if (placed.length) {
    const sides = items.map((item) => sideOf(kind.at(item), mirror)), again = new Set(placed.map((k) => image[k]));
    const next = order.filter((id) => !again.has(id)), at = new Int32Array(items.length).fill(-1);
    next.forEach((id, n) => { at[id] = n; });
    for (const k of placed) {
      const here = at[k];
      // Next to its original, but in front of the images of all that lies behind that one, and behind those of the rest
      let from = 0, to = next.length;
      for (let n = 0; n < next.length; n++) {
        const id = next[n], other = at[image[id] < 0 ? id : image[id]];
        if (id === k || other < 0 || (sides[id] !== sides[k] && sides[id] !== 'centre' && image[id] >= 0)) continue;
        if (n < here) { if (other >= from) from = other + 1; }
        else if (other < to) to = other;
      }
      const place = Math.max(from, Math.min(to, here + 1));
      next.splice(place, 0, image[k]);
      for (let n = place; n < next.length; n++) at[next[n]] = n;
    }
    order.splice(0, order.length, ...next);
  }
  order.push(...late);
  return order;
}

const renumbered = <T extends { index: number }>(items: T[], order: number[]) =>
  order.map((id, index) => (items[id].index === index ? items[id] : { ...items[id], index }));

/** The bot paths of both halves: a link made or cut on one half is made or cut on the other. */
function linked(before: readonly PmsWaypoint[], after: readonly PmsWaypoint[], { origin, back }: Change) {
  return (items: PmsWaypoint[], order: number[], place: number[], image: number[], dropped: Map<number, number>): PmsWaypoint[] => {
    const count = after.length, made = after.map((w) => w.connections.flatMap((c) => (c >= 1 && c <= count ? [c - 1] : [])));
    const links = [...made.map((list) => [...list]), ...items.slice(count).map(() => [] as number[])];
    const without = (list: number[], less: number[]) => {
      const rest = [...list];
      for (const id of less) { const n = rest.indexOf(id); if (n >= 0) rest.splice(n, 1); }
      return rest;
    };
    made.forEach((now, k) => {
      const other = image[k];
      if (other < 0) return;
      const was = origin[k] < 0 || other >= count ? [] : before[origin[k]].connections.flatMap((c) => (back[c - 1] >= 0 ? [back[c - 1]] : []));
      const images = (ids: number[]) => ids.flatMap((id) => (image[id] >= 0 && image[id] !== other ? [image[id]] : []));
      const fresh = images(without(now, was)).filter((id) => !links[other].includes(id));
      links[other] = [...without(links[other], images(without(was, now))), ...fresh];
      // A point that left the axis has an image now: whoever sent the bots to it sends them to both
      if (other >= count && origin[k] >= 0) made.forEach((list, from) => { if (list.includes(k) && image[from] >= 0) links[image[from]].push(other); });
    });
    return order.map((id, n) => {
      const connections = links[id].flatMap((to) => { const at = place[dropped.get(to) ?? to]; return at === undefined || at < 0 || at === n ? [] : [at + 1]; }).slice(0, 20);
      const item = items[id];
      if (item.index === n + 1 && item.id === n + 1 && item.connections.length === connections.length && item.connections.every((c, i) => c === connections[i])) return item;
      const { raw: _raw, ...rest } = item;
      return { ...rest, index: n + 1, id: n + 1, connections };
    });
  };
}

export interface BothHalves {
  map: PmsMapData;
  /** Where an object of the edited map is now, or -1 when it is gone */
  place(list: ListName, index: number): number;
  /** For every scenery its place before the edit, or -1 for a new one */
  propOrigins: number[];
}

/**
 * Does on the other half what an edit did on one. The edit led from `before` to `after`; each object that changed takes
 * its counterpart along, what is new gets its mirror image, and what was deleted goes on both sides. An object without
 * a counterpart is changed alone, and nothing that was not edited is touched. `near` is the place that was edited: where
 * both of a pair changed, the one on that half leads. A counterpart that is `closed` stays as it is; it is asked only about
 * those the edit would change. Nothing is returned when there is nothing to do.
 */
export function editBothHalves(before: PmsMapData, after: PmsMapData, mirror: HalvesMirror, near?: Point,
  closed: (list: ListName, item: object) => boolean = () => false): BothHalves | undefined {
  const lists = LISTS.filter((name) => before[name] !== after[name]);
  if (!lists.length) return;
  const kinds = objectKinds(after, mirror), kindsBefore = objectKinds(before, mirror);
  const changes = new Map(lists.map((name) => [name, changeOf<object>(before[name], after[name], kinds[name])]));
  let lead = near ? sideOf(near, mirror) : 'centre';
  if (lead === 'centre') {
    let balance = 0;
    for (const [name, { origin, changed }] of changes) for (const k of changed) {
      const was = before[name][origin[k]], side = sideOf(kinds[name].at(was), mirror), weight = 1 + kinds[name].moved(was, after[name][k]);
      balance += side === 'left' ? weight : side === 'right' ? -weight : 0;
    }
    lead = balance < 0 ? 'right' : 'left';
  }
  const done = new Map<ListName, Synced<object>>();
  for (const [name, change] of changes) {
    const finish = name === 'polygons' ? (items: object[], order: number[]) => order.map((id) => items[id])
      : name === 'waypoints' ? linked(before.waypoints, after.waypoints, change) : renumbered;
    done.set(name, syncList<object>(before[name], after[name], twinsOf<object>(before[name], kindsBefore[name], mirror), kinds[name], change, mirror, lead, (item) => closed(name, item), finish as never));
  }
  const map: PmsMapData = { ...after, ...Object.fromEntries([...done].map(([name, { list }]) => [name, list])) };
  for (const [, { list, twins }] of done) known.get(mirror)!.set(list, twins);
  const images = Object.fromEntries(OBJECT_LISTS.map(([kind, name]) => [kind, done.get(name)?.images ?? []])) as unknown as ObjectPlaces;
  const grouped = groupImages(before, map, images, mirror);
  // The objects of these lists have only got other groups: their counterparts are the same
  for (const [name, { twins }] of done) known.get(mirror)!.set(grouped[name], twins);
  return {
    map: lists.some((name) => name === 'polygons' || name === 'props' || name === 'spawnpoints') ? { ...grouped, ...computeMapBounds(grouped) } : grouped,
    place: (list, index) => done.get(list)?.place[index] ?? index,
    propOrigins: done.get('props')?.origins ?? map.props.map((_, i) => i),
  };
}

/**
 * The groups of the mirror images among the objects of a map, which still name those of their originals. An image joins
 * the group of the counterparts, or its own when that one reaches over the axis. The images of a group that lies on one
 * half become a new group.
 */
export function groupImages(before: PmsMapData, after: PmsMapData, images: ObjectPlaces, mirror: HalvesMirror): PmsMapData {
  const groups = groupsAmong(after, images);
  if (!groups.length) return after;
  const kinds = objectKinds(after, mirror), made = Object.fromEntries(OBJECT_LISTS.map(([kind]) => [kind, new Set(images[kind])])) as unknown as Record<keyof ObjectPlaces, Set<number>>;
  const reachesOver = (map: PmsMapData, objects: ObjectPlaces, skip?: typeof made) => {
    const sides = new Set(OBJECT_LISTS.flatMap(([kind, name]) => objects[kind].filter((i) => !skip?.[kind].has(i)).map((i) =>
      (name === 'polygons' && liesAcross(map.polygons[i], mirror) ? 'centre' : sideOf(kinds[name].at(map[name][i]), mirror)))));
    return sides.size > 1 || sides.has('centre');
  };
  const targets = new Map(groups.map(({ id }) => {
    const objects = objectsOfGroup(after, id);
    let opposite = false;
    for (const [kind, name] of OBJECT_LISTS) {
      const own = objects[kind].filter((i) => !made[kind].has(i)), list: readonly object[] = after[name];
      const twins = own.length ? twinsOf(list, kinds[name], mirror) : [];
      for (const i of own) {
        const twin = twins[i];
        if (twin < 0 || twin === i || made[kind].has(twin)) continue;
        const { group } = after[name][twin];
        if (group !== undefined) return [id, group];
        opposite = true;
      }
    }
    if (reachesOver(before, objectsOfGroup(before, id)) || reachesOver(after, objects, made)) return [id, id];
    return [id, opposite ? null : undefined];
  }));
  return addMirroredGroups(after, images, targets);
}

/** The objects of a map whose other half was made from the half `side`: those that lie on the other half are images. */
export function imagesOppositeOf(map: PmsMapData, mirror: HalvesMirror, side: SymmetrySide, only?: ListName): ObjectPlaces {
  const kinds = objectKinds(map, mirror), other = side === 'left' ? 'right' : 'left';
  return Object.fromEntries(OBJECT_LISTS.map(([kind, name]) => [kind, only && name !== only ? [] :
    (map[name] as readonly object[]).flatMap((object, i) => (sideOf(kinds[name].at(object), mirror) === other ? [i] : []))])) as unknown as ObjectPlaces;
}

export interface HalvesReport {
  /** The objects without a counterpart, by their place in the list */
  alone: Record<ListName, number[]>;
  /** Those polygons among them that lie across the axis */
  across: number[];
  /** How many objects look different from their counterparts: another colour, type, team or layer */
  different: number;
}

const liesAcross = (poly: PmsPolygon, axis: MirrorAxis) => clipPolygon(poly, axis, 'left').length > 0 && clipPolygon(poly, axis, 'right').length > 0;

/** What the two halves of a map do not have in common */
export function compareHalves(map: PmsMapData, mirror: HalvesMirror): HalvesReport {
  const kinds = objectKinds(map, mirror);
  let different = 0;
  const alone = Object.fromEntries(LISTS.map((name) => {
    const list: readonly object[] = map[name], twins = pairUp(list, kinds[name], mirror);
    twins.forEach((j, i) => { if (j > i && kinds[name].misfit(list[i], list[j]) > 1.5 * TOLERANCE) different++; });
    return [name, [...twins.keys()].filter((i) => twins[i] < 0)];
  })) as HalvesReport['alone'];
  return { alone, across: alone.polygons.filter((i) => liesAcross(map.polygons[i], mirror)), different };
}

/** Cuts the polygons without a counterpart that lie across the axis, so that each half can be edited. The map looks as before. */
export function cutAtAxis(map: PmsMapData, mirror: HalvesMirror): PmsMapData {
  const across = new Set(compareHalves(map, mirror).across);
  return across.size ? { ...map, polygons: map.polygons.flatMap((poly, i) =>
    (across.has(i) ? [...clipPolygon(poly, mirror, 'left'), ...clipPolygon(poly, mirror, 'right')] : [poly])) } : map;
}

/** The new polygons of one shape. One drawn evenly across the axis is cut there: its other half is its mirror image. */
export function halfOfEvenShape(added: PmsPolygon[], mirror: HalvesMirror): PmsPolygon[] {
  if (!added.some((poly) => liesAcross(poly, mirror))) return added;
  const corners = added.flatMap((poly) => [...poly.vertices]);
  const even = corners.every((v) => { const image = imagePoint(mirror, v); return corners.some((other) => distance(image, other) <= TOLERANCE); });
  return even ? added.flatMap((poly) => clipPolygon(poly, mirror, 'left')) : added;
}

/** One of each pair of the chosen polygons: the other half gets the same from the editing of both halves. */
export function oneOfEachPair(map: PmsMapData, mirror: HalvesMirror, polygons: readonly number[]): number[] {
  const twins = twinsOf(map.polygons, polygonKind(mirror), mirror), chosen = new Set(polygons);
  return polygons.filter((i) => twins[i] < 0 || twins[i] >= i || !chosen.has(twins[i]));
}

/** The axis about which most of the terrain, the starts and the flags have a counterpart, if there is one. */
export function likelyAxis(map: PmsMapData): MirrorAxis | undefined {
  const b = map.polyBounds, x = Math.round((b.left + b.right) / 2), y = Math.round((b.top + b.bottom) / 2);
  const tried: MirrorAxis[] = [uprightAxis(0), uprightAxis(x), { kind: 'turn', x, y }, { kind: 'turn', x: 0, y: 0 }, { kind: 'level', x: 0, y }, { kind: 'level', x: 0, y: 0 }];
  let best: MirrorAxis | undefined, most = (map.polygons.length + map.spawnpoints.length) / 2;
  for (const axis of tried) {
    const { polygons, spawnpoints } = kindsOf(map, { ...axis, swapTeams: true });
    const pairs = [...pairUp(map.polygons, polygons, axis), ...pairUp(map.spawnpoints, spawnpoints, axis)].filter((i) => i >= 0).length;
    if (pairs > most) [best, most] = [axis, pairs];
  }
  return best;
}
