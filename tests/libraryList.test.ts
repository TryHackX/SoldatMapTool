import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { all, click, get, nameOf, press, render, serve, settle, type } from './dom';
import { act, createElement } from 'react';
import { SoldatWebGLRenderer } from '../src/client/renderer/SoldatWebGLRenderer';
import type { IndexMetaResponse, LibraryUndo, MapQueryRequest } from '../src/shared/apiTypes';
import type { QualityHint, TrainingEdit } from '../src/shared/trainingLabels';
import type { SavedView } from '../src/shared/savedViews';
import { createEmptyMap } from '../src/shared/emptyMap';
import { serializePms, soldatCrc32 } from '../src/shared/pmsParser';
import { SoldatMapScanner } from '../src/server/soldatScanner';
import { auditKey } from '../src/server/climbCollections';
import { libraryComplete } from '../src/client/utils/useMapSelection';
import { buildSyntheticPms } from './helpers';

/** What the server answers for a map, from its own scanner */
async function template(t: TestContext) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-list-')), maps = path.join(base, 'Soldat', 'maps');
  fs.mkdirSync(maps, { recursive: true });
  fs.writeFileSync(path.join(maps, 'x.pms'), buildSyntheticPms({ props: 1 }));
  const scanner = new SoldatMapScanner(path.dirname(maps), [], [], base, base);
  t.after(() => { scanner.close(); fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  await scanner.scanAsync(true);
  const entry = structuredClone({ ...scanner.getMapEntry('x')! }), meta = scanner.getMeta();
  return { meta, row: (id: string) => ({ ...entry, id, baseName: id, fileName: id + '.pms' }) };
}

/** The program over a library of 1300 maps, which `change` alters as another tab would. */
async function openLibrary(t: TestContext, remembered?: object, atOnce = false) {
  if (remembered) localStorage.setItem('soldat-map-studio.ui.v1', JSON.stringify(remembered));
  const renderer = SoldatWebGLRenderer.prototype as unknown as Record<string, unknown>;
  const fakes: Record<string, unknown> = { loadMap: async () => true, updateMapFast: () => true, render() {}, destroy() {},
    hasAnimations: () => false, hasNextPicture: () => false, hasWeatherPass: () => false };
  for (const [name, fake] of Object.entries(fakes)) {
    const real = renderer[name];
    renderer[name] = fake;
    t.after(() => { renderer[name] = real; });
  }
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = (() => new Proxy({}, { get: (_, key) => key === 'getExtension' ? () => null : key === 'getParameter' ? () => 8192
    : key === 'measureText' ? () => ({ width: 10 }) : () => ({}), set: () => true })) as unknown as typeof getContext;
  t.after(() => { HTMLCanvasElement.prototype.getContext = getContext; });

  /** Files another program has open */
  const held = new Set<string>();
  /** Maps whose file was replaced since the list was loaded, and the files the page asked to delete */
  const other = new Set<string>(), sent: string[][][] = [];
  /** Map management, the maps in the bin by their folder there, and how long the server takes for a deletion */
  const settings = { enabled: true, atOnce }, bin = new Map<string, string[]>(), slow = { ms: 0 };
  const labels = { revision: 0, modelStamp: 'a' }, stars: Record<string, number> = {}, estimates: Record<string, QualityHint> = {};
  let maps = Array.from({ length: 1300 }, (_, i) => 'm' + String(i).padStart(4, '0')), state = 0;
  const change = (next: (maps: string[]) => string[]) => { maps = next(maps); state++; };
  /** Maps he excluded, the steps of his words with what was there before, the views he saved, and the lists begun over maps without stars */
  const excluded = new Set<string>(), history = new Map<number, () => void>(), views: SavedView[] = [], begun = new Map<number, string[]>();
  const { row: plain, meta: scanned } = await template(t), vanilla = new Set<string>(), row = (id: string) => ({ ...plain(id), isVanillaMap: vanilla.has(id) });
  const meta = () => ({ ...scanned, totalMaps: maps.length, defaultMapId: maps[0], index: String(state) });
  const pms = serializePms(createEmptyMap());
  /** Requests for rows that get no answer, as while the server restarts */
  let down: (request: MapQueryRequest) => boolean = () => false;
  const found = ({ statusFilter, packMapIds, requireWaypoints, ownWord, snapshot }: MapQueryRequest) =>
    typeof ownWord === 'object' ? begun.get(snapshot ?? -1) ?? maps.filter((id) => !stars[id] && !excluded.has(id)) : requireWaypoints ? [] : statusFilter === 'in_pack' ? maps.filter((id) => packMapIds?.includes(id)) : maps;
  const server = serve({
    '/api/index/meta': meta,
    '/api/maps/query-ids': (body: unknown) => {
      if (down(body as MapQueryRequest)) throw new TypeError('Failed to fetch');
      return { ids: found(body as MapQueryRequest) };
    },
    '/api/maps/query-compacts': (body: unknown) => ({ items: found(body as MapQueryRequest).map(row) }),
    '/api/maps/query': (body: unknown) => {
      if (down(body as MapQueryRequest)) throw new TypeError('Failed to fetch');
      const { offset = 0, limit = 300, locateId, ownWord, snapshot = labels.revision + 1 } = body as MapQueryRequest, list = found(body as MapQueryRequest);
      if (ownWord) begun.set(snapshot, list);
      return { ...(ownWord && { snapshot }), items: list.slice(offset, offset + limit).map((id) => ({ ...row(id), rating: stars[id], excluded: excluded.has(id) || undefined })), totalFiltered: list.length, offset, limit,
        index: String(state), ...(locateId ? { locatedIndex: list.indexOf(locateId) } : {}) };
    },
    '/api/library/manage': () => settings, '/api/library/ai-categories': { available: false, total: 0, categories: [], works: { merged: 0, fixed: 0, renamed: 0 } },
    '/api/library/training/own-words': { excluded: 0, both: 0, stars: 0, category: 0, neither: 0 },
    '/api/library/training/revision': () => ({ ...labels, index: String(state) }),
    '/api/library/training/estimates': (body: unknown) => ({ revision: 0, estimates: Object.fromEntries((body as { ids: string[] }).ids.flatMap((id) => estimates[id] ? [[id, estimates[id]]] : [])) }),
    '/api/library/training/map': (body: unknown) => {
      const { id } = body as { id: string };
      return { revision: labels.revision, categories: [{ id: 6, name: 'Exclude', mode: 'exclude', builtIn: true, count: 0 }], map: { ...row(id), rating: stars[id] ?? 0, categoryId: excluded.has(id) ? 6 : 0 } };
    },
    '/api/library/training/edit': (body: unknown) => {
      const { revision, edit } = body as { revision: number; edit: TrainingEdit };
      if (revision !== labels.revision) return Response.json({ error: 'conflict' }, { status: 409 });
      assert.ok(edit.kind === 'assign' && Array.isArray(edit.target));
      const { rating, categoryId } = edit, [{ id }] = edit.target, before = stars[id], was = excluded.has(id);
      if (rating !== undefined) stars[id] = rating;
      if (categoryId !== undefined) excluded[categoryId === 6 ? 'add' : 'delete'](id);
      history.set(++labels.revision, () => { stars[id] = before; if (!was) excluded.delete(id); });
      return { revision: labels.revision, count: 1 };
    },
    'GET /api/library/views': () => ({ views }),
    'POST /api/library/views': (body: unknown) => { views.push({ id: 'v' + views.length, ...body as Omit<SavedView, 'id'> }); return { views }; },
    'POST /api/library/views/v0': (body: unknown) => { views[0] = { ...views[0], ...body as object }; return { views }; },
    'DELETE /api/library/views/v0': () => { views.shift(); return { views }; },
    '/api/library/records': { records: [] }, '/api/editor/drafts': { drafts: [] },
    '/api/library/training/page': () => ({ revision: labels.revision, selection: String(state), offset: 0, total: maps.length, aiState: 'empty', categories: [],
      items: maps.slice(0, 18).map((id) => ({ ...row(id), crc32: soldatCrc32(new Uint8Array(pms)), categoryId: 0, rating: 0, noPrefix: false })) }),
    '/api/library/delete': async (body: unknown) => {
      const { mapIds, files, junk } = body as { mapIds: string[]; files: string[][]; junk?: object };
      if (slow.ms) await new Promise((done) => { setTimeout(done, slow.ms); });
      if (files.some(([id]) => other.has(id))) return Response.json({ error: 'Nothing was deleted: another file' }, { status: 409 });
      sent.push(files);
      const gone = mapIds.filter((id) => !held.has(id));
      change((now) => now.filter((id) => !gone.includes(id)));
      const folder = `deleted-maps-${sent.length}`;
      bin.set(folder, gone);
      return { moved: gone.length, failed: mapIds.filter((id) => held.has(id)).map((name) => ({ name, error: 'open in the game' })), backupDir: 'C:\\backups\\deleted-maps-1', undo: gone.length ? { folder, step: 7 } : undefined, ...(junk && { revision: ++labels.revision }), meta: meta() };
    },
    // A pack with one new map
    'POST /api/library/new-maps': { id: 'p', step: 'waiting' }, '/api/library/new-maps/p/file': { ok: true }, '/api/library/new-maps/p/read': { id: 'p', step: 'reading', files: 1 }, 'DELETE /api/library/new-maps/p': { ok: true },
    'GET /api/library/new-maps/p': { id: 'p', step: 'ready', files: 1, leftOut: [], unread: [], maps: [{ id: 'new-maps/p/m9999.pms', name: 'm9999', size: 1, polygons: 1, missing: [], renamed: 0 }] },
    '/api/library/new-maps/p/add': () => {
      change((now) => [...now, 'm9999']);
      return { added: [{ id: 'm9999', name: 'm9999', from: 'new-maps/p/m9999.pms' }], files: ['C:\\Soldat\\maps\\m9999.pms'], failed: [], undo: { added: 'added-maps-1' }, meta: meta() };
    },
    '/api/library/rename': (body: unknown) => {
      const { mapId, name } = body as { mapId: string; name: string };
      change((now) => now.map((id) => (id === mapId ? name : id)).sort());
      return { mapId: name, to: name + '.pms', meta: meta() };
    },
    '/api/library/undo': (body: unknown) => {
      const { folder, step, added } = body as LibraryUndo;
      if (added) {
        change((now) => now.filter((id) => id !== 'm9999'));
        return { restored: [], moved: 0, left: ['m9999'], failed: [], meta: meta() };
      }
      if (!folder) {
        history.get(step!)!();
        return { restored: [], moved: 0, failed: [], revision: ++labels.revision, meta: meta() };
      }
      const back = bin.get(folder)!;
      assert.equal(step, 7);
      bin.delete(folder!);
      change((now) => [...now, ...back].sort());
      return { restored: back.map((id) => ({ id, name: id })), moved: 0, failed: [], meta: meta() };
    },
  });
  t.after(server.restore);
  const answer = globalThis.fetch;
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const [, id, what] = /\/api\/maps\/([^/]+)\/(raw|details)/.exec(String(input)) ?? [];
    if (!id) return answer(input, init);
    if (!maps.includes(decodeURIComponent(id))) return new Response('{}', { status: 404 });
    return what === 'raw' ? new Response(new Uint8Array(pms)) : Response.json(row(decodeURIComponent(id)));
  }) as typeof fetch;
  /** The little box beside the name of a map */
  const tick = async (name: string, options = {}) => {
    const box = (line: Element) => all('button', undefined, line).find((one) => /\(Shift\+click = range\)/.test(one.title));
    let line = cell(name);
    while (!box(line)) line = line.parentElement!;
    await click(box(line)!, options);
    await settle(80);
  };
  const { App } = await import('../src/client/App');
  await render(createElement(App));
  await settle(300);
  /** The list: the box that scrolls around its rows */
  const list = () => [...document.querySelectorAll('*')].find((one) => !one.children.length && /^m\d{4}$/.test(one.textContent!) && one.closest('.overflow-y-auto'))!
    .closest<HTMLElement>('.overflow-y-auto')!;
  const cells = () => [...list().querySelectorAll('*')].filter((one) => !one.children.length && /^m\d{4}$/.test(one.textContent!));
  const rows = () => cells().map((one) => one.textContent!), cell = (name: string) => cells().find((one) => one.textContent === name)!;
  const scroll = async (top: number) => {
    const box = list();
    await act(async () => { box.scrollTop = top; box.dispatchEvent(new Event('scroll', { bubbles: true })); });
    await settle(50);
  };
  const asked = (route: string) => server.calls.filter(({ path }) => path === route).length, metas = () => asked('/api/index/meta');
  /** What the page does when it is looked at again, and every 20 seconds */
  const look = async () => { await act(async () => { window.dispatchEvent(new Event('focus')); }); await settle(50); };
  /** The filters of the last list the page asked for */
  const wanted = () => server.calls.findLast(({ path }) => path === '/api/maps/query')!.body as MapQueryRequest;
  return { row, held, other, sent, slow, bin, vanilla, fail: (when: typeof down) => { down = when; }, change, stars, excluded, views, estimates, list, labels, asked, wanted, tick, rows, cell, scroll, look, metas, get maps() { return maps; } };
}
/** Down to the rows of the third page; those of the second one are then not loaded */
const BELOW = 46 * 1000;
/** The rows stand together on the server as well */
const together = (rows: string[], maps: string[]) => assert.deepEqual(rows, maps.slice(maps.indexOf(rows[0]), maps.indexOf(rows[0]) + rows.length));

test('rows of a list that changed in another tab are not glued to the old ones', async (t) => {
  const app = await openLibrary(t);
  assert.equal(app.rows()[0], 'm0000');
  app.change((maps) => maps.slice(10));
  await app.scroll(BELOW);
  assert.ok(app.rows().length > 10, app.rows().join());
  together(app.rows(), app.maps);
  await app.scroll(0);
  assert.equal(app.rows()[0], 'm0010');
  together(app.rows(), app.maps);
});

test('a part of the list that cannot be loaded leaves the rest in its place, and is brought by the next try', async (t) => {
  const app = await openLibrary(t), text = () => document.body.textContent!;
  app.fail(({ offset }) => offset === 800);
  await app.scroll(780 * 46);
  assert.match(text(), /Could not load the map list: the program does not answer/);
  assert.ok(app.rows().includes('m0790') && !app.rows().includes('m0800'), 'the rows beside the gap are shown');
  await app.scroll(0);
  assert.equal(app.rows()[0], 'm0000');
  assert.match(text(), /Could not load the map list/, 'the gap is still there');
  await app.scroll(780 * 46);

  // A new list that does not come leaves the old one
  app.fail(() => true);
  const metas = app.metas();
  await click(get('button', 'Try again'));
  await settle(50);
  assert.ok(app.rows().includes('m0790'));
  app.fail(() => false);
  await click(get('button', 'Try again'));
  await settle(50);
  assert.ok(app.rows().includes('m0800'), app.rows().join());
  assert.doesNotMatch(text(), /Could not load the map list/);
  assert.equal(app.metas(), metas, 'the open map is not loaded again');
});

test('a failure says what did not work and never blames the library for it', async (t) => {
  const app = await openLibrary(t), text = () => document.body.textContent!;
  app.fail(() => true);
  await click(get('button', 'Select all results'));
  await settle(50);
  assert.match(text(), /Could not select the maps: the program does not answer/);
  assert.doesNotMatch(text(), /Could not read the library/);
  assert.equal(app.rows()[0], 'm0000');
  await click(get('button', 'Close', document.querySelector('[role=alert]')!));
  assert.doesNotMatch(text(), /Could not select the maps/);
});

test('a range over rows that are not loaded selects nothing when the list has changed, and says so', async (t) => {
  const app = await openLibrary(t);
  const { tick } = app, selected = () => /Selected: (\d+)/.exec(document.body.textContent!)![1];
  await tick('m0012');
  await tick('m0014', { shiftKey: true });
  assert.equal(selected(), '3');
  await app.scroll(BELOW);
  const last = app.rows().at(-1)!;
  app.change((maps) => maps.slice(10));
  await tick(last, { shiftKey: true });
  assert.equal(selected(), '3');
  assert.match(document.body.textContent!, /The library has changed meanwhile\. Nothing was selected: choose the maps again\./);
  together(app.rows(), app.maps);
});

/** The map whose row is the open one */
const openRow = (app: Awaited<ReturnType<typeof openLibrary>>) => app.rows().filter((id) => app.cell(id).closest('.border-emerald-500\\/45, .border-emerald-500'));

test('the list shows the open map after a start, after the editor and with rows of another height', async (t) => {
  const app = await openLibrary(t, { activeMapId: 'm1000' });
  assert.deepEqual(openRow(app), ['m1000'], app.rows().join());
  await press('ArrowDown', { on: document.body });
  await settle(100);
  assert.deepEqual(openRow(app), ['m1001']);

  await click(get('button', 'Show as pictures'));
  await settle(80);
  assert.deepEqual(openRow(app), ['m1001']);
  await click(get('button', 'Show as a list'));
  await settle(80);
  assert.deepEqual(openRow(app), ['m1001']);

  await click(get('button', /^Edit/));
  await settle(300);
  assert.equal(all('field', 'Search maps').length, 0, 'the editor is open');
  await click(get('button', 'Leave'));
  await settle(300);
  assert.deepEqual(openRow(app), ['m1001']);
});

test('another filter starts at the top, and the arrow keys begin there', async (t) => {
  const app = await openLibrary(t, { activeMapId: 'm1000' });
  await type(get('field', 'Sort:'), 'polys');
  await settle(100);
  assert.equal(app.rows()[0], 'm0000');
  await press('ArrowDown', { on: document.body });
  await settle(100);
  assert.deepEqual(openRow(app), ['m0000']);
  await press('ArrowDown', { on: document.body });
  await settle(100);
  assert.deepEqual(openRow(app), ['m0001']);
});

test('arrow keys go on after a tick with the mouse, and Space belongs to the focused button', async (t) => {
  const app = await openLibrary(t);
  await app.tick('m0003');
  await press('ArrowDown');
  await settle(80);
  assert.deepEqual(openRow(app), ['m0001']);
  const box = document.activeElement!;
  assert.equal(await press(' ', { on: box }), true, 'the page leaves the key to the button');
  assert.match(document.body.textContent!, /Selected: 1/);
  assert.equal(await press('ArrowDown', { on: get('field', 'Search maps') }), true);
  assert.deepEqual(openRow(app), ['m0001']);
});

test('a range with Shift takes the ticks away when its last map was ticked', async (t) => {
  const app = await openLibrary(t);
  await app.tick('m0002');
  await app.tick('m0008', { shiftKey: true });
  assert.match(document.body.textContent!, /Selected: 7/);
  await app.tick('m0004');
  await app.tick('m0006', { shiftKey: true });
  assert.match(document.body.textContent!, /Selected: 4/);
  await click(get('button', /^Selected/));
  await settle(80);
  assert.deepEqual(app.rows(), ['m0002', 'm0003', 'm0007', 'm0008']);
});

test('no range begins at a map that has moved, and maps that left the library leave the selection', async (t) => {
  const app = await openLibrary(t);
  await app.tick('m0001');
  await app.tick('m0005');
  app.change((maps) => maps.filter((id) => id !== 'm0001'));
  await app.look();
  assert.match(document.body.textContent!, /Selected: 1/);
  await app.tick('m0009', { shiftKey: true });
  assert.match(document.body.textContent!, /Selected: 2/, 'only the clicked one');
});

test('a rescan without the game folder empties no selection', async () => {
  const meta = (more: object) => ({ totalMaps: 5, validSoldatDir: true, scanStatus: { scanning: false, unavailableSources: [] }, ...more }) as unknown as IndexMetaResponse;
  assert.equal(libraryComplete(meta({})), true);
  for (const more of [{ validSoldatDir: false }, { totalMaps: 0 }, { scanStatus: { scanning: true, unavailableSources: [] } },
    { scanStatus: { scanning: false, unavailableSources: [{ id: 'usb', label: 'usb', path: 'E:/' }] } }]) assert.equal(libraryComplete(meta(more)), false);
});

test('a row has the stars of the owner and above them what the AI thinks, also for maps he has rated', async (t) => {
  const app = await openLibrary(t, { panels: { inspector: false } });
  Object.assign(app.stars, { m0001: 4.5 });
  Object.assign(app.estimates, { m0001: { stars: 3.6, mode: 'ctf', inMode: 12, tentative: false }, m0002: { stars: 2, mode: 'ctf', inMode: 2, tentative: true } });
  app.labels.revision++;
  await app.look();
  await settle(400);
  const row = (name: string) => app.cell(name).closest('.group')!;
  assert.match(get('button', 'Rate 4.5 out of 5', row('m0001')).title, /^Your rating: 4\.5 ★$/);
  assert.match(row('m0001').textContent!, /AI ≈ 3\.5 ★|AI ≈ 3\.6 ★/);
  assert.equal(all('button', /^Rate/, row('m0002')).some((one) => one.getAttribute('aria-pressed') === 'true'), false);
  assert.match(row('m0002').textContent!, /AI ≈ 2\.0 ★/);
  assert.doesNotMatch(row('m0003').textContent!, /AI/);
  assert.equal(all('button', /favourites/, app.list()).length, 0);
  await click(get('button', 'Show as pictures'));
  await settle(400);
  assert.match(get('button', 'Rate 4.5 out of 5', row('m0001')).title, /^Your rating: 4\.5 ★$/);
});

test('the sidebar is as it was left after it was hidden and after a restart', async (t) => {
  await openLibrary(t);
  await click(get('button', 'AI'));
  const tab = () => get('button', 'AI').getAttribute('aria-pressed');
  await click(get('button', 'Show or hide the categories panel'));
  assert.equal(all('button', 'AI').length, 0);
  await click(get('button', 'Show or hide the categories panel'));
  assert.equal(tab(), 'true');
  await settle(700);
  assert.equal(JSON.parse(localStorage.getItem('soldat-map-studio.ui.v1')!).sidebarView.tab, 'ai');
});

test('the page reads the library again when maps came or went elsewhere, and after its own deletion only once', async (t) => {
  const app = await openLibrary(t);
  await app.look();
  const before = app.metas();
  await app.look();
  assert.equal(app.metas(), before, 'nothing has changed');
  app.change((maps) => maps.filter((id) => id !== 'm0003'));
  await app.look();
  assert.deepEqual([app.metas(), app.rows().includes('m0003')], [before + 1, false]);
  get('button', 'All maps1,299');
  await app.look();
  assert.equal(app.metas(), before + 1);
});

test('maps that are added behind the page appear without moving what he looks at, and his ticks and stars stay', async (t) => {
  const app = await openLibrary(t);
  await app.scroll(46 * 100);
  const place = () => { const at = Math.floor(app.list().scrollTop / 46); return app.maps[at]; };
  await app.tick('m0105');
  const first = place();
  // The server is still reading the new files when he comes back to the window
  Object.assign(app.labels, { changing: true });
  await app.look();
  Object.assign(app.labels, { changing: undefined });
  // He rates a map at this very moment
  await press('4', { code: 'Digit4' });
  app.change((maps) => ['m000a', 'm000b', 'm000c', ...maps]);
  await settle(1700);
  assert.equal(place(), first, 'the same row is at the top');
  assert.equal(app.list().scrollTop, 46 * 103);
  assert.equal(app.stars.m0000, 4);
  assert.match(document.body.textContent!, /1 map selected|Selected: 1/);
  // At the top of the list new maps are in sight at once
  await app.scroll(0);
  app.change((maps) => ['m000d', ...maps]);
  await app.look();
  await settle(50);
  assert.equal(app.list().scrollTop, 0);
});

test('a pack dropped on the window opens it with this pack, and the added maps are shown in the list and taken back in one step', async (t) => {
  const app = await openLibrary(t);
  const drop = async (name: string) => {
    const event = Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer: { types: ['Files'], files: [new File(['x'], name)] } });
    await act(async () => { document.body.dispatchEvent(event); });
    await settle(400);
    return event.defaultPrevented;
  };
  assert.equal(await drop('pack.zip'), true);
  await settle(700);
  assert.ok(get('dialog', 'Add maps'));
  await click(get('button', 'Add 1 map'));
  await settle(50);
  await click(get('button', 'Show them in the list'));
  await settle(50);
  assert.equal(all('dialog').length, 0);
  assert.deepEqual([app.wanted().statusFilter, app.wanted().packMapIds, app.rows()], ['in_pack', ['m9999'], ['m9999']]);
  await click(get('button', 'Undo'));
  await settle(100);
  assert.match(document.body.textContent!, /1 added map is out of the library again/);
  assert.equal(app.maps.includes('m9999'), false);
  assert.doesNotMatch(document.body.textContent!, /m9999/);
});

test('after a deletion one press on Undo brings the map back and shows it', async (t) => {
  const app = await openLibrary(t);
  await click(app.cell('m0001'));
  await settle(200);
  await press('Delete', { on: document.body });
  await settle();
  assert.match(get('dialog').textContent!, /“Undo” brings it back at once/);
  // Another file has the name since: the window says so and nothing is deleted
  app.other.add('m0001');
  await click(get('button', 'Delete', get('dialog')));
  await settle(200);
  assert.deepEqual([document.querySelector('[role=dialog] [role=alert]')?.textContent, app.rows().includes('m0001')], ['Nothing was deleted: another file', true]);
  app.other.clear();
  await click(get('button', 'Delete', get('dialog')));
  await settle(200);
  assert.deepEqual(app.sent, [[['m0001', auditKey(app.row('m0001'))]]], 'the file he looked at');
  assert.equal(all('dialog').length, 0);
  assert.equal(app.rows().includes('m0001'), false);
  assert.ok([...document.querySelectorAll('[role=status]')].some((one) => one.textContent === 'Deleted m0001'));
  const metas = app.metas();
  await app.look();
  assert.equal(app.metas(), metas, 'its own deletion is no news');
  await click(get('button', 'Undo'));
  await settle(200);
  assert.deepEqual(app.rows().slice(0, 3), ['m0000', 'm0001', 'm0002']);
  assert.match(document.body.textContent!, /m0001 is back in the library\./);
  assert.equal(all('button', 'Undo').length, 0);
  assert.equal(all('any', 'm0001').filter((one) => !one.closest('.overflow-y-auto')).length > 0, true, 'its details are open');
});

test('without a question Del deletes one map after another, none of the presses is lost, and one key brings them back one at a time', async (t) => {
  const app = await openLibrary(t, { activeMapId: 'm0002' }, true), open = () => JSON.parse(localStorage.getItem('soldat-map-studio.ui.v1') ?? '{}').activeMapId;
  app.slow.ms = 120;
  // Three presses while the first deletion is still on its way
  for (let i = 0; i < 3; i++) await press('Delete', { on: document.body });
  await settle(700);
  assert.deepEqual(app.sent.map(([[id]]) => id), ['m0002', 'm0003', 'm0004']);
  assert.deepEqual([all('dialog'), app.rows().slice(0, 4)], [[], ['m0000', 'm0001', 'm0005', 'm0006']]);
  await settle(1300);
  assert.equal(open(), 'm0005', 'the next one is open');
  assert.match(document.body.textContent!, /Deleted m0004/);
  // Pressed twice in a row
  for (let i = 0; i < 2; i++) await press('Backspace', { on: document.body });
  await settle(300);
  assert.deepEqual([app.rows().slice(0, 5), [...app.bin.values()]], [['m0000', 'm0001', 'm0003', 'm0004', 'm0005'], [['m0002']]]);
  await click(get('button', 'Undo: Deleted m0002'));
  await settle(300);
  assert.deepEqual([app.rows().slice(0, 4), app.bin.size, all('button', /^Undo/)], [['m0000', 'm0001', 'm0002', 'm0003'], 0, []]);
  // Deleted once more after it came back
  await press('Delete', { on: document.body });
  await settle(400);
  assert.deepEqual([app.sent.length, app.rows()[2]], [4, 'm0003']);
});

test('without a question a map in use stays and is named, and several maps or one of the game are still asked about', async (t) => {
  const app = await openLibrary(t, { activeMapId: 'm0002' }, true);
  app.held.add('m0002');
  await press('Delete', { on: document.body });
  await settle(300);
  assert.match(document.body.textContent!, /m0002 was not deleted: open in the game/);
  assert.equal(app.rows()[2], 'm0002');
  for (const id of ['m0004', 'm0005']) await app.tick(id);
  await click(get('button', 'Delete', bar()));
  await settle(100);
  assert.equal(all('dialog', /^Delete the selected maps/).length, 1);
  await press('Escape');
  const sent = app.sent.length;
  app.vanilla.add('m0006');
  app.change((maps) => [...maps]);
  await app.look();
  await click(app.cell('m0006'));
  await settle(200);
  await press('Delete', { on: document.body });
  await settle(100);
  assert.match(get('dialog', 'Delete map?').textContent!, /one of the maps that come with Soldat/);
  assert.equal(app.sent.length, sent);
});

test('of many maps to delete the ones that stayed are named, stay ticked and stay in the list', async (t) => {
  const app = await openLibrary(t);
  for (const id of ['m0002', 'm0003', 'm0004']) await app.tick(id);
  app.held.add('m0003');
  await click(get('button', 'Delete', bar()));
  await settle(100);
  await click(get('button', 'Delete all (3)'));
  await settle(100);
  assert.match(get('dialog', /^Delete the selected maps/).textContent!, /Moved 2 of 3 maps\. These could not be moved:m0003: open in the game/);
  assert.match(document.body.textContent!, /Deleted 2 maps/);
  assert.deepEqual(app.rows().slice(0, 4), ['m0000', 'm0001', 'm0003', 'm0005']);
  await settle(1300);
  assert.deepEqual(JSON.parse(localStorage.getItem('soldat-map-studio.pack.v1')!), ['m0003']);
});

test('a renamed map stays open and ticked under its new name', async (t) => {
  const app = await openLibrary(t, { activeMapId: 'm0002' });
  await app.tick('m0002');
  await press('F2', { on: document.body });
  await type(get('field', /./, get('dialog', 'Rename map file')), 'm0002b');
  await click(get('button', 'Rename', get('dialog')));
  await settle(1400);
  assert.deepEqual(all('dialog'), []);
  assert.equal(JSON.parse(localStorage.getItem('soldat-map-studio.ui.v1')!).activeMapId, 'm0002b');
  assert.deepEqual(JSON.parse(localStorage.getItem('soldat-map-studio.pack.v1')!), ['m0002b']);
});

test('the right button on a map opens it and offers what the buttons do', async (t) => {
  const app = await openLibrary(t, { activeMapId: 'm0002' });
  const row = async (name: string) => {
    await act(async () => { app.cell(name).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 200 })); });
    await settle(80);
  };
  await row('m0004');
  await settle(600);
  assert.equal(JSON.parse(localStorage.getItem('soldat-map-studio.ui.v1')!).activeMapId, 'm0004', 'as a click does');
  await click(get('menuitem', 'Select'));
  assert.match(get('any', 'Selected maps').textContent!, /Selected: 1/);
  await row('m0004');
  await click(get('menuitem', 'RenameF2'));
  await settle(50);
  await type(get('field', /./, get('dialog', 'Rename map file')), 'm0004b');
  await click(get('button', 'Rename', get('dialog')));
  await settle(1400);
  assert.deepEqual([app.maps[4], app.rows()[4]], ['m0004b', 'm0005']);
  await row('m0005');
  await click(get('menuitem', 'DeleteDel'));
  await settle(50);
  assert.match(get('dialog').textContent!, /m0005/);
});

test('stars given in another tab and a finished recognition bring new counts and a new list, once each', async (t) => {
  const app = await openLibrary(t);
  await click(get('button', 'AI'));
  await app.look();
  const now = () => [app.asked('/api/maps/query'), app.asked('/api/library/ai-categories'), app.metas()];
  let [lists, counts, metas] = now();
  for (const change of [{ revision: 1 }, { modelStamp: 'b' }]) {
    Object.assign(app.labels, change);
    await app.look();
    assert.deepEqual(now(), [++lists, ++counts, metas]);
    await app.look();
    assert.deepEqual(now(), [lists, counts, metas]);
  }
});

const bar = () => all('any', 'Selected maps')[0];

test('the actions for ticked maps stand above the list only while something is ticked', async (t) => {
  const app = await openLibrary(t);
  assert.equal(bar(), undefined);
  assert.deepEqual(all('button', /pack/i).map(nameOf), ['Pack these maps']);
  const lists = app.asked('/api/maps/query');
  await app.tick('m0002');
  assert.match(bar().textContent!, /Selected: 1/);
  assert.equal(app.asked('/api/maps/query'), lists, 'the list is not asked for again and keeps its place');
  assert.equal(get('button', 'Compare', bar()).hasAttribute('disabled'), true, 'one map has nothing to be compared with');
  await app.tick('m0004');
  assert.equal(get('button', 'Compare', bar()).hasAttribute('disabled'), false);
  await click(get('button', 'More', bar()));
  assert.deepEqual(all('menuitem').map((one) => one.textContent), ['Find similar maps', 'Make screenshots', 'One picture with all of them', 'Repair and optimize', 'Build a map pack', 'Make ready for a server']);
  await press('Escape');

  // The view of the ticked maps would be empty without them
  await click(get('button', 'Selected2'));
  await settle(80);
  assert.deepEqual(app.rows(), ['m0002', 'm0004']);
  await click(get('button', 'Clear selection', bar()));
  await settle(80);
  assert.equal(bar(), undefined);
  assert.equal(all('button', /^Selected/).length, 0);
  assert.equal(app.wanted().statusFilter, 'all');
});

test('the bar of the selection opens the comparison, the deletion and the Workshop with the ticked maps', async (t) => {
  const app = await openLibrary(t);
  await app.tick('m0002');
  await app.tick('m0004');
  await click(get('button', 'Delete', bar()));
  await settle(200);
  assert.match(get('dialog').textContent!, /m0002.*m0004/s);
  await press('Escape');
  await settle();
  await click(get('button', 'More', bar()));
  await click(get('menuitem', 'Repair and optimize'));
  await settle(300);
  assert.match(document.body.textContent!, /2 maps \(from the selected maps/);
  assert.equal(all('button', /^2 maps \(from the selected maps/).some((one) => one.getAttribute('aria-pressed') === 'true'), true, 'on the list of maps, not on the open one');
});

test('closing the ratings window brings new counts and a new list', async (t) => {
  const app = await openLibrary(t);
  await click(get('button', 'AI'));
  await settle(50);
  await click(get('button', /Rate and sort/));
  await settle(400);
  assert.equal(all('dialog').length, 1);
  const before = [app.asked('/api/maps/query'), app.asked('/api/library/ai-categories')];
  await press('Escape');
  await settle(200);
  assert.equal(all('dialog').length, 0);
  assert.deepEqual([app.asked('/api/maps/query'), app.asked('/api/library/ai-categories')], before.map((n) => n + 1));
});

test('maps called junk in the ratings window leave the library behind it at once when it closes, with the next one open, and one key brings them back', async (t) => {
  const app = await openLibrary(t, { activeMapId: 'm0002' });
  await click(get('button', /Rate and sort/));
  await settle(700);
  await click(all('button', 'Enlarge m0002 without leaving the list').at(-1)!);
  const preview = () => get('dialog', 'Map preview in the ratings window');
  const junk = async () => { for (let i = 0; i < 50 && preview().querySelector('fieldset[disabled]'); i++) await settle(20); await press('Delete', { on: preview() }); await settle(600); };
  const lists = app.asked('/api/maps/query');
  await junk();
  await junk();
  assert.deepEqual([app.sent.map(([[id]]) => id), app.asked('/api/maps/query')], [['m0002', 'm0003'], lists], 'the list behind the window waits');
  await press('Escape');
  await press('Escape');
  await settle(400);
  assert.deepEqual([all('dialog'), app.rows().slice(0, 3)], [[], ['m0000', 'm0001', 'm0004']]);
  assert.match(document.body.textContent!, /m0003 excluded and deleted/);
  await settle(1300);
  assert.equal(JSON.parse(localStorage.getItem('soldat-map-studio.ui.v1')!).activeMapId, 'm0004');
  await press('Backspace', { on: document.body });
  await press('Backspace', { on: document.body });
  await settle(400);
  assert.deepEqual(app.rows().slice(0, 4), ['m0000', 'm0001', 'm0002', 'm0003']);
});

test('all results are ticked with one button beside their number', async (t) => {
  await openLibrary(t);
  await click(get('button', 'Select all results'));
  await settle(200);
  assert.match(bar().textContent!, /Selected: 1,300/);
  assert.equal(get('button', 'Compare', bar()).hasAttribute('disabled'), true);
});

test('remembered filters are named above the list, also with a closed sidebar, and each can be switched off', async (t) => {
  const app = await openLibrary(t, { statusFilter: 'broken', aiCategories: ['climb'], aiMinStars: 4, selectedPrefixes: ['ctf_'], searchQuery: 'props>300 bunker',
    extraFilters: { weather: 3, requireColliders: false, requireWaypoints: true, requireCaseMismatch: false }, panels: { sidebar: false, inspector: false } });
  const chips = () => [...get('any', 'Active filters').querySelectorAll('span[title]')].map((one) => one.textContent);
  assert.deepEqual(chips(), ['Missing files', 'ctf_', 'AI: Climb', 'At least 4 ★', 'Snow', 'Has bot waypoints', 'sceneries > 300', '“bunker”']);
  assert.match(document.body.textContent!, /No maps match the selected filters\./);
  await click(get('button', 'Remove the filter sceneries > 300'));
  await click(get('button', 'Remove the filter Has bot waypoints'));
  await settle(200);
  assert.deepEqual([app.wanted().searchQuery, app.wanted().requireWaypoints, app.wanted().weather, app.wanted().aiMinStars], ['bunker', undefined, 3, 4]);
  assert.equal(app.rows().length > 0, true);
  await click(get('button', 'Clear all filters'));
  await settle(200);
  const { statusFilter, searchQuery, weather, aiMinStars, prefixes, aiCategories } = app.wanted();
  assert.deepEqual([statusFilter, searchQuery, weather, aiMinStars, prefixes, aiCategories], ['all', undefined, 'any', undefined, undefined, undefined]);
  assert.equal(all('any', 'Active filters').length, 0);
});

test('an empty list offers the way out, also when only a search word empties it', async (t) => {
  await openLibrary(t, { extraFilters: { weather: 'any', requireWaypoints: true }, searchQuery: 'bunker' });
  await click(all('button', 'Clear all filters').at(-1)!);
  await settle(200);
  assert.equal((get('field', 'Search maps') as HTMLInputElement).value, '');
  assert.equal(all('button', 'Clear all filters').length, 0);
});

test('a scenery picture of the open map leads to all maps with it, as a filter that can be taken off', async (t) => {
  const app = await openLibrary(t, { selectedPrefixes: ['ctf_'] });
  await click(get('button', /^Files/));
  await click(get('button', /^Maps with this picture/));
  await settle(50);
  const window = get('dialog', 'Maps with this picture'), file = window.querySelector('h2 span')!.textContent!;
  assert.match(window.textContent!, /1,300 maps/);
  await click(get('button', 'Show them in the map list', window));
  await settle(200);
  assert.deepEqual([app.wanted().searchQuery, app.wanted().prefixes], [`uses:"${file}"`, undefined]);
  await click(get('button', /^Remove the filter with the picture/));
  await settle(200);
  assert.equal(app.wanted().searchQuery, undefined);
});

test('the maps a filter shows go into a pack with a name made from it, and the ticked maps stay as they are', async (t) => {
  const app = await openLibrary(t, { selectedPrefixes: ['ctf_'], aiMinStars: 4 });
  await app.tick('m0002');
  await click(get('button', 'Pack these maps'));
  await settle(200);
  const window = get('dialog', 'Map pack builder');
  assert.equal((get('field', 'Pack name', window) as HTMLInputElement).value, 'ctf 4 stars');
  assert.match(window.textContent!, /Selected maps \(1,300\)/);
  await click(all('button', /^Remove from pack: m0000/, window)[0]);
  assert.match(window.textContent!, /Selected maps \(1,299\)/);
  await click(get('button', 'Close the map pack builder'));
  assert.match(document.body.textContent!, /Selected: 1Clear/);
  await click(get('button', /^More$/, get('any', 'Selected maps')));
  await click(all('any', 'Build a map pack')[0]);
  await settle(200);
  assert.match(get('dialog', 'Map pack builder').textContent!, /Selected maps \(1\)/);
  assert.equal((get('field', 'Pack name') as HTMLInputElement).value, 'Soldat_MapPack');
});

test('the list can be sorted in both directions, which is remembered, and another field begins with its usual one', async (t) => {
  const app = await openLibrary(t);
  const turn = () => all('button').find((one) => /turn the order around/.test(one.title))!;
  const order = () => { const { sortField, sortDir } = app.wanted(); return [sortField, sortDir]; };
  const by = (field: string) => type(get('field', 'Sort:'), field);
  assert.deepEqual(order(), ['name', 'asc']);
  await click(turn());
  await settle(50);
  assert.deepEqual(order(), ['name', 'desc']);
  await by('size');
  await settle(50);
  assert.deepEqual(order(), ['size', 'desc'], 'the largest first');
  await click(turn());
  await settle(700);
  assert.deepEqual(order(), ['size', 'asc']);
  const { sortField, sortDir } = JSON.parse(localStorage.getItem('soldat-map-studio.ui.v1')!);
  assert.deepEqual([sortField, sortDir], ['size', 'asc']);
});

test('a remembered map that is gone gives way to the default one', async (t) => {
  const app = await openLibrary(t, { activeMapId: 'gone' });
  assert.equal(app.asked('/api/maps/query') > 0, true);
  assert.doesNotMatch(document.body.textContent!, /Could not load the map file/);
  await settle(700);
  assert.equal(JSON.parse(localStorage.getItem('soldat-map-studio.ui.v1')!).activeMapId, 'm0000');
});

test('the top bar holds the program: panels, new map, added maps, clean-up, refresh and settings', async (t) => {
  await openLibrary(t);
  assert.deepEqual(all('button', undefined, document.querySelector('header')!).map((one) => one.getAttribute('aria-label')),
    ['Show or hide the categories panel', 'Map list', 'Show or hide the details panel', 'New map and Map AI', 'Add maps', 'Clean-up', 'Refresh', 'Settings', 'Command palette']);
});

test('Ctrl+K opens every action of the library and any map by its name', async (t) => {
  const app = await openLibrary(t), field = () => document.querySelector<HTMLInputElement>('[role=dialog] input')!;
  await press('k', { ctrlKey: true, on: document.body });
  await type(field(), 'thumbnails');
  await press('Enter', { on: field() });
  assert.equal(all('dialog').length, 0);
  assert.equal(get('button', 'Show as pictures').getAttribute('aria-pressed'), 'true');
  await press('k', { ctrlKey: true, on: document.body });
  await type(field(), 'wireframe');
  await press('Enter', { on: field() });
  await settle(700);
  assert.equal(JSON.parse(localStorage.getItem('soldat-map-studio.ui.v1')!).layers.showWireframe, true);
  await press('k', { ctrlKey: true, on: document.body });
  assert.match(all('button', undefined, get('dialog', 'Command palette'))[1].textContent!, /Wireframe/, 'the last one used stands first');
  await type(field(), 'clean archive');
  await press('Enter', { on: field() });
  await settle(100);
  assert.ok(get('dialog', /[Cc]lean-up/));
  assert.ok(app);
});

/** A key of the row of digits, as the browser names it */
const digit = (n: number, more = {}) => press(String(n), { code: 'Digit' + n, ...more });

test('1 to 5 and X judge the open map on any list, the map stays in its place, and Backspace takes back one after another', async (t) => {
  const { rows, stars, excluded, asked, cell, wanted } = await openLibrary(t, { ownWord: { stars: 'without' }, activeMapId: 'm0000' });
  assert.deepEqual(wanted().ownWord, { stars: 'without' });
  const lists = asked('/api/maps/query'), before = rows();
  await digit(4);
  await press('ArrowDown');
  await settle(150);
  await digit(3, { shiftKey: true });
  await press('ArrowDown');
  await settle(150);
  await press('x');
  await settle(150);
  assert.deepEqual([stars, [...excluded]], [{ m0000: 4, m0001: 2.5 }, ['m0002']]);
  assert.deepEqual([rows().slice(0, 20), asked('/api/maps/query')], [before.slice(0, 20), lists], 'nothing moves and the list is not read again');
  const line = (name: string) => cell(name).closest('.group')!;
  assert.equal(get('button', 'Rate 4 out of 5', line('m0000')).getAttribute('aria-pressed'), 'true');
  assert.match(line('m0002').textContent!, /excluded/);
  assert.match(document.body.textContent!, /Excluded from training · m0002/);
  for (let i = 0; i < 2; i++) { await press('Backspace'); await settle(100); }
  assert.deepEqual([stars.m0000, stars.m0001, stars.m0002, [...excluded]], [4, undefined, undefined, []]);
  assert.equal(all('button', /^Rate/, line('m0001')).some((one) => one.getAttribute('aria-pressed') === 'true'), false);
  // The page looks whether something changed elsewhere: his own stars are no such change
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  await settle(100);
  assert.equal(asked('/api/maps/query'), lists);
});

test('the same stars twice on an open map that is not in the list are one step', async (t) => {
  const { stars, asked, labels } = await openLibrary(t, { activeMapId: 'm0000', extraFilters: { requireWaypoints: true } }), begin = labels.revision;
  await digit(4);
  await digit(4);
  await settle(200);
  await digit(4);
  await settle(200);
  assert.deepEqual([stars.m0000, labels.revision - begin, asked('/api/library/training/edit')], [4, 1, 1]);
  await digit(2);
  await settle(200);
  await press('Backspace');
  await settle(200);
  assert.equal(stars.m0000, 4, 'other stars are a step of their own');
  await press('Backspace');
  await settle(200);
  assert.equal(stars.m0000, undefined);
});

test('stars given while the last ones are being taken back are kept', async (t) => {
  const { stars, cell } = await openLibrary(t, { activeMapId: 'm0000' }), { fetch: answer } = globalThis;
  await digit(4);
  await settle(150);
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const response = await answer(input, init);
    if (/library\/undo/.test(String(input))) await new Promise((done) => { setTimeout(done, 400); });
    return response;
  }) as typeof fetch;
  await press('Backspace');
  await settle(20);
  await digit(5);
  await settle(700);
  assert.equal(stars.m0000, 5);
  assert.equal(get('button', 'Rate 5 out of 5', cell('m0000').closest('.group')!).getAttribute('aria-pressed'), 'true');
  assert.doesNotMatch(document.body.textContent!, /changed in another window/);
});

test('the stars of a row take a click without opening the map', async (t) => {
  const { stars, cell } = await openLibrary(t, { activeMapId: 'm0000' });
  await click(get('button', 'Rate 3.5 out of 5', get('any', 'Rating of m0005')));
  await settle(100);
  assert.equal(stars.m0005, 3.5);
  assert.match(cell('m0000').closest('.group')!.className, /emerald/, 'still the open one');
  // The same stars again are no new step, and the arrows go on through the list
  await click(get('button', 'Rate 3.5 out of 5', get('any', 'Rating of m0005')));
  await press('ArrowDown');
  await settle(100);
  assert.match(cell('m0001').closest('.group')!.className, /emerald/);
});

test('no digit reaches a map from a text field or a window, or while the map is not there yet', async (t) => {
  const { stars } = await openLibrary(t, { activeMapId: 'm0000' });
  await digit(4, { on: get('field', 'Search maps') });
  await digit(4, { on: get('field', 'Sort:') });
  await click(get('button', /^Settings/));
  await settle(300);
  await digit(4);
  await press('Escape');
  await settle(100);
  const { fetch: answer } = globalThis;
  let arrive = () => {};
  const arrived = new Promise<void>((done) => { arrive = done; });
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (/m0009\/raw/.test(String(input))) await arrived;
    return answer(input, init);
  }) as typeof fetch;
  await click(all('any', 'm0009').at(-1)!);
  await digit(2);
  await settle(50);
  assert.deepEqual(stars, {});
  arrive();
  await settle(150);
  await digit(2);
  await settle(100);
  assert.deepEqual(stars, { m0009: 2 });
});

test('among maps without stars the rows further down follow the list as it was begun, whatever was rated since', async (t) => {
  const { scroll, rows, wanted, cell } = await openLibrary(t, { ownWord: { stars: 'without' }, activeMapId: 'm0000' });
  for (let i = 0; i < 3; i++) { await digit(5); await press('ArrowDown'); await settle(120); }
  await scroll(400 * 46);
  await settle(100);
  assert.equal(wanted().offset, 400);
  assert.ok(rows().includes('m0400'), 'the first row of the second page is not passed over');
  await scroll(0);
  assert.ok(cell('m0000'), 'and the rated ones still stand there');
});

test('what the list shows is kept under a name, opened with one click, renamed and removed', async (t) => {
  const { views, wanted } = await openLibrary(t);
  assert.equal(all('button', 'Save this view').length, 0, 'every map is no view');
  await type(get('field', 'My stars'), 'without');
  await type(get('field', 'Search maps'), 'ctf_');
  await settle(200);
  await click(get('button', 'Save this view'));
  assert.equal((get('field', 'Name of the view') as HTMLInputElement).value, 'Without my stars');
  await type(get('field', 'Name of the view'), 'CTF without stars');
  await click(get('button', 'Save'));
  await settle(50);
  assert.deepEqual([views[0].name, views[0].filters.ownWord, views[0].filters.searchQuery], ['CTF without stars', { stars: 'without' }, 'ctf_']);
  assert.equal(get('button', 'CTF without stars').getAttribute('aria-pressed'), 'true');
  await click(get('button', 'Clear all filters'));
  await settle(200);
  assert.deepEqual([wanted().ownWord, get('button', 'CTF without stars').getAttribute('aria-pressed')], [undefined, 'false']);
  await click(get('button', 'CTF without stars'));
  await settle(200);
  assert.deepEqual([wanted().ownWord, wanted().searchQuery], [{ stars: 'without' }, 'ctf_']);
  await click(get('button', 'More for the view CTF without stars'));
  await click(get('menuitem', 'Rename'));
  await type(get('field', 'Name of the view'), 'To rate');
  await click(get('button', 'Save'));
  await settle(50);
  await click(get('button', 'More for the view To rate'));
  await click(get('menuitem', 'Remove'));
  await settle(50);
  assert.equal(views.length, 0);
});
