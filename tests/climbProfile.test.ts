import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEmptyMap, makeQuadPolys } from '../src/shared/emptyMap';
import { drawCourse, DEFAULT_COURSE } from '../src/shared/courseGenerator';
import { measureClimbTerrain, type ClimbGeometryProfile } from '../src/shared/climbSamples';
import { reboundImpulse } from '../src/shared/soldierPhysics';
import { serializePms, soldatCrc32 } from '../src/shared/pmsParser';
import { climbFamilies } from '../src/server/climbCollections';
import { loadClimbProfile } from '../src/server/courseProfile';
import type { MapIndexEntry } from '../src/shared/apiTypes';

const header = { title: 'Climb QA', texture: 'default.bmp' };
const profile: ClimbGeometryProfile = {
  jumps: [{ gap: 18, rise: 5 }, { gap: 32, rise: 12 }, { gap: 55, rise: -7 }], rebounds: [2.75],
  measuredMaps: 1, pairs: 3, bounceMaps: 1,
};

test('profile measures exposed ledges edge to edge and keeps rise and actual surface rebound', () => {
  const platforms = [
    ...makeQuadPolys(0, 20, 40, 45),
    ...makeQuadPolys(70, 5, 96, 32, { polyType: 18, bounciness: 2.75 }),
    ...makeQuadPolys(71, 7, 95, 9, { polyType: 18, bounciness: 15 }), // fully buried
    ...makeQuadPolys(48, 17, 59, 20, { polyType: 5 }), // deadly, no safe landing
  ];
  const { jumps, rebounds } = measureClimbTerrain(platforms);
  assert.deepEqual(jumps, [{ gap: 30, rise: 15, landingWidth: 26 }]);
  assert.deepEqual(rebounds, [2.75]);
  const extended = measureClimbTerrain([...platforms, ...makeQuadPolys(110, 0, 140, 10)]);
  assert.ok(extended.jumps.some(s => s.rebound === 2.75 && s.gap === 14 && s.rise === 5));
  assert.equal(reboundImpulse(3, 4, 2.75), 13.75);
});

test('server coalesces concurrent reads, deduplicates identical PMS files and invalidates changed geometry', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'soldat-climb-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fullPath = join(dir, 'ctf_kz_test.pms');
  const entry = async (gap: number) => {
    const map = createEmptyMap(header);
    map.polygons = [...makeQuadPolys(0, 0, 20, 15), ...makeQuadPolys(20 + gap, -4, 50 + gap, 15, { polyType: 18, bounciness: 3 })];
    const bytes = serializePms(map);
    await writeFile(fullPath, bytes);
    return {
      fullPath, crc32: soldatCrc32(bytes), fileSize: bytes.length, mtimeMs: gap, modeGroupId: 'climb',
      polyTypeCounts: { 0: 2, 18: 2 }, polygonCount: 4, spawnTeamCounts: {}
    } as unknown as MapIndexEntry;
  };
  const first = await entry(30);
  const selected = [first, { ...first, fullPath: join(dir, 'copy.pms') }];
  const pending = loadClimbProfile(climbFamilies(selected));
  assert.equal(pending, loadClimbProfile(climbFamilies(selected)));
  const result = await pending;
  assert.equal(result.samples, 1);
  assert.equal(result.geometry.pairs, 1);
  assert.equal(result.geometry.jumps[0].gap, 30);
  assert.equal(result.geometry.rebounds.length, 3);
  assert.ok(result.geometry.rebounds.every(n => Math.abs(n - 3) < 1e-6));
  const second = await entry(55);
  assert.equal((await loadClimbProfile(climbFamilies([second]))).geometry.jumps[0].gap, 55);
  assert.equal((await loadClimbProfile(climbFamilies([first]))).skipped, 1);
});

test('drawn routes reuse the library gap and rebound samples regardless of pointer sampling rate', () => {
  const settings = { ...DEFAULT_COURSE, deadly: 0, hurt: 0, bounce: 100, profile: { ...profile, jumps: [{ gap: 16, rise: 4 }] } };
  const path = [{ x: 0, y: 0 }, { x: 1000, y: 0 }];
  const dense = Array.from({ length: 101 }, (_, i) => ({ x: i * 10, y: 0 }));
  const near = drawCourse(path, settings);
  const far = drawCourse(path, { ...settings, profile: { ...profile, jumps: [{ gap: 90, rise: 4 }] } });
  assert.deepEqual(near, drawCourse(dense, settings));
  assert.ok(near.length > far.length);
  assert.ok(near.some(p => p.polyType === 18 && p.bounciness === 2.75));
});
