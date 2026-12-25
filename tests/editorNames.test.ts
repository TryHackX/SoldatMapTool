import { act, all, click, get, render, settle, type, unnamed } from './dom';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, type FC } from 'react';
import { EditorLeftDock } from '../src/client/editor/components/EditorLeftDock';
import { EditorRightDock } from '../src/client/editor/components/EditorRightDock';
import { computeSelectionSummary } from '../src/client/editor/EditorDocument';
import type { EditorToolId } from '../src/client/editor/types';
import { circle, LAYERS, mapOf, openEditor, picture, spawn, triangle } from './openEditor';

const everything = () => mapOf({
  polygons: [triangle([0, 0], [100, 0], [0, 100]), triangle([200, 0], [300, 0], [200, 100])],
  props: [picture(400, 0, 40, 20), picture(500, 0, 40, 20)], spawnpoints: [spawn(0, -50), spawn(50, -50, 1, 1)], colliders: [circle(600, 0, 40)],
});

async function docks(t: TestContext) {
  const editor = await openEditor(t, everything());
  const node = () => {
    const now = editor.now, snapshot = now.snapshot!, { map, selection } = snapshot;
    const shared = { ...now, documentState: snapshot, snapshot, map, selection, layers: LAYERS, validationIssues: [], availableTextures: [],
      onCommitMutation: now.commitMutation, onUpdateSelection: now.updateSelection, onFocusBounds: now.focusWorldRect, onChangeTab() {}, onChangePlacement: now.setPlacement,
      onChangeBrush: now.setBrush, onChangeSnap: now.setSnap, preferClassicBmp: false, onSetValidationFocus() {}, getViewCenter: () => null, weldSharedVertices: true,
      selectionSummary: computeSelectionSummary(map, selection) };
    return createElement('div', null,
      createElement(EditorLeftDock as unknown as FC<Record<string, unknown>>, { ...shared, activeTab: now.leftTab, onChangeTab: now.setLeftTab }),
      createElement(EditorRightDock as unknown as FC<Record<string, unknown>>, { ...shared, activeTab: now.rightTab, onChangeTab: now.setRightTab }));
  };
  const page = await render(node());
  return { editor, draw: async () => { await settle(); await page.rerender(node()); } };
}

test('every control of both docks has a name, for every tool, every kind of object and every tab', async t => {
  const { editor, draw } = await docks(t);
  const found = new Map<string, string>(); // each control once, with the place where it was seen first
  const look = async (where: string) => {
    await draw();
    for (const section of document.querySelectorAll<HTMLElement>('button[aria-expanded="false"]')) await click(section);
    await draw();
    for (const control of unnamed()) if (!found.has(control)) found.set(control, where);
  };
  for (const tab of ['layers', 'outliner', 'assets', 'prefabs', 'assistant'] as const) { await editor.act(() => editor.now.setLeftTab(tab)); await look(tab); }
  for (const tool of ['select', 'vertex', 'poly_tri', 'poly_shape', 'poly_laser', 'uv', 'color_brush', 'light', 'scenery', 'spawn', 'collider', 'waypoint', 'playtest'] as EditorToolId[]) {
    await editor.tool(tool);
    await look(tool);
  }
  await editor.tool('select');
  for (const part of [{ polygons: [0] }, { polygons: [0, 1] }, { vertices: [{ polyIndex: 0, vertexIndex: 0 as const }] }, { props: [0] }, { props: [0, 1] }, { spawns: [0] }, { colliders: [0] }]) {
    await editor.select(part);
    await look(JSON.stringify(part));
  }
  for (const tab of ['validation', 'poly_fixer', 'history'] as const) { await editor.act(() => editor.now.setRightTab(tab)); await look(tab); }
  assert.deepEqual([...found], []);
});

test('the rows of the object list are buttons beside the camera button, and say what is selected', async t => {
  const { editor, draw } = await docks(t);
  await editor.act(() => editor.now.setLeftTab('outliner'));
  await draw();
  const rows = () => all('button').filter(button => button.parentElement!.querySelector(':scope > [title="Focus camera on object"]') && !button.title);
  const pressed = () => rows().map(row => row.getAttribute('aria-pressed')).slice(0, 2);
  const focused: number[] = [];
  await editor.act(() => editor.now.viewportBridge.onViewportStatus({ cursorWorld: null, zoom: 1, viewCenter: { x: 0, y: 0 }, focusBounds: box => { focused.push(box.left); } }));
  await click(rows()[1]);
  await draw();
  assert.deepEqual([editor.selection.polygons, pressed()], [[1], ['false', 'true']]);
  await click(rows()[0], { shiftKey: true });
  await draw();
  assert.deepEqual([[...editor.selection.polygons].sort(), pressed(), focused], [[0, 1], ['true', 'true'], []]);
  const [camera] = all('button').filter(button => button.title === 'Focus camera on object');
  assert.equal(camera.parentElement!.closest('button'), null, 'no button inside another');
  await click(camera);
  assert.deepEqual([focused, editor.selection.polygons], [[0], [0]]);
});

test('a slider of the tint remembers a colour only when it changed one', async t => {
  const { editor, draw } = await docks(t);
  await editor.select({ props: [0] });
  await draw();
  const recent = () => JSON.parse(localStorage.getItem('soldat-map-studio.editor.recentTints.v1') ?? '[]').length;
  const slider = () => get('slider', 'Brightness') as HTMLInputElement;
  const letGo = async () => {
    await act(() => { slider().dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); });
    await act(() => slider().blur());
    await draw();
  };
  const slide = async (...values: string[]) => { for (const value of values) { await type(slider(), value); await draw(); } await letGo(); };
  await act(() => slider().focus());
  await letGo();
  const picker = get('field', 'Pick a colour');
  await act(() => { picker.focus(); picker.blur(); });
  assert.equal(recent(), 0);
  await slide('50');
  assert.equal(recent(), 1);
  await slide('20', '50');
  assert.equal(recent(), 1, 'back where it was');
});
