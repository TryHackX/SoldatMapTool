/** What the two halves of a map are mirrored about: an upright or a level line, or the point it is turned around by 180° */
export interface MirrorAxis {
  kind: 'upright' | 'level' | 'turn';
  x: number;
  y: number;
}
export interface HalvesMirror extends MirrorAxis {
  swapTeams: boolean;
}
/** A half of the map. With a level axis `left` is the upper half and `right` the lower one. */
export type SymmetrySide = 'left' | 'right';

type Point = { x: number; y: number };

/** What lies this close to the axis belongs to both halves: it stays as it is, once. */
const CENTRE = 1;

export const uprightAxis = (x: number): MirrorAxis => ({ kind: 'upright', x, y: 0 });
export const flipsX = (axis: MirrorAxis) => axis.kind !== 'level';
export const flipsY = (axis: MirrorAxis) => axis.kind !== 'upright';

export function imagePoint(axis: MirrorAxis, p: Point): Point {
  return { x: flipsX(axis) ? 2 * axis.x - p.x : p.x, y: flipsY(axis) ? 2 * axis.y - p.y : p.y };
}

/** The half a point lies in. A map turned by 180° is halved by the upright line through its point. */
export function sideOf(p: Point, axis: MirrorAxis): SymmetrySide | 'centre' {
  const across = axis.kind === 'level' ? p.y - axis.y : p.x - axis.x;
  if (Math.abs(across) > CENTRE) return across < 0 ? 'left' : 'right';
  const along = p.y - axis.y;
  return axis.kind !== 'turn' || Math.abs(along) <= CENTRE ? 'centre' : along < 0 ? 'left' : 'right';
}
