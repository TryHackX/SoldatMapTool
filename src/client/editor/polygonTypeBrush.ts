import { rebuildPolygonGeometry } from '@shared/pmsCompiler';
import type { PmsMapData } from '@shared/pmsParser';
import { closestOnSegment, pointInTriInclusive, segmentsIntersect } from '@shared/polygonGeometry';
import { POLY_TYPES } from '@shared/soldatConstants';
import type { RenderLayerVisibility } from '../renderer/types';
import type { EditorSpatialIndex } from './spatialIndex';
import type { EditorBrushSettings, EditorLayerLocks, EditorSelection } from './types';
import { brushTargets } from './vertexBrush';

type Point = { x: number; y: number };

/** The polygons with another type; the same map when all of them have it already */
export function setPolygonsType(map: PmsMapData, indices: Iterable<number>, polyType: number): PmsMapData {
  const changed = new Set([...indices].filter((i) => map.polygons[i] && map.polygons[i].polyType !== polyType));
  if (!changed.size) return map;
  return { ...map, polygons: map.polygons.map((poly, i) => !changed.has(i) ? poly : rebuildPolygonGeometry(
    { ...poly, polyType, bounciness: polyType === 18 && poly.bounciness <= 0 ? 1.5 : poly.bounciness, raw: undefined }, { enforceCw: false })) };
}

const near = (p: Point, a: Point, b: Point, reach: number) => {
  const on = closestOnSegment(p.x, p.y, a, b);
  return Math.hypot(on.x - p.x, on.y - p.y) <= reach;
};

/** Whether a round brush that went straight from one point to the other touched the triangle */
function passes(from: Point, to: Point, radius: number, corners: readonly [Point, Point, Point]): boolean {
  if (pointInTriInclusive(to.x, to.y, ...corners)) return true;
  return corners.some((a, i) => {
    const b = corners[(i + 1) % 3];
    return segmentsIntersect(from.x, from.y, to.x, to.y, a.x, a.y, b.x, b.y) ||
      near(from, a, b, radius) || near(to, a, b, radius) || near(a, from, to, radius);
  });
}

const isBackgroundType = (polyType: number) => Boolean(POLY_TYPES[polyType]?.isBackground);

export interface TypeStroke {
  /** The map before the stroke */
  baseMap: PmsMapData;
  from: Point;
  /** Whether the stroke changes polygons of the background or those in front of them; open until it has met one */
  background?: boolean;
}

/**
 * The map after the next piece of a stroke that gives polygons a type. A stroke that begins on the ground leaves the
 * background behind it alone, and one that begins on the background leaves the ground alone.
 */
export function paintTypes(
  stroke: TypeStroke,
  map: PmsMapData,
  index: EditorSpatialIndex, // may be a step behind the map: painting moves nothing
  selection: EditorSelection,
  to: Point,
  brush: EditorBrushSettings,
  layers: RenderLayerVisibility,
  locks: EditorLayerLocks
): PmsMapData {
  const { from, baseMap: { polygons } } = stroke, radius = brush.typeRadius;
  const may = brushTargets(map, selection, brush.affectSelectedOnly, layers, locks).polygon;
  const under = index.queryPolygonCandidates(Math.min(from.x, to.x) - radius, Math.min(from.y, to.y) - radius, Math.max(from.x, to.x) + radius, Math.max(from.y, to.y) + radius)
    .filter((i) => may(i) && passes(from, to, radius, polygons[i].vertices));
  stroke.from = to;
  if (!under.length) return map;
  if (stroke.background === undefined) {
    const exactly = under.filter((i) => pointInTriInclusive(to.x, to.y, ...polygons[i].vertices));
    stroke.background = (exactly.length ? exactly : under).every((i) => isBackgroundType(polygons[i].polyType));
  }
  return setPolygonsType(map, under.filter((i) => isBackgroundType(polygons[i].polyType) === stroke.background), brush.polyType);
}
