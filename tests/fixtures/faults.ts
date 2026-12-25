import { createEmptyMap, makeQuadPolys } from '../../src/shared/emptyMap';
import { compileMapSectors } from '../../src/shared/pmsCompiler';
import { serializePms, type PmsMapData } from '../../src/shared/pmsParser';

export const GRID = 10, CELL = 40;
/** The cell of the collision grid at this place */
export const cellAt = (x: number, y: number) => (Math.round(x / CELL) + GRID) * (2 * GRID + 1) + Math.round(y / CELL) + GRID;

/** A wide block of ground (polygons 0 and 1) with a platform above it (2 and 3), waypoints and two objects; `change` breaks it before it is written */
export function faultyMap(change: (map: PmsMapData) => void = () => {}, title = ''): Buffer {
  const map = { ...createEmptyMap({ title }), polygons: [...makeQuadPolys(-300, 0, 300, 300), ...makeQuadPolys(-60, -120, 60, -90)] };
  Object.assign(map, compileMapSectors(map.polygons, { sectorsNum: GRID, fixedDivision: CELL }));
  map.waypoints = [1, 2, 3].map((id) => ({ index: id, active: true, id, x: id * 40, y: -20, left: false, right: true, up: false, down: false, jetpack: false, pathNum: 1, action: 0, connections: [id % 3 + 1] }));
  map.scenery = [{ index: 1, filename: 'crate.bmp', date: 0, usedCount: 2 }];
  map.props = [-50, 50].map((x, index) => ({ active: true, index, style: 1, width: 32, height: 32, x, y: -30, rotation: 0, scaleX: 1, scaleY: 1, alpha: 255, color: { r: 255, g: 255, b: 255, a: 255 }, level: 1 }));
  change(map);
  return Buffer.concat([serializePms(map), Buffer.from('TAIL')]);
}

/** The normals of a polygon point outward: players walk through it */
export const turnOutward = (map: PmsMapData, i: number) => {
  map.polygons[i] = { ...map.polygons[i], normals: map.polygons[i].normals.map(({ x, y, z }) => ({ x: -x, y: -y, z })) as PmsMapData['polygons'][number]['normals'] };
};
/** The cell names no ground any more */
export const emptyCell = (map: PmsMapData, cell: number) => {
  map.sectorsPolys = map.sectorsPolys!.map((list, at) => (at === cell ? new Uint16Array() : list));
};
