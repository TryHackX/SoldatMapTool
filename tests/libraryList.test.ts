import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { all, click, get, press, render, serve, settle, type } from './dom';
import { act, createElement } from 'react';
import { SoldatWebGLRenderer } from '../src/client/renderer/SoldatWebGLRenderer';
import type { IndexMetaResponse, LibraryUndo, MapQueryRequest } from '../src/shared/apiTypes';
import type { QualityHint } from '../src/shared/trainingLabels';
import { createEmptyMap } from '../src/shared/emptyMap';
import { serializePms } from '../src/shared/pmsParser';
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
async function openLibrary(t: TestContext, remembered?: object) {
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
  const labels = { revision: 0, modelStamp: 'a' }, stars: Record<string, number> = {}, estimates: Record<string, QualityHint> = {};
  let maps = Array.from({ length: 1300 }, (_, i) => 'm' + String(i).padStart(4, '0')), state = 0;
  const change = (next: (maps: string[]) => string[]) => { maps = next(maps); state++; };
  const { row, meta: scanned } = await template(t);
  const meta = () => ({ ...scanned, totalMaps: maps.length, defaultMapId: maps[0], index: String(state) });
  const pms = serializePms(createEmptyMap());
  /** Requests for rows that get no answer, as while the server restarts */
  let down: (request: MapQueryRequest) => boolean = () => false;
  const found = ({ statusFilter, packMapIds, requireWaypoints }: MapQueryRequest) =>
    requireWaypoints ? [] : statusFilter === 'in_pack' ? maps.filter((id) => packMapIds?.includes(id)) : maps;
  const server = serve({
    '/api/index/meta': meta,
    '/api/maps/query-ids': (body: unknown) => {
      if (down(body as MapQueryRequest)) throw new TypeError('Failed to fetch');
      return { ids: found(body as MapQueryRequest) };
    },
    '/api/maps/query-compacts': (body: unknown) => ({ items: found(body as MapQueryRequest).map(row) }),
    '/api/maps/query': (body: unknown) => {
      if (down(body as MapQueryRequest)) throw new TypeError('Failed to fetch');
      const { offset = 0, limit = 300, locateId } = body as MapQueryRequest, list = found(body as MapQueryRequest);
      return { items: list.slice(offset, offset + limit).map((id) => ({ ...row(id), rating: stars[id] })), totalFiltered: list.length, offset, limit,
        index: String(state), ...(locateId ? { locatedIndex: list.indexOf(locateId) } : {}) };
    },
    '/api/library/manage': { enabled: true }, '/api/library/ai-categories': { available: false, total: 0, categories: [] },
    '/api/library/training/revision': () => ({ ...labels, index: String(state) }),
    '/api/library/training/estimates': (body: unknown) => ({ revision: 0, estimates: Object.fromEntries((body as { ids: string[] }).ids.flatMap((id) => estimates[id] ? [[id, estimates[id]]] : [])) }),
    '/api/library/records': { records: [] }, '/api/editor/drafts': { drafts: [] },
    '/api/library/delete': (body: unknown) => {
      const { mapIds, files } = body as { mapIds: string[]; files: string[][] };
      if (files.some(([id]) => other.has(id))) return Response.json({ error: 'Nothing was deleted: another file' }, { status: 409 });
      sent.push(files);
      const gone = mapIds.filter((id) => !held.has(id));
      change((now) => now.filter((id) => !gone.includes(id)));
      return { moved: gone.length, failed: mapIds.filter((id) => held.has(id)).map((name) => ({ name, error: 'open in the game' })), backupDir: 'C:\\backups\\deleted-maps-1', undo: { folder: 'deleted-maps-1', step: 7 }, meta: meta() };
    },
    '/api/library/rename': (body: unknown) => {
      const { mapId, name } = body as { mapId: string; name: string };
      change((now) => now.map((id) => (id === mapId ? name : id)).sort());
      return { mapId: name, to: name + '.pms', meta: meta() };
    },
    '/api/library/undo': (body: unknown) => {
      assert.deepEqual(body, { folder: 'deleted-maps-1', step: 7 } satisfies LibraryUndo);
      change((now) => [...now, 'm0001'].sort());
      return { restored: [{ id: 'm0001', name: 'm0001' }], moved: 0, failed: [], meta: meta() };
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
  return { row, held, other, sent, fail: (when: typeof down) => { down = when; }, change, stars, estimates, list, labels, asked, wanted, tick, rows, cell, scroll, look, metas, get maps() { return maps; } };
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
  get('any', 'Your rating: 4.5 ★', row('m0001'));
  assert.match(row('m0001').textContent!, /AI ≈ 3\.5 ★|AI ≈ 3\.6 ★/);
  get('any', 'You have not rated this map yet.', row('m0002'));
  assert.match(row('m0002').textContent!, /AI ≈ 2\.0 ★/);
  assert.doesNotMatch(row('m0003').textContent!, /AI/);
  assert.equal(all('button', /favorites/, app.list()).length, 0);
  await click(get('button', 'Show as pictures'));
  await settle(400);
  get('any', 'Your rating: 4.5 ★', row('m0001'));
});

test('the sidebar is as it was left after it was hidden and after a restart', async (t) => {
  await openLibrary(t);
  await click(get('button', 'AI'));
  const tab = () => get('button', 'AI').getAttribute('aria-pressed');
  await click(get('button', 'Toggle the categories panel'));
  assert.equal(all('button', 'AI').length, 0);
  await click(get('button', 'Toggle the categories panel'));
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
  assert.deepEqual(all('button', /pack/i), []);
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
  assert.match(document.body.textContent!, /2 maps — from the selected maps/);
  assert.equal(all('button', /^Batch.*from the selected maps/).some((one) => one.getAttribute('aria-pressed') === 'true'), true, 'on the list of maps, not on the open one');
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

test('the top bar holds the program: panels, new map, clean-up, refresh and settings', async (t) => {
  await openLibrary(t);
  assert.deepEqual(all('button', undefined, document.querySelector('header')!).map((one) => one.getAttribute('aria-label')),
    ['Toggle the categories panel', 'Map list', 'Toggle the details panel', 'New map and Map AI', 'Clean-up', 'Refresh', 'Settings', 'Command palette']);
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
