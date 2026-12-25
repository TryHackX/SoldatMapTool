import { compileMapSectors, computeMapBounds, createPolygonFromPoints } from './pmsCompiler';
import { PmsMapData, PmsPolygon, PmsSpawnpoint, soldatCrc32, serializePms } from './pmsParser';
import { RgbaColor } from './soldatConstants';

export function makeQuadPolys(
  left: number,
  top: number,
  right: number,
  bottom: number,
  options?: {
    polyType?: number;
    bounciness?: number;
    topColor?: RgbaColor;
    bottomColor?: RgbaColor;
  }
): [PmsPolygon, PmsPolygon] {
  const tc = options?.topColor ?? { r: 215, g: 222, b: 230, a: 255 };
  const bc = options?.bottomColor ?? { r: 115, g: 125, b: 140, a: 255 };
  const p1 = createPolygonFromPoints(
    [
      { x: left, y: top },
      { x: right, y: top },
      { x: right, y: bottom },
    ],
    { polyType: options?.polyType ?? 0, bounciness: options?.bounciness ?? 1, color: tc }
  );
  p1.vertices[0].color = { ...tc };
  p1.vertices[1].color = { ...tc };
  p1.vertices[2].color = { ...bc };

  const p2 = createPolygonFromPoints(
    [
      { x: left, y: top },
      { x: right, y: bottom },
      { x: left, y: bottom },
    ],
    { polyType: options?.polyType ?? 0, bounciness: options?.bounciness ?? 1, color: bc }
  );
  p2.vertices[0].color = { ...tc };
  p2.vertices[1].color = { ...bc };
  p2.vertices[2].color = { ...bc };

  return [p1, p2];
}

export function createEmptyMap(options?: { title?: string; texture?: string }): PmsMapData {
  const title = (options?.title ?? 'Created in Soldat Map Studio').slice(0, 38);
  const texture = (options?.texture ?? 'default.bmp').slice(0, 24);

  const polygons: PmsPolygon[] = [];
  const spawnpoints: PmsSpawnpoint[] = [];
  const bgColorTop: RgbaColor = { r: 24, g: 38, b: 64, a: 255 };
  const bgColorBtm: RgbaColor = { r: 86, g: 118, b: 158, a: 255 };
  const startJet = 120;

  const sectorInfo = compileMapSectors(polygons, { sectorsNum: 25 });
  const bounds = computeMapBounds({ polygons, props: [], scenery: [], spawnpoints });

  const baseMap: PmsMapData = {
    version: 11,
    mapName: title,
    texture,
    bgColorTop,
    bgColorBtm,
    startJet,
    startJetGame: Math.floor((119 * startJet) / 100),
    grenadePacks: 2,
    medikits: 2,
    weather: 0,
    steps: 0,
    randomId: Math.floor(Math.random() * 0x7fffffff),
    sectorsDivision: sectorInfo.sectorsDivision,
    sectorsNum: sectorInfo.sectorsNum,
    sectorsPolys: sectorInfo.sectorsPolys,
    polygons,
    props: [],
    scenery: [],
    colliders: [],
    spawnpoints,
    waypoints: [],
    polyBounds: bounds.polyBounds,
    fullBounds: bounds.fullBounds,
    crc32: 0,
    parseWarnings: [],
  };

  baseMap.crc32 = soldatCrc32(serializePms(baseMap));
  return baseMap;
}
