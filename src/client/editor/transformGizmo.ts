import { computePropCorners, type PmsBounds, type PmsMapData } from '@shared/pmsParser';
import { pointInTriInclusive } from '@shared/polygonGeometry';
import { computeSelectionExactBounds, countSelectedObjects } from './EditorDocument';
import type { EditorSelection, GizmoHandleKind } from './types';

type Point = { x: number; y: number };

/** Sizes on the screen, in pixels */
export const HANDLE_HALF_PX = 4.5;
export const ROTATE_RADIUS_PX = 6;
const ROTATE_STEM_PX = 26;
const HANDLE_REACH_PX = 8;
const CENTER_REACH_PX = 11;
/** A shorter side has no room for handles: they would cover the object, and a press on it could not move it */
const ROOM_PX = 40;

/** Where the handles of a selection are, in map units. The overlay draws exactly these, and a press tests them. */
export interface TransformGizmo {
  /** Box around the selection from the top left clockwise; for a single scenery it is turned with the picture */
  box: [Point, Point, Point, Point];
  /** The box belongs to a single scenery, which is stretched along its own sides */
  singleProp: boolean;
  center: Point;
  topMid: Point;
  /** Missing for a single point (spawn, waypoint, collider, corner), which cannot be turned */
  rotate: Point | null;
  handles: Array<[Exclude<GizmoHandleKind, 'move' | 'rotate'>, number, number]>;
}

const mid = (a: Point, b: Point): Point => ({ x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 });
const safeZoom = (zoom: number) => Math.max(0.02, zoom || 0.5);

export function transformGizmo(
  map: PmsMapData,
  selection: EditorSelection,
  bounds: PmsBounds | null,
  zoom: number
): TransformGizmo | null {
  if (!bounds) return null;
  const px = 1 / safeZoom(zoom);
  const alone = countSelectedObjects(selection) === 1 && selection.vertices.length === 0;
  const prop = alone && selection.props.length === 1 ? map.props[selection.props[0]] : undefined;

  let box: TransformGizmo['box'];
  if (prop) {
    const c = computePropCorners(prop.x, prop.y, prop.width || 64, prop.height || 64, prop.scaleX, prop.scaleY, prop.rotation);
    box = [{ x: c[0], y: c[1] }, { x: c[2], y: c[3] }, { x: c[4], y: c[5] }, { x: c[6], y: c[7] }];
  } else {
    box = [
      { x: bounds.left, y: bounds.top }, { x: bounds.right, y: bounds.top },
      { x: bounds.right, y: bounds.bottom }, { x: bounds.left, y: bounds.bottom },
    ];
  }
  const [nw, ne, se, sw] = box;
  const center = mid(nw, se);
  const n = mid(nw, ne);
  const e = mid(ne, se);
  const s = mid(se, sw);
  const w = mid(sw, nw);

  // Spawns, waypoints and colliders have a box only for drawing; without a distance between them nothing can be stretched
  const extent = prop ? null : computeSelectionExactBounds(map, selection);
  const wide = (!extent || extent.width > 1) && Math.hypot(ne.x - nw.x, ne.y - nw.y) >= ROOM_PX * px;
  const tall = (!extent || extent.height > 1) && Math.hypot(sw.x - nw.x, sw.y - nw.y) >= ROOM_PX * px;

  const handles: TransformGizmo['handles'] = [];
  const collider = alone && selection.colliders.length === 1 ? map.colliders[selection.colliders[0]] : undefined;
  if (collider) {
    const radius = Math.max(2, Math.abs(collider.radius) * 0.5);
    if (radius * 2 >= ROOM_PX * px) handles.push(['collider_rim', collider.x + radius, collider.y]);
  }
  if (wide && tall) {
    handles.push(['scale_nw', nw.x, nw.y], ['scale_ne', ne.x, ne.y], ['scale_se', se.x, se.y], ['scale_sw', sw.x, sw.y]);
  }
  if (tall) handles.push(['scale_n', n.x, n.y], ['scale_s', s.x, s.y]);
  if (wide) handles.push(['scale_e', e.x, e.y], ['scale_w', w.x, w.y]);

  let rotate: Point | null = null;
  if (!extent || extent.width > 1 || extent.height > 1) {
    const length = Math.hypot(n.x - center.x, n.y - center.y);
    const turn = prop ? -prop.rotation : 0;
    const up = length > 1e-4 ? { x: (n.x - center.x) / length, y: (n.y - center.y) / length } : { x: Math.sin(turn), y: -Math.cos(turn) };
    rotate = { x: n.x + up.x * ROTATE_STEM_PX * px, y: n.y + up.y * ROTATE_STEM_PX * px };
  }
  return { box, singleProp: Boolean(prop), center, topMid: n, rotate, handles };
}

/** The handle under the pointer; 'move' stands for the middle of the box. */
export function hitTestTransformGizmo(wx: number, wy: number, zoom: number, gizmo: TransformGizmo | null): GizmoHandleKind | null {
  if (!gizmo) return null;
  const px = 1 / safeZoom(zoom);
  if (gizmo.rotate && Math.hypot(wx - gizmo.rotate.x, wy - gizmo.rotate.y) <= (ROTATE_RADIUS_PX + 5) * px) return 'rotate';
  // Inside the box only the drawn square itself counts: a press beside it means the object
  const [nw, ne, se, sw] = gizmo.box;
  const inside = pointInTriInclusive(wx, wy, nw, ne, se) || pointInTriInclusive(wx, wy, nw, se, sw);
  const reach = (inside ? HANDLE_HALF_PX + 1 : HANDLE_REACH_PX) * px;
  for (const [kind, hx, hy] of gizmo.handles) {
    if (Math.abs(wx - hx) <= reach && Math.abs(wy - hy) <= reach) return kind;
  }
  return Math.hypot(wx - gizmo.center.x, wy - gizmo.center.y) <= CENTER_REACH_PX * px ? 'move' : null;
}
