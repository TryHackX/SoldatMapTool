import { createEmptyMap, makeQuadPolys } from '../../src/shared/emptyMap';
import { compileMapSectors, computeMapBounds } from '../../src/shared/pmsCompiler';
import { serializePms, soldatCrc32, type PmsProp } from '../../src/shared/pmsParser';

// Keep the original geometry, spawn order and colours for binary and editor tests.
export function fixtureMap(kind: 'arena' | 'ctf', options?: { title?: string; texture?: string }) {
  const map = createEmptyMap(options);
  const { polygons, spawnpoints } = map;
  const pushSpawn = (x: number, y: number, team: number) => {
    spawnpoints.push({
      index: spawnpoints.length,
      active: true,
      x: Math.round(x),
      y: Math.round(y),
      team,
    });
  };

  if (kind === 'arena') {
    polygons.push(...makeQuadPolys(-384, 96, 384, 160));
    polygons.push(...makeQuadPolys(-448, -192, -384, 160));
    polygons.push(...makeQuadPolys(384, -192, 448, 160));
    polygons.push(...makeQuadPolys(-128, -16, 128, 16));
    pushSpawn(-240, 64, 0);
    pushSpawn(240, 64, 0);
    pushSpawn(0, -48, 0);
    pushSpawn(0, 64, 7); // Grenade kit
    pushSpawn(0, -48, 8); // Medikit
  } else {
    map.bgColorTop = { r: 22, g: 30, b: 46, a: 255 };
    map.bgColorBtm = { r: 74, g: 98, b: 132, a: 255 };
    map.startJet = 140;
    map.startJetGame = Math.floor((119 * map.startJet) / 100);
    // Center bridge + lower mid
    polygons.push(...makeQuadPolys(-160, 32, 160, 64));
    polygons.push(...makeQuadPolys(-640, 128, 640, 192));
    // Alpha (left) & Bravo (right) bases — symmetric around X = 0
    polygons.push(
      ...makeQuadPolys(-640, 32, -320, 128, {
        topColor: { r: 235, g: 195, b: 195, a: 255 },
        bottomColor: { r: 140, g: 95, b: 95, a: 255 },
      })
    );
    polygons.push(
      ...makeQuadPolys(320, 32, 640, 128, {
        topColor: { r: 195, g: 210, b: 240, a: 255 },
        bottomColor: { r: 95, g: 115, b: 150, a: 255 },
      })
    );
    // Outer walls
    polygons.push(...makeQuadPolys(-704, -224, -640, 192));
    polygons.push(...makeQuadPolys(640, -224, 704, 192));

    // Flags (5 = Alpha Red, 6 = Bravo Blue)
    pushSpawn(-480, 16, 5);
    pushSpawn(480, 16, 6);
    // Team spawns (1 = Alpha, 2 = Bravo)
    pushSpawn(-560, 16, 1);
    pushSpawn(-400, 16, 1);
    pushSpawn(560, 16, 2);
    pushSpawn(400, 16, 2);
    // Mid kits
    pushSpawn(-96, 112, 8);
    pushSpawn(96, 112, 8);
    pushSpawn(0, 16, 7);
  }
  Object.assign(map, compileMapSectors(polygons, { sectorsNum: 25 }), computeMapBounds(map));
  map.crc32 = soldatCrc32(serializePms(map));
  return map;
}

const prop = (style: number): PmsProp => ({ active: true, index: 0, style, width: 0, height: 0, x: 20, y: 30, rotation: 0, scaleX: 1, scaleY: 1,
  alpha: 200, color: { r: 144, g: 9, b: 40, a: 255 }, level: 2 });

/** A map file with these sceneries and one visible object for each number in `used`, and bytes behind its end that must survive */
export function sample(scenery: string[], used: number[], texture = 'Ground.BMP') {
  const m = fixtureMap('arena', { texture });
  m.scenery = scenery.map((filename, i) => ({ index: i + 1, filename, date: 0, usedCount: 1 }));
  m.props = used.map((n, i) => ({ ...prop(n), index: i }));
  return Buffer.concat([serializePms(m), Buffer.from('PRESERVE-TAIL')]);
}
