import { fromOverlay, toOverlay, type MapOverlay } from '@shared/mapOverlay';
import { dragPlace, type PlaceDrag } from './placedPicture';
import { ANGLE_STEP } from './types';

type Point = { x: number; y: number };

/** The handles for its size, as signs from the middle: the corners, and the sides that stretch it */
export const OVERLAY_GRIPS: ReadonlyArray<[number, number]> = [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, -1], [1, 0], [0, 1], [-1, 0]];
/** So far above the upper side stands the handle that turns it, and as near to a handle a press takes hold of it, in pixels on the screen */
const TURN_PX = 28, REACH_PX = 10;

export const turnHandle = ({ height }: Pick<MapOverlay, 'height'>, zoom: number): Point => ({ x: 0, y: -height / 2 - TURN_PX / zoom });

export interface OverlayDrag {
  kind: 'overlay';
  txId: string;
  start: MapOverlay;
  from: Point;
  /** The handle that is held; null moves the whole picture */
  grip: [number, number] | 'turn' | null;
}

/** What a press on the map takes hold of; undefined beside the picture */
export function grabOverlay(start: MapOverlay, from: Point, zoom: number, txId: string): OverlayDrag | undefined {
  const at = toOverlay(start, from), knob = turnHandle(start, zoom);
  const near = (x: number, y: number) => Math.max(Math.abs(at.x - x), Math.abs(at.y - y)) * zoom <= REACH_PX;
  const grip = near(knob.x, knob.y) ? 'turn' : OVERLAY_GRIPS.find(([kx, ky]) => near(kx * start.width / 2, ky * start.height / 2));
  const inside = Math.abs(at.x) <= start.width / 2 && Math.abs(at.y) <= start.height / 2;
  return grip || inside ? { kind: 'overlay', txId, start, from, grip: grip ?? null } : undefined;
}

/** The overlay while it is dragged. With `free` a corner changes the shape too, and turning goes in steps. */
export function dragOverlay({ start, from, grip }: OverlayDrag, to: Point, free: boolean): MapOverlay {
  if (!grip) return { ...start, x: start.x + to.x - from.x, y: start.y + to.y - from.y };
  if (grip === 'turn') {
    const way = (at: Point) => Math.atan2(at.y - start.y, at.x - start.x), step = free ? ANGLE_STEP * 180 / Math.PI : 0.1;
    const angle = Math.round((start.angle + (way(to) - way(from)) * 180 / Math.PI) / step) * step;
    return { ...start, angle: Math.round((angle - 360 * Math.round(angle / 360)) * 10) / 10 };
  }
  // Along the sides of the picture, where the opposite corner stays
  const was = toOverlay(start, from), now = toOverlay(start, to), side = grip.includes(0);
  const drag: PlaceDrag<{ x: number; y: number; width: number; height: number }> = { start: { x: 0, y: 0, width: start.width, height: start.height }, fromX: was.x, fromY: was.y, corner: grip };
  const { width, height, ...middle } = dragPlace(drag, now.x, now.y, free || side);
  return { ...start, width, height, ...fromOverlay(start, middle) };
}
