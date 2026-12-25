import type { MapMove } from '@shared/mapMove';

/** A rectangle of the world, as the bounds of a map are given */
export interface WorldFrame { left: number; top: number; right: number; bottom: number; width: number; height: number }

const worldFrame = (left: number, top: number, right: number, bottom: number): WorldFrame =>
  ({ left, top, right, bottom, width: right - left, height: bottom - top });

/** The rectangle that holds both */
export const around = (a: WorldFrame, b: WorldFrame): WorldFrame =>
  worldFrame(Math.min(a.left, b.left), Math.min(a.top, b.top), Math.max(a.right, b.right), Math.max(a.bottom, b.bottom));

/** A stage is this many units wide whatever its size on the screen; its height in units follows its shape */
export const STAGE_WIDTH = 1000;

/** Fits a frame into the middle of a stage `units` high, with a small margin: the world the whole stage holds, and its units per world pixel */
export function fitStage(frame: WorldFrame, units: number) {
  const scale = Math.min((STAGE_WIDTH - 28) / Math.max(1, frame.width), (units - 34) / Math.max(1, frame.height));
  const width = STAGE_WIDTH / scale, height = units / scale;
  return { scale, left: (frame.left + frame.right - width) / 2, top: (frame.top + frame.bottom - height) / 2, width, height };
}

/**
 * A stage as it stands on the screen: the world it holds at zoom 1. A frame seldom has the shape of its stage,
 * so there is empty room beside it, and how much depends on the size of the window and on the view.
 */
export interface StageBox {
  left: number; top: number; width: number; height: number;
  /** CSS pixels per world pixel at zoom 1 */
  pixels: number;
  maxZoom: number;
  /** Where there is something to see: the frame of the stage and all of its map */
  content: WorldFrame;
}

/**
 * The window a map stage shows. `zoom` says how many times closer than the whole stage it is, and (u, v) is
 * the window's top-left corner as a fraction of the whole stage. The same numbers show the same part of a map
 * only on stages of one shape: `on` is the stage they were set on, and `cameraOn` finds the place on another.
 */
export interface StageCamera { zoom: number; u: number; v: number; on?: StageBox }

export const WHOLE_STAGE: StageCamera = { zoom: 1, u: 0, v: 0 };

/** The part of the world that a camera shows on a stage */
export function visibleWorld(stage: Pick<StageBox, 'left' | 'top' | 'width' | 'height'>, camera: StageCamera) {
  const left = stage.left + camera.u * stage.width, top = stage.top + camera.v * stage.height;
  return { left, top, right: left + stage.width / camera.zoom, bottom: top + stage.height / camera.zoom };
}

/** A camera whose window lies inside the stage */
export function stageCamera(zoom: number, u: number, v: number): StageCamera {
  const room = 1 - 1 / zoom;
  return { zoom, u: Math.min(Math.max(0, u), room), v: Math.min(Math.max(0, v), room) };
}

/** Zooms by `factor` and keeps the stage point under (fx, fy), fractions of the viewport, where it is */
export function zoomStageAt(camera: StageCamera, fx: number, fy: number, factor: number, maxZoom: number): StageCamera {
  const zoom = Math.min(maxZoom, Math.max(1, camera.zoom * factor));
  return stageCamera(zoom, camera.u + fx / camera.zoom - fx / zoom, camera.v + fy / camera.zoom - fy / zoom);
}

const setOn = ({ zoom, u, v }: StageCamera, on?: StageBox): StageCamera => on ? { zoom, u, v, on } : { zoom, u, v };

/**
 * The same view on the stage that is there now. What was in the middle stays there and everything keeps its size
 * on the screen, as long as all the camera showed of the map fits; if not, the window moves aside or zooms out
 * just far enough to hold it. The whole view stays the whole view.
 */
export function cameraOn(camera: StageCamera, stage?: StageBox): StageCamera {
  const from = camera.on;
  if (!stage || stage === from) return camera;
  if (!from) return setOn(camera, stage);
  if (camera.zoom <= 1) return setOn(WHOLE_STAGE, stage);
  const left = from.left + camera.u * from.width, top = from.top + camera.v * from.height;
  const right = left + from.width / camera.zoom, bottom = top + from.height / camera.zoom;
  // Without the empty room beside the map, which another stage may not have. A window that holds nothing else counts whole.
  const part = worldFrame(Math.max(left, from.content.left), Math.max(top, from.content.top),
    Math.min(right, from.content.right), Math.min(bottom, from.content.bottom));
  const seen = part.width > 0 && part.height > 0 ? part : worldFrame(left, top, right, bottom);
  const zoom = Math.max(1, Math.min(stage.maxZoom, camera.zoom * (from.pixels / stage.pixels), stage.width / seen.width, stage.height / seen.height));
  const width = stage.width / zoom, height = stage.height / zoom;
  const x = Math.min(Math.max((left + right - width) / 2, seen.right - width), seen.left);
  const y = Math.min(Math.max((top + bottom - height) / 2, seen.bottom - height), seen.top);
  return setOn(stageCamera(zoom, (x - stage.left) / stage.width, (y - stage.top) / stage.height), stage);
}

/** The camera that has this part of the world in the middle, with some room around it and never closer than a player sees it */
export function cameraAt(stage: StageBox, area: Pick<WorldFrame, 'left' | 'top' | 'right' | 'bottom'>): StageCamera {
  const across = Math.max(1.5 * (area.right - area.left), 480), down = Math.max(1.5 * (area.bottom - area.top), 300);
  const zoom = Math.max(1, Math.min(stage.maxZoom, stage.width / across, stage.height / down));
  return stageCamera(zoom, ((area.left + area.right) / 2 - stage.left) / stage.width - 0.5 / zoom, ((area.top + area.bottom) / 2 - stage.top) / stage.height - 0.5 / zoom);
}

/** The camera that shows the same part of a copy mirrored left to right. Mirroring it again gives the camera back. */
export function mirroredCamera(camera: StageCamera): StageCamera {
  return stageCamera(camera.zoom, 1 - 1 / camera.zoom - camera.u, camera.v);
}

export type PairSide = 'left' | 'right';

/** The cameras of the two maps of a pair, with the maps they were set on */
export interface PairView { leftId: string; rightId: string; left: StageCamera; right: StageCamera }

/** The stages the two maps stand on now. A map that has not loaded has none. */
export type PairStages = Partial<Record<PairSide, StageBox>>;

export const NEW_PAIR_VIEW: PairView = { leftId: '', rightId: '', left: WHOLE_STAGE, right: WHOLE_STAGE };

/**
 * The cameras for the two maps now on screen, on the stages they stand on. A map that was not there before
 * starts from the whole view. Linked views go by the left map and show the same part of both maps, which on a
 * mirrored copy lies on the opposite side; they start again together when either map changes.
 */
export function pairCameras(view: PairView, leftId: string, rightId: string, linked: boolean, mirrored: boolean, stages: PairStages = {}): PairView {
  const sameLeft = view.leftId === leftId, sameRight = view.rightId === rightId;
  if (!linked) return {
    leftId, rightId,
    left: cameraOn(sameLeft ? view.left : WHOLE_STAGE, stages.left), right: cameraOn(sameRight ? view.right : WHOLE_STAGE, stages.right),
  };
  const left = cameraOn(sameLeft && sameRight ? view.left : WHOLE_STAGE, stages.left);
  // The same numbers, not the place worked out a second time: in one picture the two maps must lie exactly on each other
  return { leftId, rightId, left, right: setOn(mirrored ? mirroredCamera(left) : left, stages.right) };
}

/** The view after the camera of one side moved. Linked, the other side follows. */
export function movePairView(now: PairView, side: PairSide, next: StageCamera, linked: boolean, mirrored: boolean, stages: PairStages = {}): PairView {
  const moved = setOn(next, stages[side]);
  if (!linked) return { ...now, [side]: moved };
  const other = setOn(mirrored ? mirroredCamera(next) : next, stages[side === 'left' ? 'right' : 'left']);
  return side === 'left' ? { ...now, left: moved, right: other } : { ...now, left: other, right: moved };
}

/**
 * Frames that put the same place of two maps at the same place of their stages: laid on each other in one
 * picture they match, and side by side one camera shows the same place of both. `move` says where the right map
 * has the places of the left one; then both frames hold everything of both maps, at one scale. Without it the
 * copy was saved in another size or drawn anew, and each map fills its own frame, the way the search compared
 * them. The picture of a mirrored copy is turned over by the middle of its frame, so its frame is the mirror
 * image of the left one.
 */
export function pairFrames(left: WorldFrame, right: WorldFrame, move?: Pick<MapMove, 'dx' | 'dy'>, mirrored = false): { left: WorldFrame; right: WorldFrame } {
  if (!move) return { left, right };
  const { dx, dy } = move;
  // Everything either map holds, in the coordinates of the left one
  const both = around(left, mirrored ? worldFrame(dx - right.right, right.top - dy, dx - right.left, right.bottom - dy)
    : worldFrame(right.left - dx, right.top - dy, right.right - dx, right.bottom - dy));
  return { left: both, right: mirrored ? worldFrame(dx - both.right, both.top + dy, dx - both.left, both.bottom + dy)
    : worldFrame(both.left + dx, both.top + dy, both.right + dx, both.bottom + dy) };
}
