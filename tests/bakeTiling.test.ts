import { graphics } from './graphicsCard';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { bakeTilesFor, estimateTileCrop, MAX_BAKE_TILES, TILE_OVERLAP_WORLD } from '../src/shared/bakeTiling';
import type { MapOptimizePlanResponse, OptimizeMapOptions } from '../src/shared/apiTypes';
import { computePropAabb, parsePmsFull } from '../src/shared/pmsParser';
import { clearSoldatAssetCache } from '../src/client/renderer/assetLoader';
import { bakeSceneryTiles, composeOptimizedMap } from '../src/client/renderer/SceneryLayerBaker';
import { SoldatWebGLRenderer } from '../src/client/renderer/SoldatWebGLRenderer';
import { SoldatMapWorkshop } from '../src/server/mapFixerOptimizer';
import { buildSyntheticPms } from './helpers';
import { openScanner, soldatFolder } from './scratch';

test('outlying legacy coordinates cannot stall tile indexing at the end of a sparse grid', () => {
  const huge = box(0,0,1e30,20);
  assert.equal(bakeTilesFor(huge,3,2048,[box(1e29,0,20,20)]),null);
});

const box = (left: number, top: number, width: number, height: number) => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
  width,
  height,
});

test('bake tiles cover a layer group exactly once, overlap only at shared edges and fit the tile size', () => {
  const bounds = box(-1002, -498, 3605, 1403);
  for (const maxTilePx of [2048, 4096]) {
    for (let s = 1; s <= 4; s++) {
      const tiles = bakeTilesFor(bounds, s, maxTilePx, [bounds]);
      assert.ok(tiles);
      let coreArea = 0;
      for (const t of tiles) {
        assert.ok((t.right - t.left) * s <= maxTilePx && (t.bottom - t.top) * s <= maxTilePx, `${s}x fits the tile`);
        for (const v of [t.left, t.right, t.top, t.bottom]) assert.ok(Number.isInteger(v), 'whole world units');
        const ov = TILE_OVERLAP_WORLD;
        coreArea +=
          (t.right - (t.sides.right ? ov : 0) - (t.left + (t.sides.left ? ov : 0))) *
          (t.bottom - (t.sides.bottom ? ov : 0) - (t.top + (t.sides.top ? ov : 0)));
        assert.ok(t.left >= bounds.left && t.right <= bounds.right && t.top >= bounds.top && t.bottom <= bounds.bottom);
      }
      assert.equal(coreArea, bounds.width * bounds.height, `${s}x: tile cores partition the group`);
    }
  }
});

test('only tiles reached by a prop are baked, and an absurdly large layer is refused instead of enumerated', () => {
  const bounds = box(-2, -2, 6040, 6040);
  const props = [box(0, 0, 32, 16), box(6000, 6000, 32, 16)];
  const tiles = bakeTilesFor(bounds, 3, 2048, props);
  assert.equal(tiles?.length, 2);
  // 3x: tile cores are 678 units, the second one starts at 676 and renders from 674 (overlap band)
  assert.equal(bakeTilesFor(bounds, 3, 2048, [box(300, 10, 10, 10)])?.length, 1);
  assert.equal(bakeTilesFor(bounds, 3, 2048, [box(660, 10, 15, 10)])?.length, 2, 'the band is shared');

  const huge = box(-100000, -100000, 200000, 200000);
  assert.equal(bakeTilesFor(huge, 4, 2048, [huge]), null, `more than ${MAX_BAKE_TILES} tiles`);
});

test('crop estimate keeps the seam band when content touches a shared edge', () => {
  const tile = { left: 0, right: 500, top: 0, bottom: 500, sides: { left: true, right: false, top: false, bottom: false } };
  const prop = (left: number, top: number) => box(left, top, 10.5, 10);

  assert.deepEqual(estimateTileCrop(tile, [prop(100.4, 200)]), { width: 13, height: 12 });
  // Inside the cross-fade band of the left neighbour: the crop must reach the tile edge
  assert.deepEqual(estimateTileCrop(tile, [prop(2, 200)]), { width: 14, height: 12 });
  assert.equal(estimateTileCrop(tile, [prop(600, 200)]), null, 'a prop outside the tile adds nothing');
});

test('every layer group is baked with its own sceneries only, and the result draws each piece where they stood', async (t) => {
  graphics(t);
  t.after(clearSoldatAssetCache);
  t.mock.method(globalThis, 'fetch', async () => new Response('image'));
  const map = parsePmsFull(buildSyntheticPms({ props: 5, scenery: ['a.png', 'b.png'],
    propPositions: [{ x: 0, y: 0 }, { x: 500, y: 300 }, { x: 900, y: 0 }, { x: 40, y: 0 }, { x: 540, y: 300 }] }));
  const group = (groupId: string, level: number, propIndices: number[]) => {
    const boxes = propIndices.map((i) => computePropAabb(map.props[i]));
    const left = Math.min(...boxes.map((b) => b.left)), right = Math.max(...boxes.map((b) => b.right));
    const top = Math.min(...boxes.map((b) => b.top)), bottom = Math.max(...boxes.map((b) => b.bottom));
    return { groupId, level, runIndex: 1, insertOrderKey: propIndices[0], propIndices, worldBounds: { left, right, top, bottom, width: right - left, height: bottom - top } };
  };
  const plan = { mapId: 'x', derivedBaseName: 'x_o', appliedPropFixes: [], groups: [group('back', 0, [0, 3]), group('middle', 1, [1, 4])],
    layout: [{ level: 0, groupId: 'back' }, { level: 1, groupId: 'middle' }, { level: 2, propIndex: 2 }] } as unknown as MapOptimizePlanResponse;
  const drawn: Array<[number[], boolean[]]> = [];
  let chosen: number[] = [];
  const load = SoldatWebGLRenderer.prototype.loadMap, readBack = SoldatWebGLRenderer.prototype.renderOffscreenUnpremultiplied;
  t.mock.method(SoldatWebGLRenderer.prototype, 'loadMap', function (this: SoldatWebGLRenderer, ...a: Parameters<typeof load>) {
    chosen = map.props.map((_, i) => i).filter((i) => a[1]!.propFilter!(map.props[i], i));
    return load.apply(this, a);
  });
  t.mock.method(SoldatWebGLRenderer.prototype, 'renderOffscreenUnpremultiplied', function (this: SoldatWebGLRenderer, ...a: Parameters<typeof readBack>) {
    const l = a[1];
    drawn.push([chosen, [l.showBackground, l.showPolygons, l.showSceneryBack, l.showSceneryMid, l.showSceneryFront]]);
    return readBack.apply(this, a);
  });
  const tiles = await bakeSceneryTiles(map, plan, { supersample: 1, maxTilePx: 2048, preferClassicBmp: false } as OptimizeMapOptions);
  assert.deepEqual(drawn, [[[0, 3], [false, false, true, false, false]], [[1, 4], [false, false, false, true, false]]]);
  assert.deepEqual(tiles.map((tile) => [tile.tileFileName, tile.level]), [['x_o_b1.png', 0], ['x_o_m1.png', 1]]);
  const result = composeOptimizedMap(map, plan, tiles, (tile) => tile.tileFileName);
  assert.deepEqual(result.props.map((prop) => [result.scenery[prop.style - 1].filename, prop.level]), [['x_o_b1.png', 0], ['x_o_m1.png', 1], ['a.png', 2]]);
  for (const [i, { worldBounds }] of plan.groups.entries()) {
    const { left, right, top, bottom } = computePropAabb(result.props[i]);
    assert.ok(left <= worldBounds.left && right >= worldBounds.right && top <= worldBounds.top && bottom >= worldBounds.bottom, 'the piece covers its sceneries');
  }
});

async function planFor(name: string, propPositions: Array<{ x: number; y: number }>) {
  const { base, root, cache, thumbs } = soldatFolder('sms-tiling-test-', { [name]: buildSyntheticPms({ props: propPositions.length, propPositions }) });
  fs.mkdirSync(path.join(root,'scenery-gfx'));
  fs.writeFileSync(path.join(root,'scenery-gfx','a.png'),'indexed artwork for the planning fixture');
  const scanner = openScanner(root, [], [], cache, thumbs);
  await scanner.scanAsync(true);
  const workshop = new SoldatMapWorkshop(scanner, path.join(base, 'exports'), cache, path.join(base, 'backups'), path.join(base, 'generator'));
  const options: OptimizeMapOptions = {
    mergeBack: true,
    mergeMid: false,
    mergeFront: false,
    supersample: 3,
    maxTilePx: 2048,
    preserveGiantProps: false,
    giantPropThresholdPx: 1600,
    skipIsolatedSingleProps: false,
    removeUnusedScenery: false,
    preferClassicBmp: false,
    maxBaseLength: 24,
    destination: 'exports_optimized',
  };
  return workshop.planSceneryOptimization(name, options);
}

test('texture estimate counts only the tiles the props reach (a run spread over the map stays small)', async () => {
  // Props 0 and 3 share level 0 (levels cycle 0,1,2) and form one run 6000 units apart
  const plan = await planFor('ctf_spread', [
    { x: 0, y: 0 },
    { x: 50, y: 50 },
    { x: 100, y: 100 },
    { x: 6000, y: 6000 },
  ]);

  assert.equal(plan.groups.length, 1);
  const [group] = plan.groups;
  assert.ok(group.worldBounds.width > 6000 && group.worldBounds.height > 6000);
  assert.equal(group.tileCount, 2, 'only the two tiles holding a prop are baked');
  assert.equal(plan.estimatedTotalPropsAfter, 2 + 2, 'two preserved props (other levels) + two tiles');
  // The group's bounding box alone would be ~330 MPx at 3x
  assert.ok(plan.estimatedMegapixelsBySupersample[2] < 0.05, `3x estimate ${plan.estimatedMegapixelsBySupersample[2]}`);
  const mp = plan.estimatedMegapixelsBySupersample;
  assert.ok(mp[0] <= mp[1] && mp[1] <= mp[2] && mp[2] <= mp[3]);
});

test('a prop with garbage coordinates is kept untouched and does not blow up the plan', async () => {
  // ctf_LaaF-Run has a prop at x = -2^63; planning it used to exhaust the server's memory
  const plan = await planFor('ctf_garbage', [
    { x: 0, y: 0 },
    { x: 50, y: 50 },
    { x: 100, y: 100 },
    { x: -9223372036854775808, y: 0 },
    { x: 200, y: 0 },
    { x: 250, y: 0 },
    { x: 300, y: 0 },
  ]);

  const offMap = plan.preservedSample.filter((p) => p.reason === 'off_map');
  assert.deepEqual(offMap.map((p) => p.propIndex), [3]);
  assert.equal(plan.groups.length, 1, 'the run around it is not split');
  assert.deepEqual(plan.groups[0].propIndices, [0, 6]);
  assert.ok(plan.groups[0].worldBounds.width < 400);
});
