import { all, click, get, nameOf, press, render, serve, settle, type } from './dom';
import { graphics } from './graphicsCard';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test, { type TestContext } from 'node:test';
import express from 'express';
import { createElement, type ComponentProps } from 'react';
import { CopiesOfMap } from '../src/client/components/CopiesOfMap';
import { MapInspectorDrawer } from '../src/client/components/MapInspectorDrawer';
import { MapSimilarityModal, SimilarPictures } from '../src/client/components/MapSimilarityModal';
import { PreviewCompare } from '../src/client/components/SelectedMapsCompare';
import { trainingLabelsRouter } from '../src/server/trainingLabels';
import { labelledLibrary, storeRevision, takeBack } from '../src/server/trainingStore';
import { UndoBar } from '../src/client/components/UndoBar';
import { useOwnWords } from '../src/client/utils/ownWords';
import { useUndoSteps } from '../src/client/utils/useUndoSteps';
import type { MapIndexEntry } from '../src/shared/apiTypes';
import type { TrainingEdit } from '../src/shared/trainingLabels';
import { createEmptyMap, makeQuadPolys } from '../src/shared/emptyMap';
import { computeMapBounds } from '../src/shared/pmsCompiler';
import { serializePms } from '../src/shared/pmsParser';
import { tempDir } from './scratch';

const COLOUR = { r: 0, g: 0, b: 0, a: 255 }, BOX = { left: 0, top: 0, right: 900, bottom: 400, width: 900, height: 400 };
const entry = (id: string, more: object = {}) => ({
  id, baseName: id, title: '', fullPath: 'C:\\Soldat\\maps\\' + id + '.pms', crc32: 7, fileSize: 1000, mtimeMs: 1, sourceLabel: 'Soldat (main)', isVanillaMap: false, prefix: 'ctf_', modeGroupName: 'CTF',
  badgeColor: '#fff', polygonCount: 120, activePropCount: 34, activeColliderCount: 2, activeSpawnCount: 11, activeWaypointCount: 5, polyTypeCounts: { 0: 120 }, spawnTeamCounts: { 1: 11 },
  propLevelCounts: [10, 20, 4], sceneryAssets: [], textureInfo: { category: 'textures', referencedName: 'rock.bmp', status: 'vanilla', usedCount: 1, fileSize: 1 }, unusedSceneryCount: 0,
  missingAssetsCount: 0, limitViolations: [], parseWarnings: [], bgColorTop: COLOUR, bgColorBtm: COLOUR, weather: 0, steps: 0, startJet: 190, startJetGame: 100, grenadePacks: 1, medikits: 1,
  polyBounds: BOX, fullBounds: BOX, hasThumbnail: false, ...more,
}) as unknown as MapIndexEntry;

/** The panel with his words on the maps and the bar that takes them back */
function Panel({ onSaved, ...props }: Omit<ComponentProps<typeof MapInspectorDrawer>, 'ownWords'> & { onSaved: () => void }) {
  const steps = useUndoSteps(() => {}), ownWords = useOwnWords({ patch() {}, note: steps.note, onSaved });
  return createElement('div', null, createElement(MapInspectorDrawer, { ...props, ownWords }), createElement(UndoBar, { steps }));
}

/** The details panel over the real routes of the ratings; `edit` is what another window would save meanwhile. */
async function details(t: TestContext, map: Partial<MapIndexEntry> = {}) {
  const dir = tempDir('sms-details-');
  const maps = [entry('ctf_a', map), entry('ctf_b', { crc32: 8 }), entry('ctf_a_copy')], find = (id: string) => maps.find((one) => one.id === id) ?? null;
  const app = express().use('/api/library/training', trainingLabelsRouter(dir, { isIndexReady: () => true, getMapEntry: find, getMapEntryWithUserData: find,
    getAllEntries: () => maps, queryMatchingCompacts: () => maps }, () => new Map()));
  const http = app.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const real = globalThis.fetch, base = 'http://127.0.0.1:' + (http.address() as AddressInfo).port;
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (String(input) === '/api/library/undo') {
      takeBack(dir, JSON.parse(String(init!.body)).step, (id) => !!find(id));
      return Response.json({ restored: [], moved: 0, failed: [], revision: storeRevision(dir), meta: {} });
    }
    return String(input).startsWith('/api/library/training/') ? real(base + input, init) : Response.json({ copies: [] });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = real; http.close(); http.closeAllConnections(); });
  const ask = async (what: string, body: unknown) => (await real(base + '/api/library/training/' + what, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  const done: string[] = [];
  let ratings = 0, shown = maps[0];
  const panel = () => createElement(Panel, { map: shown, libraryRevision: 1, ratingsRevision: String(ratings), knownTags: ['fun'],
    onSaved: () => { ratings++; done.push('rated'); }, onSelectMapById: (id) => done.push('open ' + id), onCompareWith: (id) => done.push('compare ' + id), onOpenWorkshop: (tab) => done.push('workshop ' + tab), onServer: () => {}, onDrawOnPlan: () => done.push('plan'),
    onRenameMap: () => done.push('rename'), onDeleteMap: () => done.push('delete'), onUpdateUserData: (_id, patch) => done.push(JSON.stringify(patch)), onPicture: (file) => done.push('picture ' + file) });
  const page = await render(panel());
  const wait = async () => { await settle(60); await page.rerender(panel()); await settle(60); };
  await wait();
  return {
    done, wait, maps,
    show: async (id: string) => { shown = find(id)!; await page.rerender(panel()); await settle(60); },
    word: (id: string) => labelledLibrary(dir, maps).labels.get(id),
    edit: async (edit: TrainingEdit) => ask('edit', { edit, revision: (await ask('map', { id: 'ctf_a' })).revision }),
  };
}
const star = (n: number) => get('button', `Rate ${n} out of 5`);
const category = () => get('field', 'Your category') as HTMLSelectElement;
const text = () => document.body.textContent!;

test('the details begin with the owner\'s word, which is saved at once and can be taken back', async (t) => {
  const { word, wait, done } = await details(t);
  assert.equal(category().value, '0');
  await click(star(4.5));
  await type(category(), '4');
  await wait();
  assert.deepEqual(word('ctf_a'), { mode: 'climb', category: 'Climb', rating: 4.5 });
  assert.equal(star(4.5).getAttribute('aria-pressed'), 'true');
  assert.equal(done.filter((what) => what === 'rated').length > 0, true, 'the list and the sidebar follow');

  await click(get('button', 'Exclude'));
  await wait();
  assert.equal(word('ctf_a')?.mode, 'exclude');
  assert.equal(get('button', 'Exclude').getAttribute('aria-pressed'), 'true');
  assert.equal(word('ctf_a')?.rating, 4.5, 'the stars stay');
  await click(get('button', 'Undo'));
  await wait();
  assert.equal(word('ctf_a')?.category, 'Climb', 'the category that stood there before');
  get('button', /^Undo: ctf_a · Climb/);
  assert.match(text(), /Taken back: Excluded from training · ctf_a/);
});

test('the stars are one stop for the keyboard: the arrows go through them, Enter gives them', async (t) => {
  const { word, wait } = await details(t);
  const stars = () => all('button', /^Rate .* out of 5$/), stops = () => stars().filter((one) => one.tabIndex === 0);
  assert.deepEqual(stops(), [star(0.5)]);
  stops()[0].focus();
  await press('ArrowLeft');
  assert.equal(document.activeElement, star(0.5));
  for (let i = 0; i < 7; i++) await press('ArrowRight');
  assert.equal(document.activeElement, star(4));
  assert.deepEqual(stops(), [star(4)]);
  assert.equal(word('ctf_a')?.rating, undefined, 'going through the stars gives none');
  await click(star(4));
  await wait();
  assert.equal(word('ctf_a')?.rating, 4);
  (document.activeElement as HTMLElement).blur();
  await wait();
  assert.deepEqual(stops(), [star(4)], 'the stop is the rating he gave');
});

test('an edit stays with the map it was made on, and the next map shows only its own word', async (t) => {
  const { word, wait, show } = await details(t);
  await click(star(5));
  await show('ctf_b');
  await wait();
  assert.equal(all('button', /^Rate/).filter((one) => one.getAttribute('aria-pressed') === 'true').length, 0);
  assert.match(text(), /ctf_a · 5 ★/, 'the bar names the map whose star it takes back');
  await click(star(2));
  await wait();
  assert.deepEqual([word('ctf_a')?.rating, word('ctf_b')?.rating], [5, 2]);
});

test('the details of the map before stay in their place, switched off, until the next ones are there', async (t) => {
  const map = entry('ctf_a'), done: string[] = [];
  t.after(serve({ '/api/library/training/map': () => { throw new Error('later'); } }).restore);
  const panel = (more: object) => createElement(Panel, { map, libraryRevision: 1, ratingsRevision: '1', knownTags: [], onSaved() {}, onSelectMapById() {}, onCompareWith() {},
    onOpenWorkshop() {}, onServer() {}, onDrawOnPlan() {}, onRenameMap: () => done.push('rename'), onDeleteMap: () => done.push('delete'), onUpdateUserData() {}, onPicture() {}, ...more });
  const page = await render(panel({}));
  const box = document.querySelector('aside')!;
  box.scrollTop = 200;
  await page.rerender(panel({ outdated: true, loadingDetails: true }));
  assert.match(text(), /ctf_a/);
  assert.doesNotMatch(text(), /Loading map details/);
  for (const button of all('button')) assert.equal(button.matches(':disabled') || !!button.closest('fieldset:disabled'), true, nameOf(button));
  await page.rerender(panel({ map: entry('ctf_b') }));
  assert.deepEqual([document.querySelector('aside') === box, box.scrollTop], [true, 200]);
  await click(get('button', 'Delete'));
  assert.deepEqual(done, ['delete']);
});

test('a rating of another map in another window is no conflict, one of this map is told and stays', async (t) => {
  const { word, wait, edit, maps: [a, b] } = await details(t);
  await edit({ kind: 'assign', target: [b], rating: 1 });
  await click(star(3));
  await wait();
  assert.deepEqual([word('ctf_a')?.rating, word('ctf_b')?.rating], [3, 1]);
  await edit({ kind: 'assign', target: [a], rating: 5 });
  await click(star(1));
  await wait();
  assert.equal(word('ctf_a')?.rating, 5);
  assert.match(text(), /changed in another window/);
  assert.equal(star(5).getAttribute('aria-pressed'), 'true');
});

test('a map barred by an identical one says so, and a map whose file changed keeps its old word at hand', async (t) => {
  const { word, wait, edit, show, maps } = await details(t);
  await edit({ kind: 'assign', target: [maps[2]], categoryId: 6 });
  await edit({ kind: 'assign', target: [maps[1]], categoryId: 1, rating: 4 });
  await show('ctf_b');
  await show('ctf_a');
  assert.match(text(), /Excluded, because an identical map is\./);
  await click(get('button', 'Lift the exclusion'));
  await wait();
  assert.equal(word('ctf_a_copy'), undefined);
  maps[1].crc32++;
  await show('ctf_b');
  await wait();
  assert.match(text(), /You judged an older file of this map: CTF.* · 4 ★/);
  await click(get('button', 'Use it again'));
  await wait();
  assert.deepEqual(word('ctf_b'), { mode: 'ctf', category: 'CTF', rating: 4 });
});

test('the panel has the actions for one file, a way to the favourites and tags, and the rest folded', async (t) => {
  const { done } = await details(t, { limitViolations: [{ key: 'maxProps', label: 'Sceneries', value: 600, limit: 500 }], missingAssetsCount: 2 } as object);
  assert.match(text(), /Repair and optimize will help/);
  for (const name of ['Rename', 'Delete', 'Repair and optimize', 'Review missing files']) await click(get('button', name));
  assert.deepEqual(done, ['rename', 'delete', 'workshop undefined', 'workshop missing']);
  for (const gone of [/Edit map/, /pack/i, /1\.7\.1/, /Wall protection/]) assert.deepEqual(all('button', gone), []);
  assert.deepEqual(all('field', 'Add a tag to the map'), []);
  await click(get('button', 'More'));
  await click(get('menuitem', 'Add to favourites'));
  await click(get('button', 'More'));
  await click(get('menuitem', 'Draw on the plan of this map'));
  await click(get('button', 'More'));
  await click(get('menuitem', 'Add a tag'));
  await type(get('field', 'Add a tag to the map'), 'night');
  await press('Enter', { on: get('field', 'Add a tag to the map') });
  assert.deepEqual(done.slice(4), ['{"favorite":true}', 'plan', '{"addTags":["night"]}']);
  assert.doesNotMatch(text(), /CRC32/);
  await click(get('button', 'Terrain and surroundings'));
  assert.match(text(), /900 × 400 units/);
  assert.match(text(), /CRC32/);
});

test('copies: identical files stand there at once, the others follow, and a map left early is not looked up', async (t) => {
  const done: string[] = [];
  const server = serve({ '/api/library/near-copies/of': (_: unknown, url: URL) => url.searchParams.get('id') === 'ctf_a'
    ? { copies: [{ id: 'ctf_same', name: 'ctf_same', score: 1 }, { id: 'ctf_old', name: 'ctf_old', score: 0.8765, record: { rating: 4 } }] } : { copies: [] } });
  t.after(server.restore);
  const list = (mapId: string, identical: string[]) => createElement(CopiesOfMap, { mapId, identical, revision: 1, onCompare: (id) => done.push('compare ' + id), onOpen: (id) => done.push('open ' + id) });
  const page = await render(list('ctf_early', []));
  await settle(100);
  await page.rerender(list('ctf_a', ['ctf_same']));
  assert.match(text(), /ctf_same.*identical.*Looking for copies…/);
  await settle(400);
  assert.deepEqual(server.calls.map((call) => call.query.get('id')), ['ctf_a']);
  assert.deepEqual(all('button', /^Compare/).map(nameOf), ['Compare ctf_same with this map', 'Compare ctf_old with this map']);
  assert.match(text(), /ctf_old4 ★87%/);
  await click(get('button', 'Compare ctf_old with this map'));
  await click(get('button', 'Show ctf_old in the library'));
  assert.deepEqual(done, ['compare ctf_old', 'open ctf_old']);
  await page.rerender(list('ctf_lone', []));
  assert.doesNotMatch(text(), /ctf_old/, 'never the copies of the map before');
  await settle(400);
  assert.match(text(), /No copies in the library\./);
});

test('a pair of similar maps opens in the comparison window; similar pictures have a search of their own, which ends with its panel', async (t) => {
  const pair = { leftId: 'ctf_a', rightId: 'ctf_b', leftName: 'ctf_a', rightName: 'ctf_b', leftCrc: 1, rightCrc: 2, leftHasThumbnail: false, rightHasThumbnail: false, score: 91, reasons: ['shape'], sceneries: [] };
  let running = false;
  const state = () => ({ id: 'job', done: 1, total: 2, ...(running ? { status: 'running' } : { status: 'complete', resultCount: 1, results: [pair] }) });
  const server = serve({ '/api/library/similar/jobs': state, '/api/library/similar/jobs/job': state, '/api/library/similar/jobs/job/cancel': state, '/api/maps/ctf_a/details': entry('ctf_a'), '/api/maps/ctf_b/details': entry('ctf_b'),
    '/api/maps/ctf_a/raw': () => new Response('', { status: 404 }), '/api/maps/ctf_b/raw': () => new Response('', { status: 404 }) });
  t.after(server.restore);
  const compared: Array<[string, string]> = [];
  const scope = { ids: ['ctf_a'], query: {}, totalFiltered: 2, activeId: 'ctf_a', onOpenMap() {}, onCompare: (ids: [string, string]) => compared.push(ids) };
  const page = await render(createElement(MapSimilarityModal, { ...scope, open: true, onClose() {} }));
  await click(get('button', 'Compare maps'));
  await settle(50);
  assert.equal((server.calls[0].body as { mode: string }).mode, 'maps');
  await click(get('button', 'Compare these two'));
  assert.deepEqual(compared, [['ctf_a', 'ctf_b']]);
  await page.close();

  running = true;
  const pictures = await render(createElement(SimilarPictures, scope));
  await click(get('button', 'Compare scenery files'));
  await settle(50);
  const { mode, criteria } = server.calls.filter((call) => call.path.endsWith('/jobs')).at(-1)!.body as { mode: string; criteria: Record<string, boolean> };
  assert.deepEqual([mode, criteria.sceneryImages, criteria.shape], ['sceneries', true, false]);
  await pictures.close();
  assert.equal(server.calls.at(-1)!.path, '/api/library/similar/jobs/job/cancel');
});

test('an unsaved preview opens beside its original in the comparison window, with what changed marked and no question to the server', async (t) => {
  graphics(t);
  const make = (right: number) => { const map = createEmptyMap(); map.polygons = [...makeQuadPolys(0, 0, 200, 40), ...makeQuadPolys(400, 0, right, 40)]; return Object.assign(map, computeMapBounds(map)); };
  const before = globalThis.fetch, asked: string[] = [];
  globalThis.fetch = (async (input: string) => { asked.push(String(input)); return String(input).includes('/ctf_preview/raw') ? new Response(new Uint8Array(serializePms(make(600)))) : new Response('', { status: 404 }); }) as typeof fetch;
  t.after(() => { globalThis.fetch = before; });
  let closed = 0;
  await render(createElement(PreviewCompare, { map: entry('ctf_preview'), preview: make(700), onClose: () => { closed++; } }));
  await settle(200);
  const dialog = get('dialog', 'Compare a preview with its original');
  assert.match(dialog.textContent!, /On the leftctf_preview.*On the rightpreview of changesnot saved yet · 4 polygons/);
  assert.match(dialog.textContent!, /The list of differences is there once the map is saved\./);
  assert.match(nameOf(get('button', /^Polygons/, dialog)), /\d/);
  assert.ok(dialog.querySelectorAll('canvas').length >= 2);
  assert.deepEqual(asked.filter((url) => url.includes('near-copies')), []);
  await click(get('button', 'Close', dialog));
  assert.equal(closed, 1);
});

test('above the stars stands what the AI thinks of the map, and they never wait for it', async (t) => {
  let answer = () => {};
  const came = new Promise<void>((done) => { answer = done; }), { wait } = await details(t), routes = globalThis.fetch;
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (!String(input).endsWith('/training/estimates')) return routes(input, init);
    await came;
    return Response.json({ revision: 1, estimates: { ctf_a: { stars: 3.64, mode: 'ctf', inMode: 40, uncertainty: .3, tentative: false } } });
  }) as typeof fetch;
  await click(star(5));
  await wait();
  assert.equal(star(5).getAttribute('aria-pressed'), 'true');
  assert.doesNotMatch(text(), /AI ≈/);
  await settle(300);
  answer();
  await settle(60);
  const number = document.querySelector('[title*="did not know your stars"]')!;
  assert.equal(number.textContent, 'AI ≈ 3.6 ★');
  assert.equal(star(5).title, 'Your rating: 5 ★');
});

test('every scenery picture of a map says how many maps have it and opens their list', async (t) => {
  const picture = (referencedName: string, usedCount: number) => ({ category: 'scenery-gfx', referencedName, diskName: referencedName, status: 'custom', isVanilla: false, usedCount, fileSize: 2048 });
  const { done } = await details(t, { sceneryAssets: [picture('tree.png', 3), picture('crate.bmp', 1), picture('unused.png', 0)] as MapIndexEntry['sceneryAssets'] });
  const answer = globalThis.fetch, asked: string[][] = [];
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (input !== '/api/library/picture-use') return answer(input, init);
    asked.push(JSON.parse(String(init!.body)).files);
    return Response.json({ maps: { 'tree.png': 1234, 'crate.bmp': 1 } });
  }) as typeof fetch;
  assert.deepEqual(asked, [], 'only when the files are looked at');
  await click(get('button', /Files/));
  await settle(20);
  assert.deepEqual(asked, [['tree.png', 'crate.bmp']]);
  await click(get('button', 'Maps with this picture (1,234)'));
  assert.deepEqual(done, ['picture tree.png']);
  assert.equal(all('button', /^Maps with this picture/).length, 2, 'the texture has none');
});
