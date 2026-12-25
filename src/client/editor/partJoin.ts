/** "Draw a part again", without the window: which part of the map it is, what stands in its way, and the map with a drawing
 * in its place. */
import { imagePoint, type HalvesMirror } from '@shared/mirrorAxis';
import { mapAiFineness, REDRAW_CORNERS, type MapAiDetail, type Redrawn, type RedrawRequest } from '@shared/mapgen/api';
import { rasterFrame } from '@shared/mapgen/raster';
import { drawnAgain, partOutline, polygonRoom, redrawPart, wholeDrawing, type PartLocks, type RedrawReport } from '@shared/mapgen/redraw';
import { groupsAmong } from '@shared/objectGroups';
import { SOLDAT_MAP_LIMITS, type PmsMapData, type PmsPolygon } from '@shared/pmsParser';
import { pointInRing, segmentsIntersect, simplifyPolylineRdp, type Point } from '@shared/polygonGeometry';
import { SPAWN_TYPES } from '@shared/soldatConstants';
import { base64ToUint8 } from '../utils/binary';
import type { RenderLayerVisibility } from '../renderer/types';
import { isLayerShown, layerOf, sceneryLayer, spawnLayer } from './layerLocks';
import type { PicturePlace } from './placedPicture';
import type { EditorLayerLocks } from './types';

/** The frame drawn on the map. `shape`: its corners as shares of its width and height, measured from the middle. */
export interface PartFrame extends PicturePlace { shape: readonly Point[] }

const BOX: readonly Point[] = [{ x: -0.5, y: -0.5 }, { x: 0.5, y: -0.5 }, { x: 0.5, y: 0.5 }, { x: -0.5, y: 0.5 }];
/** How far the outline may be from the line he drew, in world units: each of its corners becomes one of polygons. */
const LASSO_TOLERANCE = 6;
/** Narrower than this the network has nothing to draw in, one cell of it is 32 units wide. */
const SMALLEST_PART = 96;

const spanOf = (points: readonly Point[]) => {
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y), left = Math.min(...xs), top = Math.min(...ys);
  return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
};
export function boxFrame(a: Point, b: Point): PartFrame {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y), shape: BOX };
}
export function lassoFrame(points: readonly Point[]): PartFrame {
  let shape: Point[] = [...points];
  for (let tolerance = LASSO_TOLERANCE; tolerance === LASSO_TOLERANCE || shape.length > REDRAW_CORNERS; tolerance *= 2) shape = simplifyPolylineRdp(points, tolerance);
  const { left, top, width, height } = spanOf(shape), x = left + width / 2, y = top + height / 2;
  return { x, y, width, height, shape: shape.map((p) => ({ x: width ? (p.x - x) / width : 0, y: height ? (p.y - y) / height : 0 })) };
}
export const outlineOf = ({ x, y, width, height, shape }: PartFrame): Point[] => shape.map((p) => ({ x: x + p.x * width, y: y + p.y * height }));

export type PartProblem = 'empty-map' | 'large-map' | 'small' | 'outside' | 'locked' | 'locked-group' | 'across' | 'full';
export interface PartFacts {
  /** The part as it is drawn and joined: nothing beside the map */
  outline: Point[];
  /** Why it cannot be drawn again; `groups`: the locked ones with ground in it */
  problem?: PartProblem;
  groups?: string[];
  locks: PartLocks;
  /** Scenery and spawn points in it that are locked */
  stay: RedrawRequest['stay'];
  /** New polygons the game still allows in the part */
  room: number;
  /** The colliders of the rest of the map are as many as the game allows */
  noColliders: boolean;
  /** Things in the part that cannot be seen now and are drawn again as well */
  hidden: number;
}

const overlaps = (a: readonly Point[], b: readonly Point[]) =>
  a.some((p) => pointInRing(p.x, p.y, b)) || b.some((p) => pointInRing(p.x, p.y, a)) ||
  a.some((p, i) => b.some((q, j) => {
    const pp = a[(i + 1) % a.length], qq = b[(j + 1) % b.length];
    return segmentsIntersect(p.x, p.y, pp.x, pp.y, q.x, q.y, qq.x, qq.y);
  }));

/** Looks a frame over before anything is drawn. */
export function lookAtPart(map: PmsMapData, frame: PartFrame, held: EditorLayerLocks, layers: RenderLayerVisibility, mirror: HalvesMirror | null): PartFacts {
  const groups = map.editorGroups ?? [], locks: PartLocks = {
    groups: groups.filter((group) => group.locked).map(({ id }) => id), levels: [0, 1, 2].filter((level) => held[sceneryLayer(level)!]),
    teams: Object.values(SPAWN_TYPES).map(({ team }) => team).filter((team) => held[spawnLayer(team)]), colliders: held.colliders,
  };
  const none: PartFacts = { outline: outlineOf(frame), locks, stay: { props: [], spawns: [] }, room: 0, noColliders: false, hidden: 0 };
  const raster = rasterFrame(map.polyBounds);
  if (!map.polygons.length) return { ...none, problem: 'empty-map' };
  if (!raster) return { ...none, problem: 'large-map' };
  if (Math.min(frame.width, frame.height) < SMALLEST_PART) return { ...none, problem: 'small' };
  let outline: Point[];
  try { outline = partOutline(none.outline, raster); } catch { return { ...none, problem: 'outside' }; }
  const image = mirror && outline.map((p) => imagePoint(mirror, p));
  if (image && overlaps(outline, image)) return { ...none, outline, problem: 'across' };
  const all = drawnAgain(map, outline), again = drawnAgain(map, outline, locks), rest = (places: number[], less: number[]) => places.filter((i) => !less.includes(i));
  const hiddenGroups = new Set(groups.filter((group) => group.hidden).map(({ id }) => id));
  const unseen = (list: Parameters<typeof layerOf>[0], places: readonly number[]) => places.filter((i) => {
    const object: { group?: number } = map[list][i], layer = layerOf(list, object);
    return (!!layer && !isLayerShown(layer, layers)) || (object.group !== undefined && hiddenGroups.has(object.group));
  }).length;
  const facts: PartFacts = {
    outline, locks, stay: { props: rest(all.props, again.props), spawns: rest(all.spawns, again.spawns) }, room: polygonRoom(map, outline, !!mirror),
    noColliders: !held.colliders && map.colliders.length - again.colliders.length >= SOLDAT_MAP_LIMITS.maxColliders,
    hidden: unseen('polygons', again.polygons) + unseen('props', again.props) + unseen('spawnpoints', again.spawns) + unseen('colliders', again.colliders),
  };
  if (held.polygons) return { ...facts, problem: 'locked' };
  const ground = [...all.polygons, ...(image ? drawnAgain(map, image).polygons : [])];
  const closed = groupsAmong(map, { polygons: ground, props: [], spawns: [], colliders: [], waypoints: [] }).filter((group) => group.locked);
  if (closed.length) return { ...facts, problem: 'locked-group', groups: closed.map(({ name }) => name) };
  return facts.room ? facts : { ...facts, problem: 'full' };
}

/** The job of the worker (partJoin.worker.ts) */
export interface JoinJob {
  map: PmsMapData;
  outline: Point[];
  drawn: Redrawn;
  detail: MapAiDetail;
  locks: PartLocks;
  room: number;
  mirror: HalvesMirror | null;
}
export interface JoinedPart extends Pick<PmsMapData, 'props' | 'scenery' | 'colliders' | 'spawnpoints' | 'polyBounds' | 'fullBounds'> {
  /** A number is the place of a polygon that stays as it is */
  polygons: Array<number | PmsPolygon>;
  report: RedrawReport;
}

/** What the worker needs of the map: not the tables and the plans of tunnels, which stay as they are. */
export const mapForJoin = ({ editorTunnels: _tunnels, editorSketch: _sketch, editorOverlay: _overlay, ...map }: PmsMapData): PmsMapData => ({ ...map, sectorsPolys: [], waypoints: [] });

export function joinPart({ map, outline, drawn, detail, locks, room, mirror }: JoinJob): JoinedPart {
  const { frame, window, planes, sizes, barred, props, colliders, spawns } = drawn, fineness = mapAiFineness(detail);
  const { map: next, report } = redrawPart(map, frame, outline, { props, colliders, spawns, planes: wholeDrawing({ window, planes: base64ToUint8(planes) }, frame) },
    { ...fineness, maxPolygons: Math.min(fineness.maxPolygons, room), pictureSize: (file) => sizes[file], barred: (file) => barred.includes(file), locks }, mirror ?? undefined);
  const places = new Map(map.polygons.map((polygon, i) => [polygon, i]));
  const { scenery, polyBounds, fullBounds } = next;
  return { props: next.props, colliders: next.colliders, spawnpoints: next.spawnpoints, scenery, polyBounds, fullBounds, report,
    polygons: next.polygons.map((polygon) => places.get(polygon) ?? polygon) };
}

/** The map with what the worker made. */
export const withJoined = (map: PmsMapData, { report: _report, polygons, ...joined }: JoinedPart): PmsMapData =>
  ({ ...map, ...joined, polygons: polygons.map((polygon) => (typeof polygon === 'number' ? map.polygons[polygon] : polygon)) });
