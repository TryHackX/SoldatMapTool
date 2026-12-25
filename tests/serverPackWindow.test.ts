import { all, click, get, press, render, serve, settle, type } from './dom';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { ServerPackModal } from '../src/client/components/ServerPackModal';
import type { ServerMap, ServerMapsRequest, ServerPack } from '../src/shared/serverMaps';

const text = () => document.body.textContent!;
const maps = (...names: string[]) => names.map(name => ({ id: name, name }));
const line = (id: string, more: Partial<ServerMap> = {}): ServerMap => ({ id, name: id, fileName: id + '.pms', state: 'fine', done: [], notes: [], ...more });
const pack: ServerPack = { outputPath: 'C:\\packs\\Cup.zip', fileName: 'Cup.zip', sizeBytes: 2048, fileCount: 5, downloadUrl: null, reportPath: 'C:\\packs\\Cup_report.txt', warnings: [] };
const LINES: Record<string, ServerMap> = {
  ctf_a: line('ctf_a'), ctf_b: line('ctf_b', { state: 'repaired', fileName: 'ctf_b_f.pms', done: ['1 object has the size meant for it again'] }),
  ctf_c: line('ctf_c', { state: 'left-out', fileName: undefined, notes: ['The file of the map is gone.'] }),
};
const routes = {
  'POST /api/server-maps': { id: 'run', folder: 'C:\\cache\\run' },
  '/api/server-maps/run/prepare': (body: unknown) => (body as ServerMapsRequest).maps.map(({ id }) => LINES[id]),
  '/api/server-maps/run/pack': pack, 'DELETE /api/server-maps/run': { ok: true },
};

test('one click makes the pack, and the window says of every map what became of it', async t => {
  const server = serve({ ...routes, '/api/server-maps/run/library': { added: ['ctf_b_f.pms'], failed: [], meta: { totalMaps: 4 } }, '/api/system/open-path': {} });
  t.after(server.restore);
  const metas: unknown[] = [], props = { open: true, maps: maps('ctf_a', 'ctf_b', 'ctf_c'), onClose() {}, onMetaUpdated: (meta: unknown) => { metas.push(meta); } };
  const { rerender } = await render(createElement(ServerPackModal, props));
  assert.equal((get('checkbox', /^Merge the scenery layers too/) as HTMLInputElement).checked, false);
  await type(get('field', 'Pack name'), 'Cup');
  await click(get('button', 'Make the pack'));
  await settle(20);
  assert.deepEqual(server.calls.map(({ path, body }) => [path.replace('/api/server-maps', ''), body]), [['', {}],
    ['/run/prepare', { maps: [{ id: 'ctf_a' }, { id: 'ctf_b' }, { id: 'ctf_c' }] }], ['/run/pack', { packName: 'Cup' }]]);
  assert.match(text(), /The pack is ready: Cup\.zip/);
  assert.match(text(), /ctf_c.*The file of the map is gone\./, 'maps that need a look are shown first');
  await click(get('button', 'Repaired (1)'));
  assert.match(text(), /ctf_b → ctf_b_f\.pms.*1 object has the size meant for it again/);

  await click(get('button', 'Show folder'));
  await settle(10);
  assert.deepEqual(server.calls.filter(({ path }) => path === '/api/system/open-path').map(({ body }) => (body as { path: string }).path), [pack.reportPath], 'the pack and its report lie in one folder, the report is marked');
  assert.equal(all('button', 'Show the report').length, 0);
  await click(get('button', 'Add 1 repaired map to the library'));
  await settle(10);
  assert.match(text(), /1 repaired map is in the library/);
  assert.deepEqual([metas, all('button', /^Add 1/).length], [[{ totalMaps: 4 }], 0]);

  // Closed and opened again the result is still there; for other maps it begins anew and the copies go
  await rerender(createElement(ServerPackModal, { ...props, open: false }));
  await rerender(createElement(ServerPackModal, { ...props, maps: maps('ctf_a', 'ctf_b', 'ctf_c') }));
  assert.match(text(), /The pack is ready/);
  await rerender(createElement(ServerPackModal, { ...props, maps: maps('ctf_a') }));
  assert.match(text(), /Map: ctf_a/);
  assert.equal(server.calls.at(-1)!.method, 'DELETE');
});

test('Cancel ends the run on the server too, and the window cannot be closed under a run', async t => {
  let prepared = 0;
  const server = serve({ ...routes, '/api/server-maps/run/prepare': () => { prepared++; return new Promise(() => {}); } });
  t.after(server.restore);
  // The stand-in for the requests does not know about signals
  const answer = globalThis.fetch;
  globalThis.fetch = ((url: string, init: RequestInit = {}) => Promise.race([answer(url, init), new Promise((_done, fail) => {
    init.signal?.addEventListener('abort', () => fail(init.signal!.reason));
  })])) as typeof fetch;
  let closed = 0;
  await render(createElement(ServerPackModal, { open: true, maps: maps('ctf_a'), onClose: () => { closed++; }, onMetaUpdated() {} }));
  await click(get('button', 'Make the pack'));
  await settle(10);
  await press('Escape');
  assert.deepEqual([prepared, closed], [1, 0]);
  await click(get('button', 'Cancel'));
  await settle(10);
  assert.deepEqual([server.calls.at(-1)!.method, server.calls.at(-1)!.path], ['DELETE', '/api/server-maps/run']);
  assert.ok(get('button', 'Make the pack'));
  assert.equal(all('alert').length, 0, 'a stop is no failure');
});

test('with merging every map has its turn alone, and one whose layers cannot be merged goes into the pack without', async t => {
  const plan = { mapId: 'ctf_a', baseName: 'ctf_a', derivedBaseName: 'ctf_a_o', groups: [], layout: [], estimatedMegapixelsBySupersample: [1, 1, 1, 1], appliedPropFixes: [] };
  const server = serve({ ...routes, '/api/workshop/optimize-plan': (body: unknown) => {
    const { mapId } = body as { mapId: string };
    if (mapId === 'ctf_c') return Response.json({ error: 'The plan failed.' }, { status: 500 });
    return mapId === 'ctf_b' ? { ...plan, mergedFrom: { original: 'ctf' } } : plan;
  } });
  t.after(server.restore);
  await render(createElement(ServerPackModal, { open: true, maps: maps('ctf_a', 'ctf_b', 'ctf_c'), onClose() {}, onMetaUpdated() {} }));
  await click(get('checkbox', /^Merge the scenery layers too/));
  await click(get('button', 'Make the pack'));
  await settle(30);
  assert.deepEqual(server.calls.filter(({ path }) => path.endsWith('/prepare')).map(({ body }) => (body as ServerMapsRequest).maps), [
    [{ id: 'ctf_a' }], [{ id: 'ctf_b', notMerged: 'they are merged already' }], [{ id: 'ctf_c', notMerged: 'The plan failed.' }]]);
  const folders = server.calls.filter(({ path }) => path.endsWith('/optimize-plan')).map(({ body }) => (body as { options: { customOutputFolder: string } }).options.customOutputFolder);
  assert.deepEqual(folders, ['C:\\cache\\run/merged/0', 'C:\\cache\\run/merged/1', 'C:\\cache\\run/merged/2']);
  assert.match(text(), /The pack is ready/);
});
