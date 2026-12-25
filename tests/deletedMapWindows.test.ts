import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { all, click, get, press, render, serve, settle, type } from './dom';
import { createElement } from 'react';
import { DeletedMapsPanel, useDeletedMaps } from '../src/client/components/DeletedMapsPanel';
import { MapBulkDeleteDialog, MapManageDialog } from '../src/client/components/MapManageDialogs';
import { NearCopiesPanel, useNearCopies } from '../src/client/components/NearCopiesPanel';
import { UndoBar, type LibraryNote } from '../src/client/components/UndoBar';
import type {
  DeletedMap, DeletedMapReview, DeletedReason, LibraryMoveResult, LibraryRestoreResult, LibrarySwap, LibrarySwapResult, MapCompactEntry, MapIndexEntry,
} from '../src/shared/apiTypes';
import type { NearCopyMember, NearCopyReport } from '../src/shared/nearCopyTypes';

const member = (id: string, own: Partial<NearCopyMember> = {}): NearCopyMember => ({ id, name: id, file: id + '.pms', size: 2048, mtimeMs: 0, polygons: 10, props: 2,
  waypoints: 0, gameplay: 'same', suggested: false, ...own });
const text = () => document.body.textContent!.replace(/\s+/g, ' ');
const line = (label: string, params: object) => ({ message: '{label}: {from} → {to} ({count})', params: { label, ...params } });

type PanelProps = Omit<Parameters<typeof NearCopiesPanel>[0], 'search'>;
const Panel = (props: PanelProps) => createElement(NearCopiesPanel, { ...props, search: useNearCopies(props.undone) });

/** The tab with one group of three copies, two of them judged, and one map deleted earlier */
async function openPanel(props: Partial<PanelProps> = {}) {
  const report: NearCopyReport = { threshold: 0.97, maps: 5, extraCopies: 2, ms: 10, hidden: 0, groups: [{ best: 1,
    members: [member('kz_cave', { suggested: true, keep: 3, record: { rating: 5, category: 'Climb' } }),
      member('kz_cave_d7278', { keep: 0 }), member('kz_cave_bad', { keep: 2, record: { excluded: true } })],
    pairs: [['kz_cave', 'kz_cave_d7278'], ['kz_cave', 'kz_cave_bad'], ['kz_cave_d7278', 'kz_cave_bad']].map(([a, b]) => ({ a, b, score: 1 })) }],
    ratingsLeft: [{ from: 'dm_gone', name: 'dm_gone', to: 'dm_gone_1a27f', toName: 'dm_gone_1a27f', score: 0.985, record: { rating: 4 }, keys: ['1/1', '2/2'] },
      { from: 'htf_gone', name: 'htf_gone', to: 'htf_stays', toName: 'htf_stays', score: 1, record: { category: 'CTF' }, keys: ['3/3', '4/4'] }] };
  const server = serve({
    'GET /api/library/manage': { enabled: true },
    'GET /api/library/near-copies': () => structuredClone(report),
    'GET /api/library/near-copies/compare': { score: 1, terrain: 1, scenery: 1, mirrored: false, identicalBytes: false, shared: 1, alike: true,
      differences: [line('Polygon types', { from: 'Normal', to: 'Deadly', count: 58 })] },
    'POST /api/library/near-copies/decide': { ok: true },
    'POST /api/library/training/estimates': { estimates: {} },
    'POST /api/library/near-copies/hand-over': { taken: [{ id: 'dm_gone_1a27f', rating: 4 }] },
    'POST /api/library/delete': (body: unknown) => {
      const { mapIds, kept } = body as { mapIds: string[]; kept: string[][] };
      const taken = mapIds.includes('kz_cave') ? [{ id: kept[0][1], rating: 5, category: 'Climb' }] : undefined;
      return { moved: mapIds.length, failed: [], backupDir: 'C:\\backups', taken, undo: { folder: 'backups' }, meta: {} };
    },
  });
  // No picture is needed here, so no map is drawn
  const answer = globalThis.fetch;
  globalThis.fetch = (async (input: string, init?: RequestInit) =>
    /\/api\/maps\//.test(String(input)) ? new Response('', { status: 404 }) : answer(input, init)) as typeof fetch;
  const page = await render(createElement(Panel, { onMetaUpdated() {}, ...props }));
  await settle();
  await click(get('button', 'Search'));
  await settle();
  return { ...server, show: (next: typeof props) => page.rerender(createElement(Panel, { onMetaUpdated() {}, ...props, ...next })) };
}

test('the stars of deleted maps go to their copies with one click, except those left out', async (t) => {
  const { calls, restore } = await openPanel();
  t.after(restore);
  assert.match(text(), /2 deleted maps have your stars or category, and their copies in the library do not\./);
  assert.match(text(), /dm_gone → dm_gone_1a27f4 ★98\.5%/);
  await click(get('checkbox', /htf_gone/));
  await settle();
  assert.deepEqual(calls.at(-1)!.body, { kind: 'stars', keys: ['3/3', '4/4'], made: true }, 'it is not offered by the next search either');
  await click(get('button', 'Move the ratings (1)'));
  await settle();
  assert.deepEqual(calls.at(-1)!.body, { pairs: [{ from: 'dm_gone', to: 'dm_gone_1a27f' }] });
  assert.match(text(), /The stars or category went to 1 map\./);
  assert.match(text(), /1 deleted map has your stars or category/, 'the one left out stays on the list');
  assert.equal(all('checkbox', /dm_gone/).length, 0);
});

test('the comparison shows what the owner said of both maps, and a kept copy takes over the stars before his eyes', async (t) => {
  const { calls, restore } = await openPanel();
  t.after(restore);
  await click(get('button', 'Compare from the first group'));
  await settle(100);
  const dialog = get('dialog', 'Compare near copies');
  // The name stands in a choice while the group has more than two maps. The stars are only drawn, their number is in the tooltip.
  const heads = () => [...dialog.querySelectorAll('select, strong')].map((name) => (name instanceof HTMLSelectElement ? name.value : name.textContent) + ': ' + [
    name.parentElement!.parentElement!.querySelector('[role=img]')!.getAttribute('title'), name.parentElement!.parentElement!.textContent!.match(/Climb|Excluded from training/)?.[0]].filter(Boolean).join(' '));
  const none = 'You have not rated this map yet.';
  assert.deepEqual(heads(), ['kz_cave: Your rating: 5 ★ Climb', 'kz_cave_d7278: ' + none]);
  assert.match(dialog.textContent!, /Plays differently: Polygon types/);
  assert.match(dialog.textContent!, /Polygon types: Normal → Deadly \(58\)/);
  await press('ArrowRight', { on: dialog });
  await settle();
  assert.deepEqual(calls.filter(({ path }) => path.endsWith('/delete')).map(({ body }) => body), [{ mapIds: ['kz_cave'], kept: [['kz_cave', 'kz_cave_d7278']], names: [['kz_cave_d7278', 'kz_cave']], files: [] }]);
  assert.equal(get('any', /^kz_cave_d7278 takes over from the deleted map: 5 ★ · Climb ·$/, dialog).getAttribute('role'), 'status');
  // The kept map stays on its side
  assert.deepEqual(heads(), [`kz_cave_bad: ${none} Excluded from training`, 'kz_cave_d7278: Your rating: 5 ★ Climb']);
});

test('deleting all certain copies names the map that stays for each of them', async (t) => {
  const { calls, restore } = await openPanel();
  t.after(restore);
  await click(get('button', 'Delete copies in 1 certain groups'));
  await click(get('button', 'Move 2 files'));
  await settle();
  assert.deepEqual(calls.find(({ path }) => path.endsWith('/delete'))!.body,
    { mapIds: ['kz_cave_d7278', 'kz_cave_bad'], kept: [['kz_cave_d7278', 'kz_cave'], ['kz_cave_bad', 'kz_cave']], names: [], files: [] });
});

const map = (id: string) => ({ id, baseName: id, fileName: id + '.pms', fullPath: 'C:\\maps\\' + id + '.pms', sourceLabel: 'Soldat', modeGroupName: 'CTF' });

test('the window that deletes one map says what the owner had said of it', async (t) => {
  let records: unknown = { records: [{ id: 'kz_cave', rating: 4.5, category: 'Climb' }] };
  const { restore } = serve({ 'POST /api/library/records': () => records });
  t.after(restore);
  const open = async () => {
    const shown = await render(createElement(MapManageDialog, { action: { kind: 'delete', map: map('kz_cave') as MapIndexEntry }, onClose() {}, onRename: async () => {}, onDelete: async () => {} }));
    await settle();
    const said = shown.box.textContent!;
    await shown.close();
    return said;
  };
  assert.match(await open(), /You judged this map: 4\.5 ★ · Climb\. This stays stored and applies again when the map comes back\./);
  records = { records: [{ id: 'kz_cave', excluded: true }] };
  assert.match(await open(), /You excluded this map from training\. This stays stored/);
  // Without any word, and when the ratings cannot be read, the window opens all the same
  for (const answer of [{ records: [] }, new Response('{}', { status: 503 })]) {
    records = answer;
    const said = await open();
    assert.match(said, /kz_cave\.pms moves to the backup folder/);
    assert.doesNotMatch(said, /stays stored/);
  }
});

test('the window that deletes many maps counts the judged and the excluded ones and shows them first', async (t) => {
  const ids = ['ctf_a', 'ctf_b', 'ctf_c', 'ctf_d', 'ctf_e'];
  const { restore } = serve({
    'POST /api/library/records': { records: [{ id: 'ctf_b', excluded: true }, { id: 'ctf_c', category: 'Climb' }, { id: 'ctf_d', rating: 3 }, { id: 'ctf_e', rating: 5, category: 'CTF' }] },
    'POST /api/maps/query-compacts': { items: ids.map(map) },
  });
  t.after(restore);
  await render(createElement(MapBulkDeleteDialog, { ids, onClose() {}, onDelete: async (maps: MapCompactEntry[]) => ({ moved: maps.length, failed: [], backupDir: null }) }));
  await settle();
  assert.match(text(), /3 of these maps have your stars or category\. 1 of these maps is excluded from training\. This stays stored/);
  assert.deepEqual([...document.querySelectorAll('li')].map((row) => row.textContent), ['ctf_e.pms5 ★ · CTFCTF', 'ctf_d.pms3 ★CTF', 'ctf_c.pmsClimbCTF', 'ctf_b.pmsExcluded from trainingCTF', 'ctf_a.pmsCTF']);
});

test('files that could not be moved keep the window for many maps open and stand there with the reason', async (t) => {
  const { restore } = serve({ 'POST /api/library/records': { records: [] }, 'POST /api/maps/query-compacts': { items: ['ctf_a', 'ctf_b'].map(map) } });
  t.after(restore);
  const asked: string[][] = [];
  let closed = 0;
  await render(createElement(MapBulkDeleteDialog, { ids: ['ctf_a', 'ctf_b', 'gone'], onClose: () => { closed++; }, onDelete: async (maps: MapCompactEntry[]) => {
    asked.push(maps.map((one) => one.id));
    return { moved: 1, failed: [{ name: 'ctf_b.pms', error: 'open in another program' }], backupDir: 'C:\\backups' } as LibraryMoveResult;
  } }));
  await settle();
  assert.ok(get('dialog', 'Delete the selected maps (2)?'));
  assert.match(text(), /only removed from the selection: 1\./);
  await click(get('button', 'Delete all (2)'));
  await settle();
  assert.deepEqual([asked, closed], [[['ctf_a', 'ctf_b']], 0]);
  assert.match(text(), /Moved 1 of 2 maps\./);
  assert.deepEqual([...document.querySelectorAll('li')].map((row) => row.textContent), ['ctf_b.pms: open in another program']);
  assert.deepEqual(all('button', /^Delete all/), [], 'the same maps cannot be sent again');
  await click(all('button', 'Close').at(-1)!);
  assert.equal(closed, 1);
});

test('the window that renames a map refuses names Windows cannot keep and stays open when the server refuses', async () => {
  const names: string[] = [];
  let fail = true;
  await render(createElement(MapManageDialog, { action: { kind: 'rename', map: map('kz_cave') as MapIndexEntry }, onClose() {}, onDelete: async () => {},
    onRename: async (_map, name) => { names.push(name); if (fail) throw new Error('This name is taken.'); } }));
  assert.ok(get('dialog', 'Rename map file'));
  const send = () => get('button', 'Rename') as HTMLButtonElement;
  assert.equal(send().disabled, true, 'the name is the old one');
  await type(get('field'), 'kz_ca?ve');
  assert.equal(send().disabled, true);
  await type(get('field'), 'kz_cave2.pms');
  await click(send());
  await settle();
  assert.match(text(), /This name is taken\./);
  fail = false;
  await click(send());
  assert.deepEqual(names, ['kz_cave2', 'kz_cave2']);
});

test('the window with the copies says which maps went and how to undo it; after the undo it shows the groups of before', async (t) => {
  const told: Array<[string[], boolean, LibraryMoveResult]> = [];
  const { restore, show } = await openPanel({ onMapsRemoved: (...what) => told.push(what), undone: 0 });
  t.after(restore);
  const names = () => [...document.querySelectorAll('li li')].map((row) => row.textContent!.match(/^kz_cave(_d7278|_bad)?/)![0]);
  const rows = () => [...document.querySelectorAll('li li')].map((row) => row.textContent);
  const before = rows();
  await click(get('button', 'Compare from the first group'));
  await settle(100);
  await press('ArrowRight', { on: get('dialog', 'Compare near copies') });
  await settle();
  await press('Escape');
  assert.deepEqual(names(), ['kz_cave_d7278', 'kz_cave_bad']);
  await show({ undone: 1 });
  assert.deepEqual(rows(), before);
  await click(get('button', 'Delete copies in 1 certain groups'));
  await click(get('button', 'Move 2 files'));
  await settle();
  assert.deepEqual(told.map(([ids, partial, { undo }]) => [ids, partial, undo]), [
    [['kz_cave'], false, { folder: 'backups' }], [['kz_cave_d7278', 'kz_cave_bad'], false, { folder: 'backups' }]]);
});

test('Undo that fails says why and can be pressed again', async (t) => {
  let answer: unknown = { restored: [], moved: 0, failed: [{ name: 'kz_cave.pms', error: 'A file named kz_cave.pms already exists in this folder.' }], meta: {} };
  const { calls, restore } = serve({ 'POST /api/library/undo': () => answer }), done: LibraryRestoreResult[] = [];
  t.after(restore);
  const undo = { folder: 'deleted-maps-1', step: 3 };
  await render(createElement(UndoBar, { note: { text: 'Deleted kz_cave', undo }, onUndone: (result: LibraryRestoreResult) => done.push(result), onClose() {} }));
  await click(get('button', 'Undo'));
  await settle();
  assert.match(text(), /Deleted kz_cave.*already exists in this folder/);
  answer = new Response('{"error":"There is nothing to undo any more."}', { status: 409 });
  await click(get('button', 'Undo'));
  await settle();
  assert.match(text(), /There is nothing to undo any more/);
  assert.doesNotMatch(text(), /already exists/);
  assert.deepEqual([done.length, calls.map(({ body }) => body)], [1, [undo, undo]]);
});

/** A deleted map as the server lists it, and what the search says of it */
const gone = (name: string, own: Partial<DeletedMap> = {}): DeletedMap => ({ file: 'deleted-maps-2026-12-20-12-06-39/Soldat (main)/' + name + '.pms', name, key: name + '/1', deleted: '2026-12-20-12-06-39', ...own });
const loss = (name: string, reasons: DeletedReason[], copy: string | undefined, own: Partial<DeletedMapReview> = {}): DeletedMapReview =>
  ({ file: gone(name).file, reasons, newer: reasons.includes('scenery') ? 3 : 0, play: [], ...(copy && { copy: { id: copy, name: copy, key: copy + '/1' } }), ...own });
const DELETED: Array<[DeletedMap, DeletedMapReview?]> = [
  [gone('kz_cave_1a27f', { bulk: true }), loss('kz_cave_1a27f', ['scenery'], 'kz_cave', { swap: true, copy: { id: 'kz_cave', name: 'kz_cave', key: 'kz_cave/1', record: { rating: 5, category: 'Climb' } } })],
  [gone('kz_cave_old', { bulk: true }), loss('kz_cave_old', ['scenery'], 'kz_cave')],
  [gone('dm_types', { bulk: true }), loss('dm_types', ['types'], 'dm_types_b', { play: ['Polygon types'] })],
  [gone('ctf_ash', { bulk: true, record: { rating: 3 } }), loss('ctf_ash', ['scenery'], 'ctf_ash_b', { swap: true, newer: 7 })],
  [gone('ctf_by_hand'), loss('ctf_by_hand', ['scenery'], 'ctf_by_hand_b')],
  [gone('kz_alone', { bulk: true }), loss('kz_alone', ['gone'], undefined)],
  [gone('kz_twin', { same: 'kz_twin_b' })],
];

/** The tab with these maps, over a made-up server that remembers what it was told */
async function openDeleted(t: TestContext, stranger?: string, firstNames: Record<string, string> = {}) {
  let left = DELETED, busy = '';
  const drop = (files: string[]) => { left = left.filter(([map]) => !files.includes(map.file)); };
  const told: { swapped: LibrarySwapResult[]; restored: LibraryRestoreResult[]; notes: LibraryNote[]; undo: number } = { swapped: [], restored: [], notes: [], undo: 0 };
  let polls = 0;
  const { calls, restore } = serve({
    'GET /api/library/manage': { enabled: true }, 'GET /api/library/removed': () => ({ maps: left.map(([map]) => map) }),
    'GET /api/library/removed/review': () => ++polls === 1 ? { done: 3, total: 7 } : { maps: left.flatMap(([, review]) => review ?? []) },
    'GET /api/library/removed/similar': (_: unknown, url: URL) => {
      const [map, review] = DELETED.find(([one]) => one.file === url.searchParams.get('file'))!;
      return { members: [member(map.file, { name: map.name, key: map.key, firstName: firstNames[map.name] }), ...(review?.copy ? [review.copy.id, 'far_away'].map((id) => member(id, { key: id + '/1', record: review.copy!.record })) : stranger ? [member(stranger, { key: stranger + '/1' })] : [])] };
    },
    'GET /api/library/near-copies/compare': (_: unknown, url: URL) => ({ score: 1, terrain: 1, scenery: 1, mirrored: url.searchParams.get('b') === stranger, identicalBytes: false, shared: url.searchParams.get('b') === stranger ? 0 : 1, alike: true, differences: [] }),
    'POST /api/library/training/estimates': { estimates: {} },
    'POST /api/library/near-copies/decide': { ok: true },
    'POST /api/library/removed/swap': (body: unknown) => {
      const { maps } = body as { maps: LibrarySwap[] }, done = maps.filter(({ file }) => file !== busy);
      drop(done.map(({ file }) => file));
      const restored = done.map(({ file, id, name }) => ({ file, copy: id, id: name!, name: name! }));
      return { moved: done.length, failed: maps.length > done.length ? [{ name: 'x.pms', error: 'open in another program' }] : [], backupDir: 'C:\\backups', restored, undo: { folder: 'backups', back: [] }, meta: {} };
    },
    'POST /api/library/restore': (body: unknown) => {
      const { files } = body as { files: string[] }, { name } = DELETED.find(([map]) => map.file === files[0])![0];
      if (busy === files[0]) return { restored: [], moved: 0, failed: [{ name, error: 'disk full' }], meta: {} };
      drop(files);
      return { restored: [{ id: name, name }], moved: 0, failed: [], undo: { back: [] }, meta: {} };
    },
  });
  t.after(restore);
  const answer = globalThis.fetch;
  globalThis.fetch = (async (input: string, init?: RequestInit) =>
    /\/api\/maps\//.test(String(input)) ? new Response('', { status: 404 }) : answer(input, init)) as typeof fetch;
  window.localStorage.removeItem('soldat-map-studio.near-copies.names.v1');
  const Tab = ({ undone }: { undone: number }) => createElement(DeletedMapsPanel, { list: useDeletedMaps(), undone, onSwapped: (result: LibrarySwapResult) => told.swapped.push(result),
    onRestored: (result: LibraryRestoreResult) => told.restored.push(result), onStep: (note: LibraryNote) => told.notes.push(note), onUndo: () => { told.undo++; } });
  const page = await render(createElement(Tab, { undone: 0 }));
  await settle();
  const dialog = () => get('dialog', 'Compare a deleted map');
  return {
    told, calls, dialog, undone: (n: number) => page.rerender(createElement(Tab, { undone: n })), fail: (file: string) => { busy = file; },
    sent: (route: string) => calls.filter(({ path }) => path.endsWith(route)).map(({ body }) => body),
    listed: () => [...document.querySelectorAll('li')].map((row) => row.querySelector('span')!.textContent),
    /** The two maps in the window */
    pair: () => [...dialog().querySelectorAll('strong, select')].map((name) => name instanceof HTMLSelectElement ? name.value : name.textContent),
    press: async (key: string) => { await press(key, { on: dialog() }); await settle(150); },
  };
}

test('the deleted maps are listed by what was lost with them, those deleted by hand and all others under More', async (t) => {
  const { listed, calls } = await openDeleted(t);
  assert.equal(calls.filter(({ path }) => path.endsWith('/review')).length, 2, 'asked again until the search is done');
  assert.match(text(), /^5 of the maps you deleted together with many others had something/);
  assert.deepEqual(all('radio').map((chip) => [chip.textContent, chip.getAttribute('aria-checked')]), [['New scenery (3)', 'true'], ['Other polygon types (1)', 'false'], ['Plays differently (0)', 'false'], ['No copy left (1)', 'false']]);
  assert.deepEqual(listed(), ['ctf_ash → ctf_ash_b', 'kz_cave_1a27f → kz_cave', 'kz_cave_old → kz_cave'], 'the most new pictures first');
  assert.match(document.querySelectorAll('li')[1].textContent!, /New scenery: 3Climb/);
  await click(get('radio', /Other polygon types/));
  assert.match(document.querySelector('ul')!.textContent!, /^dm_types → dm_types_bPolygon types12\/20\/26, 12:06/);
  await click(get('button', 'More'));
  await click(get('menuitem', /^Deleted by hand \(1\)$/));
  assert.deepEqual(listed(), ['ctf_by_hand → ctf_by_hand_b']);
  await click(get('button', 'Deleted by hand'));
  await click(get('menuitem', /^All, with search by name \(7\)$/));
  assert.equal(listed().length, 7);
  await type(get('field', 'Search by name'), 'KZ');
  assert.deepEqual(listed(), ['kz_cave_1a27f', 'kz_cave_old', 'kz_alone', 'kz_twin']);
  assert.match(text(), /kz_twinthe same file is in the library as kz_twin_b/);
});

test('the three answers have the keys of the near copies, the normal name is chosen in advance, and Undo leads back to the map', async (t) => {
  const { told, sent, listed, pair, press: key, undone } = await openDeleted(t);
  await click(get('button', /^kz_cave_1a27f → kz_cave/));
  await settle(150);
  assert.deepEqual(pair(), ['kz_cave_1a27f', 'kz_cave']);
  assert.equal(get('radio', 'kz_cave', get('dialog', 'Compare a deleted map')).getAttribute('aria-checked'), 'true');
  assert.ok(get('button', 'Bring back the left one as kz_cave, delete the right one'));
  // The way through the maps decides nothing
  await key('ArrowUp');
  assert.deepEqual(pair(), ['ctf_ash', 'ctf_ash_b']);
  await key('ArrowDown');
  await press('ArrowLeft', { on: get('dialog', 'Compare a deleted map') });
  await settle(150);
  assert.deepEqual(sent('/swap'), [{ maps: [{ file: gone('kz_cave_1a27f').file, id: 'kz_cave', key: 'kz_cave/1', name: 'kz_cave' }] }]);
  assert.equal(told.swapped.length, 1);
  // The other deleted copy of that map misses nothing any more: the new scenery is back
  assert.deepEqual([listed(), pair()], [['ctf_ash → ctf_ash_b'], ['ctf_ash', 'ctf_ash_b']]);
  await key('Backspace');
  assert.equal(told.undo, 1);
  await undone(1);
  await settle(150);
  assert.deepEqual([listed().length, pair()], [3, ['kz_cave_1a27f', 'kz_cave']]);
  await key('N');
  assert.ok(get('button', 'Bring back the left one, delete the right one'));

  await key('ArrowRight');
  assert.deepEqual(sent('/decide'), [{ kind: 'deleted', keys: ['kz_cave_1a27f/1', 'kz_cave/1'], made: true }]);
  assert.deepEqual(told.notes, [{ text: 'kz_cave_1a27f stays deleted', undo: { decided: { kind: 'deleted', pairs: [['kz_cave_1a27f/1', 'kz_cave/1']] } } }]);
  assert.deepEqual(pair(), ['kz_cave_old', 'kz_cave']);
  await key('b');
  assert.deepEqual(sent('/restore'), [{ files: [gone('kz_cave_old').file], both: ['kz_cave_old/1', 'kz_cave/1'] }]);
  assert.equal(told.restored.length, 1);
  assert.match(get('dialog', 'Compare a deleted map').textContent!, /That was the last map of the list\./);
  await press('Escape');
  assert.deepEqual(listed(), ['ctf_ash → ctf_ash_b']);
});

test('a deleted map comes back with its first name while that is free', async (t) => {
  const { sent, press: key } = await openDeleted(t, undefined, { kz_cave_1a27f: 'kz_deep_cave' });
  await click(get('button', /^kz_cave_1a27f → kz_cave/));
  await settle(150);
  assert.deepEqual(all('radio', undefined, get('dialog', 'Compare a deleted map')).map((name) => [name.textContent, name.getAttribute('aria-checked')]), [['kz_deep_cave', 'true'], ['kz_cave_1a27f', 'false'], ['kz_cave', 'false']]);
  await key('ArrowLeft');
  assert.deepEqual(sent('/swap'), [{ maps: [{ file: gone('kz_cave_1a27f').file, id: 'kz_cave', key: 'kz_cave/1', name: 'kz_deep_cave' }] }]);
});

test('all maps that differ in nothing but the pictures are swapped after one question, and what failed is said', async (t) => {
  const { sent, listed, fail } = await openDeleted(t);
  await click(get('button', 'Swap all (2)'));
  assert.match(text(), /2 maps come back with the new scenery and their older copies go to the backups\. Stars and categories stay\./);
  const box = get('checkbox', /normal name/) as HTMLInputElement;
  assert.deepEqual([box.checked, /\(1 map gets another name\)/.test(text()), sent('/swap').length], [true, true, 0]);
  fail(gone('ctf_ash').file);
  await click(get('button', 'Swap 2 maps'));
  await settle();
  assert.deepEqual(sent('/swap'), [{ maps: [{ file: gone('ctf_ash').file, id: 'ctf_ash_b', key: 'ctf_ash_b/1', name: 'ctf_ash' }, { file: gone('kz_cave_1a27f').file, id: 'kz_cave', key: 'kz_cave/1', name: 'kz_cave' }] }]);
  assert.match(text(), /x\.pms: open in another program/);
  assert.match(text(), /1 map is back with the new scenery\./);
  assert.deepEqual(listed(), ['ctf_ash → ctf_ash_b']);
  assert.ok(get('button', 'Swap all (1)'));
});

test('a deleted map is found by its name, stands beside its copy and is put back from there', async (t) => {
  const { told, listed, pair, press: key, fail, dialog, calls } = await openDeleted(t);
  await click(get('button', 'More'));
  await click(get('menuitem', /^All, with search/));
  await type(get('field', 'Search by name'), 'KZ');
  await click(get('button', /^kz_alone/));
  await settle(150);
  // The map nobody has a copy of
  assert.match(dialog().textContent!, /The library has no map like kz_alone\./);
  fail(gone('kz_alone').file);
  await click(get('button', 'Put back', dialog()));
  await settle();
  assert.match(dialog().textContent!, /disk full/);
  await key('ArrowUp');
  assert.deepEqual(pair(), ['kz_cave_old', 'kz_cave']);
  // The window asks for the comparison of its left map with its right map, in this order
  const { query } = calls.filter(({ path }) => path.endsWith('/compare')).at(-1)!;
  assert.deepEqual(['a', 'b'].map((side) => query.get(side)), [gone('kz_cave_old').file, 'kz_cave']);
  await key('Escape');
  fail('');
  await click(all('button', 'Put back')[2]);
  await settle();
  assert.deepEqual([told.restored.length, listed()], [1, ['kz_cave_1a27f', 'kz_cave_old', 'kz_twin']]);
});

test('a map without a copy never takes the place of another map that has little in common with it, and stays deleted for good', async (t) => {
  const { sent, dialog, press: key } = await openDeleted(t, 'kz_other');
  await click(get('radio', /No copy left/));
  await click(get('button', /^kz_alone/));
  await settle(150);
  assert.equal(all('button', /delete the right one|Keep both/, dialog()).length, 0);
  await key('b');
  await key('ArrowRight');
  assert.deepEqual([sent('/restore'), sent('/decide')], [[], [{ kind: 'deleted', keys: ['kz_alone/1', 'kz_alone/1'], made: true }]], 'the other map is no copy, so the decision is about this one alone');
});

test('the left arrow puts a map without a copy back and deletes nothing', async (t) => {
  const { sent, press: key } = await openDeleted(t, 'kz_other');
  await click(get('radio', /No copy left/));
  await click(get('button', /^kz_alone/));
  await settle(150);
  await key('ArrowLeft');
  assert.deepEqual([sent('/swap'), sent('/restore')], [[], [{ files: [gone('kz_alone').file] }]]);
});

test('a deletion of which one map cannot come back says that the copies keep what they took over', async (t) => {
  const { restore } = serve({ 'POST /api/library/undo': { restored: [{ id: 'kz_cave', name: 'kz_cave' }], moved: 0, failed: [{ name: 'dm_x.pms', error: 'open in another program' }], meta: {} } });
  t.after(restore);
  await render(createElement(UndoBar, { note: { text: 'Deleted 2 maps', undo: { folder: 'deleted-maps-1', step: 3 } }, onUndone() {}, onClose() {} }));
  await click(get('button', 'Undo'));
  await settle();
  assert.match(text(), /dm_x\.pms: open in another program.*Until all maps are back, the copies that stayed keep the stars/);
});
