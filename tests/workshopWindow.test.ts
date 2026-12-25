import { all, click, get, render, serve, settle, type } from './dom';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, type ComponentProps } from 'react';
import { MapWorkshopModal } from '../src/client/components/MapWorkshopModal';
import { getAssetCacheEpoch } from '../src/client/renderer/assetLoader';
import { runOptimizeBatch } from '../src/client/renderer/optimizeBatch';
import { executeSceneryOptimization } from '../src/client/renderer/SceneryLayerBaker';
import { SoldatWebGLRenderer } from '../src/client/renderer/SoldatWebGLRenderer';
import { WALL_PLAN_VERSION } from '../src/shared/wallProtection';
import { wallExporter } from '../src/client/utils/wallExport';
import { parsePmsFull } from '../src/shared/pmsParser';
import { createEmptyMap } from '../src/shared/emptyMap';
import { buildSyntheticPms } from './helpers';
import type { MissingSceneryRow } from '../src/shared/missingScenery';
import type { MapCompactEntry, MapOptimizePlanResponse, OptimizeMapOptions } from '../src/shared/apiTypes';

const plan = (baseName: string, extra: Partial<MapOptimizePlanResponse> = {}): MapOptimizePlanResponse => ({
  mapId: baseName, baseName, derivedBaseName: baseName + '_a', totalActivePropsBefore: 5, preservedPropsCount: 5,
  estimatedTotalPropsAfter: 5, groups: [], preservedSample: [], estimatedMegapixelsBySupersample: [1, 1, 1, 1], layout: [], appliedPropFixes: [], ...extra,
});
const saved = { result: { derivedBaseName: 'ctf_x_a', outputMapPath: 'C:\\maps\\ctf_x_a.pms', generatedPngFiles: [], propsBefore: 5, propsAfter: 5, madeSolid: true,
  totalPngBytes: 0, newMapId: null, removedOrphanPngs: 0, backupDir: null, limitWarnings: [] }, meta: {} };

/** The Workshop on one map; `routes` answer its requests */
async function workshop(t: TestContext, tab: 'fix' | 'optimize' | undefined, baseName: string, routes: Parameters<typeof serve>[0],
  more: Partial<ComponentProps<typeof MapWorkshopModal>> = {}) {
  const server = serve({ ['/api/workshop/fix-analyze/' + baseName]: { mapId: baseName, issues: [], unusedSceneryCount: 0 }, '/api/workshop/optimize-plan': plan(baseName), ...routes });
  t.after(server.restore);
  const entry = { id: baseName, baseName, fileName: baseName + '.pms' } as MapCompactEntry;
  const props: ComponentProps<typeof MapWorkshopModal> = { open: true, initialTab: tab, onClose() {},
    currentMapEntry: entry, currentMapData: createEmptyMap(), preferClassicBmp: false, batchCount: 3, batchSourceLabel: 'pack',
    onResolveBatchCandidates: async () => [entry], onApplyLivePreviewMap() {}, onMetaUpdated() {}, onSelectMapById() {}, ...more };
  const { rerender } = await render(createElement(MapWorkshopModal, props));
  await settle(200);
  get('dialog', 'Map workshop');
  const change = async (next: typeof more) => { Object.assign(props, next); await rerender(createElement(MapWorkshopModal, { ...props })); await settle(200); };
  return Object.assign(server.calls, { change });
}
const openTab = () => all('button', /^(Merge layers or archive|Missing scenery|Wall protection|Scenery sizes 1\.7\.1)$/).filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent);
const entries = (count: number, name = 'ctf_m') => Array.from({ length: count }, (_, i) => ({ id: name + i, baseName: name + i, fileName: `${name}${i}.pms`, crc32: 0 }) as MapCompactEntry);
const page = () => document.body.textContent!;

test('the Workshop refuses only maps the server knows as merged, and names an original only when there is one', async (t) => {
  for (const [name, mergedFrom, text] of [
    ['climb_a', undefined, null],
    ['ctf_x_o', { original: 'ctf_x' }, /already is a result of merging.*Merge the original map ctf_x instead/],
    ['ctf_y_o', { original: null }, /already is a result of merging/],
  ] as const) {
    await workshop(t, 'optimize', name, { '/api/workshop/optimize-plan': plan(name, { mergedFrom }) });
    await click(get('radio', /Archive/));
    await settle(200);
    const save = get('button', /^Archive and save/) as HTMLButtonElement;
    assert.equal(save.disabled, Boolean(mergedFrom), name);
    if (text) assert.match(page(), text); else assert.doesNotMatch(page(), /result of merging/);
    if (name === 'ctf_y_o') assert.doesNotMatch(page(), /Merge the original map/);
    document.body.replaceChildren();
  }
});

/** The merging opens a graphics context even when there is nothing to merge */
function withoutGraphics(t: TestContext) {
  const getContext = HTMLCanvasElement.prototype.getContext, destroy = SoldatWebGLRenderer.prototype.destroy;
  HTMLCanvasElement.prototype.getContext = (() => new Proxy({}, { get: (_, key) => () => (key === 'isContextLost' ? false : {}) })) as unknown as typeof getContext;
  SoldatWebGLRenderer.prototype.destroy = () => {};
  t.after(() => { HTMLCanvasElement.prototype.getContext = getContext; SoldatWebGLRenderer.prototype.destroy = destroy; });
}

test('while the map is being saved nothing can be cancelled, and the result is shown', async (t) => {
  withoutGraphics(t);
  let finish = () => {};
  await workshop(t, 'optimize', 'ctf_x', {
    '/api/workshop/optimize-plan': plan('ctf_x'),
    '/api/workshop/optimize-check': { derivedBaseName: 'ctf_x_a', outputMapPath: saved.result.outputMapPath, mapExists: false, existingPngFiles: [] },
    '/api/workshop/optimize-session': { sessionId: 'one' },
    '/api/workshop/optimize-session/one/commit': () => new Promise((done) => { finish = () => done({ ...saved, result: { ...saved.result, generatedPngFiles: ['ctf_x_a_b1.png'] } }); }),
  });
  await click(get('radio', /Archive/));
  await type(get('field', /^Auto/), '1');
  await settle(200);
  await click(get('button', /^Archive and save/));
  await settle(50);
  assert.match(page(), /Saving ctf_x_a\.pms/);
  assert.equal((get('button', 'Cancel') as HTMLButtonElement).disabled, true);
  assert.ok(get('radio', /Archive/).matches(':disabled') || get('radio', /Archive/).closest('fieldset')!.disabled, 'the settings of a run cannot be changed');
  finish();
  await settle(50);
  assert.equal(all('button', 'Cancel').length, 0);
  assert.equal(get('button', /Show folder/).tagName, 'BUTTON');
  assert.match(page(), /Nothing was solid: players fell through the whole map/);
  await type(get('field', /^Auto/), '3');
  assert.match(page(), /Quality: 1×/, 'the quality the layers were made with');
});

test('a cancel that comes while the server saves does not hide the saved map', async (t) => {
  const stop = new AbortController();
  const server = serve({
    '/api/workshop/optimize-session': { sessionId: 'one' },
    '/api/workshop/optimize-session/one/commit': () => { stop.abort(); return saved; },
  });
  t.after(server.restore);
  // As the browser does: a request whose signal is aborted has no answer
  const answered = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    const answer = await answered(input, init);
    init?.signal?.throwIfAborted();
    return answer;
  }) as typeof fetch;
  const options = { destination: 'exports_optimized' } as OptimizeMapOptions;
  const { result } = await executeSceneryOptimization('ctf_x', createEmptyMap(), options, undefined, stop.signal, { plan: plan('ctf_x'), tiles: [] });
  assert.equal(result.outputMapPath, saved.result.outputMapPath);
});

test('after a batch repair the page says why files were skipped and which maps were left out', async (t) => {
  const item = { mapId: 'ctf_x', baseName: 'ctf_x', modeGroupName: 'CTF', derivedBaseName: 'ctf_x_f', affectedPropCount: 1, issueSummary: [], alreadyHasFixedSibling: false };
  const calls = await workshop(t, 'fix', 'ctf_x', {
    '/api/workshop/fix-batch-scan': { items: [item], skippedResults: 2, unreadable: 0 },
    '/api/workshop/fix-batch-apply': { fixedMapIds: [], totalFixedProps: 0, madeSolid: 0, skippedExistingCount: 1, failed: [], stoppedEarly: false, outputDir: null },
  });
  await click(get('button', /^Find and fix/));
  await click(get('button', 'Look for maps with 1.7.1 errors'));
  await settle();
  assert.match(page(), /Left out 2 maps that already are repaired ones/);
  await click(get('button', /^Fix selected maps/));
  await settle();
  assert.match(page(), /already existed \(tick “Replace earlier results” below/);
  await click(get('checkbox', /^Replace earlier results/));
  await click(get('button', /^Fix selected maps/));
  await settle();
  assert.match(page(), /Skipped 1 map: its _f file was not made by Studio or has been changed/);
  assert.doesNotMatch(page(), /tick “/);
  assert.deepEqual(calls.filter((c) => c.path.endsWith('fix-batch-apply')).map((c) => (c.body as { overwriteExisting: boolean }).overwriteExisting), [false, true]);
});

test('a batch of merging leaves out maps with merged layers, not every name that ends in _a', async (t) => {
  const server = serve({
    '/api/workshop/optimize-plan': (body: unknown) => {
      const { mapId } = body as { mapId: string };
      return plan(mapId, { groups: [{ groupId: 'b1' }] as MapOptimizePlanResponse['groups'], mergedFrom: mapId === 'ctf_x_o' ? { original: 'ctf_x' } : undefined });
    },
    '/api/workshop/optimize-check': { mapExists: true, existingWasGeneratedByStudio: false },
  });
  t.after(server.restore);
  const maps = ['climb_a', 'ctf_x_o'].map((id) => ({ id, baseName: id }));
  const { items } = await runOptimizeBatch(maps, {} as OptimizeMapOptions, 2, false, () => {}, new AbortController().signal);
  assert.deepEqual(items.map((i) => [i.mapId, i.status]), [['climb_a', 'skipped_exists'], ['ctf_x_o', 'skipped_derived']]);
});

/** A batch over these maps; `checks` and `commits` answer for single maps, and the policy of every save is noted */
async function batch(t: TestContext, ids: string[], { overwriteOwn = false, plans = {}, checks = {}, commit = () => saved as unknown, stop = new AbortController() }: {
  overwriteOwn?: boolean; plans?: Record<string, Partial<MapOptimizePlanResponse>>; checks?: Record<string, object>; commit?: () => unknown; stop?: AbortController }) {
  withoutGraphics(t);
  const policies: unknown[] = [], id = (body: unknown) => (body as { mapId: string }).mapId;
  const server = serve({
    '/api/workshop/optimize-plan': (body: unknown) => plan(id(body), plans[id(body)]),
    '/api/workshop/optimize-check': (body: unknown) => checks[id(body)] ?? { mapExists: false },
    ...Object.fromEntries(ids.map((name) => [`/api/maps/${name}/raw`, () => new Response(buildSyntheticPms({ props: 1 }) as BodyInit)])),
    '/api/workshop/optimize-session': { sessionId: 'one' },
    '/api/workshop/optimize-session/one': {},
    '/api/workshop/optimize-session/one/commit': (body: unknown) => { policies.push((body as { overwritePolicy: string }).overwritePolicy); return commit(); },
  });
  t.after(server.restore);
  const options = { archive: true, destination: 'exports_optimized' } as OptimizeMapOptions;
  const summary = await runOptimizeBatch(ids.map((name) => ({ id: name, baseName: name })), options, 2, overwriteOwn, () => {}, stop.signal);
  return { summary, policies, states: summary.items.map((i) => i.status) };
}

test('a batch of merging replaces only its own earlier results, and only when that was allowed', async (t) => {
  const checks = { ctf_own: { mapExists: true, existingWasGeneratedByStudio: true }, ctf_mine: { mapExists: true, existingWasGeneratedByStudio: false } };
  const ids = ['ctf_new', 'ctf_own', 'ctf_mine'];
  const kept = await batch(t, ids, { checks });
  assert.deepEqual([kept.states, kept.policies], [['done', 'skipped_exists', 'skipped_exists'], ['never']]);
  const replaced = await batch(t, ids, { checks, overwriteOwn: true });
  assert.deepEqual([replaced.states, replaced.policies], [['done', 'done', 'skipped_exists'], ['never', 'own']]);
  // The file appeared or was changed between the question and the save
  const late = await batch(t, ['ctf_new'], { commit: () => Response.json({ error: 'The file exists' }, { status: 409 }) });
  assert.deepEqual([late.states, late.summary.failed, late.summary.items[0].detail], [['skipped_exists'], 0, 'The file exists']);
});

test('a batch of merging gives a result name to one map only', async (t) => {
  const { summary, states } = await batch(t, ['ctf_long_name_1', 'ctf_long_name_2'],
    { plans: { ctf_long_name_1: { derivedBaseName: 'ctf_long_a' }, ctf_long_name_2: { derivedBaseName: 'CTF_Long_a' } } });
  assert.deepEqual(states, ['done', 'failed']);
  assert.match(summary.items[1].detail!, /the same name as ctf_long_name_1/);
});

test('a batch of merging stops after five errors in a row, and a skipped map breaks the row', async (t) => {
  const ids = Array.from({ length: 12 }, (_, i) => 'ctf_' + i);
  const { summary, states } = await batch(t, ids, { checks: { ctf_4: { mapExists: true } }, commit: () => Response.json({ error: 'The disk is full' }, { status: 500 }) });
  assert.deepEqual(states, [...Array(4).fill('failed'), 'skipped_exists', ...Array(5).fill('failed')]);
  assert.deepEqual([summary.stoppedEarly, summary.failed, summary.processed, summary.cancelled], [true, 9, 10, false]);
});

test('a batch of merging that is cancelled between two maps leaves the rest alone', async (t) => {
  const stop = new AbortController();
  const { summary, states } = await batch(t, ['ctf_a', 'ctf_b'], { stop, commit: () => { stop.abort(); return saved; } });
  assert.deepEqual([states, summary.cancelled, summary.stoppedEarly], [['done'], true, false]);
});

test('a batch of merging that is cancelled during a save still says whether that map was saved', async (t) => {
  withoutGraphics(t);
  for (const [answer, status] of [
    [() => saved, 'done'],
    [() => Response.json({ error: 'The disk is full' }, { status: 500 }), 'failed'],
  ] as const) {
    const stop = new AbortController();
    const server = serve({
      '/api/workshop/optimize-plan': plan('ctf_x'),
      '/api/workshop/optimize-check': { mapExists: false },
      '/api/maps/ctf_x/raw': () => new Response(buildSyntheticPms({ props: 1 }) as BodyInit),
      '/api/workshop/optimize-session': { sessionId: 'one' },
      '/api/workshop/optimize-session/one': {},
      '/api/workshop/optimize-session/one/commit': () => { stop.abort(); return answer(); },
    });
    const options = { archive: true, destination: 'exports_optimized' } as OptimizeMapOptions;
    const summary = await runOptimizeBatch(['ctf_x', 'ctf_y'].map((id) => ({ id, baseName: id })), options, 2, false, () => {}, stop.signal);
    server.restore();
    assert.deepEqual([summary.items.map((i) => [i.mapId, i.status]), summary.cancelled], [[['ctf_x', status]], true]);
  }
});

test('a batch of merging into the game folder forgets the loaded pictures once, after its last map', async (t) => {
  withoutGraphics(t);
  const server = serve({
    '/api/workshop/optimize-plan': (body: unknown) => plan((body as { mapId: string }).mapId),
    '/api/workshop/optimize-check': { mapExists: false },
    ...Object.fromEntries(['ctf_x', 'ctf_y'].map((id) => [`/api/maps/${id}/raw`, () => new Response(buildSyntheticPms({ props: 1 }) as BodyInit)])),
    '/api/workshop/optimize-session': { sessionId: 'one' },
    '/api/workshop/optimize-session/one/commit': saved,
  });
  t.after(server.restore);
  const before = getAssetCacheEpoch();
  const options = { archive: true, destination: 'soldat_maps' } as OptimizeMapOptions;
  const summary = await runOptimizeBatch(['ctf_x', 'ctf_y'].map((id) => ({ id, baseName: id })), options, 2, false, () => {}, new AbortController().signal);
  assert.equal(summary.done, 2);
  assert.equal(getAssetCacheEpoch(), before + 1);
});

test('the Workshop opens on what the map needs and names it', async (t) => {
  const issues = [{ key: 'tree', recommended: true, propIndices: [1, 2], sceneryName: 'tree.png', reasonLabel: '', sampleScaleX: 1, sampleScaleY: 1, pmsWidth: 64, pmsHeight: 64, expectedWidth: 25, expectedHeight: 17 }];
  const groups = [{ groupId: 'b', level: 0, propIndices: [0, 1, 2], worldBounds: {} }] as unknown as MapOptimizePlanResponse['groups'];
  for (const [entry, found, merged, tab, needs] of [
    [{ missingAssetsCount: 2 }, issues, [], 'Missing scenery', ['2 missing files', '2 sceneries with a wrong size']],
    [{}, issues, groups, 'Scenery sizes 1.7.1', ['2 sceneries with a wrong size', '3 sceneries to merge']],
    [{}, [], groups, 'Merge layers or archive', ['3 sceneries to merge']],
    [{}, [], [], 'Merge layers or archive', []],
  ] as const) {
    await workshop(t, undefined, 'ctf_x', {
      '/api/workshop/fix-analyze/ctf_x': { mapId: 'ctf_x', issues: found, unusedSceneryCount: 0 },
      '/api/workshop/optimize-plan': plan('ctf_x', { groups: groups === merged ? groups : [] }),
    }, { currentMapEntry: { id: 'ctf_x', baseName: 'ctf_x', ...entry } as MapCompactEntry });
    await settle(100);
    assert.deepEqual(openTab(), [tab]);
    assert.deepEqual(all('button', /missing file|wrong size|to merge/).map((b) => b.textContent), needs);
    if (!needs.length) assert.match(page(), /What ctf_x needs:nothing\./);
    document.body.replaceChildren();
  }
});

test('a scan of wrong sizes goes in portions, can be stopped, and its list ends with other maps or settings', async (t) => {
  const maps = entries(250);
  let release = () => {};
  const item = (id: string) => ({ mapId: id, baseName: id, modeGroupName: 'CTF', derivedBaseName: id.replace('m100', 'm1') + '_f', affectedPropCount: 1, issueSummary: [], alreadyHasFixedSibling: false });
  const calls = await workshop(t, 'fix', 'ctf_x', {
    '/api/workshop/fix-batch-scan': async (body: unknown) => {
      const { mapIds } = body as { mapIds: string[] };
      if (mapIds[0] === 'ctf_m100') await new Promise<void>((done) => { release = done; });
      // The names of ctf_m1 and ctf_m100 are shortened to the same one, and they come in different portions
      return { items: mapIds.filter((id) => ['ctf_m1', 'ctf_m10', 'ctf_m100'].includes(id)).map(item), skippedResults: 1, unreadable: 2 };
    },
  }, { onResolveBatchCandidates: async () => maps });
  await click(get('button', /^Find and fix/));
  await click(get('button', 'Look for maps with 1.7.1 errors'));
  await settle(20);
  assert.match(page(), /Scanning maps\.\.\. 100 of 250/);
  assert.equal((get('button', 'Close workshop') as HTMLButtonElement).disabled, true);
  await click(get('button', 'Stop'));
  release();
  await settle(20);
  assert.match(page(), /Stopped after \d+ of 250 maps/);
  await click(get('button', 'Look for maps with 1.7.1 errors'));
  await settle(20);
  release();
  await settle(20);
  assert.match(page(), /6 maps could not be read and were not checked/);
  assert.match(page(), /Maps with scenery errors: 3 \(selected: 2\)/);
  assert.equal(all('any', 'Same name as the result of ctf_m1').length, 1);
  const portions = calls.filter((c) => c.path.endsWith('fix-batch-scan')).slice(-3).map((c) => (c.body as { mapIds: string[] }).mapIds.length);
  assert.deepEqual(portions, [100, 100, 50]);

  const repair = () => get('button', /^Fix selected maps/) as HTMLButtonElement;
  assert.equal(repair().disabled, false);
  await type(get('field', /^16 characters/), '16');
  assert.match(page(), /The map list or the settings have changed since the last search/);
  assert.equal(repair().disabled, true);
  await type(get('field', /^16 characters/), '24');
  assert.equal(repair().disabled, false);
  await calls.change({ onResolveBatchCandidates: async () => maps.slice(0, 1) });
  assert.match(page(), /The map list or the settings have changed since the last search/);
  assert.equal(repair().disabled, true);
});

test('a batch repair goes in portions, stops after the running one and is green only when all went well', async (t) => {
  const maps = entries(60);
  let refuse = true, release = () => {};
  const calls = await workshop(t, 'fix', 'ctf_x', {
    '/api/workshop/fix-batch-scan': (body: unknown) => ({ skippedResults: 0, unreadable: 0, items: (body as { mapIds: string[] }).mapIds.map((id) => ({
      mapId: id, baseName: id, modeGroupName: 'CTF', derivedBaseName: id + '_f', affectedPropCount: 1, issueSummary: [], alreadyHasFixedSibling: false })) }),
    '/api/workshop/fix-batch-apply': async (body: unknown) => {
      const { mapIds } = body as { mapIds: string[] };
      if (refuse) return { fixedMapIds: [], totalFixedProps: 0, madeSolid: 0, skippedExistingCount: 0, stoppedEarly: true, outputDir: null, failed: mapIds.slice(0, 5).map((mapId) => ({ mapId, error: 'write protected' })) };
      await new Promise<void>((done) => { release = done; });
      return { fixedMapIds: mapIds, totalFixedProps: mapIds.length, madeSolid: mapIds.length, skippedExistingCount: 0, stoppedEarly: false, outputDir: 'C:\\maps', failed: [] };
    },
    '/api/index/meta': {},
  }, { onResolveBatchCandidates: async () => maps });
  const sent = () => calls.filter((c) => c.path.endsWith('fix-batch-apply')).map((c) => (c.body as { mapIds: string[] }).mapIds.length);
  const result = () => document.querySelector('.border-red-700, .border-amber-500\\/40.bg-amber-950\\/50, .border-emerald-500\\/40.bg-emerald-950\\/60')!;
  await click(get('button', /^Find and fix/));
  await click(get('button', 'Look for maps with 1.7.1 errors'));
  await settle(20);
  await click(get('button', /^Fix selected maps/));
  await settle(20);
  assert.deepEqual(sent(), [25], 'after five errors in a row nothing more is sent');
  assert.match(result().className, /border-red/);
  assert.match(result().textContent!, /Stopped after 5 of 60 maps because of the errors\..*Errors: 5 \(e\.g\. ctf_m0: write protected\)/);

  refuse = false;
  await click(get('button', /^Fix selected maps/));
  await settle(20);
  await click(get('button', 'Stop'));
  release();
  await settle(20);
  assert.deepEqual(sent(), [25, 25]);
  assert.match(result().className, /border-amber/);
  assert.match(result().textContent!, /Created 25 fixed.*Nothing was solid on 25 maps.*Stopped after 25 of 60 maps\./);
  assert.match(page(), /Maps with scenery errors: 60 \(selected: 35\)/, 'finished maps lose their tick');
  assert.equal(all('any', 'Already has an _f file on disk').length, 25);

  await click(get('button', /^Fix selected maps/));
  await settle(20); release(); await settle(20); release(); await settle(20);
  assert.deepEqual(sent(), [25, 25, 25, 10]);
  assert.match(result().className, /border-emerald/);
});

test('the report of missing scenery survives another tab and a closed window, and says when it is an earlier one', async (t) => {
  const row = (id: string) => ({ id, name: id + '.pms', source: 'Soldat', filename: id + '_m.pms', review: '', missing: [], activeProps: 0, removedProps: 0, remainingActiveProps: 1, missingTexture: null, madeSolid: false }) satisfies MissingSceneryRow;
  const maps = entries(700);
  const calls = await workshop(t, undefined, 'ctf_x', {
    '/api/workshop/missing-scenery/scan': (body: unknown) => {
      const ids = (body as { maps: Array<{ id: string }> }).maps.map((m) => m.id);
      return { checked: ids.length, rows: [row(ids[0]), row(ids[1])], errors: [], folder: null };
    },
    '/api/workshop/fix-analyze/ctf_m0': { mapId: 'ctf_m0', issues: [], unusedSceneryCount: 0 },
  }, { onResolveBatchCandidates: async () => maps });
  await click(get('button', 'Missing scenery'));
  await click(get('button', /^Check map list/));
  await settle(20);
  assert.deepEqual(calls.filter((c) => c.path.endsWith('/scan')).map((c) => (c.body as { maps: unknown[] }).maps.length), [500, 200]);
  assert.match(page(), /Checked · 700 {3}Missing scenery · 4/);
  await click(get('checkbox', /ctf_m1\.pms/));
  await click(get('button', 'Wall protection'));
  await calls.change({ open: false });
  await calls.change({ open: true, currentMapEntry: maps[0] });
  await click(get('button', 'Missing scenery'));
  assert.equal((get('checkbox', /ctf_m1\.pms/) as HTMLInputElement).checked, true);
  assert.doesNotMatch(page(), /earlier map list/);
  await calls.change({ onResolveBatchCandidates: async () => [] });
  assert.match(page(), /This result is for an earlier map list/);
  await type(get('field', /^16 characters/), '16');
  assert.match(page(), /The name length limit changed\. Check the maps again/);
  assert.doesNotMatch(page(), /ctf_m1\.pms/);
});

test('the wall list stays with its choices and says how many maps are protected completely', async (t) => {
  const bytes = buildSyntheticPms({ props: 1 }), { crc32 } = parsePmsFull(bytes);
  const maps = entries(4).map((e) => ({ ...e, crc32 }));
  const list = async () => maps;
  const worker = globalThis.Worker;
  globalThis.Worker = class { postMessage() {} terminate() {} } as unknown as typeof Worker;
  t.after(() => { globalThis.Worker = worker; });
  const exported: string[] = [];
  const calls = await workshop(t, 'optimize', 'ctf_x', Object.fromEntries([
    ['/api/workshop/fix-analyze/ctf_x', { mapId: 'ctf_x', issues: [], unusedSceneryCount: 0 }],
    ['/api/workshop/wall-protection', { version: WALL_PLAN_VERSION }],
    ...['ctf_x', ...maps.map((m) => m.id)].map((id) => [`/api/maps/${id}/raw`, () => new Response(bytes as BodyInit)]),
    ...maps.map((m) => ['/api/workshop/wall-protection/' + m.id, () => { exported.push(m.id); return { added: 1, folder: 'C:\\guarded', filename: m.id + '_g.pms' }; }]),
  ]), { onResolveBatchCandidates: list });
  await click(get('button', 'Wall protection'));
  await click(get('button', /^Map list/));
  await settle(50);
  assert.match(page(), /Whole map: 4 · only painted areas: 0 · left out: 0/);
  await click(get('button', 'Only painted areas'));
  await settle(20);
  assert.match(page(), /Whole map: 0 · only painted areas: 1 · left out: 3/, 'one painted map does not protect the others completely');
  await type(get('field', /leave out/), 'all');
  assert.match(page(), /Whole map: 3 · only painted areas: 1 · left out: 0/);
  await type(get('field', /leave out/), 'skip');
  await click(get('button', 'Missing scenery'));
  await calls.change({ open: false });
  await calls.change({ open: true });
  await click(get('button', 'Wall protection'));
  await settle(50);
  await click(get('button', 'Export protected copies (1)'));
  await settle(50);
  assert.deepEqual(exported, ['ctf_m0']);
  await click(get('button', 'Merge layers or archive'));
  await click(get('button', 'Wall protection'));
  await settle(20);
  assert.match(page(), /Saved: 1 .*ctf_m0 → ctf_m0_g\.pms/);
});

test('the wall export of a page newer than the server asks for a restart and writes nothing', async (t) => {
  const { calls, restore } = serve({ 'POST /api/workshop/wall-protection/ctf_x': { added: 1 },
    'GET /api/workshop/wall-protection': () => Response.json({ version: WALL_PLAN_VERSION - 1 }) });
  t.after(restore);
  await assert.rejects(wallExporter('run', 24), /^Error: Start the program again, then save the copies again\.$/);
  assert.deepEqual(calls.map((call) => call.path), ['/api/workshop/wall-protection']);
});
