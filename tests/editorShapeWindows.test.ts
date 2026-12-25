import { all, click, get, render, serve, settle, type, unnamed } from './dom';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { act, createElement } from 'react';
import { mapOf, openEditor, triangle } from './openEditor';
import { EditorImageTraceModal } from '../src/client/editor/components/EditorImageTraceModal';
import { PictureBar } from '../src/client/editor/components/PictureBar';
import { EditorSymmetryModal } from '../src/client/editor/components/EditorSymmetryModal';
import { emptySelection } from '../src/client/editor/EditorDocument';
import { prepareMapForSave } from '../src/shared/pmsCompiler';
import type { PmsMapData, PmsPolygon } from '../src/shared/pmsParser';
import { pointInTriInclusive } from '../src/shared/polygonGeometry';

const saved = (polygons: PmsPolygon[]) => prepareMapForSave(mapOf({ polygons }), { geometryDirty: true });

async function symmetryWindow(map: PmsMapData, selected: number, takes = true) {
  const applied: PmsMapData[] = [];
  let closed = 0;
  await render(createElement(EditorSymmetryModal, {
    open: true, onClose: () => { closed++; }, onPreviewAxis() {}, onSetMirror() {}, onMatchHalves: () => 'done' as const, onCutHalvesApart() {}, onSelect() {},
    onApplyMirror: (_label, next) => { applied.push(next); return takes; },
    snapshot: { map, mirror: null, selection: { ...emptySelection(), polygons: Array.from({ length: selected }, (_, i) => i) } } as never,
    selectionSummary: { totalObjects: selected, bounds: map.polyBounds } as never,
  }));
  return { applied, get closed() { return closed; } };
}
const apply = () => act(async () => { document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });

test('the symmetry window shows the target and the texture option only where they count', async () => {
  const made = await symmetryWindow(saved([triangle([-300, 0], [-200, 0], [-200, 80]), triangle([200, 0], [300, 0], [300, 80])]), 1);
  assert.equal(all('button', /^Current selection/).length, 1);
  assert.equal(all('checkbox', /Mirror the texture of the polygons/).length, 1);
  await click(get('button', /^Make symmetric/));
  assert.equal(all('button', /^(Current selection|Entire map)/).length, 0);
  assert.equal(all('checkbox', /Mirror the texture of the polygons/).length, 0);
  await click(get('button', /^Duplicate and mirror/));
  await apply();
  assert.equal(made.applied[0].polygons.length, 3, 'back at the copy the selection is still the target');
  assert.equal(made.closed, 1);
});

test('the symmetry window stays open and says so when the kept half has no terrain or the map does not take the result', async () => {
  const left = saved([triangle([-300, 0], [-200, 0], [-200, 80])]);
  const made = await symmetryWindow(left, 0, false);
  await click(get('button', /^Make symmetric/));
  await click(get('button', 'X = 0'));
  await type(get('field', 'Half to keep'), 'right');
  await apply();
  assert.deepEqual([made.applied.length, made.closed], [0, 0]);
  assert.match(document.querySelector('[role=alert]')!.textContent!, /no terrain/);
  await type(get('field', 'Half to keep'), 'left');
  assert.equal(document.querySelector('[role=alert]'), null);
  await apply();
  assert.deepEqual([made.applied.length, made.closed], [1, 0]);
});

test('a mirror copy above the polygon limit is refused with a message', async t => {
  const map = saved(Array.from({ length: 3000 }, () => triangle([-300, 0], [-200, 0], [-200, 80])));
  const editor = await openEditor(t, map);
  let taken: boolean | undefined;
  await editor.act(() => { taken = editor.now.applyMirror('mirrored_copy_across_the_axis', { ...map, polygons: [...map.polygons, ...map.polygons] }, emptySelection()); });
  assert.deepEqual([taken, editor.map.polygons.length, editor.steps], [false, 3000, 0]);
  assert.match(editor.said.at(-1)!, /Polygons: 6000, at most 5000/);
  await editor.act(() => { taken = editor.now.applyMirror('mirrored_copy_across_the_axis', { ...map, polygons: map.polygons.slice(0, 10) }, emptySelection()); });
  assert.deepEqual([taken, editor.map.polygons.length], [true, 10]);
});

/** Pictures that load when the test says so, on canvases that hold `paint`. */
function pictures(t: TestContext, paint: (x: number, y: number) => number[]) {
  const asked: Array<{ onload: () => void; onerror: () => void; naturalWidth: number; naturalHeight: number }> = [];
  const drawn: HTMLCanvasElement[] = [];
  const old = { Image: globalThis.Image, getContext: HTMLCanvasElement.prototype.getContext, toBlob: HTMLCanvasElement.prototype.toBlob, make: URL.createObjectURL, drop: URL.revokeObjectURL };
  globalThis.Image = class { naturalWidth = 64; naturalHeight = 64; onload() {} onerror() {} constructor() { asked.push(this); } } as never;
  URL.createObjectURL = () => 'blob:test';
  URL.revokeObjectURL = () => {};
  HTMLCanvasElement.prototype.toBlob = (done, type) => done(new Blob(['pixels'], { type }));
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    const getImageData = (_x: number, _y: number, w: number, h: number) =>
      ({ data: new Uint8ClampedArray(Array.from({ length: w * h }, (_, i) => paint(i % w, Math.floor(i / w))).flat()) });
    return new Proxy({ getImageData, drawImage: () => { drawn.push(this); } }, { get: (own, key) => (own as never)[key] ?? (() => {}), set: () => true });
  } as never;
  t.after(() => {
    globalThis.Image = old.Image; HTMLCanvasElement.prototype.getContext = old.getContext; HTMLCanvasElement.prototype.toBlob = old.toBlob;
    URL.createObjectURL = old.make; URL.revokeObjectURL = old.drop;
  });
  return { asked, drawn };
}

/** The editor with the window for pictures open and the bar over the map, used as the App does */
async function pictureTool(t: TestContext, map = mapOf({})) {
  const editor = await openEditor(t, map);
  await editor.act(() => editor.now.setImageTraceModalOpen(true));
  const node = () => createElement('div', null,
    createElement(PictureBar, { tool: editor.now.tracedPicture, onMore: () => editor.now.setImageTraceModalOpen(true) }),
    createElement(EditorImageTraceModal, { open: editor.now.imageTraceModalOpen, onClose: () => editor.now.setImageTraceModalOpen(false), map: editor.map,
      assetCatalog: { sceneries: [{ name: 'gone.png' }], textures: [], prefabs: [] } as never, preferClassicBmp: false, tool: editor.now.tracedPicture, onClean: (picture, name) => editor.now.setDrawing({ picture, name, trace: true }) }));
  const page = await render(node());
  const draw = async () => { await page.rerender(node()); await settle(); await page.rerender(node()); };
  const choose = async (name: string) => {
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    let value = name;
    Object.defineProperty(input, 'files', { value: [{ name }], configurable: true });
    Object.defineProperty(input, 'value', { get: () => value, set: (next: string) => { value = next; }, configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    return value;
  };
  /** A control of the bar or the window */
  const press = async (role: Parameters<typeof get>[0], name: string | RegExp) => { await click(get(role, name)); await draw(); };
  const count = () => Number(/(\d+) polygons?/.exec(get('any', 'Image to polygons').textContent!)?.[1] ?? 0);
  return { editor, draw, choose, press, count, get place() { return editor.now.tracedPicture.picture; } };
}

const ring = (x: number, y: number) => { const r = Math.hypot(x - 31.5, y - 31.5); return [200, 100, 50, r < 28 && r > 14 ? 255 : 0]; };
/** Whether a polygon of the map covers this place */
const covered = (map: PmsMapData, x: number, y: number) => map.polygons.some(({ vertices: [a, b, c] }) => pointInTriInclusive(x, y, a, b, c));

test('a chosen picture lies on the map at once, follows the pointer, and a click sets it down', async t => {
  const { asked } = pictures(t, ring);
  const tool = await pictureTool(t);
  assert.equal(await tool.choose('ring.png'), '', 'the same file can be chosen again');
  await act(async () => asked[0].onload());
  await tool.draw();
  assert.equal(all('dialog').length, 0, 'the window makes way for the map');
  assert.ok(tool.count() > 20);
  const { editor } = tool;
  await editor.move(300, 200);
  assert.deepEqual([tool.place!.x, tool.place!.y, tool.place!.set], [300, 200, false]);
  await editor.click(400, 250);
  await editor.move(900, 900);
  assert.deepEqual([tool.place!.x, tool.place!.y, tool.place!.set], [400, 250, true]);
  assert.equal(editor.steps, 0, 'the map has nothing of it yet');
  const painted: string[] = [];
  const paper = new Proxy({}, { get: (_own, key) => (...what: unknown[]) => { painted.push(String(key)); return key === 'measureText' ? { width: what.length } : undefined; }, set: () => true });
  editor.now.viewportBridge.renderOverlay(paper as never, 800, 600, { left: 0, right: 800, top: 0, bottom: 600 });
  assert.equal(painted.filter(call => call === 'drawImage').length, 1);
  assert.ok(painted.filter(call => call === 'closePath').length >= tool.count(), 'every polygon is drawn over the map');

  await editor.drag([400, 250], [500, 250]);
  assert.equal(tool.place!.x, 500, 'it can be moved after that');
  const { width, height } = tool.place!, corner: [number, number] = [500 + width / 2, 250 + height / 2];
  await editor.drag(corner, [corner[0] + width, corner[1]]);
  assert.deepEqual([tool.place!.width, tool.place!.height], [width * 2, height * 2], 'a corner keeps the proportions');
  assert.equal(tool.place!.x - tool.place!.width / 2, 500 - width / 2, 'and the opposite corner stays');

  await editor.key('Enter');
  assert.equal(tool.place, null);
  const { x, y } = { x: 500 + width / 2, y: 250 + height / 2 };
  assert.equal(covered(editor.map, x, y), false, 'the opening of the ring stays open');
  assert.equal(covered(editor.map, x + 0.65 * width, y), true);
  assert.equal(covered(editor.map, x + 1.1 * width, y), false);
  assert.deepEqual(editor.selection.polygons.length, editor.map.polygons.length, 'what was put in is selected');
  assert.equal(editor.steps, 1);
  const { r, g, b } = editor.map.polygons[0].vertices[0].color;
  assert.deepEqual([r, g, b], [200, 100, 50]);
});

test('Escape drops the picture, also while a corner is held it only lets go of the corner', async t => {
  const { asked } = pictures(t, ring);
  const tool = await pictureTool(t), { editor } = tool;
  await tool.choose('ring.png');
  await act(async () => asked[0].onload());
  await tool.draw();
  await editor.click(0, 0);
  const { width, height } = tool.place!;
  await editor.down(width / 2, height / 2);
  await editor.move(width, height, { shiftKey: true });
  assert.ok(tool.place!.width > width);
  await editor.key('Escape');
  assert.equal(tool.place!.width, width);
  await editor.key('Escape');
  assert.deepEqual([tool.place, editor.map.polygons.length, editor.steps], [null, 0, 0]);
});

test('a picture of nothing but small spots says what to change', async t => {
  const { asked } = pictures(t, (x, y) => [90, 90, 90, x % 3 === 1 && y % 4 > 1 ? 0 : 255]);
  const tool = await pictureTool(t);
  await tool.choose('spots.png');
  Object.assign(asked[0], { naturalWidth: 256, naturalHeight: 256 });
  await act(async () => asked[0].onload());
  await tool.draw();
  await tool.editor.act(() => tool.editor.now.tracedPicture.change({ minIslandPixels: 2 }));
  await tool.draw();
  const problem = 'This picture has too many small spots. Take a higher value for small spots.';
  get('any', problem);
  assert.equal((get('button', 'Put in') as HTMLButtonElement).disabled, true);
  await tool.press('button', 'More settings');
  get('any', problem, get('dialog', 'Image to polygons'));
  await tool.editor.act(() => tool.editor.now.tracedPicture.change({ minIslandPixels: 4 }));
  await tool.draw();
  assert.ok(tool.editor.now.tracedPicture.traced!.polygons.length > 0);
});

test('the bar changes the polygons at once, and a map that is full keeps the picture waiting', async t => {
  const { asked } = pictures(t, ring);
  const full = Array.from({ length: 4995 }, (_, i) => triangle([i * 20, 5000], [i * 20 + 10, 5000], [i * 20 + 10, 5010]));
  const tool = await pictureTool(t, mapOf({ polygons: full })), { editor } = tool;
  await tool.choose('ring.png');
  await act(async () => asked[0].onload());
  await tool.draw();
  await editor.click(0, 0);
  await tool.draw();
  const before = tool.count();
  await editor.act(() => editor.now.tracedPicture.change({ coarseness: 5 }));
  await tool.draw();
  const coarse = tool.count();
  assert.ok(coarse < before, `${coarse} polygons after ${before}`);
  await editor.act(() => editor.now.tracedPicture.change({ coarseness: 0.5, most: 20 }));
  await tool.draw();
  assert.ok(tool.count() <= 20);
  await tool.press('checkbox', 'Colours of the picture');
  get('any', 'Colour');
  assert.deepEqual(unnamed(), []);
  await tool.press('button', 'Put in');
  assert.equal(editor.map.polygons.length, full.length);
  assert.match(editor.said.at(-1)!, /at most 5000/);
  assert.ok(tool.place, 'the picture is still there');
  const { x, y, width, height } = tool.place!;
  await tool.press('button', 'Keep as an overlay');
  assert.equal(tool.place, null);
  await settle();
  const kept = editor.map.editorOverlay!;
  assert.deepEqual([kept.name, kept.locked, kept.x, kept.y, kept.width, kept.height], ['ring.png', true, x, y, width, height], 'it stays where it lay');
  assert.match(kept.picture, /^data:image\/webp;base64,./);
});

test('a drawing on white paper is traced as the drawing, and the window has the rare settings of the same picture', async t => {
  const ink = (x: number, y: number) => (x > 20 && x < 40 && y > 20 && y < 40 ? [0, 0, 0, 255] : [250, 250, 250, 255]);
  const { asked, drawn } = pictures(t, ink);
  const tool = await pictureTool(t);
  await tool.choose('sketch.jpg');
  await act(async () => asked[0].onload());
  await tool.draw();
  await tool.press('button', 'More settings');
  assert.equal((get('field', /Dark ink/) as HTMLSelectElement).value, 'luminance_dark');
  assert.match(document.body.textContent!, /triangles • 1 shapes/);
  assert.equal(drawn.includes(document.querySelector('canvas')!), true);
  await tool.press('button', 'Back to the map');
  assert.equal(tool.place!.source.name, 'sketch.jpg');
});

test('the image window counts the shapes it leaves out', async t => {
  const { asked } = pictures(t, (x, y) => [80, 80, 80, x % 9 < 5 && y % 9 < 5 && x < 63 && y < 63 ? 255 : 0]);
  const tool = await pictureTool(t);
  await tool.choose('rocks.png');
  await act(async () => asked[0].onload());
  await tool.draw();
  await tool.press('button', 'More settings');
  assert.equal((get('field', /Dark ink/) as HTMLSelectElement).value, 'alpha');
  assert.match(document.body.textContent!, /24 of 49 shapes, the smallest are left out/);
  await tool.press('button', /^Insert polygons/);
  assert.ok(tool.editor.map.polygons.length >= 48);
});

test('a picture that cannot be read is named, and an older one that arrives late is dropped', async t => {
  const { asked } = pictures(t, () => [0, 0, 0, 0]);
  const server = serve({ '/api/assets': () => new Response('', { status: 404 }) });
  t.after(server.restore);
  const view = await pictureTool(t);
  await view.choose('broken.png');
  await act(async () => asked[0].onerror());
  assert.match(document.querySelector('[role=alert]')!.textContent!, /could not be opened as a picture/);
  await view.choose('slow.png');
  assert.equal(document.querySelector('[role=alert]'), null);
  await view.choose('new.png');
  await act(async () => asked[2].onload());
  await view.draw();
  await act(async () => asked[1].onload());
  await view.draw();
  assert.equal(view.place!.source.name, 'new.png');
  await view.press('button', 'More settings');
  await click(get('button', 'Pick a scenery'));
  await click(get('button', 'gone.png'));
  await settle(50);
  assert.match(document.querySelector('[role=alert]')!.textContent!, /gone\.png/);
});

const chosen = () => all('button').filter(button => button.getAttribute('aria-pressed') === 'true').map(button => button.textContent);

test('the symmetry window names itself and its controls and says what is chosen', async () => {
  await symmetryWindow(mapOf({ polygons: [triangle([-300, 0], [-200, 0], [-200, 80])] }), 1);
  get('dialog', 'Mirror and symmetry');
  assert.equal(chosen().length, 4, 'the kind of axis, its place, the target and the operation');
  await click(get('button', 'Custom axis'));
  assert.deepEqual([chosen(), unnamed()], [['Upright line', 'Custom axis', chosen()[2], chosen()[3]], []]);
});

test('the image window names itself and its controls, says what is chosen, and Tab reaches the file field', async t => {
  await pictureTool(t);
  get('dialog', 'Image to polygons');
  assert.equal(document.querySelector('input[type=file]')!.classList.contains('hidden'), false);
  await click(get('checkbox', 'Colours of the picture'));
  assert.deepEqual([chosen(), unnamed()], [['Choose a picture from the disk'], []]);
  await click(get('button', 'Pick a scenery'));
  assert.deepEqual([chosen(), unnamed()], [['Pick a scenery'], []]);
});

test('the paper of a picture is taken away before it becomes polygons, and it stays where it lies', async t => {
  const ink = (x: number, y: number) => (x > 20 && x < 40 && y > 20 && y < 40 ? [0, 0, 0, 255] : [250, 250, 250, 255]);
  const { asked } = pictures(t, ink);
  const tool = await pictureTool(t), { editor } = tool;
  await tool.choose('sketch.jpg');
  await act(async () => asked[0].onload());
  await tool.draw();
  await editor.click(300, 200);
  await tool.draw();
  await tool.press('button', 'More settings');
  await tool.press('button', 'Remove the paper, turn or cut the picture…');
  assert.deepEqual([editor.now.drawing!.name, editor.now.drawing!.trace, editor.now.drawing!.picture], ['sketch.jpg', true, tool.place!.source.canvas]);
  const made = document.createElement('canvas');
  made.width = 24; made.height = 12;
  await editor.act(() => editor.now.useDrawing(made));
  await tool.draw();
  assert.deepEqual([tool.place!.x, tool.place!.y, tool.place!.source.width, tool.place!.source.height], [300, 200, 24, 12]);
  const { mode, threshold } = editor.now.tracedPicture.settings;
  assert.deepEqual([mode, threshold], ['alpha', 40], 'what is clear is no shape, and thin lines count');
  assert.equal(editor.map.editorOverlay, undefined);
});
