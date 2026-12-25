import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { SoldatMapWorkshop } from '../src/server/mapFixerOptimizer';
import { buildSyntheticPms } from './helpers';
import { openScanner, soldatFolder } from './scratch';

test('1.7.1 analysis recommends only the Power-of-Two bugs, never sizes taken from a different file', async () => {
  const { base, root, cache, thumbs } = soldatFolder('sms-fix171-test-');
  fs.mkdirSync(path.join(root, 'scenery-gfx'));
  const png = (name: string, width: number, height: number) =>
    sharp({ create: { width, height, channels: 4, background: { r: 0, g: 90, b: 160, alpha: 1 } } })
      .png()
      .toFile(path.join(root, 'scenery-gfx', name));
  await png('crate.png', 20, 10); // the map stored 64x64: old MapMaker's power-of-two bug
  await png('water.png', 400, 400); // the map was laid out for its own 350x270 water (ctf_tw_hue)
  await png('missing.png', 1, 1); // a 1x1 placeholder of a lost image

  fs.writeFileSync(
    path.join(root, 'maps', 'ctf_sizes.pms'),
    buildSyntheticPms({
      props: 3,
      scenery: ['crate.png', 'water.png', 'missing.png'],
      propSizes: [
        { width: 64, height: 64 },
        { width: 350, height: 270 },
        { width: 64, height: 64 },
      ],
    })
  );
  const scanner = openScanner(root, [], [], cache, thumbs);
  await scanner.scanAsync(true);
  const workshop = new SoldatMapWorkshop(scanner, path.join(base, 'exports'), cache, path.join(base, 'backups'), path.join(base, 'generator'));

  const analysis = await workshop.analyzeMapFor171Fix('ctf_sizes');
  const bySc = new Map(analysis.issues.map((i) => [i.sceneryName, i]));
  assert.equal(bySc.get('crate.png')?.recommended, true, 'power-of-two bug is fixed');
  assert.deepEqual([bySc.get('crate.png')?.expectedWidth, bySc.get('crate.png')?.expectedHeight], [20, 10]);
  assert.equal(bySc.get('water.png')?.recommended, false, 'a non power-of-two size is the author\'s own layout');
  assert.match(bySc.get('water.png')!.reasonLabel, /probably not the file the map was made with/);
  assert.equal(bySc.get('missing.png')?.recommended, false, 'never shrink a prop to a 1x1 placeholder');
});

test('1.7.1 analysis knows the classic size of a scenery of a cleaned library and never recommends an HD picture as the size', async () => {
  const { base, root, cache, thumbs } = soldatFolder('sms-fix171-test-'), art = path.join(root, 'scenery-gfx');
  fs.mkdirSync(art);
  const png = (name: string, width: number, height: number) =>
    sharp({ create: { width, height, channels: 4, background: '#285a90' } }).png().toFile(path.join(art, name));
  // The game's own bunker is 64x32; a cleaned library kept its HD picture
  const bmp = Buffer.alloc(54);
  bmp.write('BM');
  [[14, 40], [18, 64], [22, 32]].forEach(([at, value]) => bmp.writeUInt32LE(value, at));
  fs.writeFileSync(path.join(art, 'bunker.bmp'), bmp);
  fs.writeFileSync(path.join(root, 'readonly.txt'), 'scenery-gfx/bunker.bmp\r\n');
  const scenery = ['s_bunker_1xngefkg6oafg.png', 's_tent_2s1hh7khp1g9y.png', 's_crate_3dt8zndavgb2o.png'];
  await png(scenery[0], 288, 144);
  await png(scenery[1], 300, 300);
  await png(scenery[2], 20, 10);
  fs.writeFileSync(path.join(root, 'maps', 'ctf_clean.pms'), buildSyntheticPms({ props: 7, scenery,
    propSizes: [[64, 32], [32, 32], [64, 64], [64, 64], [300, 300], [20, 10], [288, 144]].map(([width, height]) => ({ width, height })) }));
  const scanner = openScanner(root, [], [], cache, thumbs);
  await scanner.scanAsync(true);
  const workshop = new SoldatMapWorkshop(scanner, path.join(base, 'exports'), cache, path.join(base, 'backups'), path.join(base, 'generator'));

  const { issues } = await workshop.analyzeMapFor171Fix('ctf_clean');
  // Right as they are: the classic bunker, the bunker laid out with its HD picture, the tent and the crate in the size of their files
  assert.deepEqual(issues.map((i) => [i.sceneryName, `${i.pmsWidth}x${i.pmsHeight}`, `${i.expectedWidth}x${i.expectedHeight}`, i.recommended]).sort(), [
    [scenery[0], '64x64', '64x32', true],
    [scenery[2], '64x64', '20x10', true],
    [scenery[1], '32x32', '300x300', false],
  ].sort());
});

test('1.7.1 analysis does not recommend shrinking a scenery that was laid out with a larger picture and scaled down', async () => {
  const { base, root, cache, thumbs } = soldatFolder('sms-fix171-test-'), art = path.join(root, 'scenery-gfx');
  fs.mkdirSync(art);
  await sharp({ create: { width: 128, height: 128, channels: 4, background: '#ffffff' } }).png().toFile(path.join(art, 'light.png'));
  const size = (side: number, scale: number) => ({ width: side, height: side, scale });
  fs.writeFileSync(path.join(root, 'maps', 'ctf_light.pms'), buildSyntheticPms({ props: 5, scenery: ['light.png'],
    propSizes: [size(1024, 0.06), size(512, 1), size(256, 1), size(256, 0.2), size(128, 0.2)] }));
  const scanner = openScanner(root, [], [], cache, thumbs);
  await scanner.scanAsync(true);
  const workshop = new SoldatMapWorkshop(scanner, path.join(base, 'exports'), cache, path.join(base, 'backups'), path.join(base, 'generator'));
  const { issues } = await workshop.analyzeMapFor171Fix('ctf_light');
  assert.deepEqual(issues.map((i) => [i.pmsWidth, i.propIndices.length, i.recommended]).sort((a, b) => Number(a[0]) - Number(b[0])),
    [[256, 2, false], [512, 1, true], [1024, 1, false]], 'one scaled-down copy is enough to leave its group unticked');
});
