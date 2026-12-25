import { all, click, get, nameOf, press, render } from './dom';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { MenuButton, MenuItem } from '../src/client/components/Menu';
import { EDITOR_TOOLS, EditorToolRail } from '../src/client/editor/components/EditorToolRail';
import { EditorTopBar } from '../src/client/editor/components/EditorTopBar';
import { EditorDocument } from '../src/client/editor/EditorDocument';
import type { EditorToolId, SelectionFilterMode } from '../src/client/editor/types';
import { createEmptyMap } from '../src/shared/emptyMap';

const names = (role: string) => all(role).map(nameOf);

test('a list is used with the keyboard, and the window behind does not move the selection with the same keys', async t => {
  const behind: string[] = [], done: string[] = [];
  const listen = (e: KeyboardEvent) => { behind.push(e.key); };
  window.addEventListener('keydown', listen);
  t.after(() => window.removeEventListener('keydown', listen));
  await render(createElement(MenuButton, { className: '', button: 'File', children: [
    createElement(MenuItem, { key: 1, onSelect: () => done.push('new'), children: 'New' }),
    createElement(MenuItem, { key: 2, onSelect: () => done.push('open'), children: 'Open' }),
    createElement(MenuItem, { key: 3, checked: true, onSelect: () => done.push('grid'), children: 'Grid' }),
  ] }));
  const opener = get('button', 'File');
  const focus = () => nameOf(document.activeElement!);
  await click(opener);
  assert.equal(opener.getAttribute('aria-expanded'), 'true');
  assert.equal(focus(), 'Grid', 'the choice that holds');
  await press('ArrowDown');
  assert.equal(focus(), 'New');
  await press('ArrowUp');
  await press('ArrowUp');
  assert.equal(focus(), 'Open');
  await press('Escape');
  assert.deepEqual([names('menuitem'), focus(), behind], [[], 'File', []]);

  // A switch leaves the list open, a command closes it
  await click(opener);
  await click(get('menuitem', 'Grid'));
  assert.equal(all('menuitem').length, 3);
  await click(get('menuitem', 'New'));
  assert.deepEqual([done, names('menuitem'), focus()], [['grid', 'new'], [], 'File']);

  // The key of a tool still reaches the editor, and a click beside the list closes it
  await click(opener);
  await press('v');
  assert.deepEqual([behind, names('menuitem')], [['v'], []]);
  await click(opener);
  await click(document.body);
  assert.deepEqual(names('menuitem'), []);
});

test('the rail has nine tools and groups, and every tool can be chosen in it', async () => {
  let tool: EditorToolId = 'select', filter: SelectionFilterMode = 'all';
  const rail = () => createElement(EditorToolRail, { activeTool: tool, selectionFilter: filter,
    onSelectTool: next => { tool = next; }, onChangeSelectionFilter: next => { filter = next; } });
  const page = await render(rail());
  const groups = ['Polygons', 'Paint', 'Objects'];
  assert.deepEqual(names('button').map(name => name.replace(/ \(.\)$/, '')), ['Select & Transform', 'Selection filter', 'Freehand Lasso', 'Vertex Edit', 'Polygons', 'Paint',
    'Scenery Studio', 'Objects', 'Distance Ruler', 'Playtest Soldier']);
  const reached = new Set<EditorToolId>();
  for (const button of all('button', / \(.\)$/)) { await click(button); reached.add(tool); }
  for (const name of groups) {
    await click(get('button', new RegExp(`^${name}`)));
    const count = all('menuitem').length;
    for (let i = 0; i < count; i++) {
      if (!all('menuitem').length) await click(get('button', new RegExp(`^${name}`)));
      await click(all('menuitem')[i]);
      reached.add(tool);
      await page.rerender(rail());
      const chosen = EDITOR_TOOLS.find(one => one.id === tool)!;
      get('button', `${name}: ${chosen.labelEn}`);
    }
  }
  assert.deepEqual([...reached].sort(), EDITOR_TOOLS.map(one => one.id).sort());

  await click(get('button', 'Selection filter'));
  await click(get('menuitem', 'Sceneries'));
  assert.equal(filter, 'sceneries');
  await page.rerender(rail());
  await click(get('button', 'Selection filter'));
  assert.deepEqual(all('menuitem').filter(item => item.getAttribute('aria-checked') === 'true').map(nameOf), ['Sceneries']);
});

test('the bar has one Save, and the File list the rest', async () => {
  const calls: string[] = [];
  const say = (name: string) => () => { calls.push(name); };
  const bar = async (projectFile: boolean, hasProjectFile: boolean) => {
    document.body.replaceChildren();
    calls.length = 0;
    const none = () => {};
    await render(createElement(EditorTopBar, { snapshot: new EditorDocument({ map: createEmptyMap(), projectFile }).getSnapshot(), hasProjectFile, isDirty: false, canUndo: false, canRedo: false,
      validationErrors: 0, validationWarnings: 0, validationPending: false, hasSaveTarget: false, panelsHidden: false, lastAutosaveAt: null, autosaveFailed: false,
      onUndo: none, onRedo: none, onOpenSymmetry: none, onOpenValidation: none, onOpenCommandPalette: none, onExitEditor: none, onSaveAndLeave: none, onTogglePanels: none, onQuickSave: say('again'),
      onOpenNewMap: say('new'), onOpenProject: say('open'), onSaveProject: asNew => { calls.push(asNew ? 'project as' : 'project'); }, onOpenSave: say('save') }));
    const seen = all('button', /Save|Export/).map(nameOf);
    await click(all('button', /Save|Export/)[0]);
    await click(get('button', 'File'));
    const list = names('menuitem');
    for (let i = 0; i < list.length; i++) {
      if (!all('menuitem').length) await click(get('button', 'File'));
      await click(all('menuitem')[i]);
    }
    return { seen, list: list.map(name => name.replace('Ctrl+Shift+S', '')), calls: [...calls] };
  };
  assert.deepEqual(await bar(false, false), { seen: ['Save .pms'], list: ['New map', 'Open project file', 'Save project', 'Save .pms as…'], calls: ['save', 'new', 'open', 'project', 'save'] });
  assert.deepEqual(await bar(true, true), { seen: ['Save project'], list: ['New map', 'Open project file', 'Save project as…', 'Export map for Soldat (.pms)'], calls: ['project', 'new', 'open', 'project as', 'save'] });
});
