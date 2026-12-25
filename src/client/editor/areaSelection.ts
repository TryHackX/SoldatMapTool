import type { RenderLayerVisibility } from '../renderer/types';
import { mergeSelections, type EditorSpatialIndex } from './spatialIndex';
import type { EditorLayerLocks, EditorSelection, EditorToolId, SelectionFilterMode } from './types';

type Point = { x: number; y: number };

/** A drag from empty space: a frame, or a freehand line with the lasso */
export type AreaDrag = {
  mode: 'replace' | 'add' | 'remove';
  baseSelection: EditorSelection;
} & (
  | { kind: 'marquee'; startX: number; startY: number }
  | { kind: 'lasso'; points: Point[]; lastEvalAt?: number } // the selection follows the lasso only so often; the release computes it exactly
);

export function isAreaDrag(drag: { kind: string } | null): drag is AreaDrag {
  return drag?.kind === 'marquee' || drag?.kind === 'lasso';
}

export const areaMode = (keys: { shiftKey: boolean; altKey: boolean }): AreaDrag['mode'] => (keys.altKey ? 'remove' : keys.shiftKey ? 'add' : 'replace');

const LASSO_PREVIEW_INTERVAL_MS = 90;

/** Adds the place of the pointer to the lasso; false when it is too near the last one. `select`: time to show the selection again */
export function extendLasso(drag: Extract<AreaDrag, { kind: 'lasso' }>, at: Point, zoom: number, now: number): { select: boolean } | false {
  const last = drag.points[drag.points.length - 1];
  if (last && Math.hypot(at.x - last.x, at.y - last.y) * zoom < 3) return false;
  drag.points.push(at);
  const select = drag.points.length >= 3 && now - (drag.lastEvalAt ?? 0) >= LASSO_PREVIEW_INTERVAL_MS;
  if (select) drag.lastEvalAt = now;
  return { select };
}

/** What is selected with the area as it is now; `to` is the corner of the frame under the pointer, `grow` takes whole groups. */
export function selectArea(drag: AreaDrag, to: Point, index: EditorSpatialIndex, tool: EditorToolId, layers: RenderLayerVisibility,
  locks: EditorLayerLocks, filter: SelectionFilterMode, grow: (found: EditorSelection) => EditorSelection): EditorSelection {
  const corners = tool === 'vertex';
  const inside = drag.kind === 'lasso'
    ? index.selectInLasso(drag.points, layers, locks, corners, filter)
    : index.selectInBox(drag.startX, drag.startY, to.x, to.y, layers, locks, corners, filter);
  return mergeSelections(drag.baseSelection, grow(inside), drag.mode);
}
