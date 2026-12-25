import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { visualAssets, type VisualAsset } from '../scripts/ai/visual-assets';
import { SoldatAssetResolver } from '../src/server/assetResolver';
import { makeQuadPolys } from '../src/shared/emptyMap';
import { parsePmsFull, serializePms } from '../src/shared/pmsParser';
import { buildSyntheticPms } from './helpers';

// reviewed_scenery.tsv and visual_expansion.tsv know a thousand hand-checked pictures by such a thumbnail. When this
// fails after an update of the package sharp, both lists fit nothing any more: keep the old version, or write the new
// digests into them. Another platform may round differently, so only the one the lists were made on is held to it.
test('a thumbnail has the bytes that the hand-checked lists of pictures were made with',
  { skip: process.platform !== 'win32' || process.arch !== 'x64' }, async t => {
    t.mock.method(console, 'log', () => {});
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-thumbnail-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const width = 150, height = 90, rgba = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++)
      rgba.set([x * 255 / width, y * 255 / height, (x * y) % 256, (x - 75) ** 2 + (y - 45) ** 2 < 1600 ? 255 : x % 7 * 30], (y * width + x) * 4);
    fs.mkdirSync(path.join(dir, 'scenery-gfx'));
    fs.writeFileSync(path.join(dir, 'scenery-gfx', 'disc.png'), await sharp(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer());
    await visualAssets(path.join(dir, 'cache'), new SoldatAssetResolver(dir));
    assert.equal(createHash('sha256').update(fs.readFileSync(path.join(dir, 'cache', 'images.bin'))).digest('hex'), '75ae76f3414973544b593c0b643cffbeae1426248d7bf706c4d61b183942ce6b');
  });

test('visual dataset keeps family splits, measures signed gaps and reuses unchanged image tensors', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'visual-dataset-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const game = path.join(dir, 'soldat');
  const write = (target: string, value: string | Buffer | Uint8Array) => {
    const file = path.join(dir, target);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, value);
  };
  write('data/config.json', JSON.stringify({ soldatPath: game }));
  const tree = await sharp({ create: { width: 20, height: 10, channels: 4, background: '#234567' } }).png().toBuffer();
  const green = await sharp({ create: { width: 8, height: 8, channels: 4, background: '#00ff00' } }).png().toBuffer();
  write('soldat/scenery-gfx/tree2.png', tree);
  write('soldat/scenery-gfx/copy.png', tree);
  write('soldat/scenery-gfx/hole.png', green);
  write('soldat/scenery-gfx/broken.png', 'not an image');
  write('soldat/textures/default.bmp', tree);
  write('soldat/textures/edges/default.png', tree);
  const map = parsePmsFull(buildSyntheticPms({
    props: 4, scenery: ['tree2.png'], spawns: 1, propSizes: Array(4).fill({ width: 10, height: 10 }),
    propPositions: [{ x: 5, y: 35 }, { x: 70, y: 62 }, { x: 65, y: 95 }, { x: 5, y: 17 }],
  }));
  map.polygons = [...makeQuadPolys(0, 70, 100, 80), ...makeQuadPolys(0, 10, 40, 20)];
  map.props[1].scaleX = -1;
  map.props[1].alpha = 173;
  map.spawnpoints[0].x = 10;
  map.spawnpoints[0].y = 40;
  write('soldat/maps/arena.pms', serializePms(map));
  write('soldat/maps/arena_v2.pms', serializePms(map));
  const run = (name = 'visual-dataset.ts', ...args: string[]) => {
    const script = fileURLToPath(new URL('../scripts/ai/' + name, import.meta.url));
    const child = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), script, ...args],
      { cwd: dir, windowsHide: true, encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    return child.stdout;
  };
  run();
  const cache = path.join(dir, 'data/generator/visual-cache');
  const assets: VisualAsset[] = JSON.parse(fs.readFileSync(path.join(cache, 'assets.json'), 'utf8'));
  assert.equal(assets.length, 6);
  assert.deepEqual(assets.find(a => a.name === 'copy.png')?.roles, [{ biome: 'forest', role: 'tree' }]);
  assert.equal(assets.find(a => a.name === 'hole.png')?.coverage, 0);
  const image = fs.readFileSync(path.join(cache, 'images.bin'));
  const stride = 64 * 64 * 4;
  const broken = assets.findIndex(a => a.name === 'broken.png');
  assert.equal(image.length, assets.length * stride);
  assert.equal(assets[broken].valid, false);
  assert.deepEqual(image.subarray(stride * broken, stride * (broken + 1)), Buffer.alloc(stride));
  const rows = fs.readFileSync(path.join(cache, 'maps.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].holdout, rows[1].holdout);
  assert.equal(rows[0].weight, 0.5);
  const surface = assets[rows[0].texture];
  assert.equal(surface.wrongExtension, true);
  assert.equal(assets[surface.edge!].kind, 'edge');
  const props: number[][] = rows[0].props;
  assert.deepEqual(props.map(p => [p[7], p[14]]), [[25, 15], [-2, 999], [999, 15], [43, -3]]);
  assert.equal(props[0][8], 0);
  assert.equal(props[1][10], 1);
  assert.equal(props[1][9], 173);
  assert.equal(image[stride * props[0][0] + 3], 0);
  assert.equal(image[stride * props[0][0] + 32 * 64 * 4 + 3], 255);
  assert.equal(image[stride * rows[0].texture + 3], 255);
  const stamp = fs.statSync(path.join(cache, 'images.bin')).mtimeMs;
  assert.match(run(), /Reusing visual assets/);
  assert.equal(fs.statSync(path.join(cache, 'images.bin')).mtimeMs, stamp);
  // Another program leaves its log beside the pictures: they are not read again. A new picture is measured.
  write('soldat/scenery-gfx/gude.log', 'nothing to see');
  assert.match(run(), /Reusing visual assets/);
  write('soldat/scenery-gfx/bush.png', tree);
  assert.match(run(), /Visual assets 7 /);

  // The Map AI measures the pictures itself when the scenery was never trained.
  fs.rmSync(cache, { recursive: true });
  assert.match(run('train-mapgen.ts', 'cpu', '--stop-after', 'export'), /Visual assets 7 failed 1/);
  const dataset = path.join(dir, 'data/generator/mapgen/run/dataset');
  const { boxes, maps } = JSON.parse(fs.readFileSync(path.join(dataset, 'meta.json'), 'utf8'));
  assert.equal(maps, 2);
  assert.ok(boxes.tree2, 'the shape of the picture was measured before the maps');
});
