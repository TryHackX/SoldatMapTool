import { all, click, get, nameOf, press, render, serve, settle } from './dom';
import { mapOf, openEditor, picture, spawn, triangle } from './openEditor';
import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { MenuItem, PointerMenu, SubMenu } from '../src/client/components/Menu';
import { MapPointerMenu } from '../src/client/components/MapPointerMenu';
import { PrefixSidebar } from '../src/client/components/PrefixSidebar';
import { EditorPointerMenu } from '../src/client/editor/components/EditorPointerMenu';
import type { MapCompactEntry, ModeGroupCountItem } from '../src/shared/apiTypes';

// The lists that open at the pointer after a click with the right button: in the editor, on a map of the list and on a category

const names = () => all('menuitem').map(nameOf);
const focus = () => nameOf(document.activeElement!);

/** The editor on a map with its list at the pointer */
async function openMenu(t: Parameters<typeof openEditor>[0], map: Parameters<typeof openEditor>[1]) {
  const editor = await openEditor(t, map), shown: string[] = [];
  const list = () => createElement(EditorPointerMenu, { editor: editor.now, onShowMaps: search => shown.push(search) });
  const page = await render(list());
  const draw = () => page.rerender(list());
  return {
    editor, shown, draw,
    rightClick: async (x: number, y: number) => {
      let taken = false;
      await editor.act(() => { taken = editor.now.viewportBridge.onContextMenu({ worldX: x, worldY: y, zoom: 1, clientX: x, clientY: y }); });
      await draw();
      return taken;
    },
    choose: async (...path: Array<string | RegExp>) => {
      for (const name of path) await click(get('menuitem', name));
      await draw();
    },
  };
}

test('a list at the pointer is walked with the keys, also into the list beside an entry', async t => {
  const behind: string[] = [], done: string[] = [];
  const listen = (e: KeyboardEvent) => { behind.push(e.key); };
  window.addEventListener('keydown', listen);
  t.after(() => window.removeEventListener('keydown', listen));
  let open = true;
  const menu = () => open && createElement(PointerMenu, { x: 10, y: 10, name: 'Map', onClose: () => { open = false; }, children: [
    createElement(MenuItem, { key: 1, onSelect: () => done.push('copy'), children: 'Copy' }),
    createElement(MenuItem, { key: 2, disabled: true, onSelect: () => done.push('paste'), children: 'Paste' }),
    createElement(SubMenu, { key: 3, label: 'Type', children: ['Ice', 'Lava'].map(name =>
      createElement(MenuItem, { key: name, checked: name === 'Lava', radio: true, onSelect: () => done.push(name), children: name })) }),
  ] });
  const page = await render(menu());
  assert.equal(focus(), 'Copy');
  await press('ArrowDown');
  assert.equal(focus(), 'Type', 'an entry that is switched off is passed over');
  await press('ArrowRight');
  assert.deepEqual([names(), focus()], [['Copy', 'Paste', 'Type', 'Ice', 'Lava'], 'Lava'], 'on the choice that holds');
  await press('ArrowDown');
  assert.equal(focus(), 'Ice', 'the inner list has its own round');
  await press('Escape');
  assert.deepEqual([names(), focus(), open], [['Copy', 'Paste', 'Type'], 'Type', true], 'Escape closes one list after the other');
  await press('ArrowRight');
  await press('ArrowLeft');
  assert.equal(focus(), 'Type');
  await press('ArrowRight');
  await click(get('menuitem', 'Ice'));
  assert.deepEqual([done, open, behind], [['Ice'], false, []]);

  // A key of a command closes the list and does its work
  open = true;
  await page.rerender(createElement('i'));
  await page.rerender(menu());
  await press('Delete');
  assert.deepEqual([open, behind], [false, ['Delete']]);
});

test('a list begins at the choice that holds or at the top, not at a switch that is on', async () => {
  const entry = (name: string, more: object = {}) => createElement(MenuItem, { key: name, onSelect: () => {}, children: name, ...more });
  const list = (...children: ReturnType<typeof entry>[]) => render(createElement(PointerMenu, { x: 10, y: 10, name: 'Map', onClose: () => {}, children }));
  const page = await list(entry('Paste'), entry('Side panels', { checked: true }));
  assert.equal(focus(), 'Paste');
  await page.close();
  await list(entry('Ice', { checked: false, radio: true }), entry('Lava', { checked: true, radio: true }));
  assert.equal(focus(), 'Lava');
});

test('a list beside an entry finds room in the window again when its entries come later', async t => {
  const before = globalThis.ResizeObserver, grew: Array<() => void> = [];
  globalThis.ResizeObserver = class { constructor(seen: () => void) { grew.push(seen); } observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  t.after(() => { globalThis.ResizeObserver = before; });
  await render(createElement(PointerMenu, { x: 10, y: 10, name: 'Map', onClose: () => {},
    children: createElement(SubMenu, { label: 'Copies', children: createElement('p', null, 'Looking…') }) }));
  get('menuitem', 'Copies').getBoundingClientRect = () => ({ top: window.innerHeight - 40, left: 10, right: 200 }) as DOMRect;
  await click(get('menuitem', 'Copies'));
  const list = document.querySelector<HTMLElement>('[role=menu][aria-label=Copies]')!;
  Object.defineProperty(list, 'offsetHeight', { value: 300 });
  await act(() => grew.forEach(seen => seen()));
  assert.equal(list.style.top, window.innerHeight - 308 + 'px');
});

test('left and right on an entry without a list of its own leave the selected object where it is', async t => {
  const { editor, rightClick, draw } = await openMenu(t, mapOf({ props: [picture(500, 100, 100, 100)] })), { x } = editor.map.props[0];
  await rightClick(500, 100);
  get('menuitem', /^Duplicate/).focus();
  for (const key of ['ArrowRight', 'ArrowLeft']) await press(key);
  await draw();
  assert.deepEqual([editor.map.props[0].x, editor.steps, focus()], [x, 0, 'DuplicateCtrl+D']);
});

test('the right button selects what lies under it and changes it at the pointer, each time as one step', async t => {
  const { editor, rightClick, choose, draw } = await openMenu(t, mapOf({
    polygons: [triangle([0, 0], [200, 0], [0, 200]), triangle([0, 0], [150, 0], [0, 150])], props: [picture(500, 100, 100, 100), picture(700, 100, 100, 100)], spawnpoints: [spawn(900, 100, 1)],
  }));
  assert.equal(await rightClick(30, 30), true);
  assert.deepEqual(editor.selection.polygons, [1], 'the one in front');
  assert.deepEqual(names(), ['Polygon type', 'Order', 'DuplicateCtrl+D', 'DeleteDel', 'Select similar objectsCtrl+Shift+A', 'Lock: Polygons', 'Draw a part again']);
  await choose('Polygon type', 'Deadly');
  assert.deepEqual([editor.map.polygons.map(p => p.polyType), editor.steps, names()], [[0, 5], 1, []]);
  await rightClick(30, 30);
  await click(get('menuitem', 'Polygon type'));
  assert.equal(get('menuitem', 'Deadly').getAttribute('aria-checked'), 'true');
  await press('Escape');
  await choose('Order', /^Send to back/);
  assert.deepEqual([editor.map.polygons.map(p => p.polyType), editor.selection.polygons], [[5, 0], [0]]);

  // A selection of several stays, and the list is for all of them
  await editor.select({ props: [0, 1] });
  await rightClick(500, 100);
  assert.deepEqual(editor.selection.props, [0, 1]);
  assert.match(document.body.textContent!, /Selected: 2/);
  await choose('Layer', 'Front (2)');
  assert.deepEqual(editor.map.props.map(p => p.level), [2, 2]);
  await rightClick(700, 100);
  await choose(/^Duplicate/);
  assert.equal(editor.map.props.length, 4);
  await rightClick(700, 100);
  await choose(/^Delete/);
  assert.equal(editor.map.props.length, 2);

  await rightClick(900, 100);
  await choose('Type', 'Bravo Spawn (Blue)');
  assert.deepEqual(editor.map.spawnpoints.map(s => s.team), [2]);

  // A locked layer is let go, and what lies on it is no longer taken
  await rightClick(120, 5);
  await choose('Lock: Polygons');
  await draw();
  assert.deepEqual([editor.now.locks.polygons, editor.selection.polygons], [true, []]);
  await rightClick(120, 5);
  assert.ok(names().includes('Unlock all layers'));
  await choose('Unlock all layers');
  assert.equal(editor.now.locks.polygons, false);
});

test('on an empty place the list pastes and places there, on the grid when things snap to it', async t => {
  const { editor, rightClick, choose } = await openMenu(t, mapOf({ polygons: [triangle([0, 0], [100, 0], [0, 100])] }));
  await rightClick(500, 300);
  assert.equal((get('menuitem', /^Paste here/) as HTMLButtonElement).disabled, true);
  await choose('New spawn, flag or bonus here', 'Alpha Flag (Red)');
  assert.deepEqual(editor.map.spawnpoints.map(({ x, y, team }) => [x, y, team]), [[500, 300, 5]]);
  await editor.act(() => editor.now.setSnap(now => ({ ...now, snapToGrid: true, gridSize: 16 })));
  await rightClick(505, 503);
  await choose('New collider here');
  assert.deepEqual(editor.map.colliders.map(({ x, y }) => [x, y]), [[512, 496]]);

  await editor.select({ polygons: [0] });
  await editor.key('c', { ctrlKey: true });
  await rightClick(800, 800);
  assert.deepEqual(editor.selection.polygons, [0], 'the empty place takes nothing away');
  await choose(/^Paste here/);
  const copy = editor.map.polygons[1].vertices;
  assert.deepEqual([Math.min(...copy.map(v => v.x)), Math.min(...copy.map(v => v.y))], [750, 750]);
  await rightClick(1200, 1200);
  await choose(/^Select all/);
  assert.equal(editor.now.selectionSummary.totalObjects, 4);
});

test('the right button still ends a drawing, and opens nothing during a drag or while the soldier runs', async t => {
  const { editor, rightClick } = await openMenu(t, mapOf({ polygons: [triangle([0, 0], [200, 0], [0, 200])] }));
  await editor.tool('poly_strip');
  await editor.click(400, 400);
  assert.equal(await rightClick(20, 20), true);
  assert.deepEqual([names(), editor.selection.polygons], [[], []], 'only the drawing ended');
  await rightClick(20, 20);
  assert.ok(names().includes('Polygon type'), 'nothing is being drawn any more');
  await press('Escape');
  await editor.tool('select');
  await editor.select({});
  await editor.down(20, 20);
  await editor.move(60, 20);
  assert.equal(await rightClick(60, 20), true);
  assert.deepEqual(names(), []);
  await editor.up(60, 20);
  await editor.tool('playtest');
  await rightClick(20, 20);
  assert.deepEqual(names(), []);
});

test('the maps with a picture are listed from its list and can be shown in the map list', async t => {
  const { rightClick, choose, shown } = await openMenu(t, mapOf({ props: [picture(500, 100, 100, 100)] }));
  const server = serve({ '/api/maps/query': { items: [{ id: 'a', baseName: 'ctf_a', rating: 4 }, { id: 'b', baseName: 'ctf_b' }], totalFiltered: 5, offset: 0, limit: 300, index: '1', queryDurationMs: 1 } });
  t.after(server.restore);
  await rightClick(500, 100);
  await choose('Which maps use this picture');
  await settle(20);
  const window = get('dialog', 'Maps with this picture');
  assert.match(window.textContent!, /plank\.png.*ctf_a.*ctf_b.*and 3 more.*5 maps/);
  assert.equal((server.calls.find(({ path }) => path === '/api/maps/query')!.body as { searchQuery: string }).searchQuery, 'uses:"plank.png"');
  await click(get('button', 'Show them in the map list'));
  assert.deepEqual([shown, all('dialog').length], [['uses:"plank.png"'], 0]);
});

test('a map of the list has its actions and its copies at the pointer', async t => {
  const server = serve({
    '/api/library/near-copies/of': { copies: [{ id: 'maps/ctf_a_f', name: 'ctf_a_f', score: 0.974 }] },
    '/api/maps/ctf_a/details': { id: 'ctf_a', fullPath: 'C:\\Soldat\\maps\\ctf_a.pms', duplicateMapIds: ['ctf_twin'] }, '/api/system/open-path': {},
  });
  t.after(server.restore);
  const done: unknown[] = [], say = (what: string) => (...more: unknown[]) => { done.push([what, ...more]); };
  const show = (more: object = {}) => render(createElement(MapPointerMenu, { map: { id: 'ctf_a', baseName: 'ctf_a' } as MapCompactEntry, x: 5, y: 5, ticked: false, selectedCount: 0,
    onTick: say('tick'), onRepair: say('repair'), onCompareWith: say('compare'), onCompareSelected: say('compare selected'), onClose: say('close'), ...more }));
  const page = await show();
  assert.deepEqual(names(), ['Select', 'Copies of this map', 'Repair and optimize', 'Show in folder'], 'files are not touched while managing them is off');
  await click(get('menuitem', 'Copies of this map'));
  await settle(20);
  await click(get('menuitem', /^ctf_a_f97%/));
  assert.ok(all('menuitem', /^ctf_twin100%/).length === 1, 'a file with the same content too');
  await click(get('menuitem', 'Show in folder'));
  await settle(20);
  assert.deepEqual(server.calls.at(-1)!.body, { path: 'C:\\Soldat\\maps\\ctf_a.pms' });
  assert.deepEqual(done.filter(([what]: any) => what !== 'close'), [['compare', 'maps/ctf_a_f']]);
  await page.close();

  done.length = 0;
  await show({ ticked: true, selectedCount: 3, onRename: say('rename'), onDelete: say('delete'), onDeleteSelected: say('delete selected') });
  assert.deepEqual(names(), ['Deselect', 'Copies of this map', 'Repair and optimize', 'Show in folder', 'RenameF2', 'DeleteDel', 'Compare', 'Delete']);
  assert.match(document.body.textContent!, /3 selected maps/);
  await click(get('menuitem', 'Delete'));
  await click(get('menuitem', 'DeleteDel'));
  assert.deepEqual(done, [['delete selected'], ['close', false], ['delete'], ['close', false]].map(([what, ...more]) => what === 'close' ? [what] : [what, ...more]));
});

test('a category has the filter and the selection of its maps at the pointer', async () => {
  const done: unknown[] = [];
  const group = (id: string): ModeGroupCountItem => ({ id, name: id, shortName: id, badgeColor: '#fff', count: 3, prefixes: [], isCustom: true } as unknown as ModeGroupCountItem);
  const props = { modeGroups: [group('Climb'), group('CTF')], sources: [], unavailableSources: [], userTags: [], views: [], selectedPrefixes: [], selectedSourceIds: [], aiCategories: [], works: [], aiMinStars: 0,
    statusFilter: 'all', extraFilters: { weather: 'any' }, view: { tab: 'modes', groups: [], search: '', problems: false, moreFilters: false },
    onToggleModeGroup: (id: string, multi: boolean) => done.push([id, multi]), onSelectMaps: (query: unknown) => done.push(query), onOpenPrefixStudio: () => done.push('prefixes'),
    totalMaps: 6, customMapsCount: 6, vanillaMapsCount: 0, brokenMapsCount: 0, duplicateMapsCount: 0, incompatibleMapsCount: 0, caseMismatchMapsCount: 0, favoriteMapsCount: 0, selectedCount: 0 };
  const page = await render(createElement(PrefixSidebar, { ...props, selectedModeGroupIds: ['CTF'] } as never));
  const rightClick = (name: string) => act(async () => {
    all('button').find(row => row.title.startsWith(name))!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 9, clientY: 9 }));
  });
  for (const entry of ['Show only these maps', 'Show these maps too', 'Select all these maps', 'Manage prefixes']) {
    await rightClick('Climb');
    assert.equal(names().length, 4);
    await click(get('menuitem', entry));
    assert.deepEqual(names(), []);
  }
  assert.deepEqual(done, [['Climb', false], ['Climb', true], { modeGroupIds: ['Climb'] }, 'prefixes']);
  // The only category of the filter cannot be chosen once more: that would switch it off
  await rightClick('CTF');
  assert.equal((get('menuitem', 'Show only these maps') as HTMLButtonElement).disabled, true);
  await press('Escape');
  await page.rerender(createElement(PrefixSidebar, { ...props, selectedModeGroupIds: ['CTF', 'Climb'] } as never));
  await rightClick('CTF');
  await click(get('menuitem', 'Leave these maps out again'));
  assert.deepEqual(done.at(-1), ['CTF', true]);
});
