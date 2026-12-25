import { propSide, sideOf } from './mirroredScenery';
import { keepWaypointSlots, mirrorMapElements, prepareMapForSave, rebuildPolygonGeometry, swapTeamSpawnType,
  swapTeamWaypointPath } from './pmsCompiler';
import type { PmsMapData, PmsPolygon, PmsVertex, PmsWaypoint } from './pmsParser';
import { polygonSignedArea2 } from './polygonGeometry';

export type SymmetrySide = 'left' | 'right';
export interface SymmetrizeOptions {
  /** The mirror axis. Defaults to the middle of the polygon bounds. */
  axisX?: number;
  /** The half that is kept and mirrored. `auto` keeps the half with more starts, flags and terrain. */
  side?: SymmetrySide | 'auto';
  swapTeams?: boolean;
}

function between(a: PmsVertex, b: PmsVertex, x: number): PmsVertex {
  const t = (x - a.x) / (b.x - a.x), mix = (p: number, q: number) => p + (q - p) * t;
  return { x, y: mix(a.y, b.y), z: mix(a.z, b.z), rhw: mix(a.rhw, b.rhw), u: mix(a.u, b.u), v: mix(a.v, b.v),
    color: { r: Math.round(mix(a.color.r, b.color.r)), g: Math.round(mix(a.color.g, b.color.g)),
      b: Math.round(mix(a.color.b, b.color.b)), a: Math.round(mix(a.color.a, b.color.a)) } };
}

/** The part of a triangle on one side of the axis, as zero, one or two triangles. Colours and
 * texture coordinates are interpolated along the cut, so the kept half looks unchanged. */
export function clipPolygon(poly: PmsPolygon, axisX: number, side: SymmetrySide): PmsPolygon[] {
  const inside = (v: PmsVertex) => side === 'left' ? v.x <= axisX : v.x >= axisX;
  const points: PmsVertex[] = [];
  for (let i = 0; i < 3; i++) {
    const a = poly.vertices[i], b = poly.vertices[(i + 1) % 3];
    if (inside(a)) points.push(a);
    if (inside(a) !== inside(b)) points.push(between(a, b, axisX));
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

/** Everything on one side of the axis: clipped terrain, and the props, markers, colliders and bot
 * waypoints whose centre lies there or on the axis. */
export function keepHalf(map: PmsMapData, axisX: number, side: SymmetrySide): PmsMapData {
  const keep = (of: SymmetrySide | 'centre') => of === side || of === 'centre';
  const renumber = <T extends { index: number }>(list: T[]) => list.map((item, index) => ({ ...item, index }));
  return { ...map,
    polygons: map.polygons.flatMap(p => clipPolygon(p, axisX, side)),
    props: renumber(map.props.filter(p => keep(propSide(p, axisX)))),
    spawnpoints: renumber(map.spawnpoints.filter(s => keep(sideOf(s.x, axisX)))),
    colliders: renumber(map.colliders.filter(c => keep(sideOf(c.x, axisX)))),
    // Links name slots: renumbering alone would point them at whatever now sits in the old slot
    waypoints: keepWaypointSlots(map.waypoints, keptWaypoints(map, axisX, side)) };
}

function keptWaypoints(map: PmsMapData, axisX: number, side: SymmetrySide) {
  return map.waypoints.flatMap((w, i) => [side, 'centre'].includes(sideOf(w.x, axisX)) ? [i] : []);
}

/** The points of the half that get a mirror image. One on the axis is its own image, unless it sends bots to one
 * side only: then the other team needs the same point the other way, if it is not there already. */
function waypointsToMirror(half: PmsWaypoint[], axisX: number, swapTeams: boolean) {
  const twin = (a: PmsWaypoint) => half.findIndex(b => sideOf(b.x, axisX) === 'centre' && Math.abs(a.y - b.y) <= 1 &&
    a.left === b.right && a.right === b.left && b.pathNum === (swapTeams ? swapTeamWaypointPath(a.pathNum) : a.pathNum));
  /** For every point of the half, the point of the half that is its image already, or -1. */
  const own = half.map((w, i) => sideOf(w.x, axisX) !== 'centre' ? -1 : w.left === w.right ? i : twin(w));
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

function mirrored(map: PmsMapData, axisX: number, side: SymmetrySide, swapTeams: boolean) {
  const half = keepHalf(map, axisX, side);
  if (!half.polygons.length) return;
  const offAxis = <T,>(list: T[], of: (item: T) => SymmetrySide | 'centre') => list.flatMap((item, i) => of(item) === 'centre' ? [] : [i]);
  // A team's start or flag on the axis is mirrored when the other team has none of its own there
  const onAxis = new Set(half.spawnpoints.filter(s => sideOf(s.x, axisX) === 'centre').map(s => s.team));
  const { own, mirror } = waypointsToMirror(half.waypoints, axisX, swapTeams);
  const { nextMap } = mirrorMapElements(half, { mode: 'mirror_copy', axisX, swapTeams, targets: {
    polygons: half.polygons.map((_, i) => i),
    props: offAxis(half.props, p => propSide(p, axisX)),
    spawns: half.spawnpoints.flatMap((s, i) => sideOf(s.x, axisX) !== 'centre' || swapTeams && !onAxis.has(swapTeamSpawnType(s.team)) ? [i] : []),
    colliders: offAxis(half.colliders, c => sideOf(c.x, axisX)),
    waypoints: mirror,
  } });
  const waypoints = joinWaypoints(map, nextMap.waypoints, keptWaypoints(map, axisX, side), own, mirror, swapTeams);
  return prepareMapForSave({ ...nextMap, waypoints }, { geometryDirty: true });
}

/** Make a map symmetric about a vertical axis: keep one half, drop the other and mirror the kept
 * half over it, with its scenery, starts, flags, colliders and waypoints. Returns the side that was
 * kept, or nothing when the map has no terrain on either side. */
export function symmetrizeMap(map: PmsMapData, options: SymmetrizeOptions = {}) {
  const b = map.polyBounds;
  const axisX = Number.isFinite(options.axisX) ? options.axisX! : (b.left + b.right) / 2;
  const swapTeams = options.swapTeams !== false;
  const sides: SymmetrySide[] = !options.side || options.side === 'auto' ? ['left', 'right'] : [options.side];
  const candidates = sides.flatMap(side => { const next = mirrored(map, axisX, side, swapTeams); return next ? [{ side, map: next }] : []; });
  if (!candidates.length) return;
  if (candidates.length === 1) return candidates[0];
  const value = (m: PmsMapData) => m.spawnpoints.filter(s => s.active).length * 1000 + m.polygons.length;
  const [left, right] = candidates.map(c => ({ ...c, value: value(c.map) }));
  return right.value > left.value ? { side: right.side, map: right.map } : { side: left.side, map: left.map };
}
