import { all, click, get, press, render, type } from './dom';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement, type FC } from 'react';
import { EditorCommandPalette } from '../src/client/editor/components/EditorCommandPalette';
import { emptySelection } from '../src/client/editor/EditorDocument';
import { DEFAULT_EDITOR_SNAP, type EditorSelection } from '../src/client/editor/types';
import { DEFAULT_RENDER_LAYERS } from '../src/client/renderer/types';
import { mapOf, openEditor, picture, triangle } from './openEditor';

async function openPalette(selection: Partial<EditorSelection> = {}) {
  const ran: string[] = [];
  let open = true;
  const page = await render(createElement('button', null, 'before'));
  get('button', 'before').focus();
  const node = () => createElement('div', null, createElement('button', null, 'before'), createElement(EditorCommandPalette as unknown as FC<Record<string, unknown>>, {
    open, selection: { ...emptySelection(), ...selection }, layers: DEFAULT_RENDER_LAYERS, snap: DEFAULT_EDITOR_SNAP, onClose: () => { open = false; },
    ...Object.fromEntries(['SelectTool', 'Undo', 'Redo', 'Duplicate', 'Delete', 'SelectAll', 'WorldAlignUvs', 'FlipWinding', 'SubdividePolygons', 'OpenSave']
      .map(name => [`on${name}`, () => { ran.push(name); }])),
  }));
  await page.rerender(node());
  return { ran, get open() { return open; }, draw: () => page.rerender(node()) };
}
const rows = () => all('button').filter(row => row.parentElement?.className.includes('overflow-y-auto'));
const active = () => rows().findIndex(row => row.className.includes('bg-cyan-500/15'));

test('walking with the arrow keys keeps the highlighted command in sight, resting the pointer does not move it', async () => {
  await openPalette();
  const shown: number[] = [];
  rows().forEach((row, i) => { row.scrollIntoView = () => { shown.push(i); }; });
  assert.equal(document.activeElement, document.querySelector('input'));
  for (let i = 0; i < 12; i++) await press('ArrowDown');
  assert.equal(active(), 12);
  assert.equal(shown.at(-1), 12);
  await press('ArrowUp');
  assert.deepEqual([active(), shown.at(-1)], [11, 11]);
  rows()[3].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  assert.equal(active(), 11);
});

test('the palette has a name and closes with Escape, Ctrl+K and a click beside it; Ctrl+K does not reach the editor behind', async () => {
  let behind = 0;
  const listen = (event: KeyboardEvent) => { if (event.key === 'k') behind++; };
  window.addEventListener('keydown', listen);
  try {
    for (const close of [() => press('Escape'), () => press('k', { ctrlKey: true }), () => click(get('dialog', 'Command palette')), () => click(get('button', 'Close'))]) {
      const palette = await openPalette();
      assert.equal(palette.open, true);
      await close();
      assert.equal(palette.open, false);
      await palette.draw();
      assert.equal(all('dialog').length, 0);
      document.body.replaceChildren();
    }
    assert.equal(await (async () => { await openPalette(); return press('k', { ctrlKey: true }); })(), false, 'the shortcut of the browser stays quiet');
    assert.equal(behind, 0);
  } finally { window.removeEventListener('keydown', listen); }
});

test('a command that needs a selection says so and does not run without it', async () => {
  const palette = await openPalette({ props: [0] });
  const subdivide = get('button', /Divide the selected polygons/);
  assert.match(subdivide.textContent!, /Select polygons first/);
  assert.equal(subdivide.getAttribute('aria-disabled'), 'true');
  await click(subdivide);
  await type(document.querySelector('input')!, 'subdivide');
  await press('Enter', { on: document.querySelector('input')! });
  assert.deepEqual([palette.ran, palette.open], [[], true]);
  await type(document.querySelector('input')!, 'delete selection');
  await press('Enter', { on: document.querySelector('input')! });
  assert.deepEqual([palette.ran, palette.open], [['Delete'], false]);
});

test('making polygons clockwise asks before it changes the whole map and says how many it changed', async t => {
  const turned = (x: number) => { const p = triangle([x, 0], [x + 50, 0], [x, 50]); return { ...p, vertices: [p.vertices[0], p.vertices[2], p.vertices[1]] as typeof p.vertices }; };
  const editor = await openEditor(t, mapOf({ polygons: [turned(0), turned(100), triangle([200, 0], [250, 0], [200, 50])] }));
  let agree = false, asked = 0;
  const { confirm } = window;
  window.confirm = () => { asked++; return agree; };
  t.after(() => { window.confirm = confirm; });
  const run = () => editor.act(() => editor.now.flipSelectedPolygonsWinding());
  await run();
  assert.deepEqual([asked, editor.steps], [1, 0]);
  await editor.select({ polygons: [0] });
  await run();
  assert.deepEqual([asked, editor.steps, editor.said.at(-1)], [1, 1, 'Made 1 polygon clockwise']);
  await editor.select({});
  agree = true;
  await run();
  assert.deepEqual([asked, editor.steps, editor.said.at(-1)], [2, 2, 'Made 1 polygon clockwise']);
  await run();
  assert.deepEqual([asked, editor.steps, editor.said.at(-1)], [2, 2, 'All polygons are clockwise already']);
});

test('copying leaves the clipboard of Windows alone and says when the browser refuses the objects', async t => {
  const editor = await openEditor(t, mapOf({ props: [picture(0, 0, 40, 20), picture(100, 0, 40, 20)] }));
  const written: string[] = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { written.push(text); } } });
  t.after(() => { Reflect.deleteProperty(navigator, 'clipboard'); });
  await editor.select({ props: [0] });
  await editor.key('c', { ctrlKey: true });
  assert.equal(editor.said.at(-1), 'Copied 1 object');
  const store = window.localStorage;
  Object.defineProperty(window, 'localStorage', { configurable: true, value: { getItem: (key: string) => store.getItem(key),
    setItem() { throw new DOMException('full', 'QuotaExceededError'); } } });
  try {
    await editor.select({ props: [0, 1] });
    await editor.key('c', { ctrlKey: true });
  } finally { Object.defineProperty(window, 'localStorage', { configurable: true, value: store }); }
  assert.match(editor.said.at(-1)!, /^Nothing was copied/);
  await editor.key('v', { ctrlKey: true });
  assert.equal(editor.map.props.length, 3);
  assert.deepEqual(written, []);
});
