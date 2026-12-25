import { all, click, get, press, render, serve, settle, type } from './dom';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createElement, type FC } from 'react';
import { EditorLeftDock } from '../src/client/editor/components/EditorLeftDock';
import { EditorPointerMenu } from '../src/client/editor/components/EditorPointerMenu';
import { EditorRightDock } from '../src/client/editor/components/EditorRightDock';
import { EditorSaveModal } from '../src/client/editor/components/EditorSaveModal';
import { EditorStatusBar } from '../src/client/editor/components/EditorStatusBar';
import { EditorSymmetryModal } from '../src/client/editor/components/EditorSymmetryModal';
import { computeSelectionSummary } from '../src/client/editor/EditorDocument';
import { claimDraft } from '../src/client/editor/keptMaps';
import { GeneratedOutputRegistry } from '../src/server/safeFileWriter';
import { SoldatMapEditorService } from '../src/server/editorService';
import { objectsOfGroup } from '../src/shared/objectGroups';
import type { PmsMapData } from '../src/shared/pmsParser';
import { circle, LAYERS, mapOf, openEditor, picture, spawn, triangle } from './openEditor';

// Named groups of objects, used with the pointer, the keys and the panels

const CTRL_G = { ctrlKey: true };
/** A tree of ground, crown, flag and collider at 0/0, and a crate with ground of its own at 300/0 */
const garden = () => mapOf({
  polygons: [triangle([-40, 0], [40, 0], [0, 60]), triangle([260, 0], [340, 0], [300, 60])],
  props: [picture(0, -40, 60, 50), picture(300, -30, 40, 40, { index: 1 })],
  spawnpoints: [spawn(0, -100, 5)], colliders: [circle(60, -60, 30)],
});
const TREE = { polygons: [0], props: [0], spawns: [0], colliders: [0] };
const twice = (editor: Awaited<ReturnType<typeof openEditor>>, x: number, y: number) =>
  editor.click(x, y).then(() => editor.click(x, y)).then(() => editor.act(() => { editor.now.viewportBridge.onDoubleClick({ worldX: x, worldY: y, zoom: 1 }); }));

async function planted(t: TestContext, map: PmsMapData = garden()) {
  const editor = await openEditor(t, map);
  await editor.select(TREE);
  await editor.key('g', CTRL_G);
  await editor.select({});
  return editor;
}
const taken = (editor: Awaited<ReturnType<typeof openEditor>>) => {
  const { polygons, props, spawns, colliders } = editor.selection;
  return { polygons, props, spawns, colliders };
};
const NOTHING = { polygons: [], props: [], spawns: [], colliders: [] };

test('Ctrl+G makes one thing of the selection: a click or a frame takes it, a drag moves it, Ctrl+Shift+G takes it apart', async t => {
  const editor = await openEditor(t, garden());
  await editor.key('g', CTRL_G);
  assert.match(editor.said.at(-1)!, /at least two objects/);
  await editor.select(TREE);
  await editor.key('g', CTRL_G);
  assert.deepEqual(editor.map.editorGroups, [{ id: 1, name: 'Group' }]);
  assert.deepEqual(editor.said.slice(-2).map(text => text.slice(0, 32)), ['4 objects are one group: Group', 'Groups are kept in a project fil']);
  await editor.key('g', CTRL_G);
  assert.match(editor.said.at(-1)!, /one group already: Group/);
  assert.equal(editor.steps, 1);

  await editor.key('Escape');
  await editor.click(0, -40);
  assert.deepEqual(taken(editor), TREE, 'the crown brings the rest along');
  await editor.click(300, -30);
  assert.deepEqual(taken(editor), { ...NOTHING, props: [1] });
  await editor.click(0, 20, { shiftKey: true });
  assert.deepEqual(taken(editor), { ...TREE, props: [0, 1] });
  await editor.click(0, -40, { altKey: true });
  assert.deepEqual(taken(editor), { ...NOTHING, props: [1] }, 'Alt takes the whole group out');
  await editor.key('Escape');
  await editor.drag([-120, -110], [20, -90]);
  assert.deepEqual(taken(editor), TREE, 'a frame around the flag alone');

  await editor.key('Escape');
  const before = editor.map;
  await editor.drag([0, -45], [100, -45]);
  assert.deepEqual([editor.map.polygons[0].vertices[0].x - before.polygons[0].vertices[0].x, editor.map.props[0].x - before.props[0].x,
    editor.map.spawnpoints[0].x - before.spawnpoints[0].x, editor.map.colliders[0].x - before.colliders[0].x], [100, 100, 100, 100]);
  assert.equal(editor.map.props[1], before.props[1]);

  await editor.key('g', { ...CTRL_G, shiftKey: true });
  assert.equal(editor.map.editorGroups, undefined);
  await editor.key('Escape');
  await editor.click(100, -45);
  assert.deepEqual(taken(editor), { ...NOTHING, props: [0] });
  await editor.key('z', CTRL_G);
  await editor.key('z', CTRL_G);
  await editor.key('Escape');
  await editor.click(0, -40);
  assert.deepEqual(taken(editor), TREE, 'undo brings the group back');
});

test('a double click goes inside, what is added there belongs to the group, and Escape comes out', async t => {
  const editor = await planted(t);
  await twice(editor, 0, -40);
  assert.equal(editor.now.snapshot!.openGroup, 1);
  assert.deepEqual(taken(editor), { ...NOTHING, props: [0] });
  await editor.click(0, 20);
  assert.deepEqual(taken(editor), { ...NOTHING, polygons: [0] });
  await editor.key('d', CTRL_G);
  assert.equal(editor.map.polygons.length, 3);
  assert.deepEqual(objectsOfGroup(editor.map, 1).polygons, [0, 2], 'a copy of a part stays in the group');
  await editor.key('Escape');
  assert.equal(editor.now.snapshot!.openGroup, null);
  assert.deepEqual(taken(editor), { ...TREE, polygons: [0, 2] }, 'the group is in the hand');
  await editor.key('Escape');
  assert.deepEqual(taken(editor), NOTHING);

  await twice(editor, 0, -40);
  await editor.key('a', CTRL_G);
  assert.deepEqual(taken(editor), { ...TREE, polygons: [0, 2] }, 'everything means everything in the group');
  await editor.click(300, -30);
  assert.equal(editor.now.snapshot!.openGroup, null, 'a click on something outside leaves it');
  assert.deepEqual(taken(editor), { ...NOTHING, props: [1] });

  await twice(editor, 0, -40);
  await editor.key('g', { ...CTRL_G, shiftKey: true });
  assert.deepEqual([objectsOfGroup(editor.map, 1).props, editor.now.snapshot!.openGroup], [[], null], 'a part is taken out, the rest stays together');
  assert.equal(objectsOfGroup(editor.map, 1).polygons.length, 2);
});

test('an edit of both halves stops at a locked group on the other half', async t => {
  const editor = await openEditor(t, mapOf({ polygons: [triangle([-140, 0], [-60, 0], [-100, 60]), triangle([140, 0], [60, 0], [100, 60])], props: [picture(100, -40, 20, 20)] }));
  await editor.select({ polygons: [1], props: [0] });
  await editor.key('g', CTRL_G);
  await editor.act(() => editor.now.groups.close(1, { locked: true }));
  await editor.act(() => editor.now.setMirror({ kind: 'upright', x: 0, y: 0, swapTeams: true }));
  const before = editor.map;
  await editor.select({ polygons: [0] });
  await editor.key('Delete');
  assert.equal(editor.map, before);
  assert.equal(editor.said.at(-1), 'Unlock the group first: Group.');
  await editor.act(() => editor.now.groups.close(1, { locked: false }));
  await editor.key('Delete');
  assert.equal(editor.map.polygons.length, 0);
});

test('a repeated click goes on to the next thing below, and a group counts once however many of its objects lie there', async t => {
  const map = garden();
  map.polygons.push(triangle([-60, -60], [60, -60], [0, 20]));
  map.props.push(picture(0, -40, 30, 30, { index: 2 }));
  const editor = await openEditor(t, map);
  await editor.select({ ...TREE, props: [0, 2] });
  await editor.key('g', CTRL_G);
  await editor.key('Escape');
  const seen = [];
  for (let n = 0; n < 4; n++) { await editor.click(0, -40); seen.push(editor.selection.polygons.join()); }
  assert.deepEqual(seen, ['2', '0', '2', '0'], 'the loose ground in front and the tree behind it take turns');
});

test('the filter for one kind of object takes a single picture of a group, and the scenery tool the whole group', async t => {
  const editor = await planted(t);
  await editor.act(() => editor.now.setSelectionFilter('sceneries'));
  await editor.click(0, -40);
  assert.deepEqual(taken(editor), { ...NOTHING, props: [0] });
  await editor.drag([-200, -200], [100, 100]);
  assert.deepEqual(taken(editor), { ...NOTHING, props: [0] });
  await editor.tool('scenery');
  await editor.key('Escape');
  await editor.click(0, -40);
  assert.deepEqual(taken(editor), TREE);
});

test('a copied group is one group with a number, and a whole group turns and grows as one thing under the wheel', async t => {
  const editor = await planted(t);
  await editor.click(0, -40);
  await editor.key('d', CTRL_G);
  assert.deepEqual(editor.map.editorGroups!.map(({ name }) => name), ['Group', 'Group 2']);
  assert.deepEqual(taken(editor), { polygons: [2], props: [2], spawns: [1], colliders: [1] });
  const before = editor.map;
  await editor.act(() => { editor.now.viewportBridge.onWheel!({ deltaY: -100, altKey: true, shiftKey: false }); });
  assert.ok(editor.map.props[2].scaleX > before.props[2].scaleX);
  assert.notDeepEqual(editor.map.polygons[2].vertices, before.polygons[2].vertices);
  assert.equal(editor.map.props[0], before.props[0]);
});

test('Ctrl+A inside a group keeps to the filter and to the corners of the group', async t => {
  const editor = await planted(t);
  await editor.act(() => editor.now.groups.enter(1));
  await editor.act(() => editor.now.setSelectionFilter('sceneries'));
  await editor.key('a', CTRL_G);
  assert.deepEqual(taken(editor), { ...NOTHING, props: [0] });
  await editor.tool('vertex');
  await editor.key('a', CTRL_G);
  assert.deepEqual(editor.selection.vertices.map(({ polyIndex }) => polyIndex), [0, 0, 0]);
  await editor.act(() => editor.now.groups.close(1, { locked: true }));
  await editor.key('a', CTRL_G);
  assert.deepEqual(editor.selection.vertices.map(({ polyIndex }) => polyIndex), [1, 1, 1], 'not the corners of a locked group');
});

test('a group with objects on a hidden layer says once that these stay behind', async t => {
  const editor = await planted(t);
  const said = () => editor.said.filter(text => text === 'A part of the group lies on a hidden or locked layer and stays as it is: Group.').length;
  await editor.click(0, -40);
  assert.equal(said(), 0);
  await editor.key('Escape');
  await editor.show({ showFlags: false });
  await editor.drag([0, -45], [100, -45]);
  assert.equal(editor.map.props[0].x, 70);
  assert.equal(editor.map.spawnpoints[0].x, 0);
  assert.equal(said(), 1);
});

test('a locked group is passed over by clicks, brush and welded corners, and edits from panels are refused with its name', async t => {
  const map = garden();
  // Ground that shares a corner with the tree
  map.polygons.push(triangle([40, 0], [120, 0], [80, 60]));
  const editor = await planted(t, map);
  await editor.act(() => editor.now.groups.close(1, { locked: true }));
  const locked = editor.map.polygons[0];
  await editor.click(0, -40);
  assert.deepEqual(taken(editor), NOTHING);

  await editor.tool('vertex');
  await editor.drag([40, 0], [50, -10]);
  assert.equal(editor.map.polygons[0], locked);
  assert.equal(editor.map.polygons[2].vertices.some(({ x, y }) => x === 50 && y === -10), true);
  await editor.tool('color_brush');
  await editor.act(() => editor.now.setBrush(now => ({ ...now, color: { r: 255, g: 0, b: 0, a: 255 }, radius: 200, strength: 1 })));
  await editor.click(40, 0);
  assert.equal(editor.map.polygons[0], locked);
  assert.notDeepEqual(editor.map.polygons[2].vertices[0].color, map.polygons[2].vertices[0].color);

  const before = editor.map;
  await editor.act(() => { editor.now.commitMutation('move_selection', { ...before, polygons: before.polygons.map(p => ({ ...p, bounciness: 9 })) }); });
  assert.equal(editor.map, before);
  assert.equal(editor.said.at(-1), 'Unlock the group first: Group.');
  await editor.act(() => assert.equal(editor.now.matchHalves({ kind: 'upright', x: 0, y: 0, swapTeams: true }, 'right', false), 'refused'));
  // Another place in the list is no change of the group
  await editor.tool('select');
  await editor.act(() => { editor.now.commitMutation('order', { ...before, props: [...before.props].reverse().map((p, index) => ({ ...p, index })) }); });
  assert.deepEqual(objectsOfGroup(editor.map, 1).props, [1]);
  await editor.act(() => editor.now.groups.close(1, { locked: false }));
  await editor.click(0, -40);
  assert.deepEqual(taken(editor), { ...TREE, props: [1] });
});

test('a hidden group is gone from the picture and from the hand, and comes back with undo or from the list at the pointer', async t => {
  const editor = await planted(t), full = editor.map;
  assert.equal(editor.now.shownMap, full);
  await editor.click(0, -40);
  await editor.act(() => editor.now.groups.close(1, { hidden: true }));
  assert.deepEqual(taken(editor), NOTHING, 'what is hidden is let go of');
  const { polygons, props, spawnpoints, colliders } = editor.now.shownMap!;
  assert.deepEqual([polygons.length, props.length, spawnpoints.length, colliders.length], [1, 1, 0, 0]);
  assert.equal(editor.map.props.length, full.props.length, 'the map itself keeps everything');
  await editor.click(0, -40);
  assert.deepEqual(taken(editor), NOTHING);
  await editor.key('z', CTRL_G);
  assert.equal(editor.now.shownMap, full);
  await editor.act(() => editor.now.groups.close(1, { hidden: true }));

  const menu = () => createElement(EditorPointerMenu, { editor: editor.now, onShowMaps() {} });
  const page = await render(menu());
  const rightClick = async (x: number, y: number) => {
    await editor.act(() => { editor.now.viewportBridge.onContextMenu({ worldX: x, worldY: y, zoom: 1, clientX: x, clientY: y }); });
    await page.rerender(menu());
  };
  await rightClick(0, -40);
  await click(get('menuitem', /Show and unlock all groups/));
  assert.deepEqual(editor.map.editorGroups, [{ id: 1, name: 'Group' }]);
  await rightClick(0, -40);
  assert.match(document.body.textContent!, /Group: Group/);
  await click(get('menuitem', /Go inside the group/));
  assert.equal(editor.now.snapshot!.openGroup, 1);
  await editor.click(0, -40);
  await rightClick(0, -40);
  await click(get('menuitem', /Take out of the group/));
  assert.deepEqual(objectsOfGroup(editor.map, 1).props, []);
});

/** Both side panels and the status bar as the App shows them */
async function panels(editor: Awaited<ReturnType<typeof openEditor>>) {
  const node = () => {
    const now = editor.now, snapshot = now.snapshot!, { map, selection } = snapshot;
    const shared = { ...now, documentState: snapshot, snapshot, layers: LAYERS, validationIssues: [], onCommitMutation: now.commitMutation, onUpdateSelection: now.updateSelection,
      onFocusBounds: now.focusWorldRect, onChangePlacement: now.setPlacement, onChangeBrush: now.setBrush, onChangeSnap: now.setSnap, preferClassicBmp: false, onSetValidationFocus() {},
      weldSharedVertices: true, onSelectPrefab() {}, selectionSummary: computeSelectionSummary(map, selection) };
    return createElement('div', null,
      createElement(EditorLeftDock as unknown as FC<Record<string, unknown>>, { ...shared, activeTab: now.leftTab, onChangeTab: now.setLeftTab }),
      createElement(EditorRightDock as unknown as FC<Record<string, unknown>>, { ...shared, activeTab: now.rightTab, onChangeTab: now.setRightTab }),
      createElement(EditorStatusBar, { map, openGroup: snapshot.openGroup, activeTool: now.activeTool, cursor: now.cursor, zoom: 1, selectionSummary: shared.selectionSummary, isDirty: false }));
  };
  const page = await render(node());
  const draw = async () => { await settle(); await page.rerender(node()); };
  return { draw, press: async (name: string | RegExp, options: MouseEventInit = {}) => { await click(get('button', name), options); await draw(); } };
}

test('the list of objects shows a group that opens, with eye and lock, and its objects are taken from the inside', async t => {
  const editor = await planted(t);
  await editor.act(() => editor.now.setLeftTab('outliner'));
  const { draw, press: use } = await panels(editor);
  const labels = () => [...document.querySelectorAll('.font-mono.truncate')].map(row => row.textContent).filter(text => text?.includes('#'));
  assert.deepEqual(labels(), ['Polygon #2', 'Scenery #2'], 'what is in the group is folded away');
  await use(/^Group\s*\(4\)$/);
  assert.deepEqual(taken(editor), TREE);
  await use('Objects of Group');
  assert.deepEqual(labels(), ['Polygon #1', 'Scenery #1', 'Spawn #1', 'Collider #1', 'Polygon #2', 'Scenery #2']);
  await use(/Scenery #1/);
  assert.deepEqual([taken(editor), editor.now.snapshot!.openGroup], [{ ...NOTHING, props: [0] }, 1]);
  assert.match(document.body.textContent!, /Inside the group Group\. Esc leaves it\./);
  await use('Leave the group');
  assert.deepEqual(taken(editor), TREE);

  await click(all('button', /^Group: Hide the group/)[0]);
  await draw();
  assert.deepEqual([editor.map.editorGroups![0].hidden, taken(editor)], [true, NOTHING]);
  await use('Group: Show the group');
  await use(/^Group: Lock the group/);
  await use(/Scenery #1/);
  assert.deepEqual([taken(editor), editor.now.snapshot!.openGroup], [{ ...NOTHING, props: [0] }, null], 'the list also selects what is locked, as with a layer');
  const before = editor.map;
  await editor.key('ArrowRight');
  assert.equal(editor.map, before);
  assert.equal(editor.said.at(-1), 'Unlock the group first: Group.');
  await draw();
  await type(document.querySelector('input[placeholder="Filter objects..."]')!, 'collider');
  await draw();
  assert.deepEqual(labels(), ['Collider #1'], 'what is searched for unfolds its group');
});

test('the group gets its name in the Inspector, two groups never share one, and its prefab takes it', async t => {
  const editor = await planted(t), sent: Array<{ name: string; bundle: { groups?: string[] } }> = [];
  const server = serve({ '/api/editor/prefabs': (body: unknown) => { if (body) sent.push(body as (typeof sent)[number]); return { prefabs: [] }; } });
  t.after(server.restore);
  await editor.click(0, -40);
  const { draw, press: use } = await panels(editor);
  const name = async (text: string) => { const field = get('field', 'Name of the group'); await type(field, text); await press('Enter', { on: field }); await draw(); };
  await name('Tree');
  assert.equal(editor.map.editorGroups![0].name, 'Tree');
  await editor.select({ polygons: [1], props: [1] });
  await draw();
  await use(/Make a group/);
  await name('Tree');
  assert.deepEqual(editor.map.editorGroups!.map(group => group.name), ['Tree', 'Tree 2']);
  await name('  ');
  assert.equal(editor.map.editorGroups![1].name, 'Tree 2');

  await editor.act(() => editor.now.setLeftTab('prefabs'));
  await draw();
  const field = () => document.querySelector<HTMLInputElement>('input[placeholder^="Name of the prefab"]')!;
  assert.equal(field().value, 'Tree 2');
  await use('Save prefab');
  assert.deepEqual([sent[0].name, sent[0].bundle.groups], ['Tree 2', ['Tree 2']]);
  await type(field(), 'Crate');
  await draw();
  assert.equal(field().value, 'Crate');
});

test('a map with groups is a project: the draft keeps them, and the window for the .pms says where they stay', async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-groups-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const service = new SoldatMapEditorService({ getEntries: () => [] } as never, path.join(base, 'exports'), path.join(base, 'data'), path.join(base, 'backups'),
    new GeneratedOutputRegistry(path.join(base, 'outputs.json')));
  const map = garden();
  map.props.unshift({ ...picture(900, 0, 10, 10), active: false }); // never drawn: a save drops it, and the numbers behind it move up
  const editor = await openEditor(t, { ...map, props: map.props.map((p, index) => ({ ...p, index })) });
  await editor.select({ ...TREE, props: [1] });
  await editor.key('g', CTRL_G);
  await editor.act(() => editor.now.groups.rename(1, 'Tree'));
  await editor.act(() => { const { map: now } = editor; editor.now.commitMutation('set_scenery_opacity', { ...now, props: now.props.map((p, i) => (i === 2 ? { ...p, alpha: 9 } : p)) }); });

  const previous = globalThis.fetch, id = editor.now.snapshot!.draftId;
  t.after(() => { globalThis.fetch = previous; });
  globalThis.fetch = (async (address: string, init: RequestInit = {}) => {
    if (!address.startsWith('/api/editor/drafts/')) return previous(address, init);
    return Response.json(address.endsWith('/claim') ? service.claimDraft(id) : service.saveDraft(id, JSON.parse(String(init.body))));
  }) as typeof fetch;
  await editor.act(async () => { assert.equal(await editor.now.keepDraft(), true); });
  const { map: recovered } = await claimDraft(id);
  assert.deepEqual([recovered.props.length, recovered.editorGroups, objectsOfGroup(recovered, 1)], [2, [{ id: 1, name: 'Tree' }], { ...TREE, waypoints: [] }]);

  await render(createElement(EditorSaveModal, { open: true, leaveAfterSave: false, onClose() {}, snapshot: editor.now.snapshot!, onSave: async () => { throw new Error('not here'); } }));
  assert.match(document.body.textContent!, /The groups stay in the project/);
});

test('the symmetry window copies a group to the other side as a new one', async t => {
  const editor = await planted(t);
  await editor.click(0, -40);
  const now = editor.now;
  await render(createElement(EditorSymmetryModal, { open: true, onClose() {}, snapshot: now.snapshot!, selectionSummary: now.selectionSummary, onPreviewAxis() {}, onApplyMirror: now.applyMirror,
    onSetMirror() {}, onMatchHalves: now.matchHalves, onCutHalvesApart() {}, onSelect() {} } as never));
  await click(all('button').find(button => button.getAttribute('type') === 'submit')!);
  assert.deepEqual(editor.map.editorGroups!.map(group => group.name), ['Group', 'Group 2']);
  assert.deepEqual([objectsOfGroup(editor.map, 1).props, objectsOfGroup(editor.map, 2).props], [[0], [2]]);
});
