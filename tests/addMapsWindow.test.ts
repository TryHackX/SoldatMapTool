import { act, all, click, get, press, render, serve, settle } from './dom';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { AddMapsModal } from '../src/client/components/AddMapsModal';
import { NewMapCompare } from '../src/client/components/NewMapCompare';
import { WatchFolders } from '../src/client/components/WatchFolders';
import type { LibraryRestoreResult, LibraryUndo } from '../src/shared/apiTypes';
import type { NearCopyMember } from '../src/shared/nearCopyTypes';
import type { AddedPack, NewMap, NewMapsReading } from '../src/shared/newMaps';
import type { AddedMaps } from '../src/client/utils/newMaps';
import { graphics } from './graphicsCard';
import { buildSyntheticPms } from './helpers';

const text = () => document.body.textContent!;
const map = (name: string, more: Partial<NewMap> = {}): NewMap => ({ id: `new-maps/p/${name}.pms`, name, size: 1000, polygons: 10, missing: [], renamed: 0, ...more });
const MAPS = [map('ctf_new'), map('ctf_other', { like: { id: 'ctf_old', name: 'ctf_old', score: 0.854 }, renamed: 2, missing: ['a.png'] }), map('dm_big', { doubtful: true }),
  map('ctf_x_2', { inPack: 'ctf_x', like: { id: 'ctf_x', name: 'ctf_x', score: 0.9893 } })];
const file = (name: string) => new File(['bytes'], name);

/** The window over a server that has read the pack after two looks */
async function open(t: TestContext, answers: Partial<NewMapsReading> = {}, more: Record<string, unknown> = {}, files = [file('pack.zip'), file('readme.txt')]) {
  let looks = 0;
  const added: AddedMaps[] = [], shown: string[][] = [], taken: LibraryUndo[] = [];
  const reading: NewMapsReading = { id: 'p', step: 'ready', files: 12, maps: MAPS, unread: [], leftOut: [
    { name: 'ctf_have', why: 'library' }, { name: 'ctf_same', why: 'library', as: 'ctf_mine' }, { name: 'ctf_gone', why: 'deleted' }, { name: 'ctf_bad', why: 'broken', reason: 'It is broken.' }], ...answers };
  const server = serve({
    'GET /api/library/new-maps/lately': [], 'POST /api/library/new-maps': { ...reading, step: 'waiting' }, 'PUT /api/library/new-maps/p/file': { ok: true }, 'POST /api/library/new-maps/p/read': { ...reading, step: 'reading', files: 0, maps: [] },
    'GET /api/library/new-maps/p': () => (++looks < 2 ? { ...reading, step: 'comparing', maps: [] } : reading), 'DELETE /api/library/new-maps/p': { ok: true },
    'POST /api/library/new-maps/p/add': (body: unknown) => ({ added: (body as { maps: string[] }).maps.map((id) => ({ id: id.split('/')[2], name: id.split('/')[2].slice(0, -4), from: id })), files: ['C:\\Soldat\\maps\\ctf_new.pms'], failed: [], undo: { added: 'added-maps-1' }, meta: {} }),
    ...more,
  });
  t.after(server.restore);
  const props = { open: true, files, undone: 0, onClose() {}, onAdded: (one: AddedMaps) => { added.push(one); }, onTakeBack: async (undo: LibraryUndo): Promise<LibraryRestoreResult> => { taken.push(undo); return { restored: [], moved: 0, left: ['ctf_a', 'ctf_b'], changed: ['ctf_c'], failed: [], meta: {} as never }; },
    onShow: (ids: string[]) => { shown.push(ids); } };
  const { rerender } = await render(createElement(AddMapsModal, props));
  await settle(20);
  return { server, props, rerender: (next: object) => rerender(createElement(AddMapsModal, { ...props, ...next })), added, shown, taken, ready: async () => { await settle(350); await settle(350); } };
}
const isTicked = (name: string) => (get('checkbox', name) as HTMLInputElement).checked;

test('a dropped pack is read, and only the maps he does not have are ticked', async (t) => {
  const { server, ready } = await open(t);
  assert.deepEqual(server.calls.filter(({ path }) => !path.endsWith('/lately')).map(({ method, path, query }) => [method, path.replace('/api/library/new-maps', ''), query.get('name')]),
    [['POST', '', null], ['PUT', '/p/file', 'pack.zip'], ['POST', '/p/read', null]], 'other files stay where they are');
  assert.match(text(), /Unpacking: 0 files/);
  await ready();
  assert.match(text(), /New maps \(3\).*Copies of maps you have \(1\)/);
  assert.deepEqual(['ctf_new', 'ctf_other', 'dm_big', 'ctf_x_2'].map(isTicked), [true, true, false, false], 'neither what the game may not load nor another copy');
  assert.match(text(), /Left out: 2 you have already, 1 you deleted, 1 the game cannot load/);
  assert.match(text(), /ctf_same · in the library as ctf_mine/);
  assert.match(text(), /ctf_other.*like ctf_old \(85 %\)1 picture is missing2 pictures get new names/);
  assert.match(text(), /ctf_x_2called ctf_x in the packcopy of ctf_x \(98 %\)/);
  await click(get('checkbox', /^New maps/));
  assert.ok(get('button', 'Add 3 maps'));
});

test('the ticked maps are added on one click, what was written is listed, and after an undo they can be chosen again', async (t) => {
  const { server, ready, added, shown, rerender } = await open(t);
  await ready();
  await click(get('checkbox', 'ctf_other'));
  await click(get('button', 'Add 1 map'));
  await settle(20);
  assert.deepEqual(server.calls.at(-1)!.body, { maps: ['new-maps/p/ctf_new.pms'] });
  assert.match(text(), /1 map was added.*1 file was written.*C:\\Soldat\\maps\\ctf_new\.pms/);
  assert.deepEqual([added.length, all('checkbox', 'ctf_new').length, all('checkbox', 'ctf_other').length], [1, 0, 1]);
  await click(get('button', 'Show them in the list'));
  assert.deepEqual(shown, [['ctf_new.pms']]);
  await rerender({ undone: 1 });
  await settle(20);
  assert.deepEqual([all('checkbox', 'ctf_new').length, /was added/.test(text())], [1, false]);
});

test('packs of the last weeks can be taken back after the page was loaded again, on a second click', async (t) => {
  const packs: AddedPack[] = [{ folder: 'added-maps-2', name: 'half', at: Date.UTC(2026, 11, 20, 12), maps: 4, unfinished: true }, { folder: 'added-maps-1', name: 'old pack', at: Date.UTC(2026, 11, 2, 12), maps: 3 },
    { folder: 'added-maps-0', name: 'left', at: Date.UTC(2026, 11, 1, 12), maps: 0, takingBack: true }];
  const { taken } = await open(t, {}, { 'GET /api/library/new-maps/lately': () => packs }, []);
  const rows = () => all('any').filter((one) => one.tagName === 'LI').map((one) => one.textContent!.replace(/ · [\d./]+ · /, ' · day · '));
  assert.deepEqual(rows(), ['half · day · 4 maps · The adding was not finishedTake back', 'old pack · day · 3 mapsTake back', 'left · day · 0 maps · Taking it back was not finishedTake back']);
  await click(get('button', 'Take back old pack'));
  assert.deepEqual(taken, []);
  assert.match(text(), /removed from the game folder, not into the bin/);
  await click(get('button', 'Remove them'));
  await settle(20);
  assert.deepEqual([taken, rows().length], [[{ added: 'added-maps-1' }], 2]);
  assert.match(text(), /2 added maps are out of the library again\. These stay, because they were changed since: ctf_c/);
});

test('a failure to add says why, and the choice is still there', async (t) => {
  const { ready } = await open(t, {}, { 'POST /api/library/new-maps/p/add': () => Response.json({ error: 'There is no space left on the disk.' }, { status: 507 }) });
  await ready();
  await click(get('button', 'Add 2 maps'));
  await settle(20);
  assert.match(text(), /There is no space left on the disk\./);
  assert.ok(get('button', 'Add 2 maps'));
});

test('a pack without a new map says so, with the parts that could not be read, and Cancel gives a pack up', async (t) => {
  const { server, ready, rerender } = await open(t, { maps: [], unread: [{ path: 'pack.zip!/b.rar', reason: 'It is damaged.' }] });
  await click(get('button', 'Cancel'));
  await settle(400);
  assert.deepEqual([server.calls.filter(({ method }) => method === 'DELETE').length, all('button', 'Cancel').length], [1, 0]);
  assert.match(text(), /Drop a downloaded pack here or click to choose it/);
  await rerender({ files: [file('again.7z')] });
  await ready();
  assert.match(text(), /There is no new map in this pack\..*1 part of the pack could not be read.*b\.rar It is damaged\./);
  await rerender({ files: [file('setup.exe')] });
  await settle(20);
  assert.match(text(), /This is no pack of maps/);
});

test('in the large view the arrow keys decide and go on: beside the like map of the library, or alone', async (t) => {
  graphics(t);
  const member = (id: string): NearCopyMember => ({ id, name: id.split('/').at(-1)!, file: id, size: 1, mtimeMs: 0, polygons: 1, props: 1, waypoints: 0, gameplay: 'x', suggested: false });
  const server = serve({
    '/api/library/new-maps/p/similar': (_body: unknown, url: URL) => ({ members: [member(url.searchParams.get('map')!), member('ctf_old')] }),
    '/api/library/near-copies/compare': { score: 0.85, terrain: 0.8, scenery: 1, mirrored: false, identicalBytes: false, shared: 0.6, alike: true, differences: [] },
    '/api/library/training/estimates': { revision: 0, estimates: {} },
  }), answer = globalThis.fetch;
  const pms = buildSyntheticPms({ props: 1 });
  globalThis.fetch = (async (input: string, init?: RequestInit) => /\/api\/(maps|assets)/.test(String(input)) ? String(input).includes('/raw') ? new Response(new Uint8Array(pms)) : new Response(null, { status: 404 }) : answer(input, init)) as typeof fetch;
  t.after(server.restore);
  const chosen = new Set([MAPS[0].id]), words: Array<[string, boolean]> = [];
  let on = MAPS[0].id;
  const node = () => createElement(NewMapCompare, { pack: 'p', maps: MAPS.slice(0, 2), open: on, chosen, onClose() {}, onOpen: (id: string) => { on = id; }, onChoose: (id: string, yes: boolean) => { words.push([id, yes]); if (yes) chosen.add(id); else chosen.delete(id); } });
  const { rerender } = await render(node());
  await settle(150);
  assert.match(text(), /Your library has no map like it\./);
  assert.match(text(), /Map 1 of 2.*will be added/);
  await press('ArrowLeft', { on: get('dialog', 'Look at a new map') });
  await act(async () => { await rerender(node()); });
  await settle(250);
  assert.deepEqual([words, on], [[[MAPS[0].id, false]], MAPS[1].id]);
  assert.match(text(), /On the left a map of your library, on the right the new one/);
  await press('ArrowRight', { on: get('dialog', 'Look at a new map') });
  assert.deepEqual(words.at(-1), [MAPS[1].id, true]);
});

test('the setting for new files works at once and shows what the server has', async (t) => {
  let on = true;
  const server = serve({ 'GET /api/watch-folders': () => ({ on }), 'PUT /api/watch-folders': (body: unknown) => ({ on: on = (body as { on: boolean }).on }) });
  t.after(server.restore);
  await render(createElement(WatchFolders));
  await settle(10);
  const box = get('checkbox', /^Notice new maps and sceneries by itself/) as HTMLInputElement;
  assert.equal(box.checked, true);
  await click(box);
  await settle(10);
  assert.deepEqual([on, box.checked, server.calls.at(-1)!.body], [false, false, { on: false }]);
});
