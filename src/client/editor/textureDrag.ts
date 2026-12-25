import type { PmsMapData, PmsPolygon } from '@shared/pmsParser';
import type { EditorSelection } from './types';

export interface TextureDrag {
  kind: 'uv_drag';
  txId: string;
  baseMap: PmsMapData;
  selection: EditorSelection;
  startWorldX: number;
  startWorldY: number;
  altRotate: boolean;
  shiftScale: boolean;
}

/** The map with the texture of the held polygons moved along with the pointer, or turned or scaled around their middle */
export function dragTexture(drag: TextureDrag, to: { x: number; y: number }, texture: { w: number; h: number }): PmsMapData {
  const dx = to.x - drag.startWorldX, dy = to.y - drag.startWorldY;
  const cos = Math.cos(dx * 0.01), sin = Math.sin(dx * 0.01), factor = Math.max(0.1, 1 + dx * 0.005);
  const polygons = [...drag.baseMap.polygons];
  for (const i of drag.selection.polygons) {
    const polygon = drag.baseMap.polygons[i];
    if (!polygon) continue;
    const [a, b, c] = polygon.vertices;
    const u = (a.u + b.u + c.u) / 3, v = (a.v + b.v + c.v) / 3;
    const vertices = polygon.vertices.map((p) => {
      if (drag.altRotate) return { ...p, u: u + (p.u - u) * cos - (p.v - v) * sin, v: v + (p.u - u) * sin + (p.v - v) * cos };
      if (drag.shiftScale) return { ...p, u: u + (p.u - u) / factor, v: v + (p.v - v) / factor };
      return { ...p, u: p.u - dx / Math.max(1, texture.w), v: p.v - dy / Math.max(1, texture.h) };
    }) as PmsPolygon['vertices'];
    // Colour / texture-only edit: keeping `raw` keeps the file's collision normals (see prepareMapForSave)
    polygons[i] = { ...polygon, vertices };
  }
  return { ...drag.baseMap, polygons };
}
