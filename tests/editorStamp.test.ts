import { click, get, render, type } from './dom';
import { mapOf, openEditor, picture, triangle } from './openEditor';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, useState } from 'react';
import { sampleStamp, scaleStamp, setStampScale, setStampSize } from '../src/client/editor/sceneryStamp';
import { CommitTextInput } from '../src/client/editor/components/EditorFields';
import { DEFAULT_PLACEMENT_SETTINGS, type EditorPlacementDefaults } from '../src/client/editor/types';

const stamp = (x: number, y: number, more: Partial<EditorPlacementDefaults> = {}): EditorPlacementDefaults =>
  ({ ...DEFAULT_PLACEMENT_SETTINGS, sceneryFilename: 'plank.png', sceneryScaleX: x, sceneryScaleY: y, ...more });
const scales = (s: EditorPlacementDefaults) => [s.sceneryScaleX, s.sceneryScaleY].map(value => Number(value.toFixed(4)));

test('a mirrored stamp stays mirrored when its size changes', () => {
  assert.deepEqual(scales(scaleStamp(stamp(-1, 1), 1.1)), [-1.1, 1.1]);
  assert.deepEqual(scales(scaleStamp(stamp(-1, -2), 0.5)), [-0.5, -1]);
  assert.deepEqual(scales(scaleStamp(stamp(-0.02, 64), 0.5)), [-0.02, 32]);
  assert.deepEqual(scales(scaleStamp(stamp(1, -64), 2)), [2, -64]);
});

test('locked proportions keep the ratio and the mirroring of each side', () => {
  assert.deepEqual(scales(setStampScale(stamp(-1, 1), 'X', -0.95)), [-0.95, 0.95]);
  assert.deepEqual(scales(setStampScale(stamp(2, 1), 'X', 1.5)), [1.5, 0.75]);
  assert.deepEqual(scales(setStampScale(stamp(2, 1), 'Y', 3)), [6, 3]);
  assert.deepEqual(scales(setStampScale(stamp(1, 1), 'X', -1)), [-1, 1], 'a minus mirrors that side only');
  assert.deepEqual(scales(setStampScale(stamp(0, 1), 'X', 2)), [2, 1]);
  assert.deepEqual(scales(setStampScale(stamp(2, 1, { sceneryLockAspect: false }), 'X', 1.5)), [1.5, 1]);
  assert.deepEqual(scales(setStampSize(stamp(-2, 1), 1)), [-1, 0.5]);
  assert.deepEqual(scales(setStampSize(stamp(-2, 1, { sceneryLockAspect: false }), 1)), [-1, 1]);
});

const chosen = (editor: Awaited<ReturnType<typeof openEditor>>, more: Partial<EditorPlacementDefaults> = {}) =>
  editor.act(() => editor.now.setPlacement(now => ({ ...now, sceneryFilename: 'plank.png', ...more })));

test('keys and the wheel resize a stamp taken from a mirrored scenery', async t => {
  const editor = await openEditor(t, mapOf({ props: [picture(0, 0, 100, 50, { scaleX: -1 })] }));
  await editor.tool('scenery');
  await editor.click(-50, 0, { altKey: true });
  assert.deepEqual(scales(editor.now.placement), [-1, 1]);
  await editor.key(']');
  await editor.act(() => { editor.now.viewportBridge.onWheel!({ deltaY: -100, altKey: true, shiftKey: false }); });
  assert.deepEqual(scales(editor.now.placement), [-1.155, 1.155]);
});

const HUT = {
  id: 'hut', name: 'Hut', bounds: { left: 0, right: 100, top: 0, bottom: 100, width: 100, height: 100 },
  bundle: { polygons: [triangle([0, 0], [100, 0], [100, 100])], props: [], spawns: [], colliders: [], waypoints: [] },
} as never;

test('what was chosen last is put down: a picture ends the prefab, a prefab chosen with the Scenery tool is stamped', async t => {
  const editor = await openEditor(t, mapOf({}));
  const count = () => [editor.map.polygons.length, editor.map.props.length];
  await editor.act(() => editor.now.setActivePrefab(HUT));
  await editor.click(0, 0);
  assert.deepEqual(count(), [1, 0]);
  await chosen(editor);
  await editor.tool('scenery');
  await editor.click(500, 0);
  assert.deepEqual(count(), [1, 1]);
  await editor.act(() => editor.now.setActivePrefab(HUT));
  await editor.click(1000, 0);
  assert.deepEqual(count(), [2, 1]);
  await editor.key('e');
  await editor.click(1500, 0);
  assert.deepEqual(count(), [2, 2]);
});

test('a value typed into a field counts for the very click that leaves the field', async (t: TestContext) => {
  const editor = await openEditor(t, mapOf({ polygons: [triangle([0, 0], [100, 0], [100, 100])] }));
  await chosen(editor);
  await editor.tool('scenery');
  // The map view takes the focus from the field first, which saves the value, and then hands on the same press
  const press = (save: () => void, x: number, y: number) => editor.act(() => {
    save();
    editor.now.viewportBridge.onPointerDown({
      worldX: x, worldY: y, clientX: x, clientY: y, button: 0, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, zoom: 1,
    });
  });
  await press(() => editor.now.setPlacement({ ...editor.now.placement, sceneryScaleX: 3, sceneryAlpha: 100 }), 500, 500);
  await editor.up(500, 500);
  assert.deepEqual([editor.map.props[0].scaleX, editor.map.props[0].alpha], [3, 100]);

  await press(() => editor.now.setPlacement({ ...editor.now.placement, sceneryFilename: 'tree.png' }), 900, 500);
  await editor.up(900, 500);
  assert.deepEqual(editor.map.props.map(p => editor.map.scenery[p.style - 1].filename), ['plank.png', 'tree.png']);

  await editor.tool('color_brush');
  await editor.act(() => editor.now.setBrush(now => ({ ...now, color: { r: 0, g: 0, b: 0, a: 255 }, strength: 1 })));
  await press(() => editor.now.setBrush({ ...editor.now.brush, color: { r: 0, g: 200, b: 0, a: 255 } }), 0, 0);
  await editor.up(0, 0);
  assert.equal(editor.map.polygons[0].vertices.some(v => v.color.g === 200), true);
});

test('a stamp is as large as its picture also when the picture was chosen a moment ago', async t => {
  const editor = await openEditor(t, mapOf({ props: [picture(0, 0, 64, 64)] }));
  await chosen(editor);
  await editor.tool('scenery');
  await editor.click(500, 0);
  await editor.drag([700, 0], [800, 30]);
  const [, still, drawn] = editor.map.props;
  assert.deepEqual([still.x + 32, still.y + 32, still.scaleX], [500, 0, 1]);
  assert.deepEqual([drawn.x, drawn.y + 0, drawn.scaleX, drawn.scaleY], [700, 0, 1.5625, 1.5625], 'drawn out from the corner of the press');
  assert.equal(editor.steps, 2);
});

test('a stamp takes over everything from the scenery it was taken from', () => {
  const map = mapOf({ props: [picture(0, 0, 10, 10, { scaleX: -2, scaleY: 0.5, rotation: Math.PI / 2, alpha: 90, level: 2 })] });
  const taken = sampleStamp(DEFAULT_PLACEMENT_SETTINGS, map, map.props[0]);
  assert.deepEqual([taken.sceneryFilename, taken.sceneryLevel, taken.sceneryScaleX, taken.sceneryScaleY, taken.sceneryRotationDeg, taken.sceneryAlpha],
    ['plank.png', 2, -2, 0.5, -90, 90]);
});

test('a field with suggestions takes a picked name at once and a half-typed one only when it is left', async () => {
  const saved: string[] = [];
  const Field = () => {
    const [value, setValue] = useState('rock.png');
    return createElement('div', null,
      createElement('datalist', { id: 'names' }, ['tree.png', 'tree2.png'].map(name => createElement('option', { key: name, value: name }))),
      createElement(CommitTextInput, { 'aria-label': 'Image file', list: 'names', value, onChange: e => { saved.push(e.target.value); setValue(e.target.value); } }),
      createElement('button', null, 'Map'));
  };
  await render(createElement(Field));
  const field = get('field', 'Image file');
  for (const text of ['t', 'tre', 'tree.png']) await type(field, text);
  assert.deepEqual(saved, ['tree.png'], 'picked from the list');
  await type(field, 'tree.pn');
  assert.deepEqual(saved, ['tree.png']);
  await click(get('button', 'Map'));
  assert.deepEqual(saved, ['tree.png', 'tree.pn']);
});
