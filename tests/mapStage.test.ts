import { graphics, turnWheel } from './graphicsCard';
import { act, all, click, get, render, settle } from './dom';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createElement } from 'react';
import { MapStage } from '../src/client/components/MapStage';
import { SoldatWebGLRenderer } from '../src/client/renderer/SoldatWebGLRenderer';
import { STAGE_OVERLAYS } from '../src/client/renderer/types';
import { setOutlineColor } from '../src/client/utils/outlineColor';
import { setSceneryMotion } from '../src/client/utils/sceneryMotion';
import { fitStage, visibleWorld } from '../src/client/utils/stageCamera';
import { createEmptyMap, makeQuadPolys } from '../src/shared/emptyMap';
import { parsePmsFull, serializePms } from '../src/shared/pmsParser';

const mapWith = (texture: string) => parsePmsFull(serializePms(createEmptyMap({ texture })));

/** A page on which a stage has a size, and where the test says when the pictures of a map arrive */
function stage(t: TestContext) {
  const card = graphics(t), { getBoundingClientRect } = HTMLElement.prototype, { fetch } = globalThis;
  HTMLElement.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 800, 400);
  const waiting: Array<() => void> = [], state = { slow: false };
  globalThis.fetch = (async () => {
    if (state.slow) await new Promise<void>(done => { waiting.push(done); });
    return new Response(new Blob(['picture'], { type: 'image/png' }));
  }) as typeof globalThis.fetch;
  t.after(() => { HTMLElement.prototype.getBoundingClientRect = getBoundingClientRect; globalThis.fetch = fetch; });
  const picture = () => {
    const canvas = document.querySelector('canvas[role=img]')!;
    return { state: canvas.getAttribute('data-render'), seen: !canvas.className.includes('invisible'), shapes: document.querySelectorAll('canvas').length > 2 };
  };
  return { card, state, picture, arrive: () => act(async () => { while (waiting.length) { waiting.shift()!(); await new Promise(done => { setTimeout(done, 5); }); } }) };
}

test('the outline has the colour he chose, also when he changes it while a map is open', async (t) => {
  const { card } = stage(t);
  t.after(() => setOutlineColor({ byType: true, color: '#ffffff' }));
  await render(createElement(MapStage, { map: mapWith('default.bmp'), overlays: { ...STAGE_OVERLAYS, showOutline: true } as typeof STAGE_OVERLAYS }));
  await settle(60);
  assert.equal(card.colours.has('#12ab9f'), false);
  await act(() => setOutlineColor({ byType: false, color: '#12ab9f' }));
  await settle(60);
  assert.equal(card.colours.has('#12ab9f'), true);
});

test('for a caller that asks, the picture before stays until the next map is drawn, but never long', async (t) => {
  const { state, picture, arrive } = stage(t), shown: unknown[] = [];
  const maps = ['one.png', 'two.png', 'three.png'].map(mapWith), onShown = (map: unknown) => { shown.push(maps.indexOf(map as typeof maps[0])); };
  const page = await render(createElement(MapStage, { map: maps[0], onShown }));
  await settle(60);
  assert.deepEqual(picture(), { state: 'ready', seen: true, shapes: false });
  state.slow = true;
  await page.rerender(createElement(MapStage, { map: maps[1], onShown }));
  assert.deepEqual(picture(), { state: 'busy', seen: true, shapes: false }, 'the first map is still there');
  assert.deepEqual(shown, [0]);
  await arrive();
  await settle(60);
  assert.deepEqual([picture(), shown], [{ state: 'ready', seen: true, shapes: false }, [0, 1]]);
  await page.rerender(createElement(MapStage, { map: maps[2], onShown }));
  await settle(320);
  assert.deepEqual([picture(), shown], [{ state: 'busy', seen: false, shapes: true }, [0, 1, 2]], 'its plain shapes');
  await arrive();
});

test('a caller that does not ask gets the plain shapes of the next map at once', async (t) => {
  const { state, picture, arrive } = stage(t);
  const page = await render(createElement(MapStage, { map: mapWith('four.png') }));
  await settle(60);
  state.slow = true;
  await page.rerender(createElement(MapStage, { map: mapWith('five.png') }));
  assert.deepEqual(picture(), { state: 'busy', seen: false, shapes: true });
  await arrive();
});

test('stepping to another map starts from the whole view, also when both have the same size', async (t) => {
  stage(t);
  const [one, two] = ['six.png', 'seven.png'].map(mapWith), view = { ...one.fullBounds }, onShown = () => {};
  const page = await render(createElement(MapStage, { map: one, frame: view, onShown }));
  await settle(60);
  await click(get('button', 'Zoom in'));
  assert.equal(get('button', '2×').textContent, '2×');
  await page.rerender(createElement(MapStage, { map: two, frame: { ...view }, onShown }));
  await settle(60);
  get('button', '1×');
});

test('a lost graphics context costs one map: the next one gets a new canvas', async (t) => {
  const { card, picture } = stage(t), onShown = () => {};
  const page = await render(createElement(MapStage, { map: mapWith('eight.png'), onShown }));
  await settle(60);
  const lost = card.contexts;
  card.lostContexts.add(lost);
  await act(() => { document.querySelector('canvas[role=img]')!.dispatchEvent(new Event('webglcontextlost')); });
  assert.equal(picture().state, 'error');
  await page.rerender(createElement(MapStage, { map: mapWith('nine.png'), onShown }));
  await settle(60);
  assert.deepEqual([picture().state, card.contexts], ['ready', lost + 1]);
  card.lost = true;
  await page.rerender(createElement(MapStage, { map: mapWith('ten.png'), onShown }));
  await settle(60);
  assert.deepEqual([picture().state, card.contexts], ['error', lost + 2], 'and no more than one try');
});

test('another frame, size or layer draws the same map again without loading it', async (t) => {
  const { state, picture } = stage(t), map = mapWith('eleven.png'), frame = map.fullBounds;
  const page = await render(createElement(MapStage, { map, frame }));
  await settle(60);
  state.slow = true;
  await page.rerender(createElement(MapStage, { map, frame: { ...frame, left: frame.left - 100, width: frame.width + 100 }, overlays: { ...STAGE_OVERLAYS, showFlags: false } }));
  assert.equal(picture().state, 'ready');
});

test('a stage draws the chosen layers itself, and their texts stay readable in a picture that is turned over', async (t) => {
  stage(t);
  const written = new Map<string, number>(), brush = document.createElement('canvas').getContext('2d') as unknown as { fillText: (text: string, x: number) => void };
  brush.fillText = (text, x) => { written.set(text, x); };
  const spawns = [[1, 100], [2, 300]].map(([team, x], index) => ({ index, active: true, x, y: 50, team }));
  const map = { ...mapWith('twelve.png'), spawnpoints: spawns }, frame = { left: 0, top: 0, right: 400, bottom: 200, width: 400, height: 200 };
  const places = async (options: object) => {
    written.clear();
    const page = await render(createElement(MapStage, { map, frame, overlays: { ...STAGE_OVERLAYS, showSpawns: true }, ...options }));
    await settle(60);
    const turned = document.querySelector<HTMLElement>('[data-markers]')!.style.transform;
    await page.close();
    return { alpha: written.get('A'), bravo: written.get('B'), turned };
  };
  const plain = await places({}), over = await places({ flipped: true });
  assert.ok(plain.alpha! < plain.bravo! && !plain.turned, JSON.stringify(plain));
  // The canvas is turned back, so the places are turned instead
  assert.ok(over.alpha! > over.bravo!, JSON.stringify(over));
  assert.equal(over.turned, 'scaleX(-1)');
  assert.equal((await places({ overlays: { ...STAGE_OVERLAYS, showSpawns: false } })).alpha, undefined);
});

test('the picture, the bare terrain and the marks show the part of the map its camera stands for, from the first picture on', async (t) => {
  stage(t);
  const drawn: unknown[] = [], marks: number[][] = [], corners: number[][] = [], brush = document.createElement('canvas').getContext('2d') as unknown as Record<string, unknown>;
  const renderer = SoldatWebGLRenderer.prototype as unknown as Record<string, unknown>, { render: draw } = renderer;
  Object.assign(renderer, { render: (view: unknown) => { drawn.push(view); } });
  brush.fillText = (_text: string, x: number, y: number) => { marks.push([x, y]); };
  brush.createLinearGradient = () => ({ addColorStop() {} });
  brush.moveTo = (x: number, y: number) => { corners.push([x, y]); };
  t.after(() => { renderer.render = draw; });
  const map = { ...mapWith('fourteen.png'), polygons: makeQuadPolys(0, 0, 400, 200), spawnpoints: [{ index: 0, active: true, x: 150, y: 125, team: 1 }] };
  const frame = { left: 0, top: 0, right: 400, bottom: 200, width: 400, height: 200 }, camera = { zoom: 4, u: .25, v: .5 };
  const shown = { map, frame, camera, onCamera() {}, overlays: { ...STAGE_OVERLAYS, showSpawns: true } };
  await render(createElement(MapStage, shown));
  await settle(60);
  assert.ok(drawn.length > 0);
  const part = visibleWorld(fitStage(frame, 500), camera), across = 800 / (part.right - part.left), down = 400 / (part.bottom - part.top);
  for (const view of drawn) assert.deepEqual(view, part);
  assert.ok(marks.length && marks.every(([x, y]) => Math.abs(x - (150 - part.left) * across) < 40 && Math.abs(y - (125 - part.top) * down) < 40), JSON.stringify(marks));
  corners.length = 0;
  await render(createElement(MapStage, { ...shown, geometryOnly: true, overlays: { ...STAGE_OVERLAYS, showSpawns: false } }));
  await settle(60);
  assert.deepEqual(corners[0], [-part.left * across, -part.top * down], 'the corner of the terrain lies out of the picture');
});

test('a stage with a camera of its own holds its place when it goes full screen', async (t) => {
  stage(t);
  const drawn: Array<{ left: number; top: number; right: number; bottom: number }> = [], resized: Array<(entries: object[]) => void> = [], { ResizeObserver: Quiet } = globalThis;
  const renderer = SoldatWebGLRenderer.prototype as unknown as Record<string, unknown>, { render: draw } = renderer;
  Object.assign(renderer, { render: (view: typeof drawn[0]) => { drawn.push(view); } });
  globalThis.ResizeObserver = class extends Quiet { constructor(changed: ResizeObserverCallback) { super(changed); resized.push(changed as never); } };
  t.after(() => { renderer.render = draw; globalThis.ResizeObserver = Quiet; });
  await render(createElement(MapStage, { map: mapWith('fifteen.png'), frame: { left: 0, top: 0, right: 400, bottom: 200, width: 400, height: 200 } }));
  await settle(60);
  // Away from the middle, which any camera would keep
  await turnWheel(-900, 250, 120);
  await settle(60);
  const middle = () => { const { left, top, right, bottom } = drawn.at(-1)!; return [(left + right) / 2, (top + bottom) / 2].map(Math.round); }, before = drawn.at(-1)!, place = middle();
  await act(() => { for (const changed of resized) changed([{ contentRect: new DOMRect(0, 0, 1600, 1000) }]); });
  await settle(60);
  assert.notDeepEqual(drawn.at(-1), before);
  assert.deepEqual(middle(), place);
  assert.equal(all('button', '1×').length, 0, 'still close');
});

test('GIF scenery moves in a stage only while it is switched on', async (t) => {
  stage(t);
  const renderer = SoldatWebGLRenderer.prototype as unknown as Record<string, unknown>, times: unknown[] = [];
  const { hasAnimations, hasNextPicture, render: draw } = renderer;
  Object.assign(renderer, { hasAnimations: () => true, hasNextPicture: () => true, render: (_view: unknown, _layers: unknown, options?: { time?: number }) => { times.push(options?.time); } });
  t.after(() => { Object.assign(renderer, { hasAnimations, hasNextPicture, render: draw }); setSceneryMotion(true); });
  await render(createElement(MapStage, { map: mapWith('thirteen.png') }));
  await settle(200);
  assert.ok(times.length > 3 && typeof times.at(-1) === 'number', `${times.length} pictures`);
  await act(() => setSceneryMotion(false));
  await settle(50);
  const still = times.length;
  await settle(150);
  assert.deepEqual([times.length, times.at(-1)], [still, undefined]);
});
