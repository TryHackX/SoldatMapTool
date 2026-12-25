import type { PmsBounds, PmsMapData } from '@shared/pmsParser';
import {
  cloneSelection,
  computePropQuadCenter,
  countSelectedObjects,
  emptySelection,
  gestureId,
  propHandlePoint,
  rotateSelection,
  scaleSelection,
  stretchSinglePropLocal,
  translateSelection,
  type StepName,
} from './EditorDocument';
import { MeetingCorners } from './meetingCorners';
import type { OverlayCatch } from './overlayCatch';
import { SNAP_PX, type EditorSpatialIndex } from './spatialIndex';
import { ANGLE_STEP, type EditorSelection, type EditorSnapSettings, type GizmoHandleKind, type SmartGuideLine, type SnapIndicator } from './types';

type Point = { x: number; y: number };
type Pointer = { worldX: number; worldY: number; zoom: number; shiftKey: boolean };

interface DragStart {
  txId: string;
  baseMap: PmsMapData;
  selection: EditorSelection;
  startWorldX: number;
  startWorldY: number;
  /** False until the pointer has left the place of the press: a click changes nothing */
  moved: boolean;
}

export type SelectionDrag =
  | (DragStart & {
      kind: 'move';
      /** What snaps while the rest follows: the polygon corner nearest to the press, else a scenery middle or a marker */
      grab: (Point & { corner: boolean }) | null;
      /** Every corner of moved ground, looked up with the first step of the drag */
      corners?: MeetingCorners;
      /** Selected when the press ends without moving (see pressObject) */
      onClick?: EditorSelection;
    })
  | (DragStart & { kind: 'rotate'; pivotX: number; pivotY: number; startAngle: number })
  | (DragStart & {
      kind: 'scale';
      handle: GizmoHandleKind;
      pivotX: number;
      pivotY: number;
      /** The grabbed side or corner of the box, which may be a few pixels beside the press */
      gripX: number;
      gripY: number;
    })
  | (DragStart & {
      kind: 'collider_rim';
      colliderIndex: number;
      /** Placed by this very press: a trembling hand keeps the preset size */
      placed?: boolean;
    });

export function isSelectionDrag(drag: { kind: string }): drag is SelectionDrag {
  return drag.kind === 'move' || drag.kind === 'rotate' || drag.kind === 'scale' || drag.kind === 'collider_rim';
}

function nearestSnapPoint(map: PmsMapData, sel: EditorSelection, x: number, y: number): (Point & { corner: boolean }) | null {
  const corners: Array<Point | undefined> = [
    ...sel.polygons.flatMap((i) => map.polygons[i]?.vertices ?? []),
    ...sel.vertices.map((ref) => map.polygons[ref.polyIndex]?.vertices[ref.vertexIndex]),
  ];
  const corner = corners.length > 0;
  const points = corner ? corners : [
    ...sel.props.map((i) => map.props[i] && computePropQuadCenter(map.props[i])),
    ...sel.spawns.map((i) => map.spawnpoints[i]),
    ...sel.colliders.map((i) => map.colliders[i]),
    ...sel.waypoints.map((i) => map.waypoints[i]),
  ];
  let best: Point | null = null;
  let bestDistance = Infinity;
  for (const point of points) {
    const distance = point ? Math.hypot(point.x - x, point.y - y) : Infinity;
    if (point && distance < bestDistance) {
      bestDistance = distance;
      best = point;
    }
  }
  return best && { x: best.x, y: best.y, corner };
}

function dragStart(map: PmsMapData, selection: EditorSelection, pointer: Pointer, name: string): DragStart {
  return {
    txId: gestureId(name),
    baseMap: map,
    selection: cloneSelection(selection),
    startWorldX: pointer.worldX,
    startWorldY: pointer.worldY,
    moved: false,
  };
}

export function beginMove(map: PmsMapData, selection: EditorSelection, pointer: Pointer, onClick?: EditorSelection): SelectionDrag {
  return {
    ...dragStart(map, selection, pointer, 'move'),
    kind: 'move',
    grab: nearestSnapPoint(map, selection, pointer.worldX, pointer.worldY),
    onClick,
  };
}

export function beginColliderSize(map: PmsMapData, colliderIndex: number, pointer: Pointer, placedBy?: string): SelectionDrag {
  const start = dragStart(map, { ...emptySelection(), colliders: [colliderIndex] }, pointer, 'collider_size');
  return { ...start, kind: 'collider_rim', colliderIndex, ...(placedBy ? { txId: placedBy, placed: true } : {}) };
}

/** A press on a handle of the selection box (see transformGizmo) */
export function beginHandleDrag(
  handle: GizmoHandleKind,
  map: PmsMapData,
  selection: EditorSelection,
  bounds: PmsBounds,
  pointer: Pointer
): SelectionDrag {
  if (handle === 'collider_rim') return beginColliderSize(map, selection.colliders[0], pointer);
  if (handle === 'move') return beginMove(map, selection, pointer);
  const cx = (bounds.left + bounds.right) * 0.5;
  const cy = (bounds.top + bounds.bottom) * 0.5;
  const start = dragStart(map, selection, pointer, handle);
  if (handle === 'rotate') {
    return { ...start, kind: 'rotate', pivotX: cx, pivotY: cy, startAngle: Math.atan2(pointer.worldY - cy, pointer.worldX - cx) };
  }
  // The opposite side or corner stays where it is
  const dir = handle.slice('scale_'.length);
  return {
    ...start,
    kind: 'scale',
    handle,
    pivotX: dir.includes('w') ? bounds.right : dir.includes('e') ? bounds.left : cx,
    pivotY: dir.includes('n') ? bounds.bottom : dir.includes('s') ? bounds.top : cy,
    gripX: dir.includes('w') ? bounds.left : dir.includes('e') ? bounds.right : cx,
    gripY: dir.includes('n') ? bounds.top : dir.includes('s') ? bounds.bottom : cy,
  };
}

export interface DragStep {
  label: StepName;
  map: PmsMapData;
  indicator: SnapIndicator | null;
  guides: SmartGuideLine[];
}

/** The map while the pointer is there; null as long as the press is still a click. */
export function dragSelection(
  drag: SelectionDrag,
  pointer: Pointer,
  context: { spatialIndex: EditorSpatialIndex; snap: EditorSnapSettings; texture: { w: number; h: number }; overlay?: OverlayCatch | null }
): DragStep | null {
  const { snap } = context;
  const { baseMap, selection } = drag;
  const rawDx = pointer.worldX - drag.startWorldX;
  const rawDy = pointer.worldY - drag.startWorldY;
  const slackPx = drag.kind === 'collider_rim' && drag.placed ? 6 : 2.5;
  if (!drag.moved && Math.hypot(rawDx, rawDy) * pointer.zoom < slackPx) return null;
  drag.moved = true;
  const weld = { weldSharedVertices: snap.weldSharedVertices };
  const step = (label: StepName, map: PmsMapData): DragStep => ({ label, map, indicator: null, guides: [] });

  if (drag.kind === 'move') {
    // A picture or a marker has no corner that could meet the terrain: only the grid may move it from where it is put
    const rules = drag.grab?.corner ? snap : { ...snap, snapToVertices: false, snapToEdges: false, smartGuides: false };
    let snapped = drag.grab && context.spatialIndex.snapPoint(drag.grab.x + rawDx, drag.grab.y + rawDy, pointer.zoom, rules, {
      excludePolys: new Set(selection.polygons),
      excludeVertices: new Set(selection.vertices.map((ref) => `${ref.polyIndex}:${ref.vertexIndex}`)),
      overlay: drag.grab.corner ? context.overlay : null,
    });
    let dx = snapped && drag.grab ? snapped.x - drag.grab.x : rawDx;
    let dy = snapped && drag.grab ? snapped.y - drag.grab.y : rawDy;
    const corners = snap.snapToVertices && selection.polygons.length && !selection.vertices.length
      ? (drag.corners ??= new MeetingCorners(baseMap, selection.polygons)) : null;
    if (corners && snapped?.indicator?.kind !== 'vertex') {
      const met = corners.catch(rawDx, rawDy, SNAP_PX / Math.max(0.02, pointer.zoom));
      if (met) {
        ({ dx, dy } = met);
        snapped = { ...met.at, indicator: { ...met.at, kind: 'vertex' }, guides: [] };
      }
    }
    let map = translateSelection(baseMap, selection, dx, dy, { ...weld, texWidth: context.texture.w, texHeight: context.texture.h });
    if (corners && snap.weldSharedVertices && snapped?.indicator?.kind === 'vertex') map = corners.weld(map, dx, dy, context.texture);
    return { label: 'move_selection', map, indicator: snapped?.indicator ?? null, guides: snapped?.guides ?? [] };
  }

  if (drag.kind === 'rotate') {
    let delta = Math.atan2(pointer.worldY - drag.pivotY, pointer.worldX - drag.pivotX) - drag.startAngle;
    if (snap.angleSnap || pointer.shiftKey) {
      delta = Math.round(delta / ANGLE_STEP) * ANGLE_STEP;
    }
    return step('rotate_selection', rotateSelection(baseMap, selection, delta, drag.pivotX, drag.pivotY, weld));
  }

  if (drag.kind === 'collider_rim') {
    const collider = baseMap.colliders[drag.colliderIndex];
    if (!collider) return null;
    const { raw: _raw, ...rest } = collider;
    const colliders = [...baseMap.colliders];
    colliders[drag.colliderIndex] = {
      ...rest,
      radius: Math.max(4, Math.round(Math.hypot(pointer.worldX - collider.x, pointer.worldY - collider.y) * 2)),
    };
    return step('resize_collider', { ...baseMap, colliders });
  }

  // A single scenery is stretched along its own turned sides
  const alone = countSelectedObjects(selection) === 1 && selection.vertices.length === 0;
  const prop = alone && selection.props.length === 1 ? baseMap.props[selection.props[0]] : undefined;
  if (prop) {
    const props = [...baseMap.props];
    const grip = propHandlePoint(prop, drag.handle);
    props[selection.props[0]] = stretchSinglePropLocal(prop, drag.handle, grip.x + rawDx, grip.y + rawDy, pointer.shiftKey);
    return step('stretch_scenery', { ...baseMap, props });
  }

  const origDx = drag.gripX - drag.pivotX;
  const origDy = drag.gripY - drag.pivotY;
  let sx = Math.abs(origDx) > 1 ? 1 + rawDx / origDx : 1;
  let sy = Math.abs(origDy) > 1 ? 1 + rawDy / origDy : 1;
  if (pointer.shiftKey && drag.handle.length === 'scale_ne'.length) {
    sx = Math.abs(sx) >= Math.abs(sy) ? sx : sy;
    sy = sx;
  }
  return step('scale_selection', scaleSelection(baseMap, selection, sx, sy, drag.pivotX, drag.pivotY, weld));
}
