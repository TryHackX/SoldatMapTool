import { splitPolygonEdge } from '@shared/pmsCompiler';
import type { PmsMapData } from '@shared/pmsParser';
import { closestOnSegment } from '@shared/polygonGeometry';
import { emptySelection } from './EditorDocument';
import type { ObjectPress } from './objectPress';
import { mergeSelections } from './spatialIndex';
import type { EditorSelection, EditorVertexRef } from './types';

/** What a press on corners means: Alt takes them out, Shift adds or removes them, and a selected one holds the whole selection. */
export function pressVertices(hits: EditorVertexRef[], selection: EditorSelection, keys: { shiftKey: boolean; altKey: boolean }): ObjectPress {
  const pressed: EditorSelection = { ...emptySelection(), vertices: hits };
  if (keys.altKey) return { selection: mergeSelections(selection, pressed, 'remove'), drag: false };
  if (keys.shiftKey) {
    const next = mergeSelections(selection, pressed, 'toggle');
    return { selection: next, drag: next.vertices.length > 0 };
  }
  const held = hits.some((hit) => selection.vertices.some((v) => v.polyIndex === hit.polyIndex && v.vertexIndex === hit.vertexIndex));
  return { selection: held ? selection : pressed, drag: true };
}

/**
 * Splits a side at the point, with the neighbour on the other side of it when corners are welded. Selects the new
 * corner in every triangle that got it: the numbers after the split are others, so the old selection means nothing.
 */
export function splitEdgeAt(
  map: PmsMapData,
  edge: { polyIndex: number; edgeIndex: 0 | 1 | 2; x: number; y: number },
  weld: boolean
): { map: PmsMapData; selection: EditorSelection } {
  const polygons = splitPolygonEdge(map.polygons, edge.polyIndex, edge.edgeIndex, edge, { splitSharedAdjacents: weld });
  const { vertices: corners } = map.polygons[edge.polyIndex];
  const a = corners[edge.edgeIndex], b = corners[(edge.edgeIndex + 1) % 3];
  // splitPolygonEdge keeps this far from both ends
  const t = Math.max(0.05, Math.min(0.95, closestOnSegment(edge.x, edge.y, a, b).t));
  const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
  const before = new Set(map.polygons), vertices: EditorVertexRef[] = [];
  polygons.forEach((polygon, polyIndex) => {
    if (before.has(polygon)) return;
    polygon.vertices.forEach((v, i) => {
      if (Math.abs(v.x - x) < 0.01 && Math.abs(v.y - y) < 0.01) vertices.push({ polyIndex, vertexIndex: i as 0 | 1 | 2 });
    });
  });
  return { map: { ...map, polygons }, selection: { ...emptySelection(), vertices } };
}
