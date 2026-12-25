import { EditorPrefabElementBundle } from '@shared/apiTypes';
import type { MapAiMode } from '@shared/mapgen/api';
import { propsWithScenery, pruneUnusedScenery } from '@shared/sceneryDependencies';
import {
  computeMapBounds,
  createPolygonFromPoints,
  hasInwardNormals,
  ensureSceneryEntry,
  listedSceneryName,
  rebuildPolygonGeometry,
  reindexWaypointsAfterDelete,
} from '@shared/pmsCompiler';
import {
  computePropAabb,
  computePropCorners,
  isPropRenderable,
  makeEditedMapName,
  PmsBounds,
  PmsCollider,
  PmsMapData,
  PmsPolygon,
  PmsProp,
  PmsSpawnpoint,
  PmsVertex,
  PmsWaypoint,
} from '@shared/pmsParser';
import { polygonSignedArea2 } from '@shared/polygonGeometry';
import { RgbaColor } from '@shared/soldatConstants';
import { editBothHalves } from '@shared/bothHalves';
import type { HalvesMirror } from '@shared/mirrorAxis';
import {
  addToGroup, isClosedByGroup, lockedGroupsChanged, OBJECT_LISTS, wholeGroupsAmong, withNewGroups, withoutEmptyGroups, type ObjectGroup,
} from '@shared/objectGroups';
import { advance as followProps } from './choiceHistory';
import {
  EditorSelection,
  EditorVertexRef,
  GizmoHandleKind,
  SelectionSummary,
} from './types';
import type { TextKey, Vars } from '@shared/i18n';

/** What the history calls a step: a text, or one with what stands in its places */
export type StepName = TextKey | readonly [key: TextKey, vars: Vars];

export interface EditorHistoryEntry {
  id: number;
  label: StepName;
  timestamp: number;
  transactionId?: string;
  beforeMap: PmsMapData;
  afterMap: PmsMapData;
  beforeSelection: EditorSelection;
  afterSelection: EditorSelection;
  /** The edit was done on both halves: for each prop of afterMap, its slot in beforeMap, or -1 for a new one. */
  propOrigins?: number[];
}

export interface EditorDocumentSnapshot {
  draftId: string;
  sourceMapId: string | null;
  /** The map that was opened. `sourceMapId` moves on to the file of the last save. */
  openedMapId: string | null;
  mapAiMode?: MapAiMode;
  /** The drawing of the Map AI it was made from, as the server keeps it. */
  drawing?: string;
  /** The library map that was opened, null for a new map. Saving under another name keeps it. */
  sourceBaseName: string | null;
  currentBaseName: string;
  projectFile: boolean;
  map: PmsMapData;
  savedMap: PmsMapData;
  /** A generated map or a recovered draft: unsaved although nothing was edited. */
  neverSaved: boolean;
  selection: EditorSelection;
  undoStack: EditorHistoryEntry[];
  redoStack: EditorHistoryEntry[];
  revision: number;
  /** "Edit both halves": what is edited on one half is done on the other too, mirrored about this axis. */
  mirror: HalvesMirror | null;
  /** The group whose objects are taken one by one; what is added joins it. Selecting something outside leaves it. */
  openGroup: number | null;
}

/** A tunnel that is drawn or an automatic route that is chosen, but not inserted. Settings alone are no work to lose. */
export function hasTunnelDraft({ editorSketch }: PmsMapData): boolean {
  return editorSketch !== undefined && (editorSketch.method === 'auto' || editorSketch.path.length > 0);
}

/** Whether the map differs from its last saved state. Tunnel settings without a drawn tunnel do not count. */
export function hasUnsavedChanges({ map, savedMap, neverSaved }: Pick<EditorDocumentSnapshot, 'map' | 'savedMap' | 'neverSaved'>): boolean {
  if (neverSaved) return true;
  if (map === savedMap) return false;
  if (map.editorSketch === savedMap.editorSketch || hasTunnelDraft(map) || hasTunnelDraft(savedMap)) return true;
  const keys = Object.keys({ ...map, ...savedMap }) as (keyof PmsMapData)[];
  return keys.some((key) => key !== 'editorSketch' && map[key] !== savedMap[key]);
}

/** What a map became when it was saved: another object with the same content */
const savedAs = new WeakMap<PmsMapData, PmsMapData>();
/** Whether nothing but saving lies between two maps of a document. */
export function onlySaved(from: PmsMapData | undefined, to: PmsMapData | null | undefined): boolean {
  while (from && from !== to) from = savedAs.get(from);
  return !!from;
}

/** Holds more than a .pms can store, so Save writes the project file. */
export function isEditableProject({ projectFile, map }: Pick<EditorDocumentSnapshot, 'projectFile' | 'map'>): boolean {
  return Boolean(projectFile || map.editorTunnels?.length || map.editorGroups?.length || hasTunnelDraft(map));
}

// A transaction (slider, repeated key) continues the previous undo step only within this pause
const TRANSACTION_MERGE_WINDOW_MS = 2000;
// Ids made for a single gesture end with its start time (`obj_move_1732400000000`): a gesture stays one undo step
// however long the pointer rests, while shared ids (arrow keys, wheel, colour pickers) keep the pause limit
const GESTURE_TRANSACTION = /_\d{13}$/;
let lastGesture = 0;

/** The id of one gesture. Two gestures within the same millisecond stay two undo steps. */
export function gestureId(name: string): string {
  lastGesture = Math.max(Date.now(), lastGesture + 1);
  return `${name}_${lastGesture}`;
}

// `raw` only remembers the bytes of the file, and the bounds follow from the objects
const DERIVED: ReadonlySet<string> = new Set(['raw', 'polyBounds', 'fullBounds']);
const NOT_IN_FILE: ReadonlySet<string> = new Set([...DERIVED, 'group']);
/** What changes on an object when others are edited: its place in the list and the numbers that name other places */
const BY_OTHERS: ReadonlySet<string> = new Set([...NOT_IN_FILE, 'index', 'id', 'connections', 'style']);

function sameContent(a: unknown, b: unknown, ignored = DERIVED): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, i) => sameContent(item, b[i], ignored));
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].every((key) => ignored.has(key) || sameContent(left[key], right[key], ignored));
}

/** The locked groups an edit would change */
export function lockedGroupsHit(before: PmsMapData, after: PmsMapData): ObjectGroup[] {
  const picture = (map: PmsMapData, object: object) => ('style' in object ? map.scenery[Number(object.style) - 1]?.filename : undefined);
  return lockedGroupsChanged(before, after, (a, b) => sameContent(a, b, BY_OTHERS) && picture(before, a) === picture(after, b));
}

export function emptySelection(): EditorSelection {
  return {
    polygons: [],
    vertices: [],
    props: [],
    spawns: [],
    colliders: [],
    waypoints: [],
  };
}

export function cloneSelection(sel: EditorSelection): EditorSelection {
  return {
    polygons: [...sel.polygons],
    vertices: sel.vertices.map((v) => ({ ...v })),
    props: [...sel.props],
    spawns: [...sel.spawns],
    colliders: [...sel.colliders],
    waypoints: [...sel.waypoints],
  };
}

function sameNumbers(a: ReadonlyArray<number>, b: ReadonlyArray<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function selectionsEqual(a: EditorSelection, b: EditorSelection): boolean {
  if (a === b) return true;
  if (
    !sameNumbers(a.polygons, b.polygons) ||
    !sameNumbers(a.props, b.props) ||
    !sameNumbers(a.spawns, b.spawns) ||
    !sameNumbers(a.colliders, b.colliders) ||
    !sameNumbers(a.waypoints, b.waypoints) ||
    a.vertices.length !== b.vertices.length
  ) {
    return false;
  }
  for (let i = 0; i < a.vertices.length; i++) {
    if (a.vertices[i].polyIndex !== b.vertices[i].polyIndex || a.vertices[i].vertexIndex !== b.vertices[i].vertexIndex) {
      return false;
    }
  }
  return true;
}

export function isSelectionEmpty(sel: EditorSelection): boolean {
  return (
    sel.polygons.length === 0 &&
    sel.vertices.length === 0 &&
    sel.props.length === 0 &&
    sel.spawns.length === 0 &&
    sel.colliders.length === 0 &&
    sel.waypoints.length === 0
  );
}

export function countSelectedObjects(sel: EditorSelection): number {
  return (
    sel.polygons.length +
    sel.props.length +
    sel.spawns.length +
    sel.colliders.length +
    sel.waypoints.length
  );
}

function dedupeSortedIndices(indices: Iterable<number>, maxExclusive: number): number[] {
  const set = new Set<number>();
  for (const idx of indices) {
    if (Number.isInteger(idx) && idx >= 0 && idx < maxExclusive) {
      set.add(idx);
    }
  }
  return Array.from(set).sort((a, b) => a - b);
}

function sanitizeSelectionForMap(sel: EditorSelection, map: PmsMapData): EditorSelection {
  const polySet = new Set<string>();
  const vertices: EditorVertexRef[] = [];
  for (const v of sel.vertices) {
    if (
      v.polyIndex >= 0 &&
      v.polyIndex < map.polygons.length &&
      (v.vertexIndex === 0 || v.vertexIndex === 1 || v.vertexIndex === 2)
    ) {
      const key = `${v.polyIndex}:${v.vertexIndex}`;
      if (!polySet.has(key)) {
        polySet.add(key);
        vertices.push({ polyIndex: v.polyIndex, vertexIndex: v.vertexIndex });
      }
    }
  }
  return {
    polygons: dedupeSortedIndices(sel.polygons, map.polygons.length),
    vertices,
    props: dedupeSortedIndices(sel.props, map.props.length),
    spawns: dedupeSortedIndices(sel.spawns, map.spawnpoints.length),
    colliders: dedupeSortedIndices(sel.colliders, map.colliders.length),
    waypoints: dedupeSortedIndices(sel.waypoints, map.waypoints.length),
  };
}

export function computePropQuadCenter(p: PmsProp): { x: number; y: number } {
  const w = p.width !== 0 ? p.width : 64;
  const h = p.height !== 0 ? p.height : 64;
  const c = computePropCorners(p.x, p.y, w, h, p.scaleX, p.scaleY, p.rotation);
  return {
    x: (c[0] + c[4]) * 0.5,
    y: (c[1] + c[5]) * 0.5,
  };
}

export function computeSelectionSummary(map: PmsMapData, sel: EditorSelection): SelectionSummary {
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  const includePt = (x: number, y: number, r = 0) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x - r < left) left = x - r;
    if (x + r > right) right = x + r;
    if (y - r < top) top = y - r;
    if (y + r > bottom) bottom = y + r;
  };

  for (const idx of sel.polygons) {
    const poly = map.polygons[idx];
    if (!poly) continue;
    for (const v of poly.vertices) includePt(v.x, v.y);
  }
  for (const vr of sel.vertices) {
    const v = map.polygons[vr.polyIndex]?.vertices[vr.vertexIndex];
    if (v) includePt(v.x, v.y);
  }
  for (const idx of sel.props) {
    const p = map.props[idx];
    if (!p) continue;
    const aabb = computePropAabb(p);
    includePt(aabb.left, aabb.top);
    includePt(aabb.right, aabb.bottom);
  }
  for (const idx of sel.spawns) {
    const sp = map.spawnpoints[idx];
    if (sp) includePt(sp.x, sp.y, 8);
  }
  for (const idx of sel.colliders) {
    const col = map.colliders[idx];
    if (col) includePt(col.x, col.y, Math.max(4, Math.abs(col.radius) * 0.5));
  }
  for (const idx of sel.waypoints) {
    const wp = map.waypoints[idx];
    if (wp) includePt(wp.x, wp.y, 6);
  }

  const bounds: PmsBounds | null = Number.isFinite(left)
    ? {
        left,
        right,
        top,
        bottom,
        width: Math.max(0, right - left),
        height: Math.max(0, bottom - top),
      }
    : null;

  return {
    totalObjects: countSelectedObjects(sel),
    vertexCount: sel.vertices.length,
    bounds,
  };
}

/**
 * Exact box of the selected objects: polygon corners, scenery quads and the points of spawns, colliders and
 * waypoints (the summary pads those for drawing). A single point gives a zero-size box.
 */
export function computeSelectionExactBounds(map: PmsMapData, sel: EditorSelection): PmsBounds | null {
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  const add = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  };
  for (const i of sel.polygons) map.polygons[i]?.vertices.forEach((v) => add(v.x, v.y));
  for (const vr of sel.vertices) {
    const v = map.polygons[vr.polyIndex]?.vertices[vr.vertexIndex];
    if (v) add(v.x, v.y);
  }
  for (const i of sel.props) {
    const p = map.props[i];
    if (!p) continue;
    const b = computePropAabb(p);
    add(b.left, b.top);
    add(b.right, b.bottom);
  }
  for (const i of sel.spawns) if (map.spawnpoints[i]) add(map.spawnpoints[i].x, map.spawnpoints[i].y);
  for (const i of sel.colliders) if (map.colliders[i]) add(map.colliders[i].x, map.colliders[i].y);
  for (const i of sel.waypoints) if (map.waypoints[i]) add(map.waypoints[i].x, map.waypoints[i].y);
  if (!Number.isFinite(left)) return null;
  return { left, right, top, bottom, width: right - left, height: bottom - top };
}

/**
 * Collects every vertex `(polyIdx, vIdx)` affected by a selection, expanding to shared welded vertices if requested.
 */
function collectTargetPolygonVertices(
  map: PmsMapData,
  sel: EditorSelection,
  weldSharedVertices: boolean
): Map<number, Set<0 | 1 | 2>> {
  const targets = new Map<number, Set<0 | 1 | 2>>();
  const addRef = (pi: number, vi: 0 | 1 | 2) => {
    let set = targets.get(pi);
    if (!set) {
      set = new Set();
      targets.set(pi, set);
    }
    set.add(vi);
  };

  for (const pi of sel.polygons) {
    if (pi >= 0 && pi < map.polygons.length) {
      addRef(pi, 0);
      addRef(pi, 1);
      addRef(pi, 2);
    }
  }
  for (const vr of sel.vertices) {
    if (vr.polyIndex >= 0 && vr.polyIndex < map.polygons.length) {
      addRef(vr.polyIndex, vr.vertexIndex);
    }
  }

  // Only expand welded coincident vertices when moving individual vertices (not whole-polygon moves unless in vertex mode)
  if (weldSharedVertices && sel.vertices.length > 0 && sel.polygons.length === 0) {
    const coordKeys = new Set<string>();
    for (const vr of sel.vertices) {
      const v = map.polygons[vr.polyIndex]?.vertices[vr.vertexIndex];
      if (v) coordKeys.add(`${Math.round(v.x * 20)},${Math.round(v.y * 20)}`);
    }
    if (coordKeys.size > 0) {
      for (let pi = 0; pi < map.polygons.length; pi++) {
        if (isClosedByGroup(map, map.polygons[pi])) continue;
        const vs = map.polygons[pi].vertices;
        for (let vi = 0 as 0 | 1 | 2; vi < 3; vi = (vi + 1) as 0 | 1 | 2) {
          const key = `${Math.round(vs[vi].x * 20)},${Math.round(vs[vi].y * 20)}`;
          if (coordKeys.has(key)) addRef(pi, vi);
        }
      }
    }
  }

  return targets;
}

/** Home, the "map centre" mirror axis and the playtest respawn line read the stored bounds: refresh them on edits */
export function withUpdatedBounds(map: PmsMapData): PmsMapData {
  const b = computeMapBounds(map);
  return {
    ...map,
    polyBounds: b.polyBounds,
    fullBounds: b.fullBounds,
  };
}

// Transforms rebuild normals but keep each triangle's vertex order, so vertex selections keep pointing at the same
// corners; the normals point inward for either winding (computePolygonNormals), which is what collision needs.
export function translateSelection(
  map: PmsMapData,
  sel: EditorSelection,
  dx: number,
  dy: number,
  options?: { weldSharedVertices?: boolean; texWidth?: number; texHeight?: number }
): PmsMapData {
  if ((!Number.isFinite(dx) && !Number.isFinite(dy)) || (Math.abs(dx) < 1e-7 && Math.abs(dy) < 1e-7)) {
    return map;
  }

  let nextPolygons = map.polygons;
  const polyTargets = collectTargetPolygonVertices(map, sel, Boolean(options?.weldSharedVertices));
  if (polyTargets.size > 0) {
    nextPolygons = [...map.polygons];
    const tw = Math.max(1, options?.texWidth ?? 128);
    const th = Math.max(1, options?.texHeight ?? 128);
    for (const [pi, vSet] of polyTargets.entries()) {
      const orig = map.polygons[pi];
      const nextVerts = orig.vertices.map((v, vi) => {
        if (!vSet.has(vi as 0 | 1 | 2)) return v;
        const nx = v.x + dx;
        const ny = v.y + dy;
        return {
          ...v,
          x: nx,
          y: ny,
          u: v.u + (vSet.size < 3 ? dx / tw : 0),
          v: v.v + (vSet.size < 3 ? dy / th : 0),
        };
      }) as [PmsVertex, PmsVertex, PmsVertex];
      nextPolygons[pi] = rebuildPolygonGeometry(
        { ...orig, vertices: nextVerts, raw: undefined },
        { enforceCw: false }
      );
    }
  }

  let nextProps = map.props;
  if (sel.props.length > 0) {
    nextProps = [...map.props];
    for (const idx of sel.props) {
      const p = map.props[idx];
      if (!p) continue;
      const { raw: _raw, ...rest } = p;
      nextProps[idx] = { ...rest, x: p.x + dx, y: p.y + dy };
    }
  }

  let nextSpawns = map.spawnpoints;
  if (sel.spawns.length > 0) {
    nextSpawns = [...map.spawnpoints];
    for (const idx of sel.spawns) {
      const sp = map.spawnpoints[idx];
      if (!sp) continue;
      const { raw: _raw, ...rest } = sp;
      nextSpawns[idx] = { ...rest, x: Math.round(sp.x + dx), y: Math.round(sp.y + dy) };
    }
  }

  let nextColliders = map.colliders;
  if (sel.colliders.length > 0) {
    nextColliders = [...map.colliders];
    for (const idx of sel.colliders) {
      const col = map.colliders[idx];
      if (!col) continue;
      const { raw: _raw, ...rest } = col;
      nextColliders[idx] = { ...rest, x: col.x + dx, y: col.y + dy };
    }
  }

  let nextWaypoints = map.waypoints;
  if (sel.waypoints.length > 0) {
    nextWaypoints = [...map.waypoints];
    for (const idx of sel.waypoints) {
      const wp = map.waypoints[idx];
      if (!wp) continue;
      const { raw: _raw, ...rest } = wp;
      nextWaypoints[idx] = { ...rest, x: Math.round(wp.x + dx), y: Math.round(wp.y + dy) };
    }
  }

  return withUpdatedBounds({
    ...map,
    polygons: nextPolygons,
    props: nextProps,
    spawnpoints: nextSpawns,
    colliders: nextColliders,
    waypoints: nextWaypoints,
  });
}

export function rotateSelection(
  map: PmsMapData,
  sel: EditorSelection,
  deltaRad: number,
  pivotX: number,
  pivotY: number,
  options?: { weldSharedVertices?: boolean }
): PmsMapData {
  if (!Number.isFinite(deltaRad) || Math.abs(deltaRad) < 1e-7) return map;
  const cos = Math.cos(deltaRad);
  const sin = Math.sin(deltaRad);
  const rotPt = (x: number, y: number) => ({
    x: pivotX + (x - pivotX) * cos - (y - pivotY) * sin,
    y: pivotY + (x - pivotX) * sin + (y - pivotY) * cos,
  });

  let nextPolygons = map.polygons;
  const polyTargets = collectTargetPolygonVertices(map, sel, Boolean(options?.weldSharedVertices));
  if (polyTargets.size > 0) {
    nextPolygons = [...map.polygons];
    for (const [pi, vSet] of polyTargets.entries()) {
      const orig = map.polygons[pi];
      const nextVerts = orig.vertices.map((v, vi) => {
        if (!vSet.has(vi as 0 | 1 | 2)) return v;
        const rp = rotPt(v.x, v.y);
        return { ...v, x: rp.x, y: rp.y };
      }) as [PmsVertex, PmsVertex, PmsVertex];
      nextPolygons[pi] = rebuildPolygonGeometry(
        { ...orig, vertices: nextVerts, raw: undefined },
        { enforceCw: false }
      );
    }
  }

  let nextProps = map.props;
  if (sel.props.length > 0) {
    nextProps = [...map.props];
    for (const idx of sel.props) {
      const p = map.props[idx];
      if (!p) continue;
      // Rotate the prop's visual quad centre around (pivotX, pivotY) and adjust PMS rotation (-deltaRad)
      const oldCenter = computePropQuadCenter(p);
      const targetCenter = rotPt(oldCenter.x, oldCenter.y);
      const newRotation = p.rotation - deltaRad;
      const { raw: _raw, ...rest } = p;
      const tempProp: PmsProp = { ...rest, rotation: newRotation };
      const tempCenter = computePropQuadCenter(tempProp);
      nextProps[idx] = {
        ...tempProp,
        x: p.x + (targetCenter.x - tempCenter.x),
        y: p.y + (targetCenter.y - tempCenter.y),
      };
    }
  }

  let nextSpawns = map.spawnpoints;
  if (sel.spawns.length > 0) {
    nextSpawns = [...map.spawnpoints];
    for (const idx of sel.spawns) {
      const sp = map.spawnpoints[idx];
      if (!sp) continue;
      const rp = rotPt(sp.x, sp.y);
      const { raw: _raw, ...rest } = sp;
      nextSpawns[idx] = { ...rest, x: Math.round(rp.x), y: Math.round(rp.y) };
    }
  }

  let nextColliders = map.colliders;
  if (sel.colliders.length > 0) {
    nextColliders = [...map.colliders];
    for (const idx of sel.colliders) {
      const col = map.colliders[idx];
      if (!col) continue;
      const rp = rotPt(col.x, col.y);
      const { raw: _raw, ...rest } = col;
      nextColliders[idx] = { ...rest, x: rp.x, y: rp.y };
    }
  }

  let nextWaypoints = map.waypoints;
  if (sel.waypoints.length > 0) {
    nextWaypoints = [...map.waypoints];
    for (const idx of sel.waypoints) {
      const wp = map.waypoints[idx];
      if (!wp) continue;
      const rp = rotPt(wp.x, wp.y);
      const { raw: _raw, ...rest } = wp;
      nextWaypoints[idx] = { ...rest, x: Math.round(rp.x), y: Math.round(rp.y) };
    }
  }

  return withUpdatedBounds({
    ...map,
    polygons: nextPolygons,
    props: nextProps,
    spawnpoints: nextSpawns,
    colliders: nextColliders,
    waypoints: nextWaypoints,
  });
}

export function scaleSelection(
  map: PmsMapData,
  sel: EditorSelection,
  sx: number,
  sy: number,
  pivotX: number,
  pivotY: number,
  options?: { weldSharedVertices?: boolean }
): PmsMapData {
  if (!Number.isFinite(sx) || !Number.isFinite(sy) || (sx === 1 && sy === 1)) return map;
  const clampScale = (s: number) => (Math.abs(s) < 0.01 ? (s < 0 ? -0.01 : 0.01) : s);
  const csx = clampScale(sx);
  const csy = clampScale(sy);
  const scalePt = (x: number, y: number) => ({
    x: pivotX + (x - pivotX) * csx,
    y: pivotY + (y - pivotY) * csy,
  });

  let nextPolygons = map.polygons;
  const polyTargets = collectTargetPolygonVertices(map, sel, Boolean(options?.weldSharedVertices));
  if (polyTargets.size > 0) {
    nextPolygons = [...map.polygons];
    for (const [pi, vSet] of polyTargets.entries()) {
      const orig = map.polygons[pi];
      const nextVerts = orig.vertices.map((v, vi) => {
        if (!vSet.has(vi as 0 | 1 | 2)) return v;
        const sp = scalePt(v.x, v.y);
        return { ...v, x: sp.x, y: sp.y };
      }) as [PmsVertex, PmsVertex, PmsVertex];
      nextPolygons[pi] = rebuildPolygonGeometry(
        { ...orig, vertices: nextVerts, raw: undefined },
        { enforceCw: false }
      );
    }
  }

  let nextProps = map.props;
  if (sel.props.length > 0) {
    nextProps = [...map.props];
    for (const idx of sel.props) {
      const p = map.props[idx];
      if (!p) continue;
      const oldCenter = computePropQuadCenter(p);
      const targetCenter = scalePt(oldCenter.x, oldCenter.y);
      const { raw: _raw, ...rest } = p;
      // A reflection (one negative factor) also mirrors the tilt: Flip(Rot(a)) = Rot(-a) with a flipped local scale
      const tempProp: PmsProp = {
        ...rest,
        scaleX: p.scaleX * csx,
        scaleY: p.scaleY * csy,
        rotation: (csx < 0) !== (csy < 0) ? -p.rotation : p.rotation,
      };
      const tempCenter = computePropQuadCenter(tempProp);
      nextProps[idx] = {
        ...tempProp,
        x: p.x + (targetCenter.x - tempCenter.x),
        y: p.y + (targetCenter.y - tempCenter.y),
      };
    }
  }

  let nextSpawns = map.spawnpoints;
  if (sel.spawns.length > 0) {
    nextSpawns = [...map.spawnpoints];
    for (const idx of sel.spawns) {
      const sp = map.spawnpoints[idx];
      if (!sp) continue;
      const pt = scalePt(sp.x, sp.y);
      const { raw: _raw, ...rest } = sp;
      nextSpawns[idx] = { ...rest, x: Math.round(pt.x), y: Math.round(pt.y) };
    }
  }

  let nextColliders = map.colliders;
  if (sel.colliders.length > 0) {
    nextColliders = [...map.colliders];
    const radialScale = (Math.abs(csx) + Math.abs(csy)) * 0.5;
    for (const idx of sel.colliders) {
      const col = map.colliders[idx];
      if (!col) continue;
      const pt = scalePt(col.x, col.y);
      const { raw: _raw, ...rest } = col;
      nextColliders[idx] = {
        ...rest,
        x: pt.x,
        y: pt.y,
        radius: Math.max(2, col.radius * radialScale),
      };
    }
  }

  let nextWaypoints = map.waypoints;
  if (sel.waypoints.length > 0) {
    nextWaypoints = [...map.waypoints];
    for (const idx of sel.waypoints) {
      const wp = map.waypoints[idx];
      if (!wp) continue;
      const pt = scalePt(wp.x, wp.y);
      const { raw: _raw, ...rest } = wp;
      nextWaypoints[idx] = { ...rest, x: Math.round(pt.x), y: Math.round(pt.y) };
    }
  }

  return withUpdatedBounds({
    ...map,
    polygons: nextPolygons,
    props: nextProps,
    spawnpoints: nextSpawns,
    colliders: nextColliders,
    waypoints: nextWaypoints,
  });
}

/** Where a handle stands on the picture: 0 to 1 along its width and its height */
function handlePlace(handle: GizmoHandleKind): { u: number; v: number } {
  // Only the compass part of the handle name counts ("scale_se" itself contains both "s" and "e")
  const dir = handle.startsWith('scale_') ? handle.slice(6) : '';
  return { u: dir.includes('e') ? 1 : dir.includes('w') ? 0 : 0.5, v: dir.includes('s') ? 1 : dir.includes('n') ? 0 : 0.5 };
}

function propPoint(prop: PmsProp, u: number, v: number): { x: number; y: number } {
  const c = computePropCorners(prop.x, prop.y, prop.width || 64, prop.height || 64, prop.scaleX, prop.scaleY, prop.rotation);
  return { x: c[0] + (c[2] - c[0]) * u + (c[6] - c[0]) * v, y: c[1] + (c[3] - c[1]) * u + (c[7] - c[1]) * v };
}

export function propHandlePoint(prop: PmsProp, handle: GizmoHandleKind): { x: number; y: number } {
  const { u, v } = handlePlace(handle);
  return propPoint(prop, u, v);
}

/**
 * Stretches/scales a single scenery prop along its own rotated local quad axes (`computePropCorners`)
 * while keeping the opposite edge/corner anchored cleanly in world space.
 */
export function stretchSinglePropLocal(
  prop: PmsProp,
  handle: GizmoHandleKind,
  worldX: number,
  worldY: number,
  uniformAspect = false
): PmsProp {
  const w = prop.width !== 0 ? prop.width : 64;
  const h = prop.height !== 0 ? prop.height : 64;
  const { u, v } = handlePlace(handle);
  const anchor = propPoint(prop, 1 - u, 1 - v);
  const r = -prop.rotation;
  const ux = Math.cos(r);
  const uy = Math.sin(r);
  const vx = -Math.sin(r);
  const vy = Math.cos(r);

  const dx = worldX - anchor.x;
  const dy = worldY - anchor.y;
  const projU = dx * ux + dy * uy;
  const projV = dx * vx + dy * vy;

  const clampScale = (s: number) => (Math.abs(s) < 0.02 ? (s < 0 ? -0.02 : 0.02) : s);
  let nextScaleX = prop.scaleX;
  let nextScaleY = prop.scaleY;

  // The handle sits on the quad side it scales (u = 1 for east), so a flipped prop keeps its sign naturally
  if (u !== 0.5) nextScaleX = clampScale((u === 1 ? projU : -projU) / w);
  if (v !== 0.5) nextScaleY = clampScale((v === 1 ? projV : -projV) / h);

  if (uniformAspect && u !== 0.5 && v !== 0.5) {
    const baseRatio =
      Math.abs(prop.scaleX) > 1e-4 ? Math.abs(prop.scaleY / prop.scaleX) : 1;
    const signY = nextScaleY < 0 ? -1 : 1;
    nextScaleY = clampScale(signY * Math.abs(nextScaleX) * baseRatio);
  }

  const tempAnchor = propPoint({ ...prop, scaleX: nextScaleX, scaleY: nextScaleY }, 1 - u, 1 - v);
  const { raw: _raw, ...rest } = prop;
  return {
    ...rest,
    scaleX: nextScaleX,
    scaleY: nextScaleY,
    x: prop.x + (anchor.x - tempAnchor.x),
    y: prop.y + (anchor.y - tempAnchor.y),
  };
}

export type AlignmentMode = 'left' | 'center_x' | 'right' | 'top' | 'center_y' | 'bottom';

export function alignSelection(
  map: PmsMapData,
  sel: EditorSelection,
  mode: AlignmentMode
): PmsMapData {
  const summary = computeSelectionSummary(map, sel);
  // Align against the same boxes that are moved (points for spawns, colliders and waypoints), not the padded
  // selection frame, or every click would push point objects a few units further
  const targetBounds = summary.totalObjects < 2 ? null : computeSelectionExactBounds(map, sel);
  if (!targetBounds) return map;
  const targetCx = (targetBounds.left + targetBounds.right) * 0.5;
  const targetCy = (targetBounds.top + targetBounds.bottom) * 0.5;

  const deltaForBox = (l: number, r: number, t: number, b: number): { dx: number; dy: number } => {
    switch (mode) {
      case 'left':
        return { dx: targetBounds.left - l, dy: 0 };
      case 'center_x':
        return { dx: targetCx - (l + r) * 0.5, dy: 0 };
      case 'right':
        return { dx: targetBounds.right - r, dy: 0 };
      case 'top':
        return { dx: 0, dy: targetBounds.top - t };
      case 'center_y':
        return { dx: 0, dy: targetCy - (t + b) * 0.5 };
      case 'bottom':
        return { dx: 0, dy: targetBounds.bottom - b };
    }
  };

  let nextPolygons = map.polygons;
  if (sel.polygons.length > 0) {
    nextPolygons = [...map.polygons];
    for (const idx of sel.polygons) {
      const poly = map.polygons[idx];
      if (!poly) continue;
      const xs = poly.vertices.map((v) => v.x);
      const ys = poly.vertices.map((v) => v.y);
      const { dx, dy } = deltaForBox(Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys));
      if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) continue;
      const nextVerts = poly.vertices.map((v) => ({
        ...v,
        x: v.x + dx,
        y: v.y + dy,
      })) as [PmsVertex, PmsVertex, PmsVertex];
      nextPolygons[idx] = rebuildPolygonGeometry({ ...poly, vertices: nextVerts, raw: undefined }, { enforceCw: false });
    }
  }

  let nextProps = map.props;
  if (sel.props.length > 0) {
    nextProps = [...map.props];
    for (const idx of sel.props) {
      const p = map.props[idx];
      if (!p) continue;
      const aabb = computePropAabb(p);
      const { dx, dy } = deltaForBox(aabb.left, aabb.right, aabb.top, aabb.bottom);
      if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) continue;
      const { raw: _raw, ...rest } = p;
      nextProps[idx] = { ...rest, x: p.x + dx, y: p.y + dy };
    }
  }

  let nextSpawns = map.spawnpoints;
  if (sel.spawns.length > 0) {
    nextSpawns = [...map.spawnpoints];
    for (const idx of sel.spawns) {
      const sp = map.spawnpoints[idx];
      if (!sp) continue;
      const { dx, dy } = deltaForBox(sp.x, sp.x, sp.y, sp.y);
      if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) continue;
      const { raw: _raw, ...rest } = sp;
      nextSpawns[idx] = { ...rest, x: Math.round(sp.x + dx), y: Math.round(sp.y + dy) };
    }
  }

  let nextColliders = map.colliders;
  if (sel.colliders.length > 0) {
    nextColliders = [...map.colliders];
    for (const idx of sel.colliders) {
      const col = map.colliders[idx];
      if (!col) continue;
      // A point, as in the target box above: measuring its circle here moved it again on every click
      const { dx, dy } = deltaForBox(col.x, col.x, col.y, col.y);
      if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) continue;
      const { raw: _raw, ...rest } = col;
      nextColliders[idx] = { ...rest, x: col.x + dx, y: col.y + dy };
    }
  }

  let nextWaypoints = map.waypoints;
  if (sel.waypoints.length > 0) {
    nextWaypoints = [...map.waypoints];
    for (const idx of sel.waypoints) {
      const wp = map.waypoints[idx];
      if (!wp) continue;
      const { dx, dy } = deltaForBox(wp.x, wp.x, wp.y, wp.y);
      if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) continue;
      const { raw: _raw, ...rest } = wp;
      nextWaypoints[idx] = { ...rest, x: Math.round(wp.x + dx), y: Math.round(wp.y + dy) };
    }
  }

  return withUpdatedBounds({
    ...map,
    polygons: nextPolygons,
    props: nextProps,
    spawnpoints: nextSpawns,
    colliders: nextColliders,
    waypoints: nextWaypoints,
  });
}

/** Recomputes (inward) normals of the polygons among `indices` whose stored normals point outward */
export function repairPolygonNormals(
  map: PmsMapData,
  indices: ReadonlyArray<number>
): { nextMap: PmsMapData; fixed: number } {
  let nextPolygons: PmsPolygon[] | null = null;
  let fixed = 0;
  for (const pi of indices) {
    const poly = map.polygons[pi];
    if (!poly || hasInwardNormals(poly)) continue;
    nextPolygons ??= [...map.polygons];
    nextPolygons[pi] = rebuildPolygonGeometry({ ...poly, raw: undefined }, { enforceCw: false });
    fixed++;
  }
  return { nextMap: nextPolygons ? { ...map, polygons: nextPolygons } : map, fixed };
}

/** Rewinds the counter-clockwise triangles among `indices` to clockwise (normals rebuilt); returns how many */
export function makePolygonsClockwise(
  map: PmsMapData,
  indices: ReadonlyArray<number>
): { nextMap: PmsMapData; fixed: number } {
  let nextPolygons: PmsPolygon[] | null = null;
  let fixed = 0;
  for (const pi of indices) {
    const poly = map.polygons[pi];
    if (!poly) continue;
    if (polygonSignedArea2(...poly.vertices) >= 0) continue;
    nextPolygons ??= [...map.polygons];
    nextPolygons[pi] = rebuildPolygonGeometry({ ...poly, raw: undefined }, { enforceCw: true });
    fixed++;
  }
  return { nextMap: nextPolygons ? { ...map, polygons: nextPolygons } : map, fixed };
}

export function deleteSelection(map: PmsMapData, sel: EditorSelection): PmsMapData {
  // Deleting selected vertices deletes the owning triangles (a triangle cannot have < 3 vertices)
  const polyDel = new Set<number>(sel.polygons);
  for (const vr of sel.vertices) polyDel.add(vr.polyIndex);

  const nextPolygons =
    polyDel.size > 0 ? map.polygons.filter((_, idx) => !polyDel.has(idx)) : map.polygons;

  const propDel = new Set<number>(sel.props);
  const nextProps =
    propDel.size > 0
      ? map.props.filter((_, idx) => !propDel.has(idx)).map((p, idx) => (p.index === idx ? p : { ...p, index: idx }))
      : map.props;

  const spawnDel = new Set<number>(sel.spawns);
  const nextSpawns =
    spawnDel.size > 0
      ? map.spawnpoints
          .filter((_, idx) => !spawnDel.has(idx))
          .map((sp, idx) => (sp.index === idx ? sp : { ...sp, index: idx }))
      : map.spawnpoints;

  const colDel = new Set<number>(sel.colliders);
  const nextColliders =
    colDel.size > 0
      ? map.colliders
          .filter((_, idx) => !colDel.has(idx))
          .map((col, idx) => (col.index === idx ? col : { ...col, index: idx }))
      : map.colliders;

  const nextWaypoints =
    sel.waypoints.length > 0
      ? reindexWaypointsAfterDelete(map.waypoints, sel.waypoints)
      : map.waypoints;

  return withUpdatedBounds({
    ...map,
    polygons: nextPolygons,
    props: nextProps,
    spawnpoints: nextSpawns,
    colliders: nextColliders,
    waypoints: nextWaypoints,
  });
}

export function extractSelectionBundle(
  map: PmsMapData,
  sel: EditorSelection
): { bundle: EditorPrefabElementBundle; bounds: PmsBounds } | null {
  const summary = computeSelectionSummary(map, sel);
  if (!summary.bounds || summary.totalObjects === 0) return null;
  const groups = wholeGroupsAmong(map, sel), places = new Map(groups.map(({ id }, place) => [id, place]));
  const inGroup = ({ group }: { group?: number }) => (group !== undefined && places.has(group) ? { group: places.get(group) } : {});

  const polygons = sel.polygons
    .map((idx) => map.polygons[idx])
    .filter(Boolean)
    .map((p) => ({
      vertices: p.vertices.map((v) => ({
        x: v.x,
        y: v.y,
        color: { ...v.color },
        u: v.u,
        v: v.v,
      })),
      polyType: p.polyType,
      bounciness: p.bounciness,
      ...inGroup(p),
    }));

  const props = sel.props
    .map((idx) => map.props[idx])
    .filter((p): p is PmsProp => Boolean(p && isPropRenderable(p, map.scenery.length)))
    .map((p) => {
      const sc = map.scenery[p.style - 1];
      return {
        sceneryName: sc.filename,
        sceneryDate: sc.date,
        width: p.width,
        height: p.height,
        x: p.x,
        y: p.y,
        rotation: p.rotation,
        scaleX: p.scaleX,
        scaleY: p.scaleY,
        alpha: p.alpha,
        color: { ...p.color },
        level: p.level,
        ...inGroup(p),
      };
    });

  const spawns = sel.spawns
    .map((idx) => map.spawnpoints[idx])
    .filter(Boolean)
    .map((sp) => ({ x: sp.x, y: sp.y, team: sp.team, ...inGroup(sp) }));

  const colliders = sel.colliders
    .map((idx) => map.colliders[idx])
    .filter(Boolean)
    .map((col) => ({ x: col.x, y: col.y, radius: col.radius, ...inGroup(col) }));

  // Links name 1-based slots (the game ignores the stored id), so only the slot numbers are translated
  const wpSlots = sel.waypoints.filter((idx) => map.waypoints[idx]);
  const wpIdxMap = new Map<number, number>(wpSlots.map((zeroIdx, relIdx) => [zeroIdx + 1, relIdx])); // old 1-based -> bundle 0-based

  const waypoints = wpSlots
    .map((idx) => map.waypoints[idx])
    .map((wp) => ({
      x: wp.x,
      y: wp.y,
      left: wp.left,
      right: wp.right,
      up: wp.up,
      down: wp.down,
      jetpack: wp.jetpack,
      pathNum: wp.pathNum,
      action: wp.action,
      connections: wp.connections
        .map((c) => wpIdxMap.get(c))
        .filter((rel): rel is number => rel !== undefined),
      ...inGroup(wp),
    }));

  return {
    bounds: summary.bounds,
    bundle: { ...(groups.length && { groups: groups.map(({ name }) => name) }), polygons, props, spawns, colliders, waypoints },
  };
}

export function insertElementBundle(
  map: PmsMapData,
  bundle: EditorPrefabElementBundle,
  sourceBounds: PmsBounds,
  targetCenterX: number,
  targetCenterY: number
): { nextMap: PmsMapData; nextSelection: EditorSelection } {
  const srcCx = (sourceBounds.left + sourceBounds.right) * 0.5;
  const srcCy = (sourceBounds.top + sourceBounds.bottom) * 0.5;
  const dx = targetCenterX - srcCx;
  const dy = targetCenterY - srcCy;

  let nextPolygons = map.polygons;
  const newPolyIndices: number[] = [];
  bundle = { ...bundle, polygons: bundle.polygons.filter(({ vertices }) => vertices.length >= 3) };
  if (bundle.polygons.length > 0) {
    nextPolygons = [...map.polygons];
    for (const bp of bundle.polygons) {
      const base = createPolygonFromPoints(
        [
          { x: bp.vertices[0].x + dx, y: bp.vertices[0].y + dy },
          { x: bp.vertices[1].x + dx, y: bp.vertices[1].y + dy },
          { x: bp.vertices[2].x + dx, y: bp.vertices[2].y + dy },
        ],
        { polyType: bp.polyType, bounciness: bp.bounciness }
      );
      const verts = bp.vertices.slice(0, 3).map((v) => ({
        x: v.x + dx,
        y: v.y + dy,
        z: 1,
        rhw: 1,
        color: { ...v.color },
        u: v.u,
        v: v.v,
      })) as [PmsVertex, PmsVertex, PmsVertex];
      const rebuilt = rebuildPolygonGeometry(
        { ...base, vertices: verts, polyType: bp.polyType, bounciness: bp.bounciness },
        { enforceCw: true }
      );
      newPolyIndices.push(nextPolygons.length);
      nextPolygons.push(rebuilt);
    }
  }

  let nextScenery = map.scenery;
  let nextProps = map.props;
  const newPropIndices: number[] = [];
  if (bundle.props.length > 0) {
    nextProps = [...map.props];
    for (const bp of bundle.props) {
      const ensured = ensureSceneryEntry(nextScenery, listedSceneryName(nextScenery, bp.sceneryName), bp.sceneryDate);
      nextScenery = ensured.scenery;
      const newProp: PmsProp = {
        index: nextProps.length,
        active: true,
        style: ensured.style,
        width: bp.width,
        height: bp.height,
        x: bp.x + dx,
        y: bp.y + dy,
        rotation: bp.rotation,
        scaleX: bp.scaleX,
        scaleY: bp.scaleY,
        alpha: bp.alpha,
        color: { ...bp.color },
        level: bp.level,
      };
      newPropIndices.push(nextProps.length);
      nextProps.push(newProp);
    }
  }

  let nextSpawns = map.spawnpoints;
  const newSpawnIndices: number[] = [];
  if (bundle.spawns.length > 0) {
    nextSpawns = [...map.spawnpoints];
    for (const sp of bundle.spawns) {
      const newSp: PmsSpawnpoint = {
        index: nextSpawns.length,
        active: true,
        x: Math.round(sp.x + dx),
        y: Math.round(sp.y + dy),
        team: sp.team,
      };
      newSpawnIndices.push(nextSpawns.length);
      nextSpawns.push(newSp);
    }
  }

  let nextColliders = map.colliders;
  const newColIndices: number[] = [];
  if (bundle.colliders.length > 0) {
    nextColliders = [...map.colliders];
    for (const col of bundle.colliders) {
      const newCol: PmsCollider = {
        index: nextColliders.length,
        active: true,
        x: col.x + dx,
        y: col.y + dy,
        radius: col.radius,
      };
      newColIndices.push(nextColliders.length);
      nextColliders.push(newCol);
    }
  }

  let nextWaypoints = map.waypoints;
  const newWpIndices: number[] = [];
  if (bundle.waypoints.length > 0) {
    nextWaypoints = [...map.waypoints];
    const baseOneBased = nextWaypoints.length + 1;
    for (let i = 0; i < bundle.waypoints.length; i++) {
      const bw = bundle.waypoints[i];
      const oneBased = baseOneBased + i;
      const newWp: PmsWaypoint = {
        index: oneBased,
        active: true,
        id: oneBased,
        x: Math.round(bw.x + dx),
        y: Math.round(bw.y + dy),
        left: bw.left,
        right: bw.right,
        up: bw.up,
        down: bw.down,
        jetpack: bw.jetpack,
        pathNum: bw.pathNum,
        action: bw.action,
        connections: bw.connections
          .filter((rel) => rel >= 0 && rel < bundle.waypoints.length && rel !== i)
          .map((rel) => baseOneBased + rel)
          .slice(0, 20),
      };
      newWpIndices.push(nextWaypoints.length);
      nextWaypoints.push(newWp);
    }
  }

  const nextMap = withUpdatedBounds({
    ...map,
    polygons: nextPolygons,
    scenery: nextScenery,
    props: nextProps,
    spawnpoints: nextSpawns,
    colliders: nextColliders,
    waypoints: nextWaypoints,
  });
  const nextSelection: EditorSelection = {
    polygons: newPolyIndices,
    vertices: [],
    props: newPropIndices,
    spawns: newSpawnIndices,
    colliders: newColIndices,
    waypoints: newWpIndices,
  };
  if (!bundle.groups?.length) return { nextMap, nextSelection };
  const members = bundle.groups.map((_, place) => Object.fromEntries(OBJECT_LISTS.map(([kind]) =>
    [kind, nextSelection[kind].filter((_, i) => bundle[kind][i].group === place)])) as unknown as EditorSelection);
  return { nextMap: withNewGroups(nextMap, bundle.groups, members), nextSelection };
}

export function duplicateSelection(
  map: PmsMapData,
  sel: EditorSelection,
  offsetX = 16,
  offsetY = 16
): { nextMap: PmsMapData; nextSelection: EditorSelection } | null {
  const extracted = extractSelectionBundle(map, sel);
  if (!extracted) return null;
  const cx = (extracted.bounds.left + extracted.bounds.right) * 0.5 + offsetX;
  const cy = (extracted.bounds.top + extracted.bounds.bottom) * 0.5 + offsetY;
  return insertElementBundle(map, extracted.bundle, extracted.bounds, cx, cy);
}

export type PropDrawOrderDirection = 'front' | 'back' | 'forward' | 'backward';

export function reorderSelectedProps(
  map: PmsMapData,
  selectedProps: ReadonlyArray<number>,
  direction: PropDrawOrderDirection
): { nextMap: PmsMapData; nextSelectedProps: number[] } {
  const selSet = new Set(selectedProps.filter((i) => i >= 0 && i < map.props.length));
  if (selSet.size === 0 || map.props.length <= 1) {
    return { nextMap: map, nextSelectedProps: [...selSet] };
  }

  const tagged = map.props.map((prop, origIdx) => ({ prop, selected: selSet.has(origIdx) }));

  if (direction === 'front') {
    const unselected = tagged.filter((t) => !t.selected);
    const selected = tagged.filter((t) => t.selected);
    tagged.splice(0, tagged.length, ...unselected, ...selected);
  } else if (direction === 'back') {
    const selected = tagged.filter((t) => t.selected);
    const unselected = tagged.filter((t) => !t.selected);
    tagged.splice(0, tagged.length, ...selected, ...unselected);
  } else if (direction === 'forward') {
    for (let i = tagged.length - 2; i >= 0; i--) {
      if (tagged[i].selected && !tagged[i + 1].selected) {
        const tmp = tagged[i];
        tagged[i] = tagged[i + 1];
        tagged[i + 1] = tmp;
      }
    }
  } else if (direction === 'backward') {
    for (let i = 1; i < tagged.length; i++) {
      if (tagged[i].selected && !tagged[i - 1].selected) {
        const tmp = tagged[i];
        tagged[i] = tagged[i - 1];
        tagged[i - 1] = tmp;
      }
    }
  }

  const nextSelectedProps: number[] = [];
  const nextProps = tagged.map((item, idx) => {
    if (item.selected) nextSelectedProps.push(idx);
    return item.prop.index === idx ? item.prop : { ...item.prop, index: idx };
  });

  return {
    nextMap: { ...map, props: nextProps },
    nextSelectedProps,
  };
}

/**
 * Moves the selected polygons to the end (drawn last = on top), the start, or one step. Later polygons are drawn
 * over earlier ones in Soldat. The selection follows the polygons.
 */
export function reorderSelectedPolygons(
  map: PmsMapData,
  selected: ReadonlyArray<number>,
  direction: PropDrawOrderDirection
): { nextMap: PmsMapData; nextSelected: number[] } {
  const selSet = new Set(selected.filter((i) => i >= 0 && i < map.polygons.length));
  if (selSet.size === 0 || map.polygons.length <= 1) return { nextMap: map, nextSelected: [...selSet] };
  const tagged = map.polygons.map((poly, i) => ({ poly, selected: selSet.has(i) }));
  if (direction === 'front') {
    tagged.splice(0, tagged.length, ...tagged.filter((x) => !x.selected), ...tagged.filter((x) => x.selected));
  } else if (direction === 'back') {
    tagged.splice(0, tagged.length, ...tagged.filter((x) => x.selected), ...tagged.filter((x) => !x.selected));
  } else if (direction === 'forward') {
    for (let i = tagged.length - 2; i >= 0; i--) {
      if (tagged[i].selected && !tagged[i + 1].selected) [tagged[i], tagged[i + 1]] = [tagged[i + 1], tagged[i]];
    }
  } else {
    for (let i = 1; i < tagged.length; i++) {
      if (tagged[i].selected && !tagged[i - 1].selected) [tagged[i], tagged[i - 1]] = [tagged[i - 1], tagged[i]];
    }
  }
  const nextSelected: number[] = [];
  tagged.forEach((x, i) => x.selected && nextSelected.push(i));
  return { nextMap: { ...map, polygons: tagged.map((x) => x.poly) }, nextSelected };
}

/** Which objects a bulk selection may take (visible and unlocked layers); everything when omitted */
export interface SelectableFilter {
  polygon: (index: number) => boolean;
  prop: (index: number) => boolean;
  spawn: (index: number) => boolean;
  collider: (index: number) => boolean;
  waypoint: (index: number) => boolean;
}

/**
 * Everything of the same kind as the selection: sceneries with the same image, polygons of the same type,
 * spawns of the same type, waypoints of the same path, and all colliders.
 */
export function selectSimilarObjects(
  map: PmsMapData,
  sel: EditorSelection,
  can?: SelectableFilter
): EditorSelection {
  const out = emptySelection();
  if (sel.props.length > 0) {
    const names = new Set(sel.props.map(i => map.scenery[(map.props[i]?.style ?? 0) - 1]?.filename).filter(Boolean));
    map.props.forEach((p, i) => {
      if (isPropRenderable(p, map.scenery.length) && names.has(map.scenery[p.style - 1].filename) && (can?.prop(i) ?? true)) {
        out.props.push(i);
      }
    });
  }
  const polyIdx = [...sel.polygons, ...sel.vertices.map((v) => v.polyIndex)];
  if (polyIdx.length > 0) {
    const types = new Set(polyIdx.map((i) => map.polygons[i]?.polyType));
    map.polygons.forEach((p, i) => types.has(p.polyType) && (can?.polygon(i) ?? true) && out.polygons.push(i));
  }
  if (sel.spawns.length > 0) {
    const teams = new Set(sel.spawns.map((i) => map.spawnpoints[i]?.team));
    map.spawnpoints.forEach((s, i) => teams.has(s.team) && (can?.spawn(i) ?? true) && out.spawns.push(i));
  }
  if (sel.colliders.length > 0) out.colliders = map.colliders.map((_, i) => i).filter((i) => can?.collider(i) ?? true);
  if (sel.waypoints.length > 0) {
    const paths = new Set(sel.waypoints.map((i) => map.waypoints[i]?.pathNum));
    map.waypoints.forEach((w, i) => paths.has(w.pathNum) && (can?.waypoint(i) ?? true) && out.waypoints.push(i));
  }
  return out;
}

/** Every object of the kinds present in the selection that is not selected yet (vertices count as polygons) */
export function invertSelection(map: PmsMapData, sel: EditorSelection, can?: SelectableFilter): EditorSelection {
  const flip = (count: number, chosen: ReadonlyArray<number>, allowed?: (i: number) => boolean) => {
    const s = new Set(chosen);
    const out: number[] = [];
    for (let i = 0; i < count; i++) if (!s.has(i) && (allowed?.(i) ?? true)) out.push(i);
    return out;
  };
  const polys = [...sel.polygons, ...sel.vertices.map((v) => v.polyIndex)];
  const all = isSelectionEmpty(sel);
  return {
    polygons: all || polys.length > 0 ? flip(map.polygons.length, polys, can?.polygon) : [],
    vertices: [],
    props: all || sel.props.length > 0 ? flip(map.props.length, sel.props, can?.prop) : [],
    spawns: all || sel.spawns.length > 0 ? flip(map.spawnpoints.length, sel.spawns, can?.spawn) : [],
    colliders: all || sel.colliders.length > 0 ? flip(map.colliders.length, sel.colliders, can?.collider) : [],
    waypoints: all || sel.waypoints.length > 0 ? flip(map.waypoints.length, sel.waypoints, can?.waypoint) : [],
  };
}

export function toggleWaypointConnection(
  map: PmsMapData,
  fromZeroIdx: number,
  toZeroIdx: number,
  bidirectional = false
): PmsMapData {
  if (
    fromZeroIdx < 0 ||
    fromZeroIdx >= map.waypoints.length ||
    toZeroIdx < 0 ||
    toZeroIdx >= map.waypoints.length ||
    fromZeroIdx === toZeroIdx
  ) {
    return map;
  }

  const from = map.waypoints[fromZeroIdx], to = map.waypoints[toZeroIdx];
  const add = !from.connections.includes(toZeroIdx + 1);
  const hasReverse = to.connections.includes(fromZeroIdx + 1);
  // A full endpoint must not turn an attempted two-way addition into a removal or a one-way link.
  if (add && (from.connections.length >= 20 || (bidirectional && !hasReverse && to.connections.length >= 20))) return map;
  const nextWaypoints = [...map.waypoints];
  const setLink = (srcIdx: number, dstOneBased: number) => {
    const wp = nextWaypoints[srcIdx];
    const nextConns = add ? [...wp.connections, dstOneBased] : wp.connections.filter(c => c !== dstOneBased);
    const { raw: _raw, ...rest } = wp;
    nextWaypoints[srcIdx] = { ...rest, connections: nextConns };
  };
  setLink(fromZeroIdx, toZeroIdx + 1);
  if (bidirectional && hasReverse !== add) setLink(toZeroIdx, fromZeroIdx + 1);
  return { ...map, waypoints: nextWaypoints };
}

export function updateMapHeader(
  map: PmsMapData,
  patch: Partial<{
    mapName: string;
    texture: string;
    bgColorTop: RgbaColor;
    bgColorBtm: RgbaColor;
    startJet: number;
    grenadePacks: number;
    medikits: number;
    weather: number;
    steps: number;
  }>
): PmsMapData {
  const nextJet =
    patch.startJet !== undefined ? Math.max(0, Math.round(patch.startJet)) : map.startJet;
  const next: PmsMapData = {
    ...map,
    ...(patch.mapName !== undefined ? { mapName: patch.mapName.slice(0, 38) } : {}),
    ...(patch.texture !== undefined ? { texture: patch.texture.slice(0, 24) } : {}),
    ...(patch.bgColorTop !== undefined ? { bgColorTop: { ...patch.bgColorTop } } : {}),
    ...(patch.bgColorBtm !== undefined ? { bgColorBtm: { ...patch.bgColorBtm } } : {}),
    // The in-game jet value is derived only when the jet amount is set, so other header edits keep the file's byte
    ...(patch.startJet !== undefined ? { startJet: nextJet, startJetGame: Math.floor((119 * nextJet) / 100) } : {}),
    ...(patch.grenadePacks !== undefined
      ? { grenadePacks: Math.max(0, Math.min(12, Math.round(patch.grenadePacks))) }
      : {}),
    ...(patch.medikits !== undefined
      ? { medikits: Math.max(0, Math.min(12, Math.round(patch.medikits))) }
      : {}),
    ...(patch.weather !== undefined
      ? { weather: Math.max(0, Math.min(3, Math.round(patch.weather))) }
      : {}),
    ...(patch.steps !== undefined
      ? { steps: Math.max(0, Math.min(2, Math.round(patch.steps))) }
      : {}),
  };
  const sameColor = (a: RgbaColor, b: RgbaColor) => a.r === b.r && a.g === b.g && a.b === b.b && a.a === b.a;
  // Picking the value that is already set (the texture in use, an equal jet preset) is not an edit
  const unchanged = next.mapName === map.mapName && next.texture === map.texture &&
    sameColor(next.bgColorTop, map.bgColorTop) && sameColor(next.bgColorBtm, map.bgColorBtm) &&
    next.startJet === map.startJet && next.startJetGame === map.startJetGame && next.grenadePacks === map.grenadePacks &&
    next.medikits === map.medikits && next.weather === map.weather && next.steps === map.steps;
  return unchanged ? map : next;
}

/** Prop origins of a history step whose before and/or after map was replaced by the compacted saved map */
function followOrigins(origins: number[], beforeSaved: boolean, afterSaved: boolean, slots: Map<number, number>): number[] {
  const values = beforeSaved ? origins.map((o) => (o >= 0 ? slots.get(o) ?? -1 : -1)) : origins;
  if (!afterSaved) return values;
  const out: number[] = [];
  values.forEach((o, i) => { const k = slots.get(i); if (k !== undefined) out[k] = o; });
  return out;
}

/**
 * Old prop slot -> slot in the saved map, when saving compacted the props (prepareMapForSave keeps exactly the drawn
 * placements, in order). Null when the props were kept as they are, or the saved list is not that compaction.
 */
function savedPropSlots(from: PmsMapData, to: PmsMapData): Map<number, number> | null {
  if (from.props === to.props) return null;
  const slots = new Map<number, number>();
  from.props.forEach((p, i) => { if (isPropRenderable(p, from.scenery.length)) slots.set(i, slots.size); });
  return slots.size === to.props.length ? slots : null;
}

/** Where each prop was before a step, when `ids` say where it was in the result of that step so far. */
function sinceStart(step: EditorHistoryEntry, ids: number[]): number[] {
  const start = followProps(step.beforeMap.props.map((_, i) => i), step);
  return ids.map((id) => (id < 0 ? -1 : start[id] ?? -1));
}

/**
 * The open map with its history: every step keeps the whole map before and after it. The unchanged parts are shared.
 */
export class EditorDocument {
  private nextEntryId = 1;
  private current!: EditorDocumentSnapshot;
  private get state(): EditorDocumentSnapshot {
    return this.current;
  }
  private set state(next: EditorDocumentSnapshot) {
    const { map, selection, openGroup } = next;
    const left = openGroup !== null && (!map.editorGroups?.some(({ id, hidden, locked }) => id === openGroup && !hidden && !locked) ||
      OBJECT_LISTS.some(([kind, list]) => selection[kind].some((i) => map[list][i]?.group !== openGroup)));
    this.current = left ? { ...next, openGroup: null } : next;
  }

  constructor(opts: {
    map: PmsMapData;
    sourceMapId?: string | null;
    openedMapId?: string | null;
    sourceBaseName?: string | null;
    initialBaseName?: string;
    mapAiMode?: MapAiMode;
    drawing?: string;
    draftId?: string;
    projectFile?: boolean;
    startDirty?: boolean; // a recovered draft holds work that was never saved
  }) {
    const sourceBaseName = opts.sourceBaseName ?? null;
    const suggestedName =
      opts.initialBaseName ??
      (sourceBaseName ? makeEditedMapName(sourceBaseName, 24) : 'dm_untitled');
    // The id also names this document as a writer when it saves, so two tabs opened in the same millisecond must differ
    const draftId =
      opts.draftId ??
      `draft_${(sourceBaseName || suggestedName).replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40)}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

    this.state = {
      draftId,
      sourceMapId: opts.sourceMapId ?? null,
      openedMapId: opts.openedMapId ?? opts.sourceMapId ?? null,
      mapAiMode: opts.mapAiMode,
      drawing: opts.drawing,
      sourceBaseName,
      currentBaseName: suggestedName,
      projectFile: opts.projectFile === true,
      map: opts.map,
      savedMap: opts.map,
      neverSaved: opts.startDirty === true,
      selection: emptySelection(),
      undoStack: [],
      redoStack: [],
      revision: 0,
      mirror: null,
      openGroup: null,
    };
  }

  public getSnapshot(): EditorDocumentSnapshot {
    return this.state;
  }

  public isDirty(): boolean {
    return hasUnsavedChanges(this.state);
  }

  public isGeometryDirty(): boolean {
    return (
      this.state.map.polygons !== this.state.savedMap.polygons ||
      this.state.map.sectorsDivision !== this.state.savedMap.sectorsDivision ||
      this.state.map.sectorsNum !== this.state.savedMap.sectorsNum
    );
  }

  public isSceneryDirty(): boolean {
    const { map: { props, scenery }, savedMap: saved } = this.state;
    // Joining pictures to a group leaves the scenery of the file as it is
    return scenery !== saved.scenery || (props !== saved.props && !sameContent(props, saved.props, NOT_IN_FILE));
  }

  public canUndo(): boolean {
    return this.state.undoStack.length > 0;
  }

  public canRedo(): boolean {
    return this.state.redoStack.length > 0;
  }

  public removeUnusedScenery() {
    const map=this.state.map;
    const {props,scenery,removedCount}=pruneUnusedScenery({...propsWithScenery(map),scenery:map.scenery});
    const snapshot=removedCount
      ? this.commit({label:'remove_unused_scenery_entries',nextMap:{...map,props,scenery},alone:true})
      : this.state;
    return {snapshot,removedCount};
  }

  /** Turns the editing of both halves on about an axis, or off with null. The map itself does not change. */
  public setMirror(mirror: HalvesMirror | null): EditorDocumentSnapshot {
    this.state = { ...this.state, mirror, revision: this.state.revision + 1 };
    return this.state;
  }

  /** Opens a group, so that a click takes one of its objects, or leaves the open one with null. */
  public setOpenGroup(openGroup: number | null, nextSelection: EditorSelection): EditorDocumentSnapshot {
    const { map, revision } = this.state;
    this.state = { ...this.state, openGroup, selection: sanitizeSelectionForMap(nextSelection, map), revision: revision + 1 };
    return this.state;
  }

  public setSelection(nextSelection: EditorSelection): EditorDocumentSnapshot {
    const clean = sanitizeSelectionForMap(nextSelection, this.state.map);
    this.state = {
      ...this.state,
      selection: clean,
      revision: this.state.revision + 1,
    };
    return this.state;
  }

  /**
   * Commits a map mutation onto the unlimited Undo stack.
   * Continuous pointer drags pass a shared `transactionId` so intermediate frames coalesce into one Undo step.
   * With "Edit both halves" on, the other half gets the same edit; `near` is the place that was edited, and `alone`
   * belongs to an edit that takes care of both halves itself or replaces the whole map. `fromStart` belongs to a drag that
   * computes every frame from the map it started with; a brush, a key or a slider goes on from the last one.
   * `fits` is asked about the map with both halves; when it says no, nothing changes. `closed` tells which counterparts the
   * edit must leave alone.
   */
  public commit(params: {
    label: StepName;
    nextMap: PmsMapData;
    nextSelection?: EditorSelection;
    transactionId?: string;
    fits?: (next: PmsMapData) => boolean;
    closed?: Parameters<typeof editBothHalves>[4];
    near?: { x: number; y: number };
    alone?: boolean;
    fromStart?: boolean;
  }): EditorDocumentSnapshot {
    const last = this.state.undoStack.at(-1);
    // A drag or slider continues the previous step only if nothing else happened in between: same transaction,
    // the map is still that step's result (no undo, redo or other edit) and the selection did not change
    const continued = params.transactionId && last?.transactionId === params.transactionId && last.afterMap === this.state.map ? last : null;
    const top =
      continued &&
      continued.afterMap !== this.state.savedMap &&
      selectionsEqual(continued.afterSelection, this.state.selection) &&
      (GESTURE_TRANSACTION.test(params.transactionId!) || Date.now() - continued.timestamp <= TRANSACTION_MERGE_WINDOW_MS)
        ? continued
        : null;
    if (this.state.openGroup !== null && params.nextSelection) {
      params = { ...params, nextMap: addToGroup(params.nextMap, params.nextSelection, this.state.openGroup) };
    }
    let origins: { base: PmsMapData; ids: number[] } | undefined;
    if (this.state.mirror && !params.alone && params.nextMap !== this.state.map) {
      // What is too much without its images already needs none
      if (params.fits && params.nextMap.polygons.length > this.state.map.polygons.length && !params.fits(params.nextMap)) return this.state;
      const base = continued && params.fromStart ? continued.beforeMap : this.state.map;
      const both = editBothHalves(base, params.nextMap, this.state.mirror, params.near, params.closed);
      if (both) {
        const selection = params.nextSelection ?? this.state.selection;
        const follow = (list: Parameters<typeof both.place>[0], indices: number[]) => indices.map((i) => both.place(list, i));
        // Lessons follow props by slot, and the images stand between the others
        origins = { base, ids: both.propOrigins };
        params = {
          ...params,
          nextMap: both.map,
          nextSelection: {
            polygons: follow('polygons', selection.polygons),
            vertices: selection.vertices.map((v) => ({ ...v, polyIndex: both.place('polygons', v.polyIndex) })),
            props: follow('props', selection.props),
            spawns: follow('spawnpoints', selection.spawns),
            colliders: follow('colliders', selection.colliders),
            waypoints: follow('waypoints', selection.waypoints),
          },
        };
      }
    }
    params = { ...params, nextMap: withoutEmptyGroups(params.nextMap) };
    if (top && sameContent(params.nextMap, top.beforeMap)) {
      // Back where the gesture began: it leaves no step, and the next frame starts a new one
      this.state = {
        ...this.state,
        map: top.beforeMap,
        selection: sanitizeSelectionForMap(params.nextSelection ?? top.beforeSelection, top.beforeMap),
        undoStack: this.state.undoStack.slice(0, -1),
        redoStack: [],
        revision: this.state.revision + 1,
      };
      return this.state;
    }
    // Bringing the front-most object to the front, choosing the layer it is on: nothing to undo and nothing to save
    if (sameContent(params.nextMap, this.state.map)) params = { ...params, nextMap: this.state.map };
    if (params.nextMap === this.state.map) {
      // Nothing changed in the map (e.g. a click that snapped back to the same spot): no history entry
      if (!params.nextSelection || selectionsEqual(params.nextSelection, this.state.selection)) {
        return this.state;
      }
      return this.setSelection(params.nextSelection);
    }
    if (params.fits && !params.fits(params.nextMap)) return this.state;

    const afterSelection = sanitizeSelectionForMap(
      params.nextSelection ?? this.state.selection,
      params.nextMap
    );

    if (top) {
      const updatedTop: EditorHistoryEntry = {
        ...top,
        label: params.label,
        timestamp: Date.now(),
        afterMap: params.nextMap,
        afterSelection,
        propOrigins: origins && (origins.base === top.beforeMap ? origins.ids : sinceStart(top, origins.ids)),
      };
      const nextUndo = [...this.state.undoStack];
      nextUndo[nextUndo.length - 1] = updatedTop;
      this.state = {
        ...this.state,
        map: params.nextMap,
        selection: afterSelection,
        undoStack: nextUndo,
        redoStack: [],
        revision: this.state.revision + 1,
      };
      return this.state;
    }

    const entry: EditorHistoryEntry = {
      id: this.nextEntryId++,
      label: params.label,
      timestamp: Date.now(),
      transactionId: params.transactionId,
      beforeMap: this.state.map,
      afterMap: params.nextMap,
      beforeSelection: cloneSelection(this.state.selection),
      afterSelection,
      ...(origins?.base === this.state.map ? { propOrigins: origins.ids } : {}),
    };

    this.state = {
      ...this.state,
      map: params.nextMap,
      selection: afterSelection,
      undoStack: [...this.state.undoStack, entry],
      redoStack: [],
      revision: this.state.revision + 1,
    };
    return this.state;
  }

  /** Takes back the gesture that is still going on, as if it had never begun: nothing is left to redo. */
  public cancelTransaction(transactionId: string): EditorDocumentSnapshot {
    if (this.state.undoStack.at(-1)?.transactionId !== transactionId) return this.state;
    this.undo();
    this.state = { ...this.state, redoStack: this.state.redoStack.slice(0, -1) };
    return this.state;
  }

  public undo(): EditorDocumentSnapshot {
    if (this.state.undoStack.length === 0) return this.state;
    const nextUndo = [...this.state.undoStack];
    const popped = nextUndo.pop()!;
    this.state = {
      ...this.state,
      map: popped.beforeMap,
      selection: sanitizeSelectionForMap(popped.beforeSelection, popped.beforeMap),
      undoStack: nextUndo,
      redoStack: [...this.state.redoStack, popped],
      revision: this.state.revision + 1,
    };
    return this.state;
  }

  public redo(): EditorDocumentSnapshot {
    if (this.state.redoStack.length === 0) return this.state;
    const nextRedo = [...this.state.redoStack];
    const popped = nextRedo.pop()!;
    this.state = {
      ...this.state,
      map: popped.afterMap,
      selection: sanitizeSelectionForMap(popped.afterSelection, popped.afterMap),
      undoStack: [...this.state.undoStack, popped],
      redoStack: nextRedo,
      revision: this.state.revision + 1,
    };
    return this.state;
  }

  /**
   * Jumps to a target undo depth (`0` = initial opened state, `undoStack.length` = current state,
   * up to `undoStack.length + redoStack.length` = end of redo chain).
   */
  public jumpToHistoryDepth(targetUndoCount: number): EditorDocumentSnapshot {
    const timeline = [...this.state.undoStack, ...[...this.state.redoStack].reverse()];
    const clamped = Math.max(0, Math.min(timeline.length, Math.floor(targetUndoCount)));
    if (clamped === this.state.undoStack.length) return this.state;

    const nextMap =
      clamped === 0 ? timeline[0].beforeMap : timeline[clamped - 1].afterMap;
    const nextSel =
      clamped === 0 ? timeline[0].beforeSelection : timeline[clamped - 1].afterSelection;

    const nextUndo = timeline.slice(0, clamped);
    const nextRedo = timeline.slice(clamped).reverse();

    this.state = {
      ...this.state,
      map: nextMap,
      selection: sanitizeSelectionForMap(nextSel, nextMap),
      undoStack: nextUndo,
      redoStack: nextRedo,
      revision: this.state.revision + 1,
    };
    return this.state;
  }

  public markSaved(
    savedMap: PmsMapData,
    savedBaseName: string,
    newMapId?: string | null,
    savedFromMap?: PmsMapData,
    format: 'pms' | 'project' = 'pms'
  ): EditorDocumentSnapshot {
    const source = savedFromMap ?? this.state.map;
    // A game export is independent of the editable file and its recovery baseline.
    if (format === 'pms' && isEditableProject({ projectFile: this.state.projectFile, map: source })) return this.state;
    if (source !== savedMap) savedAs.set(source, savedMap);

    const fileIdentity = format === 'project' ? {
      projectFile: true, currentBaseName: savedBaseName,
    } : {
      currentBaseName: savedBaseName, sourceMapId: newMapId ?? this.state.sourceMapId,
    };
    // The save may finish after another edit or while a redo is available. Replace
    // every reference to the saved revision so returning to it also clears dirty.
    // Saving edited scenery drops placements the game never draws, so later prop slots move up: selections made on
    // the unsaved revision follow their props instead of landing on whatever now has the old number
    const slots = savedPropSlots(source, savedMap);
    const follow = (sel: EditorSelection) => slots ? { ...sel, props: sel.props.flatMap(i => slots.has(i) ? [slots.get(i)!] : []) } : sel;
    const updateHistory = (entries: EditorHistoryEntry[]) => source === savedMap ? entries : entries.map(entry => {
      if (entry.beforeMap !== source && entry.afterMap !== source) return entry;
      // From the shorter list alone a moved prop would look like a deleted one: note first where each came from
      const origins = slots && (entry.propOrigins ?? followProps(entry.beforeMap.props.map((_, i) => i), entry));
      return {
        ...entry,
        beforeMap: entry.beforeMap === source ? savedMap : entry.beforeMap,
        afterMap: entry.afterMap === source ? savedMap : entry.afterMap,
        beforeSelection: entry.beforeMap === source ? follow(entry.beforeSelection) : entry.beforeSelection,
        afterSelection: entry.afterMap === source ? follow(entry.afterSelection) : entry.afterSelection,
        propOrigins: origins ? followOrigins(origins, entry.beforeMap === source, entry.afterMap === source, slots) : entry.propOrigins,
      };
    });
    const map = this.state.map === source ? savedMap : this.state.map;
    this.state = {
      ...this.state, ...fileIdentity, map, savedMap, neverSaved: false,
      selection: map === savedMap ? sanitizeSelectionForMap(follow(this.state.selection), map) : this.state.selection,
      undoStack: updateHistory(this.state.undoStack),
      redoStack: updateHistory(this.state.redoStack),
      revision: this.state.revision + 1,
    };
    return this.state;
  }
}
