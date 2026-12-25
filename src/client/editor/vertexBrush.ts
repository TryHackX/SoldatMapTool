import { isClosedByGroup } from '@shared/objectGroups';
import { computePropCorners, type PmsMapData, type PmsPolygon, type PmsProp } from '@shared/pmsParser';
import type { RgbaColor } from '@shared/soldatConstants';
import type { RenderLayerVisibility } from '../renderer/types';
import { isPropVisibleAndUnlocked, type EditorSpatialIndex } from './spatialIndex';
import type { EditorBrushSettings, EditorLayerLocks, EditorSelection } from './types';

const byte = (n: number) => Math.max(0, Math.min(255, n));
const mixed = (from: number, to: number, share: number) => Math.round(from + (to - from) * share);

/**
 * What a brush stroke may recolour. "Selected only" means exactly the selection, so with no polygon selected no
 * polygon is painted (and likewise for props); hidden or locked layers and groups are never painted, as with selecting.
 */
export function brushTargets(
  map: PmsMapData,
  selection: EditorSelection,
  affectSelectedOnly: boolean,
  layers: RenderLayerVisibility,
  locks: EditorLayerLocks
): { polygon: (index: number) => boolean; prop: (index: number) => boolean } {
  const polygons = affectSelectedOnly ? new Set(selection.polygons) : null;
  const props = affectSelectedOnly ? new Set(selection.props) : null;
  return {
    polygon: (i) => layers.showPolygons && !locks.polygons && !isClosedByGroup(map, map.polygons[i]) && (!polygons || polygons.has(i)),
    prop: (i) => isPropVisibleAndUnlocked(map.props[i]?.level ?? -1, layers, locks) && !isClosedByGroup(map, map.props[i]) && (!props || props.has(i)),
  };
}

interface Paint { color: RgbaColor; alpha: number }

/** One colour under the light, `share` of the radius away from its middle */
function lit(src: RgbaColor, alpha: number, brush: EditorBrushSettings, share: number): Paint {
  const falloff = Math.max(0, 1 - share), k = Math.min(1, falloff * falloff * brush.lightIntensity);
  const channel = (c: 'r' | 'g' | 'b') => Math.min(255, Math.round(src[c] + (brush.color[c] - src[c]) * k + brush.color[c] * 0.25 * k));
  return { color: { r: channel('r'), g: channel('g'), b: channel('b'), a: src.a }, alpha };
}

/** One colour under the brush, `share` of the radius away from its middle */
function brushed(src: RgbaColor, alpha: number, brush: EditorBrushSettings, share: number): Paint {
  const k = Math.min(1, brush.strength * (0.4 + 0.6 * Math.max(0, 1 - share)));
  const { blendMode, color } = brush;
  const channel = (c: 'r' | 'g' | 'b') => byte(
    blendMode === 'replace' ? mixed(src[c], color[c], k)
    : blendMode === 'multiply' ? mixed(src[c], (src[c] * color[c]) / 255, k)
    : blendMode === 'screen' ? mixed(src[c], 255 - ((255 - src[c]) * (255 - color[c])) / 255, k)
    : src[c]);
  const fades = blendMode === 'replace' || blendMode === 'alpha_only';
  return {
    color: { r: channel('r'), g: channel('g'), b: channel('b'), a: byte(fades ? mixed(src.a, color.a, k) : src.a) },
    alpha: byte(fades ? mixed(alpha, color.a, k) : alpha),
  };
}

/**
 * The map after the brush or the light was used at one point: polygon corners, and sceneries when the brush is set to
 * them. The same map when it reaches nothing it may change.
 */
export function paintAt(
  map: PmsMapData,
  index: EditorSpatialIndex, // may be a stroke behind the map: painting moves nothing
  selection: EditorSelection,
  at: { x: number; y: number },
  mode: 'brush' | 'light',
  brush: EditorBrushSettings,
  layers: RenderLayerVisibility,
  locks: EditorLayerLocks
): PmsMapData {
  const radius = mode === 'light' ? Math.max(8, brush.lightRadius) : Math.max(4, brush.radius);
  const box = [at.x - radius, at.y - radius, at.x + radius, at.y + radius] as const;
  const may = brushTargets(map, selection, brush.affectSelectedOnly, layers, locks);
  const paint = mode === 'light' ? lit : brushed;

  const polygons = new Map<number, PmsPolygon>();
  for (const i of index.queryPolygonCandidates(...box)) {
    const polygon = map.polygons[i];
    const distances = polygon.vertices.map((v) => Math.hypot(v.x - at.x, v.y - at.y));
    if (!may.polygon(i) || distances.every((d) => d > radius)) continue;
    // Colour / texture-only edit: keeping `raw` keeps the file's collision normals (see prepareMapForSave)
    polygons.set(i, { ...polygon, vertices: polygon.vertices.map((v, k) =>
      distances[k] > radius ? v : { ...v, color: paint(v.color, v.color.a, brush, distances[k] / radius).color }) as PmsPolygon['vertices'] });
  }

  const props = new Map<number, PmsProp>();
  for (const i of brush.affectSceneries ? index.queryPropCandidates(...box) : []) {
    const prop = map.props[i];
    if (!prop?.active || !may.prop(i)) continue;
    const c = computePropCorners(prop.x, prop.y, prop.width || 64, prop.height || 64, prop.scaleX, prop.scaleY, prop.rotation);
    const distance = Math.hypot((c[0] + c[4]) * 0.5 - at.x, (c[1] + c[5]) * 0.5 - at.y);
    if (distance > radius) continue;
    const { color, alpha } = paint(prop.color, prop.alpha, brush, distance / radius);
    const { raw: _raw, ...rest } = prop;
    props.set(i, { ...rest, color: { ...color, a: alpha }, alpha });
  }

  if (!polygons.size && !props.size) return map;
  return {
    ...map,
    polygons: polygons.size ? map.polygons.map((p, i) => polygons.get(i) ?? p) : map.polygons,
    props: props.size ? map.props.map((p, i) => props.get(i) ?? p) : map.props,
  };
}

/** The colour under the pointer: of a polygon corner, else of a scenery */
export function colorAt(
  map: PmsMapData,
  index: EditorSpatialIndex,
  { worldX, worldY, zoom }: { worldX: number; worldY: number; zoom: number },
  layers: RenderLayerVisibility,
  locks: EditorLayerLocks
): RgbaColor | null {
  const [corner] = index.pickVerticesAtPoint(worldX, worldY, zoom * 0.5, layers, locks);
  if (corner) return { ...map.polygons[corner.polyIndex].vertices[corner.vertexIndex].color };
  const [hit] = index.pickObjectsAtPoint(worldX, worldY, zoom, layers, locks, 'sceneries');
  if (!hit) return null;
  const { color, alpha } = map.props[hit.index];
  return { r: color.r, g: color.g, b: color.b, a: alpha };
}
