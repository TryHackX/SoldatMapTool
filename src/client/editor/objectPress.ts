import type { PmsMapData } from '@shared/pmsParser';
import { polygonSignedArea2 } from '@shared/polygonGeometry';
import { emptySelection } from './EditorDocument';
import { mergeSelections, seenFirst, type EditorPickHit } from './spatialIndex';
import type { EditorSelection } from './types';

const LISTS = { polygon: 'polygons', prop: 'props', spawn: 'spawns', collider: 'colliders', waypoint: 'waypoints' } as const;

export const selectionOf = (hit: EditorPickHit): EditorSelection => ({ ...emptySelection(), [LISTS[hit.kind]]: [hit.index] });
const isMarker = (hit: EditorPickHit) => hit.kind !== 'polygon' && hit.kind !== 'prop';

function areaOf(map: PmsMapData, hit: EditorPickHit): number {
  if (hit.kind === 'prop') {
    const p = map.props[hit.index];
    return Math.abs(p.width * p.scaleX * p.height * p.scaleY);
  }
  if (hit.kind === 'polygon') {
    const [a, b, c] = map.polygons[hit.index].vertices;
    return Math.abs(polygonSignedArea2(a, b, c)) / 2;
  }
  return hit.kind === 'collider' ? Math.PI * (map.colliders[hit.index].radius / 2) ** 2 : 0;
}

export interface ObjectPress {
  /** Selected as soon as the button goes down */
  selection: EditorSelection;
  /** A drag moves this selection; taking something out with Alt starts none */
  drag: boolean;
  /** Selected instead when the button comes up again without a movement */
  onClick?: EditorSelection;
}

/**
 * What a press on the objects under the pointer (topmost first) means; null on empty space.
 * The selected object stays in the hand, also under another one, and a repeated click goes on to the next object.
 * Only something smaller on top is taken at once: a tree or a flag in front of selected ground.
 * A click on the empty part of a picture takes what is seen through it; a repeated click or Alt takes the picture.
 * `grow` gives all that is taken with an object: the whole group it is in, which counts as one thing here.
 */
export function pressObject(
  map: PmsMapData,
  drawn: readonly EditorPickHit[],
  selection: EditorSelection,
  press: {
    shiftKey: boolean;
    altKey: boolean;
    /** The last click was at this very place */
    repeated: boolean;
    /** On the middle of the selection; `handles` tells whether the selection is large enough to show any */
    center: { handles: boolean } | null;
  },
  grow: (found: EditorSelection) => EditorSelection = (found) => found
): ObjectPress | null {
  const only = (hit: EditorPickHit) => grow(selectionOf(hit));
  const hits: EditorPickHit[] = [], taken: EditorSelection[] = [];
  for (const hit of seenFirst(drawn)) {
    if (taken.some((unit) => unit[LISTS[hit.kind]].includes(hit.index))) continue;
    taken.push(only(hit));
    hits.push(hit);
  }
  const top = hits[0];
  const isSelected = (hit: EditorPickHit) => selection[LISTS[hit.kind]].includes(hit.index);
  if (top && press.altKey) {
    const through = drawn[0] !== top && !isSelected(top);
    if (through && !isSelected(drawn[0])) return { selection: only(drawn[0]), drag: false };
    return { selection: mergeSelections(selection, only(through ? drawn[0] : top), 'remove'), drag: false };
  }
  if (top && press.shiftKey) return { selection: mergeSelections(selection, only(top), 'toggle'), drag: true };
  const held = hits.findIndex(isSelected);
  if (held >= 0) {
    const cover = drawn.slice(0, drawn.indexOf(hits[held])).find((hit) => !hit.hollow);
    if (!cover || press.repeated || (!isMarker(hits[held]) && areaOf(map, hits[held]) <= areaOf(map, cover))) {
      const next = press.repeated ? hits[(held + 1) % hits.length] : top;
      return { selection, drag: true, onClick: next === hits[held] ? undefined : only(next) };
    }
  }
  if (press.center && (press.center.handles || !top)) {
    return { selection, drag: true, onClick: top && (press.repeated || held > 0) ? only(top) : undefined };
  }
  return top ? { selection: only(top), drag: true } : null;
}
