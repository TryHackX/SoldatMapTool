import {
  checkSoldatMapLimits,
  computePropCorners,
  currentDosTimestamp,
  isBottomless,
  isPropRenderable,
  MapBounds,
  mapLimitCounts,
  MapLimitViolation,
  PmsBounds,
  PmsCollider,
  PmsMapData,
  PmsPolygon,
  PmsProp,
  PmsSceneryDef,
  PmsSpawnpoint,
  PmsVec3,
  PmsVertex,
  PmsWaypoint,
  polygonCollisionMatchesRaw,
  registerSectorTable,
  sectorTableUsable,
  sectorTablePolygons,
  SOLDAT_MAP_LIMITS,
  worsenedMapLimits,
} from './pmsParser';
import { flipsX, flipsY, imagePoint, type MirrorAxis } from './mirrorAxis';
import { RgbaColor } from './soldatConstants';
import { patchPropFields } from './sceneryDependencies';

import { pointInTriInclusive, polygonSignedArea2, segmentsIntersect, triangleCentre } from './polygonGeometry';
export { earClipTriangulate, polygonSignedArea2, segmentsIntersect } from './polygonGeometry';

/**
 * Computes the inward unit perpendicular for CW edge (va -> vb) scaled by `mult`, with `z = 1`.
 * Verified across 657,766 real PMS edges: OpenSoldat subtracts `perp` to push colliding entities outward,
 * so the stored normal points inward `(-dy / len, dx / len) * mult` in Y-down CW winding.
 */
function computeEdgeNormal(
  va: { x: number; y: number },
  vb: { x: number; y: number },
  mult = 1
): PmsVec3 {
  const dx = vb.x - va.x;
  const dy = vb.y - va.y;
  const len = Math.hypot(dx, dy);
  const safeMult = Number.isFinite(mult) ? mult : 1;
  if (!Number.isFinite(len) || len < 1e-7) {
    return { x: 0, y: -safeMult, z: 1 };
  }
  return {
    x: (-dy / len) * safeMult,
    y: (dx / len) * safeMult,
    z: 1,
  };
}

/**
 * Computes the three edge perpendiculars for a polygon.
 * Only `polyType === 18` (BOUNCY) scales normal magnitude by `bounciness`; all other polygon types use magnitude 1.
 */
export function computePolygonNormals(poly: Pick<PmsPolygon, 'vertices' | 'polyType' | 'bounciness'>): {
  normals: [PmsVec3, PmsVec3, PmsVec3];
  bounciness: number;
} {
  const mult =
    poly.polyType === 18
      ? Number.isFinite(poly.bounciness) && poly.bounciness > 0
        ? poly.bounciness
        : 1
      : 1;
  const [v0, v1, v2] = poly.vertices;
  // Normals point into the triangle whatever its winding: the game tests a point against each edge with them
  // (PointInPolyEdges), so a counter-clockwise triangle with inward normals still collides like a clockwise one
  const inward = polygonSignedArea2(v0, v1, v2) < 0 ? -mult : mult;
  return {
    normals: [
      computeEdgeNormal(v0, v1, inward),
      computeEdgeNormal(v1, v2, inward),
      computeEdgeNormal(v2, v0, inward),
    ],
    bounciness: mult,
  };
}

/**
 * True when the stored normals point into the triangle for every edge (what the game's collision test needs).
 * Outward normals make the polygon non-solid in game whatever its type.
 */
export function hasInwardNormals(poly: Pick<PmsPolygon, 'vertices' | 'normals'>): boolean {
  const centre = triangleCentre(poly.vertices);
  for (let k = 0; k < 3; k++) {
    const v = poly.vertices[k];
    const n = poly.normals[k];
    if (n.x * (centre.x - v.x) + n.y * (centre.y - v.y) < -1e-6) return false;
  }
  return true;
}

function normalizeVertex(v: PmsVertex): PmsVertex {
  return {
    x: Number.isFinite(v.x) ? v.x : 0,
    y: Number.isFinite(v.y) ? v.y : 0,
    z: 1,
    rhw: 1,
    color: {
      r: Math.max(0, Math.min(255, Math.round(v.color?.r ?? 255))),
      g: Math.max(0, Math.min(255, Math.round(v.color?.g ?? 255))),
      b: Math.max(0, Math.min(255, Math.round(v.color?.b ?? 255))),
      a: Math.max(0, Math.min(255, Math.round(v.color?.a ?? 255))),
    },
    u: Number.isFinite(v.u) ? v.u : 0,
    v: Number.isFinite(v.v) ? v.v : 0,
  };
}

/**
 * Ensures vertices have `z = 1, rhw = 1`, optionally flips CCW triangles to CW, and recomputes edge normals.
 * Strips `raw` because the polygon geometry/type was rebuilt.
 */
export function rebuildPolygonGeometry(
  poly: PmsPolygon,
  options?: { enforceCw?: boolean }
): PmsPolygon {
  const enforceCw = options?.enforceCw !== false;
  let v0 = normalizeVertex(poly.vertices[0]);
  let v1 = normalizeVertex(poly.vertices[1]);
  let v2 = normalizeVertex(poly.vertices[2]);

  if (enforceCw && polygonSignedArea2(v0, v1, v2) < 0) {
    const tmp = v1;
    v1 = v2;
    v2 = tmp;
  }

  const vertices: [PmsVertex, PmsVertex, PmsVertex] = [v0, v1, v2];
  const { normals, bounciness } = computePolygonNormals({
    vertices,
    polyType: poly.polyType,
    bounciness: poly.bounciness,
  });

  return {
    vertices,
    normals,
    polyType: poly.polyType,
    bounciness,
    ...(poly.group !== undefined && { group: poly.group }),
  };
}

export function triangleOverlapsBox(
  v0: { x: number; y: number },
  v1: { x: number; y: number },
  v2: { x: number; y: number },
  left: number,
  top: number,
  right: number,
  bottom: number
): boolean {
  // Fast AABB reject
  const minX = Math.min(v0.x, v1.x, v2.x);
  const maxX = Math.max(v0.x, v1.x, v2.x);
  const minY = Math.min(v0.y, v1.y, v2.y);
  const maxY = Math.max(v0.y, v1.y, v2.y);
  if (maxX < left || minX > right || maxY < top || minY > bottom) return false;

  // 1. Any triangle vertex inside box
  for (const v of [v0, v1, v2]) {
    if (v.x >= left && v.x <= right && v.y >= top && v.y <= bottom) return true;
  }

  // 2. Box centre or corners inside triangle (prevents hollow giant triangles in sectors!)
  const cx = (left + right) * 0.5;
  const cy = (top + bottom) * 0.5;
  if (
    pointInTriInclusive(cx, cy, v0, v1, v2) ||
    pointInTriInclusive(left, top, v0, v1, v2) ||
    pointInTriInclusive(right, top, v0, v1, v2) ||
    pointInTriInclusive(right, bottom, v0, v1, v2) ||
    pointInTriInclusive(left, bottom, v0, v1, v2)
  ) {
    return true;
  }

  // 3. Any triangle edge intersects any of the 4 box edges
  const triEdges: Array<[{ x: number; y: number }, { x: number; y: number }]> = [
    [v0, v1],
    [v1, v2],
    [v2, v0],
  ];
  for (const [a, b] of triEdges) {
    if (
      segmentsIntersect(a.x, a.y, b.x, b.y, left, top, right, top) ||
      segmentsIntersect(a.x, a.y, b.x, b.y, right, top, right, bottom) ||
      segmentsIntersect(a.x, a.y, b.x, b.y, right, bottom, left, bottom) ||
      segmentsIntersect(a.x, a.y, b.x, b.y, left, bottom, left, top)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Compiles the 51x51 (`sectorsNum = 25`) spatial collision grid expected by Soldat / OpenSoldat.
 * Verified against PolyWorks maps:
 * - `sectorsDivision = max(1, floor((maxAbsCoord + 100) / sectorsNum))` (or 128 when empty)
 * - Excludes `polyType === 3` (`DOESNT_COLLIDE`)
 * - Cell `(kx, ky)` spans `[(kx - 0.5) * div - 1, (kx + 0.5) * div + 1]` in both axes
 * - Includes interior cells of large polygons (fixing MapMaker's classic hollow-polygon bug)
 * - Stores 1-based polygon indices (`Uint16Array`) in X-major order `(kx + n) * side + (ky + n)`.
 */
export function compileMapSectors(
  polygons: PmsPolygon[],
  options?: { sectorsNum?: number; fixedDivision?: number }
): {
  sectorsDivision: number;
  sectorsNum: number;
  sectorsPolys: Uint16Array[];
} {
  const sectorsNum = Math.max(
    1,
    Math.min(SOLDAT_MAP_LIMITS.maxSectorsNum, Math.floor(options?.sectorsNum ?? 25))
  );

  let maxAbs = 0;
  for (const poly of polygons) {
    for (const v of poly.vertices) {
      if (Math.abs(v.x) < 1e6 && Math.abs(v.y) < 1e6) {
        const ax = Math.abs(v.x);
        const ay = Math.abs(v.y);
        if (ax > maxAbs) maxAbs = ax;
        if (ay > maxAbs) maxAbs = ay;
      }
    }
  }

  const sectorsDivision =
    options?.fixedDivision && options.fixedDivision > 0
      ? Math.max(1, Math.round(options.fixedDivision))
      : polygons.length === 0
      ? 128
      : Math.max(1, Math.floor((maxAbs + 100) / sectorsNum));

  const side = 2 * sectorsNum + 1;
  const buckets: number[][] = Array.from({ length: side * side }, () => []);
  const half = sectorsDivision * 0.5;
  const pad = 1; // PolyWorks 1-unit cell border padding

  for (let i = 0; i < polygons.length; i++) {
    const poly = polygons[i];
    if (poly.polyType === 3) continue; // DOESNT_COLLIDE is never inserted into sectors
    const [v0, v1, v2] = poly.vertices;
    if (
      Math.abs(v0.x) >= 1e6 ||
      Math.abs(v0.y) >= 1e6 ||
      Math.abs(v1.x) >= 1e6 ||
      Math.abs(v1.y) >= 1e6 ||
      Math.abs(v2.x) >= 1e6 ||
      Math.abs(v2.y) >= 1e6
    ) {
      continue;
    }

    const minX = Math.min(v0.x, v1.x, v2.x);
    const maxX = Math.max(v0.x, v1.x, v2.x);
    const minY = Math.min(v0.y, v1.y, v2.y);
    const maxY = Math.max(v0.y, v1.y, v2.y);

    const kxMin = Math.max(-sectorsNum, Math.floor((minX - pad) / sectorsDivision - 0.5));
    const kxMax = Math.min(sectorsNum, Math.ceil((maxX + pad) / sectorsDivision + 0.5));
    const kyMin = Math.max(-sectorsNum, Math.floor((minY - pad) / sectorsDivision - 0.5));
    const kyMax = Math.min(sectorsNum, Math.ceil((maxY + pad) / sectorsDivision + 0.5));

    const polyOneBased = i + 1;
    for (let kx = kxMin; kx <= kxMax; kx++) {
      const left = kx * sectorsDivision - half - pad;
      const right = kx * sectorsDivision + half + pad;
      const colOffset = (kx + sectorsNum) * side;
      for (let ky = kyMin; ky <= kyMax; ky++) {
        const top = ky * sectorsDivision - half - pad;
        const bottom = ky * sectorsDivision + half + pad;
        if (triangleOverlapsBox(v0, v1, v2, left, top, right, bottom)) {
          buckets[colOffset + (ky + sectorsNum)].push(polyOneBased);
        }
      }
    }
  }

  const sectorsPolys = buckets.map((b) => Uint16Array.from(b));
  registerSectorTable(sectorsPolys, polygons);
  return {
    sectorsDivision,
    sectorsNum,
    sectorsPolys,
  };
}

export function computeMapBounds(map: {
  polygons: PmsPolygon[];
  props: PmsProp[];
  scenery: PmsSceneryDef[];
  spawnpoints: PmsSpawnpoint[];
}): { polyBounds: PmsBounds; fullBounds: PmsBounds } {
  const bounds = new MapBounds();
  for (const { vertices } of map.polygons) for (let i = 0; i < 3; i++) bounds.vertex(vertices[i].x, vertices[i].y);
  const polyBounds = bounds.box();
  for (const p of map.props) if (isPropRenderable(p, map.scenery.length)) bounds.prop(p);
  for (const sp of map.spawnpoints) {
    if (sp.active && Math.abs(sp.x) < 2000000 && Math.abs(sp.y) < 2000000) bounds.spawn(sp.x, sp.y);
  }
  return { polyBounds, fullBounds: bounds.box() };
}

/**
 * Ensures the scenery definition table has no duplicate filenames and no unused entries,
 * remapping every active prop's 1-based `style` index cleanly. Inactive props are dropped.
 */
export function compactSceneryTable(
  props: PmsProp[],
  scenery: PmsSceneryDef[]
): { props: PmsProp[]; scenery: PmsSceneryDef[] } {
  const keptScenery: PmsSceneryDef[] = [];
  const styleByFilename = new Map<string, number>();
  const oldStyleToNewStyle = new Map<number, number>();
  const usedCounts = new Map<number, number>();

  // Walk props in draw order, keeping only scenery definitions actually referenced by valid props
  const nextProps: PmsProp[] = [];
  for (let i = 0; i < props.length; i++) {
    const p = props[i];
    if (!isPropRenderable(p, scenery.length)) continue;

    let mappedStyle = oldStyleToNewStyle.get(p.style);
    if (!mappedStyle) {
      const origDef = scenery[p.style - 1];
      // A Linux package may contain two different images called Crate.PNG and crate.png.
      // The editor has no image hashes to prove those definitions refer to the same content.
      const existing = styleByFilename.get(origDef.filename);
      if (existing) {
        mappedStyle = existing;
      } else {
        mappedStyle = keptScenery.length + 1;
        styleByFilename.set(origDef.filename, mappedStyle);
        keptScenery.push({
          ...origDef,
          index: mappedStyle,
          usedCount: 0,
        });
      }
      oldStyleToNewStyle.set(p.style, mappedStyle);
    }

    usedCounts.set(mappedStyle, (usedCounts.get(mappedStyle) ?? 0) + 1);
    nextProps.push(
      p.style === mappedStyle && p.index === nextProps.length
        ? p
        : { ...(p.style === mappedStyle ? p : patchPropFields(p, {style:mappedStyle})), index: nextProps.length }
    );
  }

  return {
    props: nextProps,
    scenery: keptScenery.map((s) => ({ ...s, usedCount: usedCounts.get(s.index) ?? 0 })),
  };
}

/**
 * Finds an existing 1-based style by its exact filename, or appends the requested spelling.
 */
export function ensureSceneryEntry(
  scenery: PmsSceneryDef[],
  filename: string,
  date?: number
): { scenery: PmsSceneryDef[]; style: number } {
  const clean = filename.trim().replace(/\\/g, '/');
  for (let i = 0; i < scenery.length; i++) {
    if (scenery[i].filename.replace(/\\/g, '/') === clean) {
      return { scenery, style: i + 1 };
    }
  }
  const style = scenery.length + 1;
  const nextScenery = [
    ...scenery,
    {
      index: style,
      filename: clean,
      date: date ?? currentDosTimestamp(),
      usedCount: 0,
    },
  ];
  return { scenery: nextScenery, style };
}

/** The name under which a map lists this picture already, whatever its letter case; without one the name as it is. */
export function listedSceneryName(scenery: readonly PmsSceneryDef[], filename: string): string {
  const key = (name: string) => name.trim().replace(/\\/g, '/').toLowerCase(), wanted = key(filename);
  return scenery.some((entry) => entry.filename === filename) ? filename : scenery.find((entry) => key(entry.filename) === wanted)?.filename ?? filename;
}

/**
 * Deletes waypoints by 0-based array index and remaps all remaining 1-based `index`, `id`, and `connections`.
 */
export function reindexWaypointsAfterDelete(
  waypoints: PmsWaypoint[],
  deletedZeroBasedIndices: Iterable<number>
): PmsWaypoint[] {
  const deleted = new Set<number>(deletedZeroBasedIndices);
  if (deleted.size === 0) return waypoints;
  const kept: number[] = [];
  for (let i = 0; i < waypoints.length; i++) if (!deleted.has(i)) kept.push(i);
  return keepWaypointSlots(waypoints, kept);
}

/**
 * Keeps the given old 0-based slots, in that order. A link names a 1-based slot (the bot AI looks waypoints up by
 * slot, never by the stored id), so each link follows its destination to the new slot, and a link to a dropped slot
 * goes. Repeated links stay: the AI picks among them, so a repeat is a weight.
 */
export function keepWaypointSlots(waypoints: PmsWaypoint[], keptZeroBased: readonly number[]): PmsWaypoint[] {
  const oldOneBasedToNew = new Map<number, number>(keptZeroBased.map((old, k) => [old + 1, k + 1]));
  return keptZeroBased.map((old, idx) => {
    const wp = waypoints[old];
    const newOneBased = idx + 1;
    const nextConns: number[] = [];
    for (const c of wp.connections) {
      const mapped = oldOneBasedToNew.get(c);
      if (mapped) nextConns.push(mapped);
    }
    const unchanged =
      wp.index === newOneBased &&
      wp.id === newOneBased &&
      nextConns.length === wp.connections.length &&
      nextConns.every((v, k) => v === wp.connections[k]);

    if (unchanged) return wp;
    const { raw: _raw, ...rest } = wp;
    return {
      ...rest,
      index: newOneBased,
      id: newOneBased,
      connections: nextConns.slice(0, 20),
    };
  });
}

export function computeWorldAlignedUv(x: number, y: number, texWidth = 128, texHeight = 128): { u: number; v: number } {
  return { u: x / Math.max(1, texWidth), v: y / Math.max(1, texHeight) };
}

export function createPolygonFromPoints(
  pts: [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }],
  options?: {
    polyType?: number;
    bounciness?: number;
    color?: RgbaColor;
    texWidth?: number;
    texHeight?: number;
  }
): PmsPolygon {
  const color = options?.color ?? { r: 255, g: 255, b: 255, a: 255 };
  const tw = options?.texWidth ?? 128;
  const th = options?.texHeight ?? 128;
  const makeVert = (pt: { x: number; y: number }): PmsVertex => {
    const uv = computeWorldAlignedUv(pt.x, pt.y, tw, th);
    return {
      x: pt.x,
      y: pt.y,
      z: 1,
      rhw: 1,
      color: { ...color },
      u: uv.u,
      v: uv.v,
    };
  };
  return rebuildPolygonGeometry(
    {
      vertices: [makeVert(pts[0]), makeVert(pts[1]), makeVert(pts[2])],
      normals: [
        { x: 0, y: -1, z: 1 },
        { x: 0, y: -1, z: 1 },
        { x: 0, y: -1, z: 1 },
      ],
      polyType: options?.polyType ?? 0,
      bounciness: options?.bounciness ?? 1,
    },
    { enforceCw: true }
  );
}

/**
 * Splits a triangle along edge `edgeIndex` (`0` = v0->v1, `1` = v1->v2, `2` = v2->v0) at `splitPt`,
 * interpolating vertex color & UV. When `splitSharedAdjacents` is true (default), any neighboring
 * triangle sharing the exact same edge endpoints is also split at `splitPt` to avoid T-junction cracks.
 */
export function splitPolygonEdge(
  polygons: ReadonlyArray<PmsPolygon>,
  polyIndex: number,
  edgeIndex: 0 | 1 | 2,
  splitPt: { x: number; y: number },
  options?: { splitSharedAdjacents?: boolean }
): PmsPolygon[] {
  const target = polygons[polyIndex];
  if (!target) return [...polygons];

  const vARef = target.vertices[edgeIndex];
  const vBRef = target.vertices[((edgeIndex + 1) % 3) as 0 | 1 | 2];
  const splitAdjacents = options?.splitSharedAdjacents !== false;
  const eps = 0.08;

  const samePt = (p: { x: number; y: number }, q: { x: number; y: number }) =>
    Math.abs(p.x - q.x) <= eps && Math.abs(p.y - q.y) <= eps;

  const splitSingle = (poly: PmsPolygon, eIdx: 0 | 1 | 2): [PmsPolygon, PmsPolygon] => {
    const i0 = eIdx;
    const i1 = ((eIdx + 1) % 3) as 0 | 1 | 2;
    const i2 = ((eIdx + 2) % 3) as 0 | 1 | 2;
    const va = poly.vertices[i0];
    const vb = poly.vertices[i1];
    const vc = poly.vertices[i2];
    const len = Math.max(1e-6, Math.hypot(vb.x - va.x, vb.y - va.y));
    const rawT =
      ((splitPt.x - va.x) * (vb.x - va.x) + (splitPt.y - va.y) * (vb.y - va.y)) / (len * len);
    const t = Math.max(0.05, Math.min(0.95, rawT));
    const mx = va.x + (vb.x - va.x) * t;
    const my = va.y + (vb.y - va.y) * t;
    const vm: PmsVertex = {
      x: mx,
      y: my,
      z: 1,
      rhw: 1,
      color: {
        r: Math.round(va.color.r + (vb.color.r - va.color.r) * t),
        g: Math.round(va.color.g + (vb.color.g - va.color.g) * t),
        b: Math.round(va.color.b + (vb.color.b - va.color.b) * t),
        a: Math.round(va.color.a + (vb.color.a - va.color.a) * t),
      },
      u: va.u + (vb.u - va.u) * t,
      v: va.v + (vb.v - va.v) * t,
    };
    const p1 = rebuildPolygonGeometry(
      { ...poly, vertices: [va, vm, vc], raw: undefined },
      { enforceCw: true }
    );
    const p2 = rebuildPolygonGeometry(
      { ...poly, vertices: [vm, vb, vc], raw: undefined },
      { enforceCw: true }
    );
    return [p1, p2];
  };

  const out: PmsPolygon[] = [];
  for (let i = 0; i < polygons.length; i++) {
    const poly = polygons[i];
    if (i === polyIndex) {
      out.push(...splitSingle(poly, edgeIndex));
      continue;
    }
    if (splitAdjacents) {
      let matchedEdge: (0 | 1 | 2) | null = null;
      for (let e = 0 as 0 | 1 | 2; e < 3; e = (e + 1) as 0 | 1 | 2) {
        const p0 = poly.vertices[e];
        const p1 = poly.vertices[((e + 1) % 3) as 0 | 1 | 2];
        if ((samePt(p0, vARef) && samePt(p1, vBRef)) || (samePt(p0, vBRef) && samePt(p1, vARef))) {
          matchedEdge = e;
          break;
        }
      }
      if (matchedEdge !== null) {
        out.push(...splitSingle(poly, matchedEdge));
        continue;
      }
    }
    out.push(poly);
  }
  return out;
}

/**
 * True when both lists hold the same triangles at the same indices (positions and type), i.e. collision sectors
 * built for `baseline` are still valid for `polygons` (colour / texture edits only).
 */
export function hasSameCollisionGeometry(
  polygons: ReadonlyArray<PmsPolygon>,
  baseline: ReadonlyArray<PmsPolygon>
): boolean {
  if (polygons === baseline) return true;
  if (polygons.length !== baseline.length) return false;
  for (let i = 0; i < polygons.length; i++) {
    const p = polygons[i];
    const q = baseline[i];
    if (p === q) continue;
    if (p.polyType !== q.polyType) return false;
    for (let k = 0; k < 3; k++) {
      if (p.vertices[k].x !== q.vertices[k].x || p.vertices[k].y !== q.vertices[k].y) return false;
    }
  }
  return true;
}

/**
 * Prepares a `PmsMapData` document right before `serializePms`:
 * - When `geometryDirty` is false (polygons & sectors untouched), keeps original polygons and sectors verbatim
 *   so non-geometry edits never change a single byte of polygons or collision sectors.
 * - When `geometryDirty` is true, rebuilds the normals of every polygon whose positions, type or
 *   bounciness differ from its file record, and recompiles the sectors unless the triangles still match the
 *   polygons the stored sector table was read or built for (colour / texture-only edits keep it byte for byte).
 * - When `sceneryDirty` is true, deduplicates & compacts the scenery table so there are zero unused/duplicate entries.
 * - Always refreshes `polyBounds`, `fullBounds`, and `startJetGame`.
 */
export function prepareMapForSave(
  map: PmsMapData,
  options?: {
    geometryDirty?: boolean;
    sceneryDirty?: boolean;
  }
): PmsMapData {
  const geometryDirty = Boolean(options?.geometryDirty);
  const sceneryDirty = Boolean(options?.sceneryDirty);

  // Winding is never changed here: a counter-clockwise polygon of an old map that was only recoloured must keep
  // behaving as before in the game. Tools that move geometry make it clockwise, and the checks judge
  // collision by the normals alone.
  const polygons = geometryDirty
    ? map.polygons.map((poly) =>
        polygonCollisionMatchesRaw(poly) ? poly : rebuildPolygonGeometry(poly, { enforceCw: false })
      )
    : map.polygons;

  const sectorOwner = sectorTablePolygons(map.sectorsPolys);
  // A table the game cannot use (a damaged source file) or one without any ground is derived data: it is rebuilt, and
  // the editor's checks say so before saving
  const sectorsStillValid =
    (!geometryDirty || Boolean(sectorOwner && hasSameCollisionGeometry(polygons, sectorOwner))) &&
    sectorTableUsable({ ...map, polygons }) && !isBottomless({ ...map, polygons });
  const sectorInfo = sectorsStillValid
    ? {
        sectorsDivision: map.sectorsDivision,
        sectorsNum: map.sectorsNum,
        sectorsPolys: map.sectorsPolys,
      }
    : compileMapSectors(polygons, { sectorsNum: map.sectorsNum || 25 });

  const propAndScenery = sceneryDirty
    ? compactSceneryTable(map.props, map.scenery)
    : { props: map.props, scenery: map.scenery };

  const bounds = computeMapBounds({
    polygons,
    props: propAndScenery.props,
    scenery: propAndScenery.scenery,
    spawnpoints: map.spawnpoints,
  });

  return {
    ...map,
    startJetGame: Math.floor((119 * (map.startJet || 0)) / 100),
    polygons,
    sectorsDivision: sectorInfo.sectorsDivision,
    sectorsNum: sectorInfo.sectorsNum,
    sectorsPolys: sectorInfo.sectorsPolys,
    props: propAndScenery.props,
    scenery: propAndScenery.scenery,
    polyBounds: bounds.polyBounds,
    fullBounds: bounds.fullBounds,
  };
}

/**
 * The limits of the game an edit newly exceeds, or exceeds by more than before. A map that already breaks one can
 * still be repaired. Unused scenery entries do not count, because saving edited scenery drops them.
 */
export function limitsPassedBy(before: PmsMapData, next: PmsMapData): MapLimitViolation[] {
  if (!checkSoldatMapLimits(mapLimitCounts(next)).length) return [];
  const saved = (map: PmsMapData) => mapLimitCounts({ ...map, ...compactSceneryTable(map.props, map.scenery) });
  return worsenedMapLimits(saved(before), saved(next));
}

// ---------------------------------------------------------------------------
// Horizontal Symmetry & Mirroring (CTF / Symmetric Arena Builder)
// ---------------------------------------------------------------------------

export interface MirrorTargetIndices {
  polygons: ReadonlyArray<number>;
  props: ReadonlyArray<number>;
  spawns: ReadonlyArray<number>;
  colliders: ReadonlyArray<number>;
  waypoints: ReadonlyArray<number>;
}

export interface MirrorMapOptions {
  mode: 'mirror_copy' | 'flip_in_place';
  axis: MirrorAxis;
  swapTeams: boolean;
  mirrorUvs?: boolean;
  targets?: MirrorTargetIndices | null; // null / omitted => whole map
}

export interface MirrorMapResult {
  nextMap: PmsMapData;
  resultIndices: {
    polygons: number[];
    props: number[];
    spawns: number[];
    colliders: number[];
    waypoints: number[];
  };
}

export function swapTeamPolyType(polyType: number): number {
  switch (polyType) {
    case 10:
      return 12; // ALPHA_BULLETS -> BRAVO_BULLETS
    case 12:
      return 10;
    case 11:
      return 13; // ALPHA_PLAYER -> BRAVO_PLAYER
    case 13:
      return 11;
    case 14:
      return 16; // CHARLIE_BULLETS -> DELTA_BULLETS
    case 16:
      return 14;
    case 15:
      return 17; // CHARLIE_PLAYER -> DELTA_PLAYER
    case 17:
      return 15;
    default:
      return polyType;
  }
}

export function swapTeamSpawnType(team: number): number {
  switch (team) {
    case 1:
      return 2; // Alpha Spawn <-> Bravo Spawn
    case 2:
      return 1;
    case 3:
      return 4; // Charlie Spawn <-> Delta Spawn
    case 4:
      return 3;
    case 5:
      return 6; // Alpha Red Flag <-> Bravo Blue Flag
    case 6:
      return 5;
    default:
      return team;
  }
}

export function swapTeamWaypointPath(pathNum: number): number {
  if (pathNum === 1) return 2;
  if (pathNum === 2) return 1;
  return pathNum;
}

/** The mirror image of a polygon. It turns the way its original does, so a clockwise one stays clockwise. */
export function mirrorPolygon(poly: PmsPolygon, axis: MirrorAxis, swapTeams: boolean, mirrorUvs = true): PmsPolygon {
  const image = (v: PmsVertex): PmsVertex => ({
    ...v,
    ...imagePoint(axis, v),
    u: mirrorUvs && flipsX(axis) ? 0 - v.u : v.u,
    v: mirrorUvs && flipsY(axis) ? 0 - v.v : v.v,
  });
  const [a, b, c] = poly.vertices;
  // One mirror line reverses the order of the corners, a turn by 180° keeps it
  const vertices: PmsPolygon['vertices'] = axis.kind === 'turn' ? [image(a), image(b), image(c)] : [image(a), image(c), image(b)];
  return rebuildPolygonGeometry(
    { ...poly, vertices, polyType: swapTeams ? swapTeamPolyType(poly.polyType) : poly.polyType, raw: undefined },
    { enforceCw: true }
  );
}

/** The mirror image of a scenery picture, also of a turned one: its middle is mirrored, and its picture with it. */
export function mirrorProp(p: PmsProp, axis: MirrorAxis): PmsProp {
  const { raw: _raw, ...rest } = p;
  const next: PmsProp = axis.kind === 'turn'
    ? { ...rest, rotation: p.rotation > 0 ? p.rotation - Math.PI : p.rotation + Math.PI }
    : { ...rest, rotation: 0 - p.rotation, ...(axis.kind === 'level' ? { scaleY: -p.scaleY } : { scaleX: -p.scaleX }) };
  const middle = imagePoint(axis, propMiddle(p)), now = propMiddle(next);
  return { ...next, x: p.x + (middle.x - now.x), y: p.y + (middle.y - now.y) };
}

function propMiddle(p: PmsProp) {
  const c = computePropCorners(p.x, p.y, p.width !== 0 ? p.width : 64, p.height !== 0 ? p.height : 64, p.scaleX, p.scaleY, p.rotation);
  return { x: (c[0] + c[4]) * 0.5, y: (c[1] + c[5]) * 0.5 };
}

export function mirrorSpawn(spawn: PmsSpawnpoint, axis: MirrorAxis, swapTeams: boolean): PmsSpawnpoint {
  const { raw: _raw, ...rest } = spawn, { x, y } = imagePoint(axis, spawn);
  return { ...rest, x: Math.round(x), y: Math.round(y), team: swapTeams ? swapTeamSpawnType(spawn.team) : spawn.team };
}

export function mirrorCollider(collider: PmsCollider, axis: MirrorAxis): PmsCollider {
  const { raw: _raw, ...rest } = collider;
  return { ...rest, ...imagePoint(axis, collider) };
}

/** The mirror image of a point of the bots, which sends them the other way. Its links still name the old points. */
export function mirrorWaypoint(waypoint: PmsWaypoint, axis: MirrorAxis, swapTeams: boolean): PmsWaypoint {
  const { raw: _raw, ...rest } = waypoint, { x, y } = imagePoint(axis, waypoint);
  return {
    ...rest,
    x: Math.round(x),
    y: Math.round(y),
    ...(flipsX(axis) && { left: waypoint.right, right: waypoint.left }),
    ...(flipsY(axis) && { up: waypoint.down, down: waypoint.up }),
    pathNum: swapTeams ? swapTeamWaypointPath(waypoint.pathNum) : waypoint.pathNum,
  };
}

/** Mirrors the chosen objects, or the whole map, about an axis, in their place or as copies. */
export function mirrorMapElements(map: PmsMapData, options: MirrorMapOptions): MirrorMapResult {
  const { axis } = options;
  const swapTeams = Boolean(options.swapTeams);
  const isCopy = options.mode === 'mirror_copy';

  const polyIndices = options.targets
    ? options.targets.polygons.filter((i) => i >= 0 && i < map.polygons.length)
    : map.polygons.map((_, i) => i);
  const propIndices = options.targets
    ? options.targets.props.filter((i) => i >= 0 && i < map.props.length)
    : map.props.map((_, i) => i);
  const spawnIndices = options.targets
    ? options.targets.spawns.filter((i) => i >= 0 && i < map.spawnpoints.length)
    : map.spawnpoints.map((_, i) => i);
  const colIndices = options.targets
    ? options.targets.colliders.filter((i) => i >= 0 && i < map.colliders.length)
    : map.colliders.map((_, i) => i);
  const wpIndices = options.targets
    ? options.targets.waypoints.filter((i) => i >= 0 && i < map.waypoints.length)
    : map.waypoints.map((_, i) => i);

  const nextPolygons = [...map.polygons];
  const outPolyIndices: number[] = [];
  if (isCopy) {
    for (const idx of polyIndices) {
      outPolyIndices.push(nextPolygons.length);
      nextPolygons.push(mirrorPolygon(map.polygons[idx], axis, swapTeams, options.mirrorUvs));
    }
  } else {
    for (const idx of polyIndices) {
      nextPolygons[idx] = mirrorPolygon(map.polygons[idx], axis, swapTeams, options.mirrorUvs);
      outPolyIndices.push(idx);
    }
  }

  const nextProps = [...map.props];
  const outPropIndices: number[] = [];
  if (isCopy) {
    for (const idx of propIndices) {
      const newIdx = nextProps.length;
      outPropIndices.push(newIdx);
      nextProps.push({ ...mirrorProp(map.props[idx], axis), index: newIdx });
    }
  } else {
    for (const idx of propIndices) {
      nextProps[idx] = { ...mirrorProp(map.props[idx], axis), index: idx };
      outPropIndices.push(idx);
    }
  }

  const nextSpawns = [...map.spawnpoints];
  const outSpawnIndices: number[] = [];
  if (isCopy) {
    for (const idx of spawnIndices) {
      const newIdx = nextSpawns.length;
      outSpawnIndices.push(newIdx);
      nextSpawns.push({ ...mirrorSpawn(map.spawnpoints[idx], axis, swapTeams), index: newIdx });
    }
  } else {
    for (const idx of spawnIndices) {
      nextSpawns[idx] = { ...mirrorSpawn(map.spawnpoints[idx], axis, swapTeams), index: idx };
      outSpawnIndices.push(idx);
    }
  }

  const nextColliders = [...map.colliders];
  const outColIndices: number[] = [];
  if (isCopy) {
    for (const idx of colIndices) {
      const newIdx = nextColliders.length;
      outColIndices.push(newIdx);
      nextColliders.push({ ...mirrorCollider(map.colliders[idx], axis), index: newIdx });
    }
  } else {
    for (const idx of colIndices) {
      nextColliders[idx] = { ...mirrorCollider(map.colliders[idx], axis), index: idx };
      outColIndices.push(idx);
    }
  }

  const nextWaypoints = [...map.waypoints];
  const outWpIndices: number[] = [];
  if (isCopy) {
    const oldOneBasedToMirroredOneBased = new Map<number, number>();
    const startOneBased = nextWaypoints.length + 1;
    for (let k = 0; k < wpIndices.length; k++) {
      const srcIdx = wpIndices[k];
      oldOneBasedToMirroredOneBased.set(srcIdx + 1, startOneBased + k);
    }
    for (let k = 0; k < wpIndices.length; k++) {
      const wp = map.waypoints[wpIndices[k]];
      const newZeroIdx = nextWaypoints.length;
      const newOneBased = newZeroIdx + 1;
      const remappedConns: number[] = [];
      for (const c of wp.connections) {
        const mapped = oldOneBasedToMirroredOneBased.get(c);
        if (mapped && mapped !== newOneBased) remappedConns.push(mapped);
      }
      outWpIndices.push(newZeroIdx);
      nextWaypoints.push({ ...mirrorWaypoint(wp, axis, swapTeams), index: newOneBased, id: newOneBased, connections: remappedConns });
    }
  } else {
    for (const idx of wpIndices) {
      nextWaypoints[idx] = mirrorWaypoint(nextWaypoints[idx], axis, swapTeams);
      outWpIndices.push(idx);
    }
  }

  const bounds = computeMapBounds({
    polygons: nextPolygons,
    props: nextProps,
    scenery: map.scenery,
    spawnpoints: nextSpawns,
  });

  return {
    nextMap: {
      ...map,
      polygons: nextPolygons,
      props: nextProps,
      spawnpoints: nextSpawns,
      colliders: nextColliders,
      waypoints: nextWaypoints,
      polyBounds: bounds.polyBounds,
      fullBounds: bounds.fullBounds,
    },
    resultIndices: {
      polygons: outPolyIndices,
      props: outPropIndices,
      spawns: outSpawnIndices,
      colliders: outColIndices,
      waypoints: outWpIndices,
    },
  };
}
