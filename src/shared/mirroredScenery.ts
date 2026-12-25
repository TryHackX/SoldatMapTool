import { mirrorMapElements } from './pmsCompiler';
import { computePropAabb, type PmsMapData, type PmsProp } from './pmsParser';
import type { SymmetrySide } from './symmetrizeMap';

/** What lies this close to the axis belongs to both halves: it stays as it is, once. */
const CENTRE = 1;

/** The axis of a map made symmetric by the generator is x = 0; any other map is mirrored about its middle. */
export function mirrorAxisFor(map: PmsMapData): number {
  const b = map.polyBounds;
  if (!Number.isFinite(b.left) || !Number.isFinite(b.right) || b.right <= b.left) return 0;
  const middle = (b.left + b.right) / 2;
  return Math.abs(middle) <= Math.max(2, (b.right - b.left) * .002) ? 0 : Math.round(middle);
}

export function sideOf(x: number, axisX: number): SymmetrySide | 'centre' {
  return Math.abs(x - axisX) <= CENTRE ? 'centre' : x < axisX ? 'left' : 'right';
}

export function propSide(p: PmsProp, axisX: number): SymmetrySide | 'centre' {
  const b = computePropAabb(p);
  return sideOf((b.left + b.right) / 2, axisX);
}

export interface MirroredScenery {
  map: PmsMapData;
  /** For every prop of the result, the index in the input it was kept or mirrored from. */
  from: number[];
  /** True where the prop is the mirror image of `from`, false where it is that prop itself. */
  mirrored: boolean[];
}

/**
 * Keeps the scenery of one half and of the axis, and replaces the other half's scenery with the mirror image of
 * the kept half. The kept props stay in their order; their mirrors follow in the same order, so each half draws
 * its props in the same order. Terrain, starts and everything else are not touched.
 */
export function mirrorScenery(map: PmsMapData, axisX: number, side: SymmetrySide): MirroredScenery {
  const sides = map.props.map(p => propSide(p, axisX));
  const kept = map.props.flatMap((_, i) => sides[i] === 'centre' || sides[i] === side ? [i] : []);
  const master = kept.filter(i => sides[i] === side);
  const copies = master.length
    ? mirrorMapElements({ ...map, props: master.map(i => map.props[i]) }, {
      mode: 'mirror_copy', axisX, swapTeams: false,
      targets: { polygons: [], props: master.map((_, k) => k), spawns: [], colliders: [], waypoints: [] },
    }).nextMap.props.slice(master.length)
    : [];
  const props = [...kept.map(i => map.props[i]), ...copies].map((p, index) => (p.index === index ? p : { ...p, index }));
  return {
    map: { ...map, props },
    from: [...kept, ...master],
    mirrored: [...kept.map(() => false), ...master.map(() => true)],
  };
}

function signature(map: PmsMapData, p: PmsProp): string {
  const file = map.scenery[p.style - 1]?.filename?.toLowerCase() ?? '#' + p.style;
  const r = (v: number, k: number) => Math.round(v * k);
  return [file, r(p.x, 100), r(p.y, 100), p.width, p.height, r(p.scaleX, 1e4), r(p.scaleY, 1e4), r(p.rotation, 1e4),
    p.alpha, p.color.r, p.color.g, p.color.b, p.color.a, p.level, p.active ? 1 : 0].join('|');
}

/** The props of each half as signatures, in their order. */
function halves(map: PmsMapData, axisX: number) {
  const out = { left: [] as string[], right: [] as string[] };
  for (const p of map.props) {
    const side = propSide(p, axisX);
    if (side !== 'centre') out[side].push(signature(map, p));
  }
  return out;
}

/** How many props differ between two lists, ignoring their order. */
function changes(a: string[], b: string[]): number {
  const count = new Map<string, number>();
  for (const s of a) count.set(s, (count.get(s) ?? 0) + 1);
  for (const s of b) count.set(s, (count.get(s) ?? 0) - 1);
  let n = 0;
  for (const v of count.values()) n += Math.abs(v);
  return n;
}

function editedSide(before: PmsMapData, after: PmsMapData, axisX: number): SymmetrySide | 'both' | undefined {
  const a = halves(before, axisX), b = halves(after, axisX);
  const left = changes(a.left, b.left), right = changes(a.right, b.right);
  if (left || right) return left && right ? 'both' : left ? 'left' : 'right';
  // Only the draw order changed
  const reordered = (s: SymmetrySide) => a[s].some((v, i) => v !== b[s][i]);
  const l = reordered('left'), r = reordered('right');
  return l || r ? (l && r ? 'both' : l ? 'left' : 'right') : undefined;
}

/**
 * Mirrored decorating: after an edit of the scenery on one half, the other half becomes its mirror image again.
 * The edited half is the one whose props changed since `before`; when a gesture recomputes every frame from
 * where it started, `gestureStart` tells the halves apart, and the selected props settle the rest.
 * Returns nothing when the props did not change or only props on the axis did.
 */
export function syncMirroredScenery(before: PmsMapData, after: PmsMapData, axisX: number,
  options: { gestureStart?: PmsMapData; selectedProps?: number[] } = {}): MirroredScenery & { side: SymmetrySide } | undefined {
  if (after.props === before.props && after.scenery === before.scenery) return;
  let side = editedSide(before, after, axisX);
  // A gesture frame is rebuilt from where the gesture started, so the edited half is the one that differs from that
  // start. Next to the previous, already mirrored frame a tiny move can make only the generated half look changed.
  if (options.gestureStart) side = editedSide(options.gestureStart, after, axisX) ?? side;
  if (side === 'both') {
    const picked = { left: 0, right: 0 };
    for (const i of options.selectedProps ?? []) {
      const p = after.props[i];
      const s = p && propSide(p, axisX);
      if (s === 'left' || s === 'right') picked[s]++;
    }
    const a = halves(before, axisX), b = halves(after, axisX);
    side = picked.left !== picked.right ? (picked.left > picked.right ? 'left' : 'right')
      : changes(a.left, b.left) >= changes(a.right, b.right) ? 'left' : 'right';
  }
  if (!side) return;
  // A prop moved across the axis into the kept half would leave its old mirror image there as an extra copy
  const start = options.gestureStart ?? before;
  const drop = new Set<number>();
  for (const i of options.selectedProps ?? []) {
    const was = start.props[i], now = after.props[i];
    if (!was || !now || propSide(now, axisX) !== side) continue;
    const from = propSide(was, axisX);
    if (from === 'centre' || from === side) continue;
    const twin = signature(start, mirroredProp(start, was, axisX));
    const k = after.props.findIndex((q, j) => !drop.has(j) && !options.selectedProps!.includes(j) &&
      propSide(q, axisX) === side && signature(after, q) === twin);
    if (k >= 0) drop.add(k);
  }
  if (!drop.size) return { ...mirrorScenery(after, axisX, side), side };
  const keep = after.props.flatMap((_, i) => (drop.has(i) ? [] : [i]));
  const made = mirrorScenery({ ...after, props: keep.map((i) => after.props[i]) }, axisX, side);
  // `from` names props of `after`, as callers expect
  return { ...made, from: made.from.map((i) => keep[i]), side };
}

/** The mirror image of one prop of `map` about x = axisX, as mirrored decorating makes it */
function mirroredProp(map: PmsMapData, p: PmsProp, axisX: number): PmsProp {
  return mirrorMapElements({ ...map, props: [p] }, {
    mode: 'mirror_copy', axisX, swapTeams: false,
    targets: { polygons: [], props: [0], spawns: [], colliders: [], waypoints: [] },
  }).nextMap.props[1];
}

/**
 * For each prop of a mirrored rebuild, its slot in `base` (-1 for a new prop). Kept props follow `preIds` (their slot
 * in `base` before the rebuild); a mirror image takes the slot of the prop of `base` that was the mirror image of its
 * original, so a mirrored stamp reads as two additions and a mirrored move as two moves.
 */
export function mirroredOrigins(base: PmsMapData, synced: MirroredScenery, preIds: readonly number[], axisX: number): number[] {
  const origins = synced.from.map((j, k) => (synced.mirrored[k] ? -1 : preIds[j] ?? -1));
  const used = new Set(origins.filter((o) => o >= 0));
  return origins.map((origin, k) => {
    if (!synced.mirrored[k]) return origin;
    const original = preIds[synced.from[k]] ?? -1;
    if (original < 0 || !base.props[original]) return -1;
    const twin = signature(base, mirroredProp(base, base.props[original], axisX));
    const match = base.props.findIndex((q, i) => !used.has(i) && signature(base, q) === twin);
    if (match < 0) return -1;
    used.add(match);
    return match;
  });
}
