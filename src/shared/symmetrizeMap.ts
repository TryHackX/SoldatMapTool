import { flipsX, flipsY, sideOf, uprightAxis, type MirrorAxis, type SymmetrySide } from './mirrorAxis';
import { keepWaypointSlots, mirrorMapElements, mirrorWaypoint, prepareMapForSave, rebuildPolygonGeometry,
  swapTeamSpawnType } from './pmsCompiler';
import { computePropAabb, type PmsMapData, type PmsPolygon, type PmsProp, type PmsVertex, type PmsWaypoint } from './pmsParser';
import { polygonSignedArea2 } from './polygonGeometry';

export interface SymmetrizeOptions {
  /** Defaults to the upright line through the middle of the polygon bounds. */
  axis?: MirrorAxis;
  /** The half that is kept and mirrored. `auto` keeps the half with more starts, flags and terrain. */
  side?: SymmetrySide | 'auto';
  swapTeams?: boolean;
}

function between(a: PmsVertex, b: PmsVertex, across: 'x' | 'y', cut: number): PmsVertex {
  const t = (cut - a[across]) / (b[across] - a[across]), mix = (p: number, q: number) => p + (q - p) * t;
  return { x: mix(a.x, b.x), y: mix(a.y, b.y), [across]: cut, z: mix(a.z, b.z), rhw: mix(a.rhw, b.rhw), u: mix(a.u, b.u), v: mix(a.v, b.v),
    color: { r: Math.round(mix(a.color.r, b.color.r)), g: Math.round(mix(a.color.g, b.color.g)),
      b: Math.round(mix(a.color.b, b.color.b)), a: Math.round(mix(a.color.a, b.color.a)) } };
}

/** The part of a triangle on one side of the axis, as zero, one or two triangles. Colours and
 * texture coordinates are interpolated along the cut, so the kept half looks unchanged. */
export function clipPolygon(poly: PmsPolygon, axis: MirrorAxis, side: SymmetrySide): PmsPolygon[] {
  const across = axis.kind === 'level' ? 'y' : 'x', cut = axis[across];
  const inside = (v: PmsVertex) => side === 'left' ? v[across] <= cut : v[across] >= cut;
  const points: PmsVertex[] = [];
  for (let i = 0; i < 3; i++) {
    const a = poly.vertices[i], b = poly.vertices[(i + 1) % 3];
    if (inside(a)) points.push(a);
    if (inside(a) !== inside(b)) points.push(between(a, b, across, cut));
  }
  if (points.length === 3 && poly.vertices.every(inside)) return [poly];
  const out: PmsPolygon[] = [];
  for (let i = 1; i + 1 < points.length; i++) {
    const [a, b, c] = [points[0], points[i], points[i + 1]];
    // Slivers thinner than a quarter unit would only add seams.
    if (Math.abs(polygonSignedArea2(a, b, c)) < .5) continue;
    out.push(rebuildPolygonGeometry({ ...poly, vertices: [a, b, c], raw: undefined }, { enforceCw: true }));
  }
  return out;
}

export function propSide(p: PmsProp, axis: MirrorAxis): SymmetrySide | 'centre' {
  const b = computePropAabb(p);
  return sideOf({ x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 }, axis);
}

/** Everything on one side of the axis: clipped terrain, and the props, markers, colliders and bot
 * waypoints whose centre lies there or on the axis. */
export function keepHalf(map: PmsMapData, axis: MirrorAxis, side: SymmetrySide): PmsMapData {
  const keep = (of: SymmetrySide | 'centre') => of === side || of === 'centre';
  const renumber = <T extends { index: number }>(list: T[]) => list.map((item, index) => ({ ...item, index }));
  return { ...map,
    polygons: map.polygons.flatMap(p => clipPolygon(p, axis, side)),
    props: renumber(map.props.filter(p => keep(propSide(p, axis)))),
    spawnpoints: renumber(map.spawnpoints.filter(s => keep(sideOf(s, axis)))),
    colliders: renumber(map.colliders.filter(c => keep(sideOf(c, axis)))),
    // Links name slots: renumbering alone would point them at whatever now sits in the old slot
    waypoints: keepWaypointSlots(map.waypoints, keptWaypoints(map, axis, side)) };
}

function keptWaypoints(map: PmsMapData, axis: MirrorAxis, side: SymmetrySide) {
  return map.waypoints.flatMap((w, i) => [side, 'centre'].includes(sideOf(w, axis)) ? [i] : []);
}

/** Whether a point of the bots sends them the same way as its mirror image does. */
export function sendsBothWays(w: PmsWaypoint, axis: MirrorAxis) {
  return (!flipsX(axis) || w.left === w.right) && (!flipsY(axis) || w.up === w.down);
}

/** The points of the half that get a mirror image. One on the axis is its own image, unless it sends bots to one
 * side only: then the other team needs the same point the other way, if it is not there already. */
function waypointsToMirror(half: PmsWaypoint[], axis: MirrorAxis, swapTeams: boolean) {
  const twin = (w: PmsWaypoint) => {
    const a = mirrorWaypoint(w, axis, swapTeams);
    return half.findIndex(b => sideOf(b, axis) === 'centre' && (axis.kind === 'level' ? Math.abs(a.x - b.x) : Math.abs(a.y - b.y)) <= 1 &&
      a.left === b.left && a.right === b.right && a.up === b.up && a.down === b.down && a.pathNum === b.pathNum);
  };
  /** For every point of the half, the point of the half that is its image already, or -1. */
  const own = half.map((w, i) => sideOf(w, axis) !== 'centre' ? -1 : sendsBothWays(w, axis) ? i : twin(w));
  return { own, mirror: own.flatMap((image, i) => image < 0 ? [i] : []) };
}

/** Links the bot paths of both halves: every link of the kept half is mirrored, and a link that led to a dropped
 * point, or came from one, takes the mirror image nearest to that point which sends bots the same way. */
function joinWaypoints(map: PmsMapData, joined: PmsWaypoint[], kept: number[], own: number[], mirror: number[], swapTeams: boolean) {
  const image = [...own];
  mirror.forEach((slot, k) => { image[slot] = kept.length + k; });
  const slotOf = new Map(kept.map((old, slot) => [old, slot]));
  const links = joined.map(() => [] as number[]);
  const link = (from: number, to: number) => {
    if (from !== to && !links[from].includes(to + 1) && links[from].length < 20) links[from].push(to + 1);
  };
  /** The kept point whose image stands in for a dropped one that was linked with the point `partner`. */
  const standIn = (gone: PmsWaypoint, partner: number) => {
    const misfit = (w: PmsWaypoint) => (w.left !== gone.left || w.right !== gone.right ? 2 : 0) +
      (swapTeams && w.pathNum !== gone.pathNum ? 1 : 0);
    let best = -1, rank = [Infinity, Infinity];
    for (let slot = 0; slot < kept.length; slot++) {
      const w = joined[image[slot]];
      if (!w.active || image[slot] === partner) continue;
      const next = [misfit(w), Math.hypot(w.x - gone.x, w.y - gone.y)];
      if (next[0] < rank[0] || next[0] === rank[0] && next[1] < rank[1]) { best = slot; rank = next; }
    }
    return best;
  };
  map.waypoints.forEach((w, old) => {
    for (const c of w.connections) {
      const target = map.waypoints[c - 1];
      if (!target) continue;
      const from = slotOf.get(old), to = slotOf.get(c - 1);
      if (from !== undefined && to !== undefined) {
        link(from, to);
        link(image[from], image[to]);
      } else if ((from !== undefined || to !== undefined) && w.active && target.active) {
        const stand = standIn(to === undefined ? target : w, (from ?? to)!);
        if (stand < 0) continue;
        if (from !== undefined) { link(from, image[stand]); link(image[from], stand); }
        else { link(image[stand], to!); link(stand, image[to!]); }
      }
    }
  });
  return joined.map((w, slot) => {
    const connections = links[slot];
    if (connections.length === w.connections.length && connections.every((c, k) => c === w.connections[k])) return w;
    return { ...w, connections, raw: undefined };
  });
}

function mirrored(map: PmsMapData, axis: MirrorAxis, side: SymmetrySide, swapTeams: boolean) {
  const half = keepHalf(map, axis, side);
  if (!half.polygons.length) return;
  const offAxis = <T,>(list: T[], of: (item: T) => SymmetrySide | 'centre') => list.flatMap((item, i) => of(item) === 'centre' ? [] : [i]);
  // A team's start or flag on the axis is mirrored when the other team has none of its own there
  const onAxis = new Set(half.spawnpoints.filter(s => sideOf(s, axis) === 'centre').map(s => s.team));
  const { own, mirror } = waypointsToMirror(half.waypoints, axis, swapTeams);
  const { nextMap } = mirrorMapElements(half, { mode: 'mirror_copy', axis, swapTeams, targets: {
    polygons: half.polygons.map((_, i) => i),
    props: offAxis(half.props, p => propSide(p, axis)),
    spawns: half.spawnpoints.flatMap((s, i) => sideOf(s, axis) !== 'centre' || swapTeams && !onAxis.has(swapTeamSpawnType(s.team)) ? [i] : []),
    colliders: offAxis(half.colliders, c => sideOf(c, axis)),
    waypoints: mirror,
  } });
  const waypoints = joinWaypoints(map, nextMap.waypoints, keptWaypoints(map, axis, side), own, mirror, swapTeams);
  return prepareMapForSave({ ...nextMap, waypoints }, { geometryDirty: true });
}

/** Make a map symmetric about an axis: keep one half, drop the other and mirror the kept
 * half over it, with its scenery, starts, flags, colliders and waypoints. Returns the side that was
 * kept, or nothing when the map has no terrain on either side. */
export function symmetrizeMap(map: PmsMapData, options: SymmetrizeOptions = {}) {
  const b = map.polyBounds;
  const axis = options.axis ?? uprightAxis((b.left + b.right) / 2);
  const swapTeams = options.swapTeams !== false;
  const sides: SymmetrySide[] = !options.side || options.side === 'auto' ? ['left', 'right'] : [options.side];
  const candidates = sides.flatMap(side => { const next = mirrored(map, axis, side, swapTeams); return next ? [{ side, map: next }] : []; });
  if (!candidates.length) return;
  if (candidates.length === 1) return candidates[0];
  const value = (m: PmsMapData) => m.spawnpoints.filter(s => s.active).length * 1000 + m.polygons.length;
  const [left, right] = candidates.map(c => ({ ...c, value: value(c.map) }));
  return right.value > left.value ? { side: right.side, map: right.map } : { side: left.side, map: left.map };
}

/** Keeps the scenery of one half and of the axis and replaces that of the other half with its mirror image. The kept
 * pictures stay in their order and their images follow in the same one. Terrain and everything else are not touched. */
export function mirrorScenery(map: PmsMapData, axis: MirrorAxis, side: SymmetrySide): PmsMapData {
  const kept = map.props.filter(p => [side, 'centre'].includes(propSide(p, axis))).map((p, index) => p.index === index ? p : { ...p, index });
  return mirrorMapElements({ ...map, props: kept }, { mode: 'mirror_copy', axis, swapTeams: false, targets: {
    polygons: [], props: kept.flatMap((p, i) => propSide(p, axis) === 'centre' ? [] : [i]), spawns: [], colliders: [], waypoints: [],
  } }).nextMap;
}
