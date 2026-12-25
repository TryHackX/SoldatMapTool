import { all, click, get, render, serve, settle } from './dom';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { EarlierSaves } from '../src/client/editor/components/EarlierSaves';
import { EditorNewMapModal } from '../src/client/editor/components/EditorNewMapModal';
import { claimDraft, keptOverlay } from '../src/client/editor/keptMaps';
import { compareMaps } from '../src/server/nearCopies';
import { SoldatMapEditorService } from '../src/server/editorService';
import { KeptOverlays } from '../src/server/keptOverlays';
import { GeneratedOutputRegistry } from '../src/server/safeFileWriter';
import { parsePmsFull, serializePms } from '../src/shared/pmsParser';
import { mapOf, openEditor, triangle } from './openEditor';
import { openScanner, soldatFolder, tempDir } from './scratch';

const mapWith = (polygons: number) => mapOf({ polygons: Array.from({ length: polygons }, (_, i) => triangle([i * 200, 0], [i * 200 + 100, 0], [i * 200 + 100, 80])) });
const bytes = (polygons: number) => Buffer.from(serializePms(mapWith(polygons)));

/** The editor on the library map `ctf_ash` (one polygon), with its tab History, on the real store of a temporary game folder */
async function studio(t: TestContext) {
  const { base, root, cache, thumbs } = soldatFolder('sms-earlier-', { ctf_ash: bytes(1) });
  const scanner = openScanner(root, [], [], cache, thumbs), file = path.join(root, 'maps', 'ctf_ash.pms');
  await scanner.scanAsync(true);
  const service = new SoldatMapEditorService(scanner, path.join(base, 'exports'), path.join(base, 'data'), path.join(base, 'backups'), new GeneratedOutputRegistry(path.join(cache, 'outputs.json')));
  const editor = await openEditor(t, mapWith(1));
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  globalThis.fetch = (async (address: string, init: RequestInit = {}) => {
    const url = new URL(address, 'http://127.0.0.1/'), body = init.body ? JSON.parse(String(init.body)) : {}, id = url.pathname.split('/')[4], ask = Object.fromEntries(url.searchParams);
    const answer = async () => {
      if (url.pathname.endsWith('/map')) return new Response(ask.draft ? Buffer.from(service.getDraft(id).pmsBase64, 'base64') : new Uint8Array(service.versions.open(id).bytes));
      if (url.pathname.endsWith('/put-back')) return Response.json(await service.putBackVersion(id, body.documentId));
      if (url.pathname.endsWith('/compare')) return Response.json(compareMaps(service.versions.open(id).bytes, Buffer.from(body.pmsBase64, 'base64')));
      if (url.pathname.endsWith('/claim')) return Response.json(service.claimDraft(id));
      if (url.pathname === '/api/editor/versions') return Response.json(service.listVersions({ mapIds: [ask.mapId, ask.openedMapId].filter(Boolean),
        save: ask.baseName ? { baseName: ask.baseName, destination: ask.destination as 'soldat_maps' } : undefined }));
      if (url.pathname === '/api/editor/save') return Response.json(await service.saveEditedMap(body));
      if (url.pathname === '/api/editor/overlay') return Response.json(service.overlayOf(ask.mapId) ?? null);
      if (url.pathname.startsWith('/api/editor/drafts/')) {
        if (init.method === 'POST') return Response.json(service.saveDraft(id, body));
        if (ask.discard) service.discardDraft(id); else service.deleteDraft(id);
        return Response.json({ ok: true });
      }
      return previous(address, init);
    };
    return answer().catch((err) => Response.json({ error: err.message }, { status: 500 }));
  }) as typeof fetch;
  const open = () => editor.act(() => editor.now.openMapInEditor({ map: mapWith(1), sourceMapId: 'ctf_ash', sourceBaseName: 'ctf_ash' }));
  await open();
  /** The tab as the App shows it */
  const node = () => editor.now.snapshot && createElement(EarlierSaves, { key: editor.now.snapshot.draftId, query: editor.now.versionsQuery, saves: editor.now.saves, map: editor.now.snapshot.map,
    onOpen: (version) => void editor.now.openVersion(version), onPutBack: (version) => void editor.now.putBack(version),
    onOpenDraft: async ({ draftId }) => {
      const draft = await claimDraft(draftId);
      editor.now.closeEditor(true);
      editor.now.openMapInEditor({ ...draft, startDirty: true });
    } });
  const page = await render(node());
  const draw = async () => { await settle(60); await page.rerender(node()); await settle(60); };
  const press = async (name: string, nth = 0) => { await click(all('button', name)[nth]); await draw(); };
  const edit = (polygons: number) => editor.act(() => { editor.now.commitMutation('edit', { ...editor.map, polygons: mapWith(polygons).polygons }); });
  const save = (baseName: string) => editor.act(async () => { await editor.now.saveMapToDisk({ baseName, destination: 'soldat_maps', confirmOverwrite: true }); });
  return { editor, service, file, open, draw, press, edit, save, onDisk: () => parsePmsFull(fs.readFileSync(file)).polygons.length };
}

test('an overlay over a map that was saved as .pms is back when that map is opened again', async t => {
  const { editor, service, draw, edit, save } = await studio(t), place = { x: 0, y: 0, width: 400, height: 200, angle: 0 };
  const overlay = { ...place, home: place, name: 'sketch.png', picture: 'data:image/webp;base64,AAAA', opacity: 0.5, behind: false, locked: true, snap: false };
  await editor.act(() => { editor.now.mapOverlay.lay(overlay); });
  await edit(2); await save('ctf_ash');
  assert.deepEqual([editor.map.editorOverlay, editor.now.isDirty], [overlay, false], 'it stays over the open map, and nothing is asked');
  await editor.act(() => { assert.equal(editor.now.closeEditor(), true); });
  await draw();
  assert.deepEqual(service.listVersions({ mapIds: ['ctf_ash'] }).discarded, [], 'nothing was thrown away');
  assert.deepEqual(await keptOverlay('ctf_ash'), overlay);
  assert.equal(await keptOverlay('ctf_other'), undefined);

  // An earlier save goes back into the file: what he draws after stays over it. Taken away and saved, it does not come back
  await editor.act(() => editor.now.openMapInEditor({ map: { ...mapWith(2), editorOverlay: overlay }, sourceMapId: 'ctf_ash', sourceBaseName: 'ctf_ash' }));
  await edit(3); await save('ctf_ash');
  await editor.act(async () => { await editor.now.putBack(service.listVersions({ mapIds: ['ctf_ash'] }).versions[0]); });
  assert.deepEqual([editor.map.polygons.length, await keptOverlay('ctf_ash')], [2, overlay]);
  await editor.act(() => editor.now.mapOverlay.remove());
  await save('ctf_ash');
  assert.equal(await keptOverlay('ctf_ash'), undefined);
});

test('one overlay is kept for each document, the newest of all, and a damaged one is none', () => {
  const folder = path.join(tempDir('sms-overlays-'), 'editor-overlays'), kept = new KeptOverlays(folder, 3), place = { x: 0, y: 0, width: 4, height: 2, angle: 0 };
  const overlay = (name: string) => ({ ...place, home: place, name, picture: 'data:image/webp;base64,AAAA', opacity: 0.5, behind: false, locked: true, snap: false });
  // Every .pms gets a number of its own when it is written
  const files = [1, 2, 3, 4, 5].map(bytes), file = (n: number) => files[n - 1], names = () => files.map((one) => kept.of(one)?.name);
  kept.keep(file(1), 'one', overlay('first'));
  kept.keep(file(2), 'one', overlay('second'));
  assert.deepEqual(names(), [undefined, 'second', undefined, undefined, undefined], 'the state before is not in the file any more');
  for (const [n, at] of [[3, 100], [4, 200]]) {
    kept.keep(file(n), `more-${n}`, overlay(`of ${n}`));
    for (const name of fs.readdirSync(folder)) if (name.includes(`more-${n}`)) fs.utimesSync(path.join(folder, name), at, at);
  }
  kept.keep(file(5), 'five', overlay('of 5'));
  assert.deepEqual(names(), [undefined, 'second', undefined, 'of 4', 'of 5'], 'the oldest goes');
  kept.keep(file(5), 'six', undefined);
  assert.equal(kept.of(file(5)), undefined, 'the same map without an overlay');
  for (const name of fs.readdirSync(folder)) fs.writeFileSync(path.join(folder, name), '{');
  assert.deepEqual(names(), [undefined, undefined, undefined, undefined, undefined]);
});

/** The second line of every entry */
const rows = () => [...document.querySelectorAll('li')].map((row) => row.querySelectorAll('[title]')[1].textContent);

test('after two saves both states before them are listed, and one click puts the first one back', async t => {
  const { editor, service, draw, press, edit, save, onDisk } = await studio(t);
  await draw();
  assert.match(document.body.textContent!, /Nothing yet/);
  await edit(2); await save('ctf_ash');
  await edit(3); await save('ctf_ash');
  await draw();
  assert.deepEqual(rows(), ['2 polygons', '1 polygon']);
  await edit(4);
  await press('Put back', 1);
  assert.equal(onDisk(), 1);
  assert.equal(editor.map.polygons.length, 1, 'the editor shows it too');
  assert.equal(editor.now.isDirty, false);
  assert.deepEqual(rows().slice(0, 3), ['3 polygons', '2 polygons', '1 polygon · in the file at the moment']);
  assert.deepEqual(service.listVersions({ mapIds: [] }).discarded.map((draft) => draft.polygonCount), [4], 'what was not saved waits a week, because leaving the editor asks nothing now');
  assert.equal(all('button', 'Put back').length, 2, 'not for the state the file has');
  await editor.act(() => editor.now.undo());
  assert.equal(editor.map.polygons.length, 4, 'Undo brings back what was not saved');
  // Ctrl+S still belongs to the file, without the question whether somebody else changed it
  await editor.act(async () => { assert.equal(await editor.now.quickSave(), true); });
  assert.equal(onDisk(), 4);
});

test('"Open" only shows an earlier save, and "Compare" lists what differs', async t => {
  const { editor, draw, press, edit, save, onDisk } = await studio(t);
  await edit(2); await save('ctf_ash');
  await draw();
  await press('Compare');
  await draw();
  const window = get('dialog', 'Compare an earlier save with the map in the editor');
  assert.match(window.textContent!, /ctf_ash · .*in the editor/s);
  assert.match(window.textContent!, /polygons/i);
  await click(all('button', /Close/, window)[0]);
  await press('Open');
  assert.deepEqual([editor.map.polygons.length, onDisk(), editor.now.isDirty], [1, 2, true]);
  assert.match(editor.said.at(-1)!, /Nothing is written yet/);
});

test('after "Save as" the first map stays in the list and goes back into its own file', async t => {
  const { editor, draw, press, edit, save, onDisk } = await studio(t);
  await edit(2); await save('ctf_ash');
  await edit(3); await save('ctf_ember');
  await draw();
  assert.deepEqual(rows(), ['ctf_ash · 1 polygon']);
  await press('Put back');
  assert.equal(onDisk(), 1);
  assert.equal(editor.map.polygons.length, 3, 'the editor stays on the other map');
});

test('a map closed with "Discard changes" can be opened again for a week, as it was at the end', async t => {
  const { editor, service, open, draw, press, edit } = await studio(t);
  await edit(5);
  await editor.act(() => { editor.now.closeEditor(true); });
  await settle(60);
  assert.deepEqual(service.listDrafts(), []);
  await open();
  await draw();
  assert.match(document.body.textContent!, /ctf_ash.*discarded on .* · 5 polygons/);
  await edit(2);
  await press('Open');
  assert.equal(editor.map.polygons.length, 5);
  assert.equal(editor.now.isDirty, true);
  assert.deepEqual(service.listVersions({ mapIds: [] }).discarded.map((draft) => draft.polygonCount), [2], 'and what was open instead waits there now');
});

test('the window for a new map offers what was discarded, and says why one cannot be opened', async t => {
  const draft = { draftId: 'draft_a', sourceMapId: null, baseName: 'dm_lost', title: '', updatedAt: 1, polygonCount: 3, propCount: 0, fileSize: 1, discardedAt: Date.now() };
  const server = serve({ '/api/editor/versions': { versions: [], discarded: [draft] } });
  t.after(server.restore);
  let closed = 0, fails = true;
  const opened: string[] = [];
  await render(createElement(EditorNewMapModal, { open: true, onClose: () => { closed++; }, availableTextures: [], onCreateMap() {},
    onOpenDraft: async ({ draftId }) => { if (fails) throw new Error('The draft is gone.'); opened.push(draftId); } }));
  await settle(20);
  const choose = async () => { await click(get('button', 'Discarded maps')); await click(get('menuitem', /dm_lost · discarded on/)); await settle(); };
  await choose();
  assert.equal(closed, 0);
  assert.match(document.body.textContent!, /The draft is gone\./);
  fails = false;
  await choose();
  assert.deepEqual([opened, closed], [['draft_a'], 1]);
});
