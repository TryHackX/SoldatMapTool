import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MissingSceneryPanel, useMissingDraft } from '../src/client/components/MissingSceneryPanel';
import { SoldatMapScanner } from '../src/server/soldatScanner';
import { reviewMissingScenery } from '../src/server/missingScenery';
import { repairFaults } from '../src/shared/mapFaults';
import { isBottomless, parsePmsFull, parsePmsSummary } from '../src/shared/pmsParser';
import { buildSyntheticPms } from './helpers';

/** A map as the editor saves it, with its collision grid */
const solidPms = (map: Parameters<typeof buildSyntheticPms>[0]) => repairFaults(buildSyntheticPms(map), ['walls']);

async function setup(t: TestContext, files: Record<string, Uint8Array | string>) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-missing-scenery-'));
  const root = path.join(base, 'game');
  const write = (filename: string, value: Uint8Array | string) => {
    const file = path.join(root, filename);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, value);
  };
  for (const [filename, value] of Object.entries(files)) write(filename, value);
  const cache = path.join(base, 'cache');
  const thumbs = path.join(cache, 'thumbnails');
  fs.mkdirSync(thumbs, { recursive: true });
  const scanner = new SoldatMapScanner(root, [
    { id: 'pack', path: path.join(root, 'packs'), label: 'Extra', recursive: true, enabled: true },
  ], [], cache, thumbs);
  t.after(() => {
    scanner.close();
    fs.rmSync(base, { recursive: true, force: true });
  });
  await scanner.scanAsync(true);
  const maps = scanner.getAllEntries().map(({ id }) => ({ id }));
  const output = path.join(base, 'exports');
  return { scanner, maps, root, output, write };
}

test('only missing definitions and placements disappear, including duplicate and dormant references', async t => {
  const bytes = Buffer.concat([solidPms({
    props: 8, scenery: ['tree.BMP', 'lost.bmp', 'rock.png', 'LOST.bmp', 'stock.png', 'dl.png', 'available.png', 'unused.png'],
    spawns: 2, colliders: 1, invalidLevelOnProp: 7,
  }), Buffer.from('custom tail')]);
  const offset = parsePmsSummary(bytes, { inspectSectorReferences: true }).gameplayOffsets!.props;
  bytes[offset + 3 * 44] = 0; // dormant occurrence of LOST.bmp
  bytes[offset + 6 * 44] = 0; // unrelated dormant record must survive and point at the same graphic
  bytes[offset + 2 * 44 + 33] = 0xe9; // non-zero padding on a reindexed prop
  const { scanner, maps, root, output } = await setup(t, {
    'maps/ctf_test.pms': bytes,
    'scenery-gfx/Tree.png': 'PNG override',
    'scenery-gfx/ROCK.PNG': 'case variant',
    'scenery-gfx/available.png': 'unused but present',
    'downloads/scenery-gfx/dl.png': 'download',
    'readonly.txt': 'scenery-gfx/stock.bmp',
  });
  const scan = await reviewMissingScenery(scanner, { maps, maxLength: 24 });
  assert.deepEqual(scan.errors, []);
  const row = scan.rows[0];
  assert.deepEqual(row.missing, [
    { name: 'lost.bmp', definitions: 2, activeProps: 1 },
    { name: 'unused.png', definitions: 1, activeProps: 0 },
  ]);
  assert.equal(row.missingTexture, 'default.bmp');
  assert.equal(row.activeProps, 1);
  assert.equal(row.removedProps, 3);
  assert.equal(row.remainingActiveProps, 4);
  assert.equal(fs.existsSync(output), false);
  const saved = await reviewMissingScenery(scanner, { maps: [row], maxLength: 24, confirm: true }, output);
  assert.deepEqual(saved.errors, []);
  assert.ok(saved.folder);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(saved.folder, 'report.json'), 'utf8')), saved);
  const result = fs.readFileSync(path.join(saved.folder, 'ctf_test_m.pms'));
  const map = parsePmsFull(result);
  assert.deepEqual(map.scenery.map(def => def.filename), ['tree.BMP', 'rock.png', 'stock.png', 'dl.png', 'available.png']);
  assert.deepEqual(map.props.map(prop => prop.style), [1, 2, 3, 4, 5]);
  assert.equal(map.props[4].active, false);
  assert.equal(map.props[1].raw![33], 0xe9);
  assert.deepEqual(result.subarray(0, offset - 4), bytes.subarray(0, offset - 4));
  assert.deepEqual(result.subarray(offset + 5 * 44 + 4 + 5 * 55), bytes.subarray(offset + 8 * 44 + 4 + 8 * 55));
  assert.deepEqual(fs.readFileSync(path.join(root, 'maps/ctf_test.pms')), bytes);
  assert.deepEqual(fs.readdirSync(path.join(root, 'maps')), ['ctf_test.pms']);
});

test('the copy of a map without its collision grid gets one', async t => {
  const lost = { props: 2, scenery: ['gone.bmp'] };
  const { scanner, maps, output } = await setup(t, { 'maps/air.pms': buildSyntheticPms(lost), 'maps/solid.pms': solidPms(lost) });
  const scan = await reviewMissingScenery(scanner, { maps, maxLength: 24 });
  assert.deepEqual(scan.rows.map(row => [row.name, row.madeSolid]).sort(), [['air.pms', true], ['solid.pms', false]]);
  const { folder } = await reviewMissingScenery(scanner, { maps: scan.rows, maxLength: 24, confirm: true }, output);
  assert.equal(isBottomless(parsePmsFull(fs.readFileSync(path.join(folder!, 'air_m.pms')))), false);
});

test('confirmation, reviewed source bytes and a fresh dependency check are required for every copy', async t => {
  const source = buildSyntheticPms({ props: 2, scenery: ['gone.bmp', 'second.png'] });
  const { scanner, maps, output, write } = await setup(t, {
    'maps/one.pms': source, 'maps/two.pms': source, 'maps/three.pms': source,
    'textures/default.bmp': 'texture',
  });
  const scan = await reviewMissingScenery(scanner, { maps, maxLength: 24 });
  const request = { maps: scan.rows, maxLength: 24, confirm: true };
  await assert.rejects(reviewMissingScenery(scanner, { ...request, confirm: false }, output), /confirm/i);
  await assert.rejects(reviewMissingScenery(scanner, { ...request, maps }, output), /confirm/i);
  await assert.rejects(reviewMissingScenery(scanner, { ...request, maps: [maps[0], maps[0]] }, output));
  write('maps/one.pms', buildSyntheticPms({ props: 2, scenery: ['gone.bmp', 'second.png'], title: 'edited' }));
  const partial = await reviewMissingScenery(scanner, request, output);
  assert.deepEqual(partial.errors.map(item => item.id), ['one']);
  assert.equal(partial.rows.length, 2);
  assert.ok(partial.folder);
  for (const row of partial.rows) {
    const map = parsePmsFull(fs.readFileSync(path.join(partial.folder, row.filename!)));
    assert.deepEqual(map.props, []);
    assert.deepEqual(map.scenery, []);
  }
  write('scenery-gfx/Gone.PNG', 'recovered between scan and export');
  const stale = await reviewMissingScenery(scanner, request, output);
  assert.equal(stale.folder, null);
  assert.equal(stale.errors.length, 3);
  const refreshed = await reviewMissingScenery(scanner, { maps, maxLength: 24 });
  assert.deepEqual(refreshed.rows[0].missing.map(item => item.name), ['second.png']);
});

test('package-local overrides survive and duplicate output names remain stable across batch selections', async t => {
  const source = buildSyntheticPms({ props: 2, scenery: ['pack.bmp', 'missing.png'] });
  const { scanner, maps, output } = await setup(t, {
    'packs/a/maps/ctf_a_very_long_duplicate.pms': source, 'packs/a/SCENERY-GFX/Pack.png': 'found',
    'packs/b/maps/ctf_a_very_long_duplicate.pms': source,
    'textures/default.bmp': 'texture',
  });
  const scan = await reviewMissingScenery(scanner, { maps, maxLength: 16 });
  assert.deepEqual(scan.errors, []);
  assert.equal(scan.rows.length, 2);
  assert.deepEqual(scan.rows.map(row => row.activeProps).sort(), [1, 2]);
  assert.notEqual(scan.rows[0].filename, scan.rows[1].filename);
  for (const row of scan.rows) {
    assert.ok(row.filename!.length <= 20);
    const saved = await reviewMissingScenery(scanner, { maps: [row], maxLength: 16, confirm: true }, output);
    assert.deepEqual(saved.errors, []);
    assert.equal(saved.rows[0].filename, row.filename);
  }
});

test('texture-only, malformed and still oversized maps do not yield scenery copies', async t => {
  const unknown = buildSyntheticPms({ props: 1 });
  unknown[0] = 12;
  const { scanner, maps, output } = await setup(t, {
    'maps/texture.pms': buildSyntheticPms({ scenery: [], props: 0 }),
    'maps/broken.pms': buildSyntheticPms({ scenery: [], props: 1 }),
    'maps/truncated.pms': buildSyntheticPms({ props: 1 }).slice(0, -2),
    'maps/oversize.pms': buildSyntheticPms({ props: 1, colliders: 129 }),
    'maps/unknown.pms': unknown,
  });
  const scan = await reviewMissingScenery(scanner, { maps, maxLength: 24 });
  assert.equal(scan.errors.length, 4);
  assert.match(scan.errors.find(item => item.id === 'unknown')!.error, /version 12/);
  assert.equal(scan.rows.length, 1);
  assert.equal(scan.rows[0].missingTexture, 'default.bmp');
  assert.equal(scan.rows[0].filename, null);
  const saved = await reviewMissingScenery(scanner, { maps: scan.rows, maxLength: 24, confirm: true }, output);
  assert.equal(saved.errors.length, 1);
  assert.equal(fs.existsSync(output), false);
  const current = scanner.getMapEntry('texture');
  const markup = renderToStaticMarkup(createElement(() => createElement(MissingSceneryPanel, {
    current, batchCount: 5, batchLabel: 'Filtered',
    resolve: async () => [], busy: false, setBusy: () => {}, maxLength: 24, draft: useMissingDraft(),
  })));
  assert.match(markup, /Check texture.pms/);
  assert.match(markup, /Check map list \(5\)/);
  assert.doesNotMatch(markup, /Export \*_m/);
});
