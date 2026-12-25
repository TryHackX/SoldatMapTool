import { mapOf, openEditor, picture, triangle } from './openEditor';
import test from 'node:test';
import assert from 'node:assert/strict';
import { keyTarget, resolveEditorKey, type EditorKey, type EditorKeyState } from '../src/client/editor/editorKeys';
import { assignKey, defaultKeys, parseBindings } from '../src/client/editor/shortcutBindings';

const FREE: EditorKeyState = {
  tool: 'select', toolKeys: defaultKeys, modal: false, drag: null, outline: 0, closable: false, prefab: false, selected: false, gridSize: 32,
};
/** 'Ctrl+Shift+Z' and the like, as the browser reports them */
function press(keys: string, state: Partial<EditorKeyState> = {}, target: EditorKey['target'] = 'page') {
  const parts = keys === '+' ? ['+'] : keys.split('+');
  const key = parts.pop()!;
  const has = (name: string) => parts.includes(name);
  const action = resolveEditorKey({
    key: key === 'Space' ? ' ' : key, code: key === 'Space' ? 'Space' : '', mod: has('Ctrl'), shift: has('Shift'), alt: has('Alt'), target,
  }, { ...FREE, ...state });
  if (!action) return null;
  const { do: name, ...rest } = action;
  return [name, ...Object.values(rest)].join(' ');
}

test('what every key does', () => {
  const selected = { selected: true };
  const table: Array<[string, Partial<EditorKeyState>, string | null]> = [
    ['Ctrl+k', {}, 'palette'], ['Ctrl+s', {}, 'save'], ['Ctrl+Shift+S', {}, 'save-as'], ['F4', {}, 'panels'], ['F2', {}, 'overlay'], ['F2', { drag: 'move' }, 'overlay'], ['F2', { part: true }, 'overlay'], ['F2', { modal: true }, null], ['Ctrl+F4', {}, null],
    ['Ctrl+z', {}, 'undo'], ['Ctrl+Shift+Z', {}, 'redo'], ['Ctrl+y', {}, 'redo'], ['Ctrl+d', {}, 'duplicate'], ['Ctrl+c', {}, 'copy'],
    ['Ctrl+g', {}, 'group'], ['Ctrl+Shift+G', {}, 'ungroup'], ['Ctrl+g', { tool: 'playtest' }, 'ignore'], ['Ctrl+g', { drag: 'move' }, 'ignore'],
    ['Ctrl+v', {}, 'paste'], ['Ctrl+a', {}, 'select-all'], ['Ctrl+Shift+A', {}, 'select-similar'], ['Ctrl+i', {}, 'invert'], ['Ctrl+p', {}, null],
    ['Home', {}, 'frame-map'], ['Shift+F', {}, 'frame-selection'], ['?', {}, 'shortcuts'], ['F1', {}, 'shortcuts'], ['Space', {}, 'pan'],
    ['PageUp', {}, 'order forward'], ['Shift+PageUp', {}, 'order front'], ['PageDown', {}, 'order backward'], ['Shift+PageDown', {}, 'order back'],
    ['Delete', {}, 'delete'], ['Backspace', {}, 'delete'], ['Backspace', { outline: 2 }, 'remove-point'], ['Delete', { outline: 2 }, 'delete'],
    ['Enter', {}, null], ['Enter', { closable: true }, 'close-outline'],
    ['Escape', {}, 'clear-selection'], ['Escape', { prefab: true }, 'drop-prefab'], ['Escape', { prefab: true, outline: 1 }, 'drop-outline'],
    ['Enter', { picture: true }, 'insert-picture'], ['Escape', { picture: true }, 'drop-picture'], ['Delete', { picture: true, selected: true }, 'drop-picture'],
    ['Escape', { tool: 'climb_tunnel' }, 'cancel-tunnel'],
    [']', selected, 'scale 1.1'], [']', { tool: 'scenery' }, 'scale-stamp 1.1'], [']', { tool: 'scenery', selected: true }, 'scale 1.1'], [']', {}, 'ignore'],
    ['[', { tool: 'color_brush', selected: true }, 'brush-radius -8'], ['Shift+]', { tool: 'light' }, 'light-radius 40'],
    ["'", selected, 'turn 15'], [';', selected, 'turn -15'], [';', { tool: 'scenery' }, 'turn-stamp -15'], [';', {}, 'ignore'],
    ['ArrowLeft', selected, 'nudge -1 0'], ['Shift+ArrowDown', selected, 'nudge 0 32'], ['Shift+ArrowDown', { selected: true, gridSize: 4 }, 'nudge 0 8'], ['ArrowUp', {}, null],
    ['e', {}, 'tool scenery'], ['E', {}, 'tool scenery'], ['Alt+e', {}, null], ['Ctrl+e', {}, null], ['g', {}, 'grid'], ['Tab', {}, null], ['z', {}, null],
  ];
  for (const [keys, state, expected] of table) assert.equal(press(keys, state), expected, `${keys} with ${JSON.stringify(state)}`);
});

test('while the mouse button is held no key edits the map, and Escape takes the drag back', () => {
  const held = { drag: 'move', selected: true };
  const editing = ['Ctrl+z', 'Ctrl+y', 'Ctrl+d', 'Ctrl+v', 'Ctrl+a', 'Ctrl+k', 'Delete', 'Backspace', 'ArrowLeft', '[', ']', ';', "'", 'PageUp', 'Shift+PageDown', 'e', '?', 'Enter'];
  for (const keys of editing) assert.equal(press(keys, { ...held, closable: true }), 'ignore', keys);
  assert.equal(press('Escape', held), 'cancel-drag');
  assert.equal(press('Escape', { drag: 'shape_drag', outline: 4 }), 'cancel-drag');
  assert.equal(press('Backspace', { drag: 'shape_drag', outline: 4 }), 'cancel-drag');
  for (const [keys, expected] of [['g', 'grid'], ['Home', 'frame-map'], ['F4', 'panels'], ['Ctrl+s', 'save'], ['Shift', null]] as const) {
    assert.equal(press(keys, held), expected, keys);
  }
});

test('during a playtest the keys move the soldier and leave the map behind him alone', () => {
  const run = { tool: 'playtest', selected: true } as const;
  const table: Array<[string, string | null]> = [
    ['a', 'walk left'], ['ArrowRight', 'walk right'], ['w', 'walk jump'], ['S', 'walk crouch'], ['Space', 'walk jetpack'], ['Shift', 'walk jetpack'],
    ['r', 'respawn'], ['Escape', 'leave-playtest'], ['v', 'tool select'], ['F4', 'panels'],
    ...['Delete', 'Backspace', '[', ']', ';', "'", 'PageUp', 'PageDown', 'Shift+PageUp'].map((keys): [string, string] => [keys, 'ignore']),
  ];
  for (const [keys, expected] of table) assert.equal(press(keys, run), expected, keys);
});

test('a control that has the focus keeps only the keys it needs', () => {
  const table: Array<[EditorKey['target'], string[], string[]]> = [
    // [focus, keys of the control, keys of the editor]
    ['text', ['a', 'Delete', 'Ctrl+z', 'Ctrl+a', 'Escape', 'Space', 'Enter', 'F4', '['], ['Ctrl+s', 'Ctrl+k']],
    ['list', ['a', 'g', '[', 'ArrowDown', 'Home', 'PageUp', 'Escape', 'Space', 'Enter', 'Backspace'], ['Ctrl+z', 'Ctrl+y', 'Ctrl+d', 'Delete', 'F4', 'F1', 'Ctrl+s']],
    ['slider', ['ArrowLeft', 'Home', 'PageDown', 'Space', 'Enter'], ['Ctrl+z', 'Delete', 'e']],
    ['radio', ['ArrowLeft', 'Space', 'Enter'], ['PageDown', 'Ctrl+z', 'e']],
    ['clicked', ['Enter'], ['Space', 'Ctrl+z', 'e', 'Delete']],
    ['control', ['Enter', 'Space'], ['Ctrl+z', 'e', 'Delete']],
  ];
  for (const [target, own, editor] of table) {
    for (const keys of own) assert.equal(press(keys, { selected: true }, target), null, `${keys} in ${target}`);
    for (const keys of editor) assert.notEqual(press(keys, { selected: true }, target), null, `${keys} in ${target}`);
  }
  for (const keys of ['Delete', 'Escape', 'e', 'Ctrl+z']) assert.equal(press(keys, { modal: true }), null);
  assert.equal(press('Ctrl+s', { modal: true }), 'ignore', 'the browser does not save the page');

  document.body.innerHTML = '<input id="text"><input id="number" type="number"><input id="range" type="range"><input id="box" type="checkbox"><input id="radio" type="radio">' +
    '<select id="list"></select><textarea id="area"></textarea><button id="button"></button><a id="link" href="#"></a><div id="plain"></div>';
  const kinds = Object.fromEntries([...document.body.children].map(element => [element.id, keyTarget(element)]));
  assert.deepEqual(kinds, { text: 'text', number: 'text', range: 'slider', box: 'control', radio: 'radio', list: 'list', area: 'text', button: 'clicked', link: 'control', plain: 'page' });
  assert.equal(keyTarget(window), 'page');
});

const parts = () => mapOf({ props: [picture(0, 0, 100, 100), picture(20, 0, 100, 100, { index: 1 })], polygons: [triangle([300, 0], [400, 0], [400, 100])] });

test('Escape in the middle of a drag puts everything back, and Ctrl+Y does not bring it again', async t => {
  const editor = await openEditor(t, parts());
  const before = editor.map;
  await editor.select({ props: [0] });
  await editor.down(-20, 0);
  await editor.move(200, 0);
  await editor.key('Escape');
  await editor.move(300, 0);
  await editor.up(300, 0);
  assert.equal(editor.map, before);
  assert.deepEqual(editor.selection.props, [0]);
  assert.deepEqual([editor.now.canUndo, editor.now.canRedo], [false, false]);
});

test('no key and no wheel edits the map during a drag', async t => {
  const editor = await openEditor(t, parts());
  await editor.select({ props: [0] });
  await editor.down(-20, 0);
  await editor.move(100, 0);
  const held = editor.map;
  for (const key of ['[', ']', ';', "'", 'PageUp', 'PageDown', 'Delete', 'e']) await editor.key(key);
  await editor.act(() => { editor.now.viewportBridge.onWheel!({ deltaY: -100, altKey: true, shiftKey: false }); });
  assert.equal(editor.map, held);
  await editor.up(100, 0);
  assert.equal(editor.steps, 1);
  await editor.key(']');
  assert.notEqual(editor.map, held, 'afterwards the keys work again');
});

test('after a choice from a drop-down list Ctrl+Z and Delete still work', async t => {
  const editor = await openEditor(t, parts());
  const list = document.createElement('select');
  document.body.append(list);
  list.focus();
  await editor.select({ polygons: [0] });
  await editor.key('Delete', {}, list);
  assert.equal(editor.map.polygons.length, 0);
  await editor.key('z', { ctrlKey: true }, list);
  assert.equal(editor.map.polygons.length, 1);
  await editor.key('e', {}, list);
  assert.equal(editor.now.activeTool, 'select', 'letters look for an entry of the list');
});

test('Page Up does not reorder the selection behind a running soldier', async t => {
  const editor = await openEditor(t, parts());
  await editor.select({ props: [0] });
  await editor.tool('playtest');
  const before = editor.map;
  await editor.key('PageUp');
  await editor.key('PageDown', { shiftKey: true });
  assert.equal(editor.map, before);
});

test('tool key swaps persist and invalid profiles safely restore defaults', () => {
  const swapped = assignKey(defaultKeys,'poly_laser','V');
  assert.equal(swapped.select,'X');
  assert.equal(swapped.poly_laser,'V');
  assert.deepEqual(parseBindings(JSON.stringify(swapped)),swapped);
  assert.equal(assignKey(defaultKeys,'poly_laser','G'),defaultKeys);
  assert.equal(parseBindings(JSON.stringify({...defaultKeys,select:'X'})),defaultKeys);
});
