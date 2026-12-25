
import { findPolyJunctions } from './polyJunctions';
import { TriangleGrid } from './triangleGrid';
import { hasInwardNormals } from './pmsCompiler';
import { closestOnSegment, polygonSignedArea2, triangleCentre } from './polygonGeometry';
import {
  checkSoldatMapLimits,
  mapLimitCounts,
  computePropAabb,
  fitsPascalShortString,
  isBottomless,
  isDamagedSection,
  isPropRenderable,
  PmsBounds,
  PmsMapData,
  PmsPolygon,
  PmsVertex,
  sectorTablePolygons,
  sectorTableUsable,
  unusableRawRecords,
} from './pmsParser';
import { SOLDIER_COLLISION, SOLID_FOR_EVERY_PLAYER } from './soldatConstants';

const TEAM_WALL_FOR_TEAM: Record<number, number> = { 1: 11, 2: 13, 3: 15, 4: 17 };
// What a flag (an item) rests on: normal ground plus the "only flags collide" type
const FLAG_SOLID_POLY_TYPES = new Set<number>([0, 4, 5, 6, 7, 8, 9, 18, 19, 20, 23]);

export interface ValidationSelectionTarget {
  polygons: number[];
  vertices: Array<{ polyIndex: number; vertexIndex: 0 | 1 | 2 }>;
  props: number[];
  spawns: number[];
  colliders: number[];
  waypoints: number[];
}

/** error: the game rejects or breaks the map; warning: likely a mistake; hint: worth a look, often intentional */
export type ValidationSeverity = 'error' | 'warning' | 'hint';
export type ValidationFixKind = 'repair_normals' | 'delete_polygons';

export interface MapValidationIssue {
  id: string;
  severity: ValidationSeverity;
  messageKey: string;
  messageParams?: Record<string, string | number>;
  selection?: ValidationSelectionTarget;
  focusBounds?: PmsBounds;
  focusPoint?: { x: number; y: number; radius?: number };
  fix?: { kind: ValidationFixKind; polygons: number[] } | { kind: 'seal_junction'; x: number; y: number; polygons: number[] };
}

const MAX_BURIED_SPAWNS_REPORTED = 12;
const MAX_NARROW_GAPS_REPORTED = 20;
/** One edge enters the search for narrow gaps at no more places than this: 131,000 units without a hole */
const MAX_EDGE_STEPS = 4096;

function emptyTarget(): ValidationSelectionTarget {
  return {
    polygons: [],
    vertices: [],
    props: [],
    spawns: [],
    colliders: [],
    waypoints: [],
  };
}

function boundsAroundPoint(x: number, y: number, pad = 90): PmsBounds {
  return {
    left: x - pad,
    right: x + pad,
    top: y - pad,
    bottom: y + pad,
    width: pad * 2,
    height: pad * 2,
  };
}

/** Union of the polygons' boxes (the first 200), padded */
function boundsAroundPolygons(polys: ReadonlyArray<PmsPolygon>, pad = 60): PmsBounds {
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  for (const p of polys.slice(0, 200)) {
    for (const v of p.vertices) {
      if (v.x < left) left = v.x;
      if (v.x > right) right = v.x;
      if (v.y < top) top = v.y;
      if (v.y > bottom) bottom = v.y;
    }
  }
  left -= pad;
  right += pad;
  top -= pad;
  bottom += pad;
  return { left, right, top, bottom, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}

/** All three stored normals point the same way: a one-way wall or booster that players cross in one direction */
function isOneWayPolygon(poly: Pick<PmsPolygon, 'normals'>): boolean {
  const [a, b, c] = poly.normals;
  const same = (p: { x: number; y: number }, q: { x: number; y: number }) =>
    Math.abs(p.x - q.x) < 1e-3 && Math.abs(p.y - q.y) < 1e-3;
  return (Math.abs(a.x) > 1e-6 || Math.abs(a.y) > 1e-6) && same(a, b) && same(a, c);
}

/** The game tests points against the stored normals, and either winding works if they point inward. All three pointing one way is
 * the classic one-way wall or booster: deliberate, so no fault. */
export const facesOutward = (poly: Pick<PmsPolygon, 'vertices' | 'normals'>): boolean => !hasInwardNormals(poly) && !isOneWayPolygon(poly);

/** Whether a picture a map names is among the files (lower case): tree.bmp and tree.png stand for each other in the game */
export function isKnownFile(known: ReadonlySet<string>, name: string): boolean {
  const lower = name.trim().toLowerCase();
  const stem = lower.replace(/\.[^.]+$/, '');
  return known.has(lower) || known.has(`${stem}.bmp`) || known.has(`${stem}.png`);
}

/** Row numbers of the polygons with a fault, one list for each kind */
export function polygonFaults(polygons: ReadonlyArray<PmsPolygon>) {
  const outwardNormals: number[] = [];
  const oneWayWalls: number[] = [];
  const degenerate: number[] = [];
  const duplicates: number[] = [];
  const seenTriangles = new Map<string, number>();

  polygons.forEach((poly, i) => {
    const [v0, v1, v2] = poly.vertices;
    if (Math.abs(polygonSignedArea2(v0, v1, v2)) * 0.5 < 1.0) {
      degenerate.push(i);
      return;
    }
    if (poly.polyType !== 3 && poly.polyType !== 24 && poly.polyType !== 25 && !hasInwardNormals(poly)) {
      (facesOutward(poly) ? outwardNormals : oneWayWalls).push(i);
    }

    // A true duplicate repeats the same corners with the same type, normals, colours and texture coordinates;
    // copies that differ in any of these are deliberate layering
    const corners = [v0, v1, v2]
      .map(
        (v: PmsVertex) =>
          `${Math.round(v.x * 4)},${Math.round(v.y * 4)},${v.color.r},${v.color.g},${v.color.b},${v.color.a},${Math.round(v.u * 1000)},${Math.round(v.v * 1000)}`
      )
      .sort()
      .join('|');
    const normals = poly.normals.map((n) => `${Math.round(n.x * 100)},${Math.round(n.y * 100)}`).sort().join('|');
    const key = `${poly.polyType}|${corners}|${normals}`;
    // The copy drawn last is the one that is seen, so the one before it is the one too many
    const earlier = seenTriangles.get(key);
    if (earlier !== undefined) duplicates.push(earlier);
    seenTriangles.set(key, i);
  });
  return { outwardNormals, oneWayWalls, degenerate, duplicates: duplicates.sort((a, b) => a - b) };
}

/** Grouped issue for many polygons of one kind: selects them all and focuses the first */
function polygonGroupIssue(
  map: PmsMapData,
  indices: number[],
  base: Omit<MapValidationIssue, 'selection' | 'focusBounds' | 'focusPoint'>
): MapValidationIssue {
  const first = map.polygons[indices[0]];
  const c = triangleCentre(first.vertices);
  return {
    ...base,
    selection: { ...emptyTarget(), polygons: indices },
    focusBounds: boundsAroundPolygons(indices.length > 1 ? [first] : indices.map((i) => map.polygons[i]), 80),
    focusPoint: { x: c.x, y: c.y, radius: 22 },
  };
}

/**
 * What a PMS save would write differently from what the editor shows: the owner is told before the file is written,
 * and the editor refuses to save (or asks first, for a damaged source table) while any of these remain.
 * - Text the format cannot store: the title (38), texture (24) and scenery names (50) are cp1250 ShortStrings, so a
 *   longer value is cut and other characters become "?" (the game would then look for a different file).
 * - Spawn and waypoint positions are 32-bit integers the game ignores from ±2,000,000 on; larger values even wrap.
 * - Untouched rows are written back byte for byte, including values the game cannot use.
 * - A table of the opened file that could not be read is written empty.
 */
export function pmsWriteIssues(map: PmsMapData): MapValidationIssue[] {
  const issues: MapValidationIssue[] = [];
  for (const warning of map.parseWarnings ?? []) {
    if (!isDamagedSection(warning)) continue;
    issues.push({
      id: 'damaged_source_section',
      severity: 'error',
      messageKey: 'The opened file is damaged ({warning}). Saving writes the map without the records that could not be read.',
      messageParams: { warning },
    });
  }
  if (!fitsPascalShortString(map.mapName, 38)) {
    issues.push({
      id: 'limit_title',
      severity: 'error',
      messageKey: 'Map title "{name}" is longer than 38 characters or uses characters the map format cannot store.',
      messageParams: { name: map.mapName },
    });
  }
  if (!fitsPascalShortString(map.texture, 24)) {
    issues.push({
      id: 'limit_texture_len',
      severity: 'error',
      messageKey: 'Main texture name "{name}" is longer than 24 characters or uses characters the map format cannot store.',
      messageParams: { name: map.texture },
    });
  }
  map.scenery.forEach((sc, i) => {
    if (fitsPascalShortString(sc.filename, 50)) return;
    issues.push({
      id: 'limit_scenery_name_' + i,
      severity: 'error',
      messageKey: 'Scenery file name "{name}" is longer than 50 characters or uses characters the map format cannot store.',
      messageParams: { name: sc.filename },
    });
  });
  const farOut = (x: number, y: number) => !(Math.abs(x) < SOLDAT_COORD_LIMIT && Math.abs(y) < SOLDAT_COORD_LIMIT);
  const farSpawns = map.spawnpoints.flatMap((sp, i) => (sp.active && farOut(sp.x, sp.y) ? [i] : []));
  if (farSpawns.length) {
    issues.push({
      id: 'coord_spawns',
      severity: 'error',
      messageKey: 'Spawn point #{num} is at a position the game cannot use (beyond ±2,000,000). Move it back onto the map.',
      messageParams: { num: farSpawns[0] + 1, count: farSpawns.length },
      selection: { ...emptyTarget(), spawns: farSpawns },
    });
  }
  const farWaypoints = map.waypoints.flatMap((wp, i) => (wp.active && farOut(wp.x, wp.y) ? [i] : []));
  if (farWaypoints.length) {
    issues.push({
      id: 'coord_waypoints',
      severity: 'error',
      messageKey: 'Bot waypoint #{num} is at a position the game cannot use (beyond ±2,000,000). Move it back onto the map.',
      messageParams: { num: farWaypoints[0] + 1, count: farWaypoints.length },
      selection: { ...emptyTarget(), waypoints: farWaypoints },
    });
  }
  const raw = unusableRawRecords(map);
  if (raw.polygons.length) {
    issues.push({
      id: 'raw_polygon',
      severity: 'error',
      messageKey: 'Polygon #{num} has a faulty corner or collision edge in the opened file. Move or delete it before saving.',
      messageParams: { num: raw.polygons[0] + 1, count: raw.polygons.length },
      selection: { ...emptyTarget(), polygons: raw.polygons },
    });
  }
  if (raw.colliders.length) {
    issues.push({
      id: 'raw_collider',
      severity: 'error',
      messageKey: 'Collider #{num} has a faulty place or size in the opened file. Move or delete it before saving.',
      messageParams: { num: raw.colliders[0] + 1, count: raw.colliders.length },
      selection: { ...emptyTarget(), colliders: raw.colliders },
    });
  }
  if (raw.props.length) {
    issues.push({
      id: 'raw_prop_transform',
      severity: 'error',
      messageKey: 'Scenery #{num} has a faulty place, turn or scale in the opened file. Move or delete it before saving.',
      messageParams: { num: raw.props[0] + 1, count: raw.props.length },
      selection: { ...emptyTarget(), props: raw.props },
    });
  }
  if (raw.waypointCounts.length) {
    issues.push({
      id: 'raw_waypoint_count',
      severity: 'error',
      messageKey: 'Bot waypoint #{num} has a wrong number of links in the opened file. Change its links or delete it before saving.',
      messageParams: { num: raw.waypointCounts[0] + 1, count: raw.waypointCounts.length },
      selection: { ...emptyTarget(), waypoints: raw.waypointCounts },
    });
  }
  const badLinks = map.waypoints.flatMap((wp, i) =>
    wp.active && wp.connections.some((c) => !Number.isInteger(c) || c < 0 || c > map.waypoints.length) ? [i] : []);
  if (badLinks.length) {
    issues.push({
      id: 'waypoint_missing_target',
      severity: 'error',
      messageKey: 'Bot waypoint #{num} links to a waypoint that does not exist. Change its links or delete it before saving.',
      messageParams: { num: badLinks[0] + 1, count: badLinks.length },
      selection: { ...emptyTarget(), waypoints: badLinks },
    });
  }
  return issues;
}

/** The game disables spawns and waypoints from this distance on (PolyMap.LoadData) */
const SOLDAT_COORD_LIMIT = 2_000_000;

/**
 * Runs validation checks on an editor map document:
 * - Engine limits and string lengths (errors)
 * - Collision normals that do not point into their triangle, and missing files (warnings)
 * - CTF rules for `ctf_` maps or maps with both flags, spawns buried inside walls (warnings / errors)
 * - Degenerate, duplicate and huge triangles (hints, grouped; often harmless in real maps)
 * - Narrow gaps between walls (hints, only with `includeHints`: costly and mostly intentional)
 */
export function validateMapDocument(
  map: PmsMapData,
  options?: {
    knownTexturesLower?: ReadonlySet<string> | null;
    knownSceneriesLower?: ReadonlySet<string> | null;
    mapBaseName?: string | null;
    climb?: boolean;
    includeHints?: boolean;
  }
): MapValidationIssue[] {
  const issues: MapValidationIssue[] = [];
  const includeHints = Boolean(options?.includeHints);

  // 1. Soldat Engine Limits
  for (const v of checkSoldatMapLimits(mapLimitCounts(map))) {
    if (v.key === 'maxSectorsNum') continue; // Saving rebuilds the grid, as said below
    issues.push({
      id: `limit_${v.key}`,
      severity: 'error',
      messageKey: 'Over the limit of the game — {label}: {value} / {limit}',
      messageParams: { label: v.label, value: v.value, limit: v.limit },
    });
  }
  issues.push(...pmsWriteIssues(map));
  if (!sectorTableUsable(map)) {
    issues.push({
      id: 'sector_refs',
      severity: 'warning',
      messageKey: 'The collision grid of this map is damaged. Saving rebuilds it.',
    });
  // The ground drawn since the map was opened gets its cells with the save, so only that of the file counts
  } else if (isBottomless({ polygons: sectorTablePolygons(map.sectorsPolys) ?? [], sectorsPolys: map.sectorsPolys })) {
    issues.push({
      id: 'bottomless',
      severity: 'warning',
      messageKey: 'Nothing on this map is solid in the game: it was saved without its collision grid, and players fall through. Saving makes the grid.',
    });
  }

  // 2. Polygon geometry health: grouped per kind, so a map with many old quirks shows one line each
  let maxAbs = 0;
  for (const poly of map.polygons) {
    for (const v of poly.vertices) {
      if (Math.abs(v.x) < 1e6 && Math.abs(v.y) < 1e6) {
        maxAbs = Math.max(maxAbs, Math.abs(v.x), Math.abs(v.y));
      }
    }
  }
  const estDiv = map.polygons.length === 0 ? 128 : Math.max(1, Math.floor((maxAbs + 100) / 25));

  const { outwardNormals, oneWayWalls, degenerate, duplicates } = polygonFaults(map.polygons);
  const giant: number[] = [];
  const tiny = new Set(degenerate);
  map.polygons.forEach(({ polyType, vertices: [v0, v1, v2] }, i) => {
    if (polyType === 3 || tiny.has(i)) return;
    const spanX = Math.ceil((Math.max(v0.x, v1.x, v2.x) - Math.min(v0.x, v1.x, v2.x)) / estDiv) + 1;
    const spanY = Math.ceil((Math.max(v0.y, v1.y, v2.y) - Math.min(v0.y, v1.y, v2.y)) / estDiv) + 1;
    if (spanX >= 6 && spanY >= 6 && spanX * spanY > 225) giant.push(i);
  });

  if (outwardNormals.length > 0) {
    issues.push(
      polygonGroupIssue(map, outwardNormals, {
        id: 'poly_normals',
        severity: 'warning',
        messageKey:
          outwardNormals.length === 1
            ? 'The collision edges of polygon #{num} point outward: players pass through it in the game. "Fix" works them out again.'
            : 'The collision edges of {count} polygons point outward: players pass through them in the game. "Fix" works them out again.',
        messageParams: { num: outwardNormals[0] + 1, count: outwardNormals.length },
        fix: { kind: 'repair_normals', polygons: outwardNormals },
      })
    );
  }
  if (oneWayWalls.length > 0) {
    issues.push(
      polygonGroupIssue(map, oneWayWalls, {
        id: 'poly_one_way',
        severity: 'hint',
        messageKey:
          oneWayWalls.length === 1
            ? 'Polygon #{num} is a one-way wall: all its edges stop players from the same side, so they can pass in one direction.'
            : '{count} polygons are one-way walls: all edges of such a polygon stop players from the same side, so they can pass in one direction.',
        messageParams: { num: oneWayWalls[0] + 1, count: oneWayWalls.length },
      })
    );
  }
  if (degenerate.length > 0) {
    issues.push(
      polygonGroupIssue(map, degenerate, {
        id: 'poly_degenerate',
        severity: 'hint',
        messageKey:
          degenerate.length === 1
            ? 'Polygon #{num} has almost no area. It is invisible and stops nobody.'
            : '{count} polygons have almost no area. They are invisible and stop nobody.',
        messageParams: { num: degenerate[0] + 1, count: degenerate.length },
        fix: { kind: 'delete_polygons', polygons: degenerate },
      })
    );
  }
  if (duplicates.length > 0) {
    issues.push(
      polygonGroupIssue(map, duplicates, {
        id: 'poly_dup',
        severity: 'hint',
        messageKey:
          duplicates.length === 1
            ? 'Polygon #{num} is an exact copy of another triangle (same place, type and colours).'
            : '{count} polygons are exact copies of other triangles (same place, type and colours).',
        messageParams: { num: duplicates[0] + 1, count: duplicates.length },
        fix: { kind: 'delete_polygons', polygons: duplicates },
      })
    );
  }
  if (giant.length > 0) {
    issues.push(
      polygonGroupIssue(map, giant, {
        id: 'poly_giant',
        severity: 'hint',
        messageKey:
          giant.length === 1
            ? 'Polygon #{num} is very large. Splitting it can make the game run more smoothly.'
            : '{count} polygons are very large. Splitting them can make the game run more smoothly.',
        messageParams: { num: giant[0] + 1, count: giant.length },
      })
    );
  }

  // 3. Missing Assets (Main texture & Scenery files)
  if (options?.knownTexturesLower && options.knownTexturesLower.size > 0 && map.texture.trim()) {
    if (!isKnownFile(options.knownTexturesLower, map.texture)) {
      issues.push({
        id: 'missing_main_texture',
        severity: 'warning',
        messageKey: 'Main texture "{name}" was not found in textures/.',
        messageParams: { name: map.texture },
      });
    }
  }

  if (options?.knownSceneriesLower && options.knownSceneriesLower.size > 0) {
    const propsByMissingScenery = new Map<string, { name: string; props: number[] }>();
    for (let pi = 0; pi < map.props.length; pi++) {
      const p = map.props[pi];
      if (!isPropRenderable(p, map.scenery.length)) continue;
      const scName = map.scenery[p.style - 1]?.filename?.trim();
      if (!scName) continue;
      const lower = scName.toLowerCase();
      if (!isKnownFile(options.knownSceneriesLower, scName)) {
        let entry = propsByMissingScenery.get(lower);
        if (!entry) propsByMissingScenery.set(lower, (entry = { name: scName, props: [] }));
        entry.props.push(pi);
      }
    }

    for (const { name, props: propIndices } of propsByMissingScenery.values()) {
      const aabb = computePropAabb(map.props[propIndices[0]]);
      issues.push({
        id: `missing_scenery_${propIndices[0]}`,
        severity: 'warning',
        messageKey: 'Missing scenery "{name}" (objects: {count}).',
        messageParams: { name, count: propIndices.length },
        selection: { ...emptyTarget(), props: propIndices },
        focusBounds: {
          left: aabb.left - 80,
          right: aabb.right + 80,
          top: aabb.top - 80,
          bottom: aabb.bottom + 80,
          width: aabb.width + 160,
          height: aabb.height + 160,
        },
        focusPoint: {
          x: (aabb.left + aabb.right) * 0.5,
          y: (aabb.top + aabb.bottom) * 0.5,
          radius: 28,
        },
      });
    }
  }

  // 4. Gameplay & Mode Checks (Spawns & Flags)
  const activeSpawns = map.spawnpoints.filter((s) => s.active);
  const playerSpawns = activeSpawns.filter((s) => s.team >= 0 && s.team <= 4);
  const hasAlphaFlag = activeSpawns.some((s) => s.team === 5);
  const hasBravoFlag = activeSpawns.some((s) => s.team === 6);
  const hasAlphaSpawn = activeSpawns.some((s) => s.team === 1);
  const hasBravoSpawn = activeSpawns.some((s) => s.team === 2);

  // A single flag alone is common outside CTF (e.g. the finish of a climb map), so it does not make a CTF map
  const baseLower = (options?.mapBaseName ?? '').toLowerCase();
  const isCtfContext = baseLower.startsWith('ctf_') || (hasAlphaFlag && hasBravoFlag);

  if (map.polygons.length > 0 && playerSpawns.length === 0) {
    issues.push({
      id: 'gameplay_no_spawns',
      severity: 'warning',
      messageKey: 'Map has no player spawn points (types 0–4).',
    });
  }

  if (isCtfContext) {
    if (!hasAlphaFlag) {
      issues.push({
        id: 'ctf_missing_alpha_flag',
        severity: 'error',
        messageKey: 'CTF map is missing the Alpha (Red) Flag (spawn type 5).',
      });
    }
    if (!hasBravoFlag) {
      issues.push({
        id: 'ctf_missing_bravo_flag',
        severity: 'error',
        messageKey: 'CTF map is missing the Bravo (Blue) Flag (spawn type 6).',
      });
    }
    if (!hasAlphaSpawn) {
      issues.push({
        id: 'ctf_missing_alpha_spawn',
        severity: 'warning',
        messageKey: 'CTF map has no Alpha team spawn points (type 1).',
      });
    }
    // On a climb map one team runs to the flag
    if (!hasBravoSpawn && !options?.climb) {
      issues.push({
        id: 'ctf_missing_bravo_spawn',
        severity: 'warning',
        messageKey: 'CTF map has no Bravo team spawn points (type 2).',
      });
    }
  }

  // 5. Spawns buried inside walls. Solidity depends on who spawns there (team walls stop only their own team,
  // flag-carrier walls nobody who just spawned), and the spawn counts as buried only when small steps around it
  // in every direction are solid too: a spawn resting on a floor or sitting on a seam between two triangles is fine
  const polygonsSolidFor = (isSolid: (polyType: number) => boolean): number[] => {
    const out: number[] = [];
    map.polygons.forEach((p, i) => {
      if (isSolid(p.polyType) && Math.abs(polygonSignedArea2(p.vertices[0], p.vertices[1], p.vertices[2])) >= 2) {
        out.push(i);
      }
    });
    return out;
  };
  const gridCache = new Map<string, TriangleGrid>();
  const gridFor = (spawnType: number): TriangleGrid => {
    const key = spawnType >= 1 && spawnType <= 4 ? `team${spawnType}` : spawnType <= 4 ? 'general' : 'flag';
    let grid = gridCache.get(key);
    if (!grid) {
      const teamWall = TEAM_WALL_FOR_TEAM[spawnType];
      const isSolid =
        key === 'flag'
          ? (t: number) => FLAG_SOLID_POLY_TYPES.has(t)
          : (t: number) => SOLID_FOR_EVERY_PLAYER.has(t) || (teamWall !== undefined && t === teamWall);
      grid = new TriangleGrid(map.polygons, polygonsSolidFor(isSolid));
      gridCache.set(key, grid);
    }
    return grid;
  };

  const PROBE = 3;
  let buriedSpawnsReported = 0;
  for (let si = 0; si < map.spawnpoints.length && buriedSpawnsReported < MAX_BURIED_SPAWNS_REPORTED; si++) {
    const sp = map.spawnpoints[si];
    if (!sp.active) continue;
    // Player spawns (0..4) and flags (5, 6 and the yellow HTF flag 14)
    if (!(sp.team <= 6 || sp.team === 14)) continue;
    const grid = gridFor(sp.team);
    const hit = grid.findContaining(sp.x, sp.y);
    if (hit < 0) continue;
    const enclosed =
      grid.findContaining(sp.x - PROBE, sp.y) >= 0 &&
      grid.findContaining(sp.x + PROBE, sp.y) >= 0 &&
      grid.findContaining(sp.x, sp.y - PROBE) >= 0 &&
      grid.findContaining(sp.x, sp.y + PROBE) >= 0;
    if (!enclosed) continue;
    issues.push({
      id: `spawn_inside_poly_${si}`,
      severity: 'warning',
      messageKey: 'Spawn #{num} is buried inside solid polygon #{poly}.',
      messageParams: { num: si + 1, poly: hit + 1 },
      selection: { ...emptyTarget(), spawns: [si], polygons: [hit] },
      focusBounds: boundsAroundPoint(sp.x, sp.y, 100),
      focusPoint: { x: sp.x, y: sp.y, radius: 22 },
    });
    buriedSpawnsReported++;
  }

  // 6. Narrow gaps between walls facing each other across open air (hints, on request)
  if (includeHints) {
    for (const { x, y, polygons } of findPolyJunctions(map.polygons).slice(0, 20)) {
      issues.push({ id: 'junction_' + x + '_' + y, severity: 'hint',
        messageKey: 'Poly Fixer · {n} triangles meet at ({x}, {y}).',
        messageParams: { n: polygons.length, x: Math.round(x), y: Math.round(y) },
        focusBounds: boundsAroundPoint(x, y), focusPoint: {x, y, radius: 10},
        selection: {...emptyTarget(), polygons}, fix: {kind: 'seal_junction', polygons, x, y} });
    }
    issues.push(...findNarrowGaps(map));
  }

  return issues;
}

/**
 * Gaps narrower than the soldier's collision box (7 wide, 14 high) between two solid walls that face each other.
 * Walls touching at a shared corner (notches inside one shape) are ignored.
 */
function findNarrowGaps(map: PmsMapData): MapValidationIssue[] {
  interface SolidEdge {
    polyIdx: number;
    ax: number;
    ay: number;
    bx: number;
    by: number;
    inwardX: number;
    inwardY: number;
  }
  const solid: number[] = [];
  map.polygons.forEach((p, i) => {
    // The collision grid leaves out polygons this far away too, and their edges would fill the memory
    if (p.vertices.some((v) => Math.abs(v.x) >= 1e6 || Math.abs(v.y) >= 1e6)) return;
    if (SOLID_FOR_EVERY_PLAYER.has(p.polyType) && polygonSignedArea2(p.vertices[0], p.vertices[1], p.vertices[2]) > 0) {
      solid.push(i);
    }
  });
  if (solid.length === 0 || solid.length > 5000) return [];

  const directedEdgeKey = (x1: number, y1: number, x2: number, y2: number) =>
    `${Math.round(x1 * 2)},${Math.round(y1 * 2)}->${Math.round(x2 * 2)},${Math.round(y2 * 2)}`;
  const directedEdges = new Set<string>();
  for (const pi of solid) {
    const vs = map.polygons[pi].vertices;
    for (let e = 0; e < 3; e++) {
      directedEdges.add(directedEdgeKey(vs[e].x, vs[e].y, vs[(e + 1) % 3].x, vs[(e + 1) % 3].y));
    }
  }

  const edges: SolidEdge[] = [];
  const cellSize = 32;
  const grid = new Map<number, number[]>();
  const cellKey = (gx: number, gy: number) => gx * 1_000_003 + gy;
  for (const pi of solid) {
    const vs = map.polygons[pi].vertices;
    for (let e = 0; e < 3; e++) {
      const va = vs[e];
      const vb = vs[(e + 1) % 3];
      if (directedEdges.has(directedEdgeKey(vb.x, vb.y, va.x, va.y))) continue; // seam inside a mesh
      const dx = vb.x - va.x;
      const dy = vb.y - va.y;
      const len = Math.hypot(dx, dy);
      if (len < 2) continue;
      const idx = edges.length;
      edges.push({ polyIdx: pi, ax: va.x, ay: va.y, bx: vb.x, by: vb.y, inwardX: -dy / len, inwardY: dx / len });
      // Long edges are registered along their length only (not their whole bounding box)
      const steps = Math.min(MAX_EDGE_STEPS, Math.max(1, Math.ceil(len / cellSize)));
      const seen = new Set<number>();
      for (let s = 0; s <= steps; s++) {
        const x = va.x + (dx * s) / steps;
        const y = va.y + (dy * s) / steps;
        for (let ox = -1; ox <= 1; ox++) {
          for (let oy = -1; oy <= 1; oy++) {
            const key = cellKey(Math.floor(x / cellSize) + ox, Math.floor(y / cellSize) + oy);
            if (seen.has(key)) continue;
            seen.add(key);
            let bucket = grid.get(key);
            if (!bucket) grid.set(key, (bucket = []));
            bucket.push(idx);
          }
        }
      }
    }
  }

  const sharesCorner = (p: number, q: number) => {
    const a = map.polygons[p].vertices;
    const b = map.polygons[q].vertices;
    for (const u of a) for (const v of b) if (Math.abs(u.x - v.x) < 0.5 && Math.abs(u.y - v.y) < 0.5) return true;
    return false;
  };

  const out: MapValidationIssue[] = [];
  const reportedCells = new Set<string>();
  // Probe both ends' neighbourhood and the middle of every boundary edge, so the result does not depend on order
  for (let i = 0; i < edges.length && out.length < MAX_NARROW_GAPS_REPORTED; i++) {
    const e1 = edges[i];
    const outX = -e1.inwardX;
    const outY = -e1.inwardY;
    for (const t of [0.2, 0.5, 0.8]) {
      const mx = e1.ax + (e1.bx - e1.ax) * t;
      const my = e1.ay + (e1.by - e1.ay) * t;
      const bucket = grid.get(cellKey(Math.floor(mx / cellSize), Math.floor(my / cellSize)));
      if (!bucket) continue;
      let reported = false;
      for (const j of bucket) {
        if (j === i) continue;
        const e2 = edges[j];
        if (e2.polyIdx === e1.polyIdx) continue;
        if (e1.inwardX * e2.inwardX + e1.inwardY * e2.inwardY > -0.55) continue; // must face each other
        const proj = closestOnSegment(mx, my, { x: e2.ax, y: e2.ay }, { x: e2.bx, y: e2.by });
        if (proj.t <= 0.05 || proj.t >= 0.95) continue;
        const dirX = proj.x - mx;
        const dirY = proj.y - my;
        if (dirX * outX + dirY * outY <= 0.5) continue; // the gap must be open air, not through a wall
        const horizontalGap = Math.abs(outX) >= Math.abs(outY);
        const minClearance = horizontalGap ? SOLDIER_COLLISION.width : SOLDIER_COLLISION.height;
        const gap = Math.hypot(mx - proj.x, my - proj.y);
        if (gap <= 1.0 || gap >= minClearance - 0.15) continue;
        if (sharesCorner(e1.polyIdx, e2.polyIdx)) continue;
        const gapMidX = (mx + proj.x) * 0.5;
        const gapMidY = (my + proj.y) * 0.5;
        const dedupe = `${Math.round(gapMidX / 24)},${Math.round(gapMidY / 24)}`;
        if (reportedCells.has(dedupe)) continue;
        reportedCells.add(dedupe);
        const [p1, p2] = e1.polyIdx < e2.polyIdx ? [e1.polyIdx, e2.polyIdx] : [e2.polyIdx, e1.polyIdx];
        out.push({
          id: `narrow_passage_${p1}_${p2}_${out.length}`,
          severity: 'hint',
          messageKey:
            'The passage between polygons #{p1} and #{p2} is {gap} u wide. A soldier needs {req} u and does not fit through.',
          messageParams: { gap: gap.toFixed(1), p1: p1 + 1, p2: p2 + 1, req: minClearance },
          selection: { ...emptyTarget(), polygons: [p1, p2] },
          focusBounds: boundsAroundPoint(gapMidX, gapMidY, 90),
          focusPoint: { x: gapMidX, y: gapMidY, radius: 18 },
        });
        reported = true;
        break;
      }
      if (reported) break;
    }
  }
  return out;
}
