import { graphics } from './graphicsCard';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { clearSoldatAssetCache } from '../src/client/renderer/assetLoader';
import { bakeSceneryTiles } from '../src/client/renderer/SceneryLayerBaker';
import { generateAndCacheThumbnail } from '../src/client/renderer/FullSizeExporter';
import { computePropAabb, parsePmsFull } from '../src/shared/pmsParser';
import type { MapOptimizePlanResponse, OptimizeMapOptions } from '../src/shared/apiTypes';
import { buildSyntheticPms } from './helpers';

afterEach(clearSoldatAssetCache);

/** Two sceneries far from each other, so that their merged layer is cut into two pieces */
function twoPieces() {
  const map = parsePmsFull(buildSyntheticPms({ props: 2, scenery: ['a.png'], propPositions: [{ x: 0, y: 0 }, { x: 6000, y: 0 }] }));
  const boxes = map.props.map(computePropAabb);
  const left = Math.floor(boxes[0].left), right = Math.ceil(boxes[1].right), top = Math.floor(boxes[0].top), bottom = Math.ceil(boxes[0].bottom);
  const plan = { mapId: 'x', derivedBaseName: 'x_o', groups: [{ groupId: 'g', level: 0, runIndex: 1, insertOrderKey: 0, propIndices: [0, 1],
    worldBounds: { left, right, top, bottom, width: right - left, height: bottom - top } }] } as unknown as MapOptimizePlanResponse;
  return () => bakeSceneryTiles(map, plan, { supersample: 1, maxTilePx: 2048, preferClassicBmp: false } as OptimizeMapOptions);
}

test('a graphics card lost during the last piece of a merged map fails instead of leaving that piece out', async (t) => {
  const card = graphics(t), bake = twoPieces();
  t.mock.method(globalThis, 'fetch', async () => new Response('image'));
  assert.equal((await bake()).length, 2);
  const readsOfAPiece = card.reads / 2;
  card.reads = 0;
  card.onRead = () => { card.lost = card.reads > readsOfAPiece; };
  await assert.rejects(bake(), /onto the graphics card|graphics card stopped/);
  // The browser may tell about it only after the running work has ended
  card.lost = false; card.reads = 0;
  card.onRead = () => { if (card.reads === readsOfAPiece * 2) setTimeout(() => { card.lost = true; }); };
  await assert.rejects(bake(), /onto the graphics card|graphics card stopped/);
});

test('a thumbnail drawn by a lost graphics card is not stored, and the next one is', async (t) => {
  const card = graphics(t);
  const stored: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') stored.push(url);
    return new Response(null, { status: init?.method === 'POST' ? 200 : 404 });
  });
  const map = parsePmsFull(buildSyntheticPms({ props: 1 }));
  card.onDraw = () => { card.lost = true; };
  assert.equal(await generateAndCacheThumbnail(map, 1, 'ctf_x'), null);
  card.lost = false;
  card.onDraw = () => { setTimeout(() => { card.lost = true; }); };
  assert.equal(await generateAndCacheThumbnail(map, 1, 'ctf_x'), null);
  assert.deepEqual(stored, []);
  card.lost = false;
  card.onDraw = () => {};
  assert.ok(await generateAndCacheThumbnail(map, 1, 'ctf_x'));
  assert.equal(stored.length, 1);
});
