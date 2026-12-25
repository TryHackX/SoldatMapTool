import { ensureSceneryEntry, listedSceneryName } from '@shared/pmsCompiler';
import type { EditorPrefabItem } from '@shared/apiTypes';
import { computePropCorners, type PmsBounds, type PmsMapData, type PmsProp } from '@shared/pmsParser';
import { computePropQuadCenter } from './EditorDocument';
import { clampScale, propDegrees } from './sceneryOps';
import type { EditorPlacementDefaults, EditorToolId } from './types';

type Point = { x: number; y: number };
type Size = { w: number; h: number };

/** Makes the stamp larger or smaller; a mirrored one stays mirrored */
export function scaleStamp(stamp: EditorPlacementDefaults, factor: number): EditorPlacementDefaults {
  return {
    ...stamp,
    sceneryScaleX: clampScale(stamp.sceneryScaleX * factor),
    sceneryScaleY: clampScale(stamp.sceneryScaleY * factor),
  };
}

export function turnStamp(stamp: EditorPlacementDefaults, degrees: number): EditorPlacementDefaults {
  return { ...stamp, sceneryRotationDeg: ((stamp.sceneryRotationDeg + degrees + 540) % 360) - 180 };
}

/** Sets the scale of one axis. With locked proportions the other axis grows by the same factor and keeps its own mirroring. */
export function setStampScale(stamp: EditorPlacementDefaults, axis: 'X' | 'Y', value: number): EditorPlacementDefaults {
  const [own, other] = axis === 'X' ? (['sceneryScaleX', 'sceneryScaleY'] as const) : (['sceneryScaleY', 'sceneryScaleX'] as const);
  const next = clampScale(value || 1);
  const factor = stamp.sceneryLockAspect && stamp[own] ? Math.abs(next / stamp[own]) : 1;
  return { ...stamp, [own]: next, [other]: clampScale(stamp[other] * factor) };
}

/** The 0.5× to 2× buttons: the size, not the mirroring. Without locked proportions both sides get it. */
export function setStampSize(stamp: EditorPlacementDefaults, size: number): EditorPlacementDefaults {
  const signed = (value: number) => (value < 0 ? -size : size);
  const next = setStampScale(stamp, 'X', signed(stamp.sceneryScaleX));
  return stamp.sceneryLockAspect ? next : { ...next, sceneryScaleY: signed(stamp.sceneryScaleY) };
}

/** Takes picture, size, turn and colour over from a placed scenery */
export function sampleStamp(stamp: EditorPlacementDefaults, map: PmsMapData, prop: PmsProp): EditorPlacementDefaults {
  return {
    ...stamp,
    sceneryFilename: map.scenery[prop.style - 1]?.filename ?? stamp.sceneryFilename,
    sceneryLevel: prop.level === 0 || prop.level === 2 ? prop.level : 1,
    sceneryScaleX: Number(prop.scaleX.toFixed(3)),
    sceneryScaleY: Number(prop.scaleY.toFixed(3)),
    sceneryRotationDeg: propDegrees(prop.rotation),
    sceneryAlpha: prop.alpha,
    sceneryTint: { ...prop.color, a: prop.alpha },
  };
}

/** The map with the stamp put down as its last scenery, the middle of the picture at `at` */
export function putStamp(map: PmsMapData, stamp: EditorPlacementDefaults, picture: Size, at: Point): PmsMapData {
  const ensured = ensureSceneryEntry(map.scenery, listedSceneryName(map.scenery, stamp.sceneryFilename));
  let scaleX = stamp.sceneryScaleX || 1;
  let scaleY = stamp.sceneryScaleY || 1;
  let degrees = stamp.sceneryRotationDeg || 0;
  if (stamp.sceneryRandomize) {
    const jitter = 1 + (Math.random() * 2 - 1) * (stamp.sceneryScaleJitter || 0);
    scaleX *= stamp.sceneryRandomFlipX && Math.random() < 0.5 ? -jitter : jitter;
    scaleY *= jitter;
    degrees += (Math.random() * 2 - 1) * (stamp.sceneryRotJitterDeg || 0);
  }
  const rotation = (-degrees * Math.PI) / 180;
  const c = computePropCorners(0, 0, picture.w, picture.h, scaleX, scaleY, rotation);
  const alpha = Math.max(0, Math.min(255, Math.round(stamp.sceneryAlpha)));
  const prop: PmsProp = {
    index: map.props.length,
    active: true,
    style: ensured.style,
    width: picture.w,
    height: picture.h,
    x: at.x - (c[0] + c[4]) * 0.5,
    y: at.y - (c[1] + c[5]) * 0.5,
    rotation,
    scaleX: Number(scaleX.toFixed(4)),
    scaleY: Number(scaleY.toFixed(4)),
    alpha,
    color: { ...stamp.sceneryTint, a: alpha },
    level: stamp.sceneryLevel,
  };
  return { ...map, scenery: ensured.scenery, props: [...map.props, prop] };
}

/**
 * The scenery just put down, drawn out from `anchor` to the pointer: in its proportions, or freely.
 * The rectangle is measured along the picture's own sides, so turned stamps work too.
 */
export function drawStampSize(prop: PmsProp, anchor: Point, pointer: Point, free: boolean): PmsProp {
  const w = prop.width || 64;
  const h = prop.height || 64;
  const ux = Math.cos(-prop.rotation);
  const uy = Math.sin(-prop.rotation);
  const dx = pointer.x - anchor.x;
  const dy = pointer.y - anchor.y;
  const along = dx * ux + dy * uy;
  const across = -dx * uy + dy * ux;
  let magX = Math.max(2, Math.abs(along)) / w;
  let magY = Math.max(2, Math.abs(across)) / h;
  if (!free) magX = magY = Math.max(magX, magY);
  const sized: PmsProp = {
    ...prop,
    scaleX: Number(((prop.scaleX < 0 ? -1 : 1) * magX).toFixed(4)),
    scaleY: Number(((prop.scaleY < 0 ? -1 : 1) * magY).toFixed(4)),
  };
  const halfU = ((along >= 0 ? 1 : -1) * magX * w) / 2;
  const halfV = ((across >= 0 ? 1 : -1) * magY * h) / 2;
  const center = computePropQuadCenter(sized);
  return {
    ...sized,
    x: sized.x + anchor.x + halfU * ux - halfV * uy - center.x,
    y: sized.y + anchor.y + halfU * uy + halfV * ux - center.y,
  };
}

/** Where the chosen prefab (its box) or scenery (its four corners) would land with a press at the pointer */
export function stampGhosts(
  at: { x: number; y: number } | null,
  prefab: EditorPrefabItem | null,
  tool: EditorToolId,
  placement: EditorPlacementDefaults,
  picture: { w: number; h: number }
): { ghostBounds: PmsBounds | null; ghostPropQuad: ReturnType<typeof computePropCorners> | null } {
  if (at && prefab) {
    const { width, height } = prefab.bounds;
    const ghostBounds = { left: at.x - width / 2, right: at.x + width / 2, top: at.y - height / 2, bottom: at.y + height / 2, width, height };
    return { ghostBounds, ghostPropQuad: null };
  }
  if (!at || tool !== 'scenery' || !placement.sceneryFilename) return { ghostBounds: null, ghostPropQuad: null };
  const corners = (x: number, y: number) => computePropCorners(x, y, picture.w || 64, picture.h || 64,
    placement.sceneryScaleX || 1, placement.sceneryScaleY || 1, (-(placement.sceneryRotationDeg || 0) * Math.PI) / 180);
  const c = corners(0, 0);
  return { ghostBounds: null, ghostPropQuad: corners(at.x - (c[0] + c[4]) * 0.5, at.y - (c[1] + c[5]) * 0.5) };
}
