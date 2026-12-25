import { act, all, click, get, render, settle } from './dom';
import { graphics } from './graphicsCard';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { createElement } from 'react';
import { FREE, mapOf, openEditor, spawn, triangle } from './openEditor';
import { DrawingWindow } from '../src/client/editor/components/DrawingWindow';
import { EditorPointerMenu } from '../src/client/editor/components/EditorPointerMenu';
import { OverlayPanel } from '../src/client/editor/components/OverlayPanel';
import { OverlayMenu, type OverlayWish } from '../src/client/editor/components/OverlayMenu';
import { isEditableProject } from '../src/client/editor/EditorDocument';
import { emptyMapOf, overlayOfDrawing } from '../src/client/editor/drawingOverlay';
import { claimDraft } from '../src/client/editor/keptMaps';
import { inkCatch, outlineCatch } from '../src/client/editor/overlayCatch';
import { dragPlace } from '../src/client/editor/placedPicture';
import { decodeProjectFile, encodeProjectFile } from '../src/client/editor/projectFile';
import { SoldatWebGLRenderer } from '../src/client/renderer/SoldatWebGLRenderer';
import { DEFAULT_RENDER_LAYERS } from '../src/client/renderer/types';
import { SoldatMapEditorService } from '../src/server/editorService';
import { GeneratedOutputRegistry } from '../src/server/safeFileWriter';
import { fromOverlay, overlayCorners, readMapOverlay, toOverlay, withOverlay, type MapOverlay } from '../src/shared/mapOverlay';
import { computeMapBounds } from '../src/shared/pmsCompiler';
import { parsePmsFull, serializePms, type PmsMapData } from '../src/shared/pmsParser';

const near = (a: number, b: number, by = 0.02) => assert.ok(Math.abs(a - b) <= by, `${a} is not ${b}`);
const place = { x: 100, y: 50, width: 400, height: 200, angle: 0 };
/** A square of ground, 200 wide and 100 high, with its upper left corner at (0, 0) */
const OUTLINE = [-100, -50, 100, -50, 100, -50, 100, 50, 100, 50, -100, 50, -100, 50, -100, 0, -100, 0, -100, -50];
const overlayOf = (more: Partial<MapOverlay> = {}): MapOverlay => ({
  ...place, home: place, name: 'sketch.png', picture: 'data:image/webp;base64,AAAA', opacity: 0.5, behind: false, locked: true, snap: true, outline: OUTLINE, ...more,
});
const withBounds = (map: PmsMapData): PmsMapData => ({ ...map, ...computeMapBounds(map) });
/** What the Map AI drew: two triangles that make a slope, starts and flags, a brown sky */
const drawing = () => withBounds({
  ...mapOf({ polygons: [triangle([-310, 40], [205, -60], [205, 140]), triangle([-310, 40], [205, 140], [-310, 140])],
    spawnpoints: [spawn(-200, 0, 1, 0), spawn(180, -80, 2, 1), spawn(-250, 10, 5, 2), spawn(190, -80, 6, 3), spawn(0, 0, 8, 4)] }),
  mapName: 'Drawn', texture: 'rock.bmp', bgColorTop: { r: 90, g: 60, b: 30, a: 255 }, weather: 2, startJet: 77, steps: 1,
});

test('a drawing of the Map AI becomes a picture that lies exactly where the drawing has everything', async t => {
  graphics(t);
  const shown: Array<{ box: { left: number; right: number; top: number; bottom: number }; width: number; height: number; sky: boolean }> = [];
  const real = SoldatWebGLRenderer.prototype.render;
  SoldatWebGLRenderer.prototype.render = function (box, layers) { shown.push({ box: { ...box }, width: this.getCanvas().width, height: this.getCanvas().height, sky: layers.showBackground }); };
  t.after(() => { SoldatWebGLRenderer.prototype.render = real; });
  const map = drawing(), overlay = await overlayOfDrawing(map, 'ctf_ai_7', false);
  const [{ box, width, height, sky }] = shown;
  assert.equal(sky, false, 'nothing but the map is on it');
  const [upperLeft, , , lowerRight] = overlayCorners(overlay);
  assert.deepEqual([upperLeft.x, upperLeft.y, lowerRight.x, lowerRight.y], [box.left, box.top, box.right, box.bottom]);
  // The pixel of a corner of the ground, seen through the place of the overlay
  const { x, y } = map.polygons[0].vertices[1], px = (x - box.left) / (box.right - box.left) * width, py = (y - box.top) / (box.bottom - box.top) * height;
  const back = fromOverlay(overlay, { x: (px / width - 0.5) * overlay.width, y: (py / height - 0.5) * overlay.height });
  near(back.x, x); near(back.y, y);
  // Its outline holds the corners of the ground, and not the side the triangles share
  const corners = new Set<string>();
  for (let i = 0; i < overlay.outline!.length; i += 2) corners.add(`${Math.round(overlay.x + overlay.outline![i])}/${Math.round(overlay.y + overlay.outline![i + 1])}`);
  assert.deepEqual([...corners].sort(), ['-310/140', '-310/40', '205/-60', '205/140']);
  assert.deepEqual([overlay.locked, overlay.snap, overlay.behind, overlay.name], [true, true, false, 'ctf_ai_7']);
  assert.match(overlay.picture, /^data:image\/webp;base64,./);
});

test('a map of more than 4096 units gets a smaller picture in the same place', async t => {
  graphics(t);
  let size: number[] = [];
  const real = SoldatWebGLRenderer.prototype.render;
  SoldatWebGLRenderer.prototype.render = function () { size = [this.getCanvas().width, this.getCanvas().height]; };
  t.after(() => { SoldatWebGLRenderer.prototype.render = real; });
  const overlay = await overlayOfDrawing(withBounds(mapOf({ polygons: [triangle([-6000, 0], [6000, 0], [0, 900])] })), 'wide', true);
  assert.ok(size[0] <= 4096 && size[0] > 4080, `${size}`);
  assert.ok(overlay.width >= 12000 && overlay.width < 12100);
});

test('the empty map under a drawing has its sky, texture and settings, and the starts only when he asks', () => {
  const drawn = drawing();
  for (const marks of [false, true]) {
    const map = emptyMapOf(drawn, marks);
    assert.deepEqual([map.polygons.length, map.props.length, map.spawnpoints.length], [0, 0, marks ? 5 : 0]);
    assert.deepEqual([map.mapName, map.texture, map.bgColorTop, map.weather, map.startJet, map.steps], ['Drawn', 'rock.bmp', drawn.bgColorTop, 2, 77, 1]);
    assert.equal(map.crc32, drawn.crc32 === map.crc32 ? -1 : map.crc32);
  }
  assert.deepEqual(withOverlay({ left: 0, right: 10, top: 0, bottom: 10 }, { editorOverlay: overlayOf(), polygons: [] }), { left: -100, right: 300, top: -50, bottom: 150 }, 'the whole picture is in view');
});

test('project file and recovery draft keep the overlay, the .pms has nothing of it', async t => {
  const map = { ...drawing(), editorOverlay: overlayOf({ angle: 30, behind: true }) };
  const file = encodeProjectFile('ctf_mine', map);
  assert.deepEqual(decodeProjectFile(file).map.editorOverlay, map.editorOverlay);
  const { editorOverlay: _, ...bare } = map;
  assert.deepEqual(serializePms(map), serializePms(bare));
  assert.equal(isEditableProject({ projectFile: false, map }), false, 'Ctrl+S still writes the .pms and asks nothing');

  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-overlay-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const service = new SoldatMapEditorService({ getEntries: () => [] } as never, path.join(base, 'exports'), path.join(base, 'data'), path.join(base, 'backups'),
    new GeneratedOutputRegistry(path.join(base, 'outputs.json')));
  const editor = await openEditor(t, mapOf({}));
  const previous = globalThis.fetch, id = editor.now.snapshot!.draftId;
  t.after(() => { globalThis.fetch = previous; });
  globalThis.fetch = (async (address: string, init: RequestInit = {}) => {
    if (!address.startsWith('/api/editor/drafts/')) return previous(address, init);
    return Response.json(address.endsWith('/claim') ? service.claimDraft(id) : service.saveDraft(id, JSON.parse(String(init.body))));
  }) as typeof fetch;
  await editor.act(() => { editor.now.mapOverlay.lay(overlayOf()); });
  assert.equal(editor.now.isDirty, true, 'an overlay on an empty map is work already');
  await editor.act(async () => { assert.equal(await editor.now.keepDraft(), true); });
  // Thrown away it waits a week, although the map itself is empty
  service.discardDraft(id);
  const { map: recovered } = await claimDraft(id);
  assert.deepEqual(recovered.editorOverlay, overlayOf());
});

test('a damaged overlay is left out and the map still opens', () => {
  const good = overlayOf();
  assert.deepEqual(readMapOverlay(JSON.parse(JSON.stringify(good))), good);
  for (const bad of [undefined, null, 7, {}, { ...good, picture: 'data:image/svg+xml;base64,AAAA' }, { ...good, picture: 'https://example.org/a.png' }, { ...good, width: 0 }, { ...good, x: '4' }, { ...good, home: undefined }]) {
    assert.equal(readMapOverlay(bad), undefined, JSON.stringify(bad)?.slice(0, 60));
  }
  const odd = readMapOverlay({ ...good, outline: [1, 2, 3], opacity: 9, name: 5 })!;
  assert.deepEqual([odd.outline, odd.opacity, odd.name], [undefined, 1, '']);
  const map = { ...drawing(), editorOverlay: { ...good, width: NaN } };
  const opened = decodeProjectFile(encodeProjectFile('ctf_mine', map)).map;
  assert.deepEqual([opened.polygons.length, opened.editorOverlay], [2, undefined]);
});

test('corners jump to the corners of the outline first, then to its lines, also when it was moved, stretched and turned', () => {
  const at = (overlay: MapOverlay, x: number, y: number, reach = 10) => {
    const found = outlineCatch(overlay)({ x, y }, reach);
    return found && [Math.round(found.x * 10) / 10, Math.round(found.y * 10) / 10, found.kind];
  };
  const still = overlayOf();
  assert.deepEqual(at(still, 4, 3), [0, 0, 'vertex']);
  assert.deepEqual(at(still, 9, 1), [0, 0, 'vertex'], 'the line is nearer, but the corner comes first');
  assert.deepEqual(at(still, 60, 7), [60, 0, 'edge']);
  assert.deepEqual(at(still, 3, 50), [0, 50, 'edge'], 'two pieces of a straight side have no corner between them');
  assert.equal(at(still, 60, 30), null);
  assert.deepEqual(at(overlayOf({ x: 110, width: 800 }), -86, 2), [-90, 0, 'vertex']);
  assert.deepEqual(at(overlayOf({ angle: 90 }), 147, -47), [150, -50, 'vertex'], 'the upper left corner stands at the upper right');
});

test('corners jump to the middle of a drawn line, and not in a painted area', () => {
  const width = 400, height = 200, alpha = new Uint8Array(width * height);
  // A line 7 pixels thick at y = 60, and a painted area at the bottom right
  for (let x = 0; x < width; x++) for (let y = 57; y <= 63; y++) alpha[y * width + x] = 255;
  for (let x = 250; x < width; x++) for (let y = 120; y < height; y++) alpha[y * width + x] = 255;
  const at = inkCatch(overlayOf({ outline: undefined, width: 800, height: 400 }), { alpha, width, height });
  // The pixel (100, 60) lies at (-100 - 0, -29) on the map: twice as large, from the middle (100, 50)
  const found = at({ x: -98, y: -14 }, 24)!;
  near(found.y, 50 + (60.5 - 100) * 2, 0.6);
  near(found.x, -98, 2.5);
  assert.equal(at({ x: -98, y: 40 }, 24), null, 'too far away');
  assert.equal(at({ x: 380, y: 200 }, 24), null, 'in the middle of the painted area');
});

test('the tools for polygons catch the outline, and those for starts do not', async t => {
  const editor = await openEditor(t, { ...mapOf({ polygons: [triangle([300, 300], [400, 300], [300, 400])] }), editorOverlay: overlayOf() }, 1, { ...FREE, snapToVertices: true });
  await editor.tool('poly_tri');
  for (const [x, y] of [[4, 3], [196, 4], [203, 97]]) await editor.click(x, y);
  const made = editor.map.polygons.at(-1)!.vertices.map(({ x, y }) => `${x}/${y}`).sort();
  assert.deepEqual(made, ['0/0', '200/0', '200/100']);
  await editor.tool('spawn');
  await editor.click(3, 97);
  assert.deepEqual([editor.map.spawnpoints[0].x, editor.map.spawnpoints[0].y], [3, 97]);
  // A corner that is dragged jumps too, unless the switch is off
  await editor.tool('vertex');
  await editor.drag([300, 400], [5, 104]);
  assert.ok(editor.map.polygons[0].vertices.some(({ x, y }) => x === 0 && y === 100), 'the lower left corner of the outline');
  await editor.act(() => editor.now.changeOverlay({ snap: false }));
  await editor.drag([400, 300], [103, 4]);
  assert.ok(editor.map.polygons[0].vertices.some(({ x, y }) => x === 103 && y === 4));
});

test('a locked overlay never takes a click; a free one is moved, stretched and turned as single steps, and F2 hides it', async t => {
  const editor = await openEditor(t, { ...mapOf({ polygons: [triangle([50, 20], [150, 20], [50, 90])] }), editorOverlay: overlayOf() });
  const now = () => editor.map.editorOverlay!;
  await editor.click(70, 40);
  assert.deepEqual([editor.selection.polygons, editor.steps], [[0], 0]);
  await editor.act(() => editor.now.changeOverlay({ locked: false }));
  assert.equal(editor.steps, 1);
  await editor.drag([70, 40], [100, 60]);
  assert.deepEqual([now().x, now().y, editor.steps], [130, 70, 2]);
  await editor.drag([330, 70], [430, 75]);
  assert.deepEqual([now().x, now().width, now().height], [180, 500, 200], 'a side stretches it, and the other side stays');
  await editor.drag([430, 170], [480, 220]);
  assert.deepEqual([now().width / now().height, now().width], [2.5, 625], 'a corner keeps the shape');
  await editor.key('z', { ctrlKey: true });
  await editor.drag([180, -58], [308, 70]);
  assert.deepEqual([now().angle, now().x, now().y], [90, 180, 70]);
  const corner = overlayCorners(now())[1];
  near(corner.x, 280); near(corner.y, 320);
  // Its handles turned with it
  await editor.drag([corner.x, corner.y], [corner.x, corner.y + 50]);
  near(overlayCorners(now())[2].x, 80); near(overlayCorners(now())[2].y, -180);
  await editor.down(200, 80);
  await editor.move(260, 90);
  await editor.key('Escape');
  near(overlayCorners(now())[2].x, 80);
  await editor.act(() => editor.now.mapOverlay.home());
  assert.deepEqual([now().x, now().y, now().width, now().height, now().angle], [100, 50, 400, 200, 0]);

  await editor.key('F2');
  assert.equal(editor.now.mapOverlay.shown, false);
  const steps = editor.steps;
  await editor.click(70, 40);
  assert.deepEqual([editor.selection.polygons, editor.steps], [[0], steps], 'hidden it takes no click either');
  await editor.key('F2');
  assert.equal(editor.now.mapOverlay.shown, true);
  await editor.tool('poly_tri');
  await editor.click(70, 40);
  assert.equal(now().x, 100, 'only the select tool takes hold of it');
  near(toOverlay(now(), { x: 70, y: 40 }).x, -30);
});

test('the list at the right button belongs to a free overlay, and Undo brings a removed one back', async t => {
  const editor = await openEditor(t, { ...mapOf({}), editorOverlay: overlayOf({ locked: false }) });
  const list = () => createElement(EditorPointerMenu, { editor: editor.now, onShowMaps() {} });
  const page = await render(list());
  const open = async (x: number, y: number) => {
    await editor.act(() => { editor.now.viewportBridge.onContextMenu({ worldX: x, worldY: y, zoom: 1, clientX: x, clientY: y }); });
    await page.rerender(list());
  };
  await open(100, 50);
  await click(get('menuitem', 'Behind the map'));
  assert.equal(editor.map.editorOverlay!.behind, true);
  await page.rerender(list());
  await open(100, 50);
  await click(get('menuitem', 'Remove the overlay'));
  assert.equal(editor.map.editorOverlay, undefined);
  await editor.key('z', { ctrlKey: true });
  assert.equal(editor.map.editorOverlay!.name, 'sketch.png');
  await editor.act(() => editor.now.changeOverlay({ locked: true }));
  await page.rerender(list());
  await open(100, 50);
  get('menuitem', /^Paste here/);
  await click(get('menuitem', /^Overlay/));
  assert.equal(editor.now.mapOverlay.shown, false, 'the locked one can be hidden from the list of the empty place');
});

test('the starts of a drawing come onto the open map in one step with its picture', async t => {
  const editor = await openEditor(t, mapOf({ spawnpoints: [spawn(9, 9, 3)] }));
  await editor.act(() => { editor.now.mapOverlay.lay(overlayOf(), drawing().spawnpoints); });
  assert.deepEqual(editor.map.spawnpoints.map(({ index, team }) => [index, team]), [[0, 3], [1, 1], [2, 2], [3, 5], [4, 6], [5, 8]]);
  assert.deepEqual([editor.selection.spawns, editor.steps], [[1, 2, 3, 4, 5], 1]);
  await editor.key('z', { ctrlKey: true });
  assert.deepEqual([editor.map.spawnpoints.length, editor.map.editorOverlay], [1, undefined]);
});

test('behind the map the picture is drawn after the sky and before the ground', () => {
  const draws: string[] = [], uploads: unknown[] = [];
  const gl = new Proxy<Record<string, unknown>>({
    getProgramParameter: () => true, getShaderParameter: () => true, isContextLost: () => false, getExtension: () => null, getParameter: () => 8192,
    createTexture: () => ({}), getUniformLocation: (_program: unknown, name: string) => name,
    texImage2D: (...all: unknown[]) => { if (all.length === 6) uploads.push(all[5]); },
    drawArrays: (mode: string, _first: number, count: number) => { draws.push(mode === 'TRIANGLE_STRIP' ? 'picture' : String(count)); },
    uniform2fv: (name: string, values: Float32Array) => { if (name === 'corners[0]') draws.push([...values].join(' ')); },
  }, { get: (own, key) => own[String(key)] ?? (/^[A-Z_0-9]+$/.test(String(key)) ? key : () => ({})) });
  const renderer = new SoldatWebGLRenderer({ width: 800, height: 600, getContext: () => gl, addEventListener() {}, removeEventListener() {} } as unknown as HTMLCanvasElement);
  const image = {} as TexImageSource, backdrop = { image, opacity: 0.4, corners: Float32Array.from(overlayCorners(overlayOf()).flatMap(({ x, y }) => [x, y])) };
  return renderer.loadMap(parsePmsFull(serializePms(drawing()))).then(() => {
    const layers = { ...DEFAULT_RENDER_LAYERS, showSmoothEdges: false }, box = { left: -400, right: 400, top: -300, bottom: 300 };
    renderer.render(box, layers);
    const plain = draws.splice(0);
    for (let i = 0; i < 2; i++) {
      renderer.render(box, layers, { backdrop });
      assert.deepEqual(draws.splice(0), [plain[0], '-100 -50 300 -50 -100 150 300 150', 'picture', ...plain.slice(1)]);
    }
    assert.deepEqual(uploads, [image], 'the picture goes to the card once');
    renderer.destroy();
  });
});

test('a picture that is pasted is made ready for the map, and copied objects still go before an old one', async t => {
  const editor = await openEditor(t, mapOf({ polygons: [triangle([0, 0], [50, 0], [0, 50])] }));
  const paste = (files: File[]) => editor.act(() => { window.dispatchEvent(Object.assign(new Event('paste', { bubbles: true, cancelable: true }), { clipboardData: { files } })); });
  const photo = new File(['x'], 'photo.jpg', { type: 'image/jpeg' });
  await paste([new File(['x'], 'notes.txt', { type: 'text/plain' }), photo]);
  assert.equal(editor.now.drawing!.name, 'photo.jpg');
  await editor.act(() => editor.now.setDrawing(null));
  await editor.select({ polygons: [0] });
  await editor.key('c', { ctrlKey: true });
  await paste([photo]);
  assert.deepEqual([editor.now.drawing, editor.map.polygons.length], [null, 2], 'the polygons he copied a moment ago');
  await editor.act(() => { window.dispatchEvent(new Event('blur')); });
  await paste([photo]);
  assert.deepEqual([editor.now.drawing, editor.map.polygons.length], [null, 3], 'he looked into the game, and this photo he had seen before he copied them');
  const shot = new File(['new'], 'image.png', { type: 'image/png' });
  await paste([shot]);
  assert.equal(editor.now.drawing!.name, 'image.png', 'a picture he may have copied since then');
  await editor.act(() => editor.now.setDrawing(null));
  await paste([shot]);
  assert.deepEqual([editor.now.drawing, editor.map.polygons.length], [null, 4], 'he did not want it');
});

/** The window for a drawing with pixels that `paint` gives */
async function drawingWindow(t: TestContext, paint: (x: number, y: number) => number[]) {
  const { getContext } = HTMLCanvasElement.prototype, written = new Map<unknown, { data: Uint8ClampedArray; width: number; height: number }>(), shown = new Map<unknown, unknown>();
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    return new Proxy({
      getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(Array.from({ length: w * h }, (_, i) => paint(i % w, Math.floor(i / w))).flat()) }),
      putImageData: (pixels: { data: Uint8ClampedArray }) => { written.set(this, { data: pixels.data, width: this.width, height: this.height }); },
      drawImage: (picture: unknown) => { shown.set(this, picture); },
    }, { get: (own, key) => (own as never)[key] ?? (() => {}), set: () => true });
  } as never;
  const before = (globalThis as { ImageData?: unknown }).ImageData;
  (globalThis as { ImageData?: unknown }).ImageData = class { constructor(public data: Uint8ClampedArray, public width: number) {} };
  t.after(() => { HTMLCanvasElement.prototype.getContext = getContext; (globalThis as { ImageData?: unknown }).ImageData = before; });
  const canvas = document.createElement('canvas');
  canvas.width = 120; canvas.height = 80;
  const used: HTMLCanvasElement[] = [];
  let closed = 0;
  await render(createElement(DrawingWindow, { picture: canvas, name: 'sketch.png', action: 'Lay it over the map', onUse: (made) => used.push(made), onClose: () => { closed++; } }));
  await settle();
  /** The picture in the view of what stays */
  const left = () => written.get(shown.get(document.querySelector('canvas[aria-label="What stays of it"]')))!;
  return { used, left, closed: () => closed };
}

test('the window for a drawing removes the paper, cuts and turns, and hands over what is left', async t => {
  // A black bar, 60 wide and 11 high, on white paper
  const page = await drawingWindow(t, (x, y) => (x >= 30 && x < 90 && y >= 30 && y < 41 ? [20, 20, 22, 255] : [248, 247, 244, 255]));
  const last = page.left;
  assert.deepEqual([last().width, last().height], [62, 13], 'cut to the bar with a margin of a pixel');
  assert.deepEqual([...last().data.slice((35 * 120 + 50) * 4, (35 * 120 + 50) * 4 + 4)], [255, 0, 200, 255], 'grey lines get a colour that is seen on every map');
  assert.equal(last().data[3], 0);
  await click(get('radio', 'Keep the colours of the drawing'));
  assert.ok(last().data[(35 * 120 + 50) * 4] < 40);
  await click(get('button', 'Turn right'));
  await settle();
  assert.deepEqual([last().width, last().height], [13, 62]);
  await click(get('checkbox', 'Cut away the empty edges'));
  await settle();
  assert.deepEqual([last().width, last().height], [80, 120]);
  await click(get('checkbox', 'Remove the paper'));
  await settle();
  assert.equal(last().data[3], 255, 'as it came');
  await click(get('button', 'Lay it over the map'));
  assert.deepEqual([page.used.length, page.used[0].width, page.closed()], [1, 80, 1]);
});

test('a frame in the photo keeps the sheet alone, and the whole photo comes back with a click', async t => {
  // A dark table, on its left half a white sheet with a bar
  const page = await drawingWindow(t, (x, y) => (x >= 60 ? [40, 30, 24, 255] : x >= 10 && x < 40 && y >= 30 && y < 41 ? [20, 20, 22, 255] : [248, 247, 244, 255]));
  const view = document.querySelector('canvas[aria-label="Your picture"]')!, at = (type: string, x: number, y: number) => act(async () => { view.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerId: 1 })); });
  Object.assign(view, { getBoundingClientRect: () => ({ left: 100, top: 50, width: 440, height: 360 }), setPointerCapture() {} });
  await click(get('checkbox', 'Cut away the empty edges'));
  assert.deepEqual([page.left().width, page.left().height], [120, 80]);
  // The photo of 120 x 80 is shown 440 wide and 293 high, 33 from the top
  await at('pointerdown', 100, 60); await at('pointermove', 260, 200); await at('pointermove', 100 + 60 * 440 / 120, 400);
  assert.ok(document.querySelector('.border-dashed'), 'the frame is seen while it is drawn');
  await at('pointerup', 100 + 60 * 440 / 120, 400);
  await click(view);
  await settle();
  assert.equal(document.querySelector('.border-dashed'), null);
  assert.deepEqual([page.left().width, page.left().height], [60, 80], 'the sheet, up to the table');
  assert.equal((get('checkbox', 'Light lines on dark paper') as HTMLInputElement).checked, false);
  assert.equal(page.left().data[3], 0, 'its paper is recognised, though most of the photo was dark');
  await click(get('button', 'Turn right'));
  await click(get('button', 'The whole photo again'));
  await settle();
  assert.deepEqual([page.left().width, page.left().height], [80, 120], 'turned as the sheet was');
  assert.equal(all('button', 'The whole photo again').length, 0);
});

test('a corner pulled along one side makes a picture larger and smaller, with the other corner in its place', () => {
  const start = { x: 0, y: 0, width: 400, height: 200 }, pull = (x: number, y: number, corner: [number, number] = [1, 1]) => dragPlace({ start, fromX: 200, fromY: 100, corner }, x, y, false);
  const inwards = pull(100, 100), outwards = pull(300, 100), along = pull(240, 120);
  assert.deepEqual([inwards, outwards, along, pull(100, 150)].map(({ width }) => Math.round(width)), [300, 500, 440, 400]);
  for (const { x, y, width, height } of [inwards, outwards, along]) { near(width / height, 2); near(x - width / 2, -200); near(y - height / 2, -100); }
  assert.ok(pull(-900, -900).height > 0);
});

test('the panel says where an overlay comes from, and has its switches', async () => {
  const said: string[] = [], note = (what: string) => (...more: unknown[]) => { said.push([what, ...more].map((one) => (typeof one === 'object' ? JSON.stringify(one) : String(one))).join(' ')); };
  const props = { overlayShown: true, onShowOverlay: note('show'), onChangeOverlay: note('change'), onOverlayHome: () => note('home')(), onRemoveOverlay: () => note('remove')(),
    onChooseDrawing: note('file'), onOpenImageTrace: note('trace'), onDrawOverlay: note('ai') };
  const page = await render(createElement(OverlayPanel, props));
  await click(get('button', 'Lay an overlay…'));
  await click(get('menuitem', 'A drawing of the Map AI…'));
  await page.rerender(createElement(OverlayPanel, { ...props, overlay: overlayOf() }));
  await click(get('button', 'Hide the overlay'));
  await click(get('button', 'Unlock the overlay'));
  await click(get('button', 'Behind the map'));
  await click(get('checkbox', 'Corners jump to the outline of its ground'));
  await page.rerender(createElement(OverlayPanel, { ...props, overlay: overlayOf({ locked: false, outline: undefined }) }));
  get('checkbox', 'Corners jump to its lines');
  await click(get('button', 'Back to its first place and size'));
  await click(get('button', 'Remove the overlay'));
  assert.deepEqual(said, ['ai', 'show false', 'change {"locked":false}', 'change {"behind":true}', 'change {"snap":false}', 'home', 'remove']);
});

test('the menu under a drawing asks for the picture alone or with the starts, over a new map or the open one', async () => {
  const wishes: OverlayWish[] = [];
  const page = await render(createElement(OverlayMenu, { mapOpen: false, discards: false, className: '', onUse: (wish) => wishes.push(wish) }));
  await click(get('button', 'Use as an overlay'));
  assert.equal(document.querySelectorAll('[role=menuitem]').length, 2);
  await click(get('menuitem', 'Only the picture'));
  await page.rerender(createElement(OverlayMenu, { mapOpen: true, discards: true, className: '', onUse: (wish) => wishes.push(wish) }));
  await click(get('button', 'Use as an overlay'));
  assert.ok(document.querySelector('[role=group][aria-label="A new empty map (discards the changes of the open one)"]'));
  await click(get('menuitem', 'With starts, flags and kits on the map', document.querySelector('[role=group][aria-label="Over the open map"]')!));
  assert.deepEqual(wishes, [{ marks: false, here: false }, { marks: true, here: true }]);
});
