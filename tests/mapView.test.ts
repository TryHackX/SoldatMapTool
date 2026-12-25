import { all, click, get, nameOf, press, render, serve, settle, type, unnamed } from './dom';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement, lazy, Suspense, useState } from 'react';
import { MapViewport } from '../src/client/components/MapViewport';
import { PrefixSidebar } from '../src/client/components/PrefixSidebar';
import { SoldatWebGLRenderer } from '../src/client/renderer/SoldatWebGLRenderer';
import type { ShownView } from '../src/client/renderer/mapFilm';
import { DEFAULT_RENDER_LAYERS } from '../src/client/renderer/types';
import { setOutlineColor } from '../src/client/utils/outlineColor';
import { setSceneryMotion } from '../src/client/utils/sceneryMotion';
import { savedSidebar } from '../src/client/utils/useLibraryFilters';
import { renderEditorOverlay } from '../src/client/editor/EditorOverlayPainter';
import { computeSelectionSummary, emptySelection } from '../src/client/editor/EditorDocument';
import { useEditorController } from '../src/client/editor/useEditorController';
import type { EditorSnapSettings, EditorToolId } from '../src/client/editor/types';
import { polyTypeName, speak } from '../src/client/i18n';
import { createEmptyMap } from '../src/shared/emptyMap';
import { ENGLISH } from '../src/shared/i18n';
import { createPolygonFromPoints } from '../src/shared/pmsCompiler';
import { serializePms, type PmsMapData } from '../src/shared/pmsParser';
import { POLY_TYPES } from '../src/shared/soldatConstants';
import { POLISH } from './helpers';
import { inEnglish } from '../src/shared/i18n';

/** A map of 2000 × 1500 units with one triangle in its middle; the view shows it whole on 800 × 600 px. */
function triangleMap(): PmsMapData {
  const box = { left: 0, top: 0, right: 2000, bottom: 1500, width: 2000, height: 1500 };
  return { ...createEmptyMap(), polygons: [createPolygonFromPoints([{ x: 900, y: 650 }, { x: 1100, y: 650 }, { x: 1000, y: 900 }])], props: [], spawnpoints: [], colliders: [], waypoints: [], polyBounds: box, fullBounds: box };
}

/** The view without a graphics card: its pictures are counted, and so are the marks painted on each canvas. */
function graphics(t: TestContext) {
  const drawn = { pictures: 0, painted: new Map<HTMLCanvasElement, number>(), clips: [] as unknown[][], strokes: new Set<unknown>() };
  const renderer = SoldatWebGLRenderer.prototype as unknown as Record<string, unknown>;
  const fakes: Record<string, unknown> = {
    loadMap: async () => true, updateMapFast: () => true, render: () => { drawn.pictures++; }, destroy() {},
    hasAnimations: () => false, hasNextPicture: () => false, hasWeatherPass: () => false,
  };
  for (const [name, fake] of Object.entries(fakes)) {
    const real = renderer[name];
    renderer[name] = fake;
    t.after(() => { renderer[name] = real; });
  }
  const getContext = HTMLCanvasElement.prototype.getContext;
  const gl = new Proxy({}, { get: (_, key) => key === 'getExtension' ? () => null : key === 'getParameter' ? () => 8192 : () => ({}) });
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string) {
    if (kind === 'webgl2') return gl;
    return new Proxy({} as Record<string | symbol, unknown>, {
      set: (kept, key, value) => { if (key === 'strokeStyle') drawn.strokes.add(value); kept[key] = value; return true; },
      get: (kept, key) => kept[key] ?? (key === 'rect' ? (...area: unknown[]) => { drawn.clips.push(area); } : undefined) ?? (key === 'measureText' ? () => ({ width: 10 }) : key === 'clearRect'
        ? () => { drawn.painted.set(this, (drawn.painted.get(this) ?? 0) + 1); } : () => undefined),
    });
  } as typeof getContext;
  t.after(() => { HTMLCanvasElement.prototype.getContext = getContext; });
  return drawn;
}

const pane = () => document.querySelector('main canvas')!.parentElement!;
const mouse = async (type: string, x: number, y: number, options: MouseEventInit & { on?: Element } = {}) => {
  const { on = pane(), ...rest } = options;
  await act(async () => { on.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...rest })); });
};
const moveTo = async (x: number, y: number, options: MouseEventInit & { on?: Element } = {}) => {
  await mouse('mousemove', x, y, { buttons: 1, ...options });
  await settle(40);
};
/** The pointer crosses the edge of the map: React hears that as a mouseout to an element beside it. */
const leaveFor = (panel: Element) => mouse('mouseout', 799, 300, { relatedTarget: panel, buttons: 1 });
const place = () => pane().getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);

type ViewProps = Parameters<typeof MapViewport>[0];
async function openLibrary(more: Partial<ViewProps> = {}) {
  const map = triangleMap();
  const props: ViewProps = {
    mapEntry: null, mapKey: 'map-a', mapData: map, actionsEnabled: true, loading: false, error: null,
    layers: DEFAULT_RENDER_LAYERS, onChangeLayers() {}, onOpenFullSizeModal() {}, ...more,
  };
  const page = await render(createElement('div', null, createElement(MapViewport, props), createElement('aside')));
  place();
  await settle(40);
  return { ...page, map, show: (next: Partial<ViewProps>) => page.rerender(createElement('div', null, createElement(MapViewport, { ...props, ...next }), createElement('aside'))) };
}

const FREE: Partial<EditorSnapSettings> = { snapToGrid: false, snapToVertices: false, snapToEdges: false, smartGuides: false, angleSnap: false };
/** The real editor behind the view, with a side panel beside it. */
async function openEditor(t: TestContext, tool: EditorToolId = 'select') {
  const server = serve({ '/api/editor/assets': { sceneries: [], textures: [], prefabs: [] } });
  t.after(server.restore);
  let editor!: ReturnType<typeof useEditorController>;
  let renders = 0;
  const Host = () => {
    renders++;
    const [layers, onChangeLayers] = useState(DEFAULT_RENDER_LAYERS);
    editor = useEditorController({ layers, onChangeLayers, onMetaUpdated: () => {} });
    return createElement('div', null, createElement(MapViewport, {
      mapEntry: null, mapKey: editor.snapshot ? 'editor:1' : null, mapData: editor.snapshot?.map ?? null, actionsEnabled: true, loading: false, error: null,
      layers, onChangeLayers, onOpenFullSizeModal() {}, editorBridge: editor.viewportBridge,
      compareCandidates: [{ id: 'other', baseName: 'ctf_Other' }], onStartCompare() {},
    }), createElement('aside'));
  };
  const page = await render(createElement(Host));
  place();
  await act(async () => { editor.openMapInEditor({ map: triangleMap() }); });
  await act(async () => { editor.setSnap(now => ({ ...now, ...FREE })); editor.setActiveTool(tool); });
  await settle(60);
  return {
    server,
    close: page.close,
    get now() { return editor; },
    get map() { return editor.snapshot!.map; },
    get renders() { return renders; },
    panel: document.querySelector('aside')!,
    act: async (work: () => void) => { await act(async () => { work(); }); },
  };
}
const leftEdge = (map: PmsMapData) => Math.min(...map.polygons.flatMap(poly => poly.vertices.map(v => v.x)));
const hud = () => /X: (-?\d+)\s+Y: (-?\d+)/.exec(pane().textContent ?? '')?.slice(1).map(Number);

test('the map before stays whole until the next one is drawn, and a load that fails hides it', async t => {
  graphics(t);
  const named = (baseName: string) => ({ baseName, title: '', badgeColor: '#fff', modeGroupName: 'CTF', polyBounds: triangleMap().polyBounds }) as unknown as ViewProps['mapEntry'];
  const library = await openLibrary({ mapEntry: named('ctf_A') });
  const arrive: Array<{ done: () => void; fail: () => void }> = [];
  SoldatWebGLRenderer.prototype.loadMap = () => new Promise((done, fail) => arrive.push({ done: () => done(true), fail: () => fail(new Error('no picture')) }));
  const warn = console.warn;
  console.warn = () => {};
  t.after(() => { console.warn = warn; });
  const text = () => pane().textContent!, picture = () => (pane().querySelector('canvas') as HTMLCanvasElement).style.visibility;
  const place = (x: number) => mouse('mousemove', x, 300, { buttons: 0 }).then(() => settle(40)).then(() => hud()![0]);
  // The next map lies 5000 units further to the right
  const far = triangleMap(), box = { ...far.polyBounds, left: 5000, right: 7000 };
  const next = { mapEntry: named('ctf_B'), mapKey: 'map-b', mapData: { ...far, polyBounds: box, fullBounds: box } };
  const old = await place(400);

  await library.show(next);
  await settle(40);
  assert.deepEqual([picture(), /ctf_A/.test(text()), /ctf_B/.test(text())], ['visible', true, false]);
  assert.equal(await place(400), old, 'the camera stays with the map that is seen');
  assert.match(text(), /Loading the map and its textures/);
  await act(async () => { arrive[0].done(); });
  await settle(40);
  assert.deepEqual([picture(), /ctf_A/.test(text()), /ctf_B/.test(text())], ['visible', false, true]);
  assert.equal(await place(400) - old, 5000);
  assert.doesNotMatch(text(), /Loading the map and its textures/);

  // Back before the one after it had arrived: nothing goes dark
  await library.show({ mapEntry: named('ctf_C'), mapKey: 'map-c', mapData: triangleMap() });
  await library.show(next);
  await settle(40);
  assert.deepEqual([picture(), /ctf_B/.test(text())], ['visible', true]);

  await library.show({ mapEntry: named('ctf_D'), mapKey: 'map-d', mapData: triangleMap() });
  await act(async () => { arrive.at(-1)!.fail(); });
  assert.deepEqual([picture(), /ctf_D/.test(text())], ['hidden', true]);
  assert.match(text(), /could not be shown/);
});

test('moving the mouse over a map draws nothing again, in the library and in the editor', async t => {
  const drawn = graphics(t);
  const library = await openLibrary();
  assert.ok(drawn.pictures > 0);
  let before = drawn.pictures;
  for (let i = 0; i < 5; i++) await moveTo(100 + i * 20, 200, { buttons: 0 });
  assert.equal(drawn.pictures, before);
  await library.close();

  const editor = await openEditor(t);
  before = drawn.pictures;
  let painted = [...drawn.painted.values()].reduce((a, b) => a + b, 0), renders = editor.renders;
  for (let i = 0; i < 5; i++) await moveTo(100 + i * 20, 200, { buttons: 0 });
  assert.equal(drawn.pictures, before, 'the map');
  assert.equal([...drawn.painted.values()].reduce((a, b) => a + b, 0), painted, 'the marks');
  assert.equal(editor.renders, renders, 'the whole window');
  assert.ok(editor.now.cursor.get(), 'the status bar still knows the place');

  // The circle of the brush follows the pointer on a canvas of its own
  await editor.act(() => editor.now.setActiveTool('color_brush'));
  before = drawn.pictures;
  const counts = () => [...drawn.painted.entries()].filter(([canvas]) => pane().contains(canvas)).map(([, n]) => n);
  const old = counts();
  for (let i = 0; i < 5; i++) await moveTo(100 + i * 20, 220, { buttons: 0 });
  assert.equal(drawn.pictures, before);
  assert.deepEqual(counts().map((n, i) => n - old[i]).filter(Boolean), [5], 'one canvas is painted, once for each move');
});

test('a drag goes on outside the map view and ends where the button is released', async t => {
  graphics(t);
  const editor = await openEditor(t);
  await mouse('mousedown', 400, 300, { buttons: 1 });
  await moveTo(600, 300);
  const [there] = hud()!;
  await leaveFor(editor.panel);
  assert.equal(leftEdge(editor.map) > 900, true);
  await moveTo(900, 300, { on: editor.panel });
  await moveTo(700, 300);
  assert.equal(leftEdge(editor.map), 900 + (there - 1000) * 1.5, 'back over the map the object is still in the hand');
  await leaveFor(editor.panel);
  await moveTo(900, 300, { on: editor.panel });
  await mouse('mouseup', 900, 300, { on: editor.panel });
  assert.equal(leftEdge(editor.map), 900 + (there - 1000) * 2.5);
  assert.equal(hud(), undefined, 'no place is shown for a pointer beside the map');
  await moveTo(500, 300, { buttons: 0 });
  assert.equal(leftEdge(editor.map), 900 + (there - 1000) * 2.5, 'nothing moves after the release');
  assert.equal(editor.now.snapshot!.undoStack.length, 1);
});

test('a stroke released over a panel becomes terrain, and the last piece of a quick move counts', async t => {
  graphics(t);
  const editor = await openEditor(t, 'poly_laser');
  await mouse('mousedown', 100, 100, { buttons: 1 });
  await moveTo(500, 200);
  await leaveFor(editor.panel);
  await moveTo(900, 100, { on: editor.panel });
  assert.equal(editor.map.polygons.length, 1, 'not at the edge');
  await mouse('mouseup', 900, 100, { on: editor.panel });
  assert.ok(editor.map.polygons.length > 1);
  await editor.close();

  const quick = await openEditor(t);
  await mouse('mousedown', 400, 300, { buttons: 1 });
  await mouse('mousemove', 600, 300, { buttons: 1 });
  await mouse('mouseup', 600, 300);
  assert.ok(leftEdge(quick.map) > 1300, `${leftEdge(quick.map)}`);
});

test('Escape and another window drop a drag; a release that was missed ends it', async t => {
  graphics(t);
  for (const how of ['Escape', 'blur', 'missed'] as const) {
    const editor = await openEditor(t);
    await mouse('mousedown', 400, 300, { buttons: 1 });
    await moveTo(600, 300);
    const dragged = leftEdge(editor.map);
    assert.ok(dragged > 900);
    if (how === 'Escape') await editor.act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    if (how === 'blur') await editor.act(() => { window.dispatchEvent(new Event('blur')); });
    await moveTo(700, 300, { buttons: how === 'missed' ? 0 : 1 });
    if (how !== 'missed') await mouse('mouseup', 700, 300);
    assert.equal(leftEdge(editor.map), how === 'missed' ? dragged : 900, how);
    assert.equal(editor.now.snapshot!.undoStack.length, how === 'missed' ? 1 : 0, how);
    await editor.close();
  }
});

test('the library map can be pulled over the edge and back', async t => {
  graphics(t);
  await openLibrary();
  const panel = document.querySelector('aside')!;
  await moveTo(400, 300, { buttons: 0 });
  const grabbed = hud();
  await mouse('mousedown', 400, 300, { buttons: 1 });
  await moveTo(700, 300);
  await leaveFor(panel);
  await moveTo(900, 300, { on: panel });
  await moveTo(200, 300);
  await mouse('mouseup', 200, 300);
  await moveTo(200, 300, { buttons: 0 });
  assert.deepEqual(hud(), grabbed);
});

test('the minimap stays while something is dragged', async t => {
  graphics(t);
  const editor = await openEditor(t);
  const minimap = () => document.querySelectorAll('canvas[aria-label^="Minimap"]').length;
  await settle(300);
  assert.equal(minimap(), 1);
  await mouse('mousedown', 400, 300, { buttons: 1 });
  for (let i = 1; i <= 8; i++) {
    await moveTo(400 + i * 10, 300);
    assert.equal(minimap(), 1, `step ${i}`);
  }
  await mouse('mouseup', 480, 300);
  assert.ok(leftEdge(editor.map) > 900);
});

test('Player view and Soldier are off again after a restart and after the editor', async t => {
  graphics(t);
  localStorage.setItem('soldat-map-studio.viewport.v1', JSON.stringify({ showPlayerView: true, showSoldier: true, showWeather: false }));
  const spawnpoints = [{ index: 0, active: true, x: 1000, y: 750, team: 1 }];
  const library = await openLibrary({ mapData: { ...triangleMap(), spawnpoints } });
  const pins = () => (JSON.parse(localStorage.getItem('soldat-map-studio.viewport.pins.v1') ?? '{}')['map-a'] ?? []).length;
  const press = async (detail: number) => { await mouse('mousedown', 400, 300, { detail, buttons: 1 }); await mouse('mouseup', 400, 300, { detail }); };
  await press(1);
  assert.equal(pins(), 0);
  assert.match(document.body.textContent!, /Objects at/);

  await click(get('button', 'Player'));
  await click(get('menuitem', 'Soldier'));
  await press(1);
  await press(2);
  assert.equal(pins(), 1, 'the second press of a double click leaves no second soldier');
  const bridge = { active: true, wantsNativeRuler: () => false, onPointerDown: () => false, onPointerMove() {}, onPointerUp() {}, onPointerCancel() {}, onDoubleClick: () => false, onWheel: () => false, onContextMenu: () => false, renderOverlay() {}, onViewportStatus() {}, reachShown: false, onToggleReach() {} };
  await library.show({ editorBridge: bridge });
  await click(get('button', 'Player'));
  assert.deepEqual(['Soldier', 'Player view'].map(name => get('menuitem', name).getAttribute('aria-checked')), ['false', 'false']);
  assert.equal(JSON.parse(localStorage.getItem('soldat-map-studio.viewport.v1')!).showWeather, false, 'the rest is remembered');
});

test('the editor offers neither Compare nor the 1.7.1 issues', async t => {
  graphics(t);
  localStorage.setItem('soldat-map-studio.viewport.v1', JSON.stringify({ showFixIssues: true }));
  const editor = await openEditor(t);
  const more = async () => { const button = all('button', 'More', document.querySelector('main')!)[0]; if (button) await click(button); return all('menuitem', '1.7.1 issues').length; };
  assert.deepEqual(all('button', /1\.7\.1 issues|^Compare$/), []);
  assert.equal(await more(), 0);
  assert.deepEqual(editor.server.calls.filter(call => call.path.startsWith('/api/workshop')), [], 'nor asks about them');
  await editor.close();
  await openLibrary({ compareCandidates: [{ id: 'other', baseName: 'ctf_Other' }], onStartCompare() {}, mapKey: null });
  assert.equal(all('button', /1\.7\.1 issues|^Compare$/).length, 2, 'the issues are on, so the bar says so');
  assert.equal(await more(), 1);
});

test('the bar above the map is one row of eight things, and its lists hold every layer', async t => {
  graphics(t);
  const compared: string[] = [], changes: object[] = [];
  const view = await openLibrary({ onEditCurrentMap() {}, compareCandidates: [{ id: 'other', baseName: 'ctf_Other' }], onStartCompare: (id) => compared.push(id), onChangeLayers: (next) => changes.push(next) });
  const bar = () => get('any', 'Map view');
  assert.deepEqual(all('button', undefined, bar()).map(nameOf), ['Edit map', 'Layers', 'Objects', 'Choose the objects', 'Polygon types', 'Outline', 'Colour of the outline', 'Compare', 'Screenshot', 'More']);
  const list = async (name: string) => {
    await click(get('button', name, bar()));
    const names = all('menuitem').map(nameOf);
    await press('Escape');
    return names;
  };
  assert.deepEqual((await list('Layers')).slice(0, 10), ['Background', 'Polygons', 'Edges', 'Back scenery', 'Middle scenery', 'Front scenery', 'Front scenery see-through', 'GIFs', 'Old pictures (BMP)', 'Pixels']);
  assert.deepEqual(await list('Choose the objects'), ['Flags', 'Spawn points', 'Bonuses', 'Colliders', 'Bots']);
  assert.deepEqual(await list('More'), ['Copy this view as a picture', 'Wireframe', 'Sectors', '1.7.1 issues']);
  assert.deepEqual(await list('Compare'), ['ctf_Other']);
  await click(get('button', 'Compare', bar()));
  await click(get('menuitem', 'ctf_Other'));
  assert.deepEqual(compared, ['other']);

  // Objects: all off while any of them shows, all on otherwise
  const off = { showFlags: false, showSpawns: false, showBonuses: false, showColliders: false, showWaypoints: false };
  await view.show({ layers: { ...DEFAULT_RENDER_LAYERS, ...off, showWaypoints: true } });
  await click(get('button', 'Objects', bar()));
  assert.deepEqual(changes.pop(), { ...DEFAULT_RENDER_LAYERS, ...off });
  await view.show({ layers: { ...DEFAULT_RENDER_LAYERS, ...off }, onChangeLayers: (next) => changes.push(next) });
  await click(get('button', 'Objects', bar()));
  assert.deepEqual(changes.pop(), { ...DEFAULT_RENDER_LAYERS, showFlags: true, showSpawns: true, showBonuses: true, showColliders: true, showWaypoints: true });

  // The original of a preview is the first to compare with; without any version the button says why it is off
  let original = 0;
  await view.show({ onCompareWithOriginal: () => { original++; }, compareCandidates: [] });
  await click(get('button', 'Compare', bar()));
  await click(get('menuitem', "This map's original (before changes)"));
  assert.equal(original, 1);
  await view.show({ compareCandidates: [], onCompareWithOriginal: null });
  assert.equal(get('button', 'Compare', bar()).hasAttribute('disabled'), true);
  assert.match(get('button', 'Compare', bar()).title, /has no other version/);
});

test('the weather of the preview is a choice of the view and never of the map', async t => {
  graphics(t);
  const effects = ['Off', /^Auto/, 'Test Rain', 'Test Sandstorm', 'Test Snow'];
  const state = async () => {
    await click(get('button', 'Layers'));
    const lit = effects.map(name => get('menuitem', name).getAttribute('aria-checked') === 'true'), auto = nameOf(get('menuitem', /^Auto/));
    await press('Escape');
    return [auto, lit.indexOf(true), lit.filter(Boolean).length];
  };
  localStorage.setItem('soldat-map-studio.viewport.v1', JSON.stringify({ showMinimap: true }));
  const mapData = { ...triangleMap(), weather: 0 }, before = serializePms(mapData);
  const dry = await openLibrary({ mapData });
  assert.deepEqual(await state(), ['Auto (No weather)', 1, 1]);
  await click(get('button', 'Layers'));
  await click(get('menuitem', 'Test Snow'));
  assert.deepEqual(await state(), ['Auto (No weather)', 4, 1]);
  assert.deepEqual(serializePms(mapData), before);
  await dry.show({ mapKey: 'map-b', mapData: { ...triangleMap(), weather: 3 } });
  assert.deepEqual(await state(), ['Auto (Snow)', 1, 1], 'a test ends with the map');
  await dry.close();
  localStorage.setItem('soldat-map-studio.viewport.v1', JSON.stringify({ showWeather: false }));
  await openLibrary({ mapData: { ...triangleMap(), weather: 3 } });
  assert.deepEqual(await state(), ['Auto (Snow)', 0, 1]);
});

test('GIFs of the map move while they are switched on, and stand on their first picture otherwise', async t => {
  graphics(t);
  const renderer = SoldatWebGLRenderer.prototype as unknown as Record<string, unknown>, times: unknown[] = [];
  const { render, hasAnimations, hasNextPicture } = renderer;
  Object.assign(renderer, { hasAnimations: () => true, hasNextPicture: () => true, render: (_view: unknown, _layers: unknown, options?: { time?: number }) => { if (options) times.push(options.time); } });
  t.after(() => { Object.assign(renderer, { render, hasAnimations, hasNextPicture }); setSceneryMotion(true); });
  await openLibrary();
  await settle(200);
  assert.ok(times.length > 3 && typeof times.at(-1) === 'number', `${times.length} pictures`);
  await click(get('button', 'Layers'));
  await click(get('menuitem', 'GIFs'));
  await settle(50);
  const still = times.length;
  await settle(200);
  assert.deepEqual([times.length, times.at(-1)], [still, undefined]);
});

test('100% is one pixel for a unit, and the game scale stands beside it', async t => {
  graphics(t);
  await openLibrary();
  const zoom = () => all('any', /^\d+%$/).find(one => one.tagName === 'SPAN')?.textContent;
  await click(get('button', '100%'));
  assert.equal(zoom(), '100%');
  assert.equal(get('button', '100%').title, 'One map unit = one pixel');
  await click(get('button', 'Game scale'));
  assert.equal(zoom(), Math.round(225 / window.devicePixelRatio) + '%');
  assert.deepEqual(all('button', 'Centre on point (0, 0)'), []);
});

test('a new outline colour is drawn at once', async t => {
  const drawn = graphics(t);
  t.after(() => setOutlineColor({ byType: true, color: '#ffffff' }));
  await openLibrary({ layers: { ...DEFAULT_RENDER_LAYERS, showOutline: true } });
  const pictures = drawn.pictures;
  assert.equal(drawn.strokes.has('#12ab9f'), false);
  await act(async () => setOutlineColor({ byType: false, color: '#12ab9f' }));
  assert.equal(drawn.strokes.has('#12ab9f'), true);
  assert.equal(drawn.pictures, pictures);
});

/** The whole program with an unfinished map waiting to be restored. */
async function openApp(t: TestContext, sceneries: unknown[] = [], meta: object = {}) {
  const pms = Buffer.from(serializePms(triangleMap())).toString('base64');
  const draft = { draftId: 'draft-1', baseName: 'ctf_New', title: 'New', updatedAt: 0, sourceMapId: null, polygonCount: 1, propCount: 0, fileSize: 1 };
  const server = serve({
    '/api/index/meta': {
      soldatPath: '', extraSources: [], customRules: [], builtinPrefixOverrides: {}, validSoldatDir: true, scanStatus: { scanning: false }, scanDurationMs: 0,
      totalMaps: 0, vanillaMapsCount: 0, customMapsCount: 0, brokenMapsCount: 0, caseMismatchMapsCount: 0, duplicateMapsCount: 0, incompatibleMapsCount: 0,
      favoriteMapsCount: 0, userTags: [], modeGroups: [], discoveredSubprefixes: [], sources: [], defaultMapId: null, ...meta,
    },
    '/api/maps/query': { items: [], totalFiltered: 0 },
    '/api/library/manage': { enabled: false }, '/api/library/training/revision': { revision: 0 },
    'GET /api/editor/drafts': { drafts: [draft] }, '/api/editor/drafts/draft-1/claim': { ...draft, pmsBase64: pms },
    '/api/editor/drafts/draft-1': {}, '/api/editor/assets': { sceneries, textures: [], prefabs: [] },
  });
  t.after(server.restore);
  const { App } = await import('../src/client/App');
  await render(createElement(App));
  await settle(900);
}

test('what the editor shows on the map stays in the editor', async t => {
  graphics(t);
  const key = 'soldat-map-studio.ui.v1';
  const markers = ['Flags', 'Spawn points', 'Bonuses', 'Colliders'];
  localStorage.setItem(key, JSON.stringify({ layers: { ...DEFAULT_RENDER_LAYERS, showFlags: false, showSpawns: false, showBonuses: false, showColliders: false } }));
  await openApp(t);
  const toolbar = () => document.querySelector('main')!;
  const lit = async (list: string, names: string[]) => {
    await click(get('button', list, toolbar()));
    const states = names.map(name => get('menuitem', name).getAttribute('aria-checked'));
    await press('Escape');
    return states;
  };
  assert.deepEqual(await lit('Choose the objects', markers), ['false', 'false', 'false', 'false']);
  await click(get('button', /Restore/));
  await settle(300);
  const eye = (name: string) => get('button', new RegExp(`^${name}( \\(\\d\\))?: (Hide|Show) layer`));
  assert.deepEqual(markers.map(name => eye(name).getAttribute('aria-pressed')), ['true', 'true', 'true', 'true']);
  await click(eye('Polygons'));
  await click(get('button', 'Leave'));
  await click(get('button', /Discard|without saving/i));
  await settle(700);
  assert.deepEqual(await lit('Choose the objects', markers), ['false', 'false', 'false', 'false']);
  assert.deepEqual(await lit('Layers', ['Polygons']), ['true']);
  const { layers, editorLayers } = JSON.parse(localStorage.getItem(key)!);
  assert.deepEqual([layers.showFlags, layers.showPolygons, editorLayers.showFlags, editorLayers.showPolygons], [false, true, true, false]);
});

test('in the editor every layer has one switch, and the bar over the map holds the rest in one list', async t => {
  graphics(t);
  await openApp(t);
  await click(get('button', /Restore/));
  await settle(300);
  const bar = document.querySelector('main')!.firstElementChild!;
  assert.deepEqual(all('button', undefined, bar).map(nameOf), ['View', 'Polygon types', 'Outline', 'Screenshot']);
  for (const name of ['Polygons', 'Back scenery (0)', 'Middle scenery (1)', 'Front scenery (2)', 'Flags', 'Spawn points', 'Bonuses', 'Colliders', 'Bot waypoints']) {
    assert.equal(all('button').filter(one => one.getAttribute('aria-label')?.startsWith(name + ': ') && /(Hide|Show) layer$/.test(nameOf(one))).length, 1, name);
  }
  const stored = () => JSON.parse(localStorage.getItem('soldat-map-studio.ui.v1')!).editorLayers;
  await settle(700);
  const before = stored();
  await click(get('button', 'View'));
  for (const [name, key] of [['Background', 'showBackground'], ['Edges', 'showSmoothEdges'], ['Wireframe', 'showWireframe'], ['Sectors', 'showGrid'], ['Old pictures (BMP)', 'preferClassicBmp'], ['Pixels', 'pixelatedFilter']]) {
    const lit = () => get('menuitem', name).getAttribute('aria-checked');
    assert.equal(lit(), String(before[key]), name);
    await click(get('menuitem', name));
    assert.equal(lit(), String(!before[key]), name);
  }
  await settle(700);
  const after = stored();
  assert.deepEqual(Object.keys(before).filter(key => before[key] !== after[key]).sort(), ['pixelatedFilter', 'preferClassicBmp', 'showBackground', 'showGrid', 'showSmoothEdges', 'showWireframe']);
  await click(get('menuitem', 'Test Snow'));
  await click(get('button', 'View'));
  assert.equal(get('menuitem', 'Test Snow').getAttribute('aria-checked'), 'true');
  await click(get('menuitem', 'Where a soldier can get to'));
  assert.equal(get('menuitem', 'Where a soldier can get to').getAttribute('aria-checked'), 'true');
  await press('Escape');
  await settle(50);
  const legend = document.querySelector<HTMLElement>('main [aria-label="Where a soldier can get to"]')!;
  assert.deepEqual(all('button', undefined, legend).map(nameOf), ['Close', 'From all starts', 'From a point']);
  await click(get('button', 'Close', legend));
  assert.equal(document.querySelector('main [aria-label="Where a soldier can get to"]'), null);

  // One way to the tracer, and the settings of the map while nothing is selected
  await click(get('button', 'Lay an overlay…'));
  get('menuitem', 'Turn a picture into polygons…');
  await press('Escape');
  get('button', 'Atmosphere');
  assert.equal(all('button').filter(one => /^(Map|Poly Fixer)$/.test(nameOf(one))).length, 0);
  const controls = document.querySelectorAll('button,input,select,summary').length;
  assert.ok(controls <= 80, `${controls} controls`);
});

test('a large selection is painted in few strokes, and only where it can be seen', () => {
  const polygons = Array.from({ length: 1200 }, (_, i) => {
    const x = (i % 40) * 30, y = Math.floor(i / 40) * 30;
    return createPolygonFromPoints([{ x, y }, { x: x + 28, y }, { x, y: y + 28 }]);
  });
  const map = { ...triangleMap(), polygons };
  const paint = (selected: number[], bounds: { left: number; right: number; top: number; bottom: number }, tool: EditorToolId = 'uv') => {
    const calls: Record<string, number> = {};
    const ctx = new Proxy({}, { get: (_, key: string) => () => { calls[key] = (calls[key] ?? 0) + 1; }, set: () => true }) as CanvasRenderingContext2D;
    const selection = { ...emptySelection(), polygons: selected };
    renderEditorOverlay(ctx, 1200, 900, map, bounds, {
      activeTool: tool, selection, selectionSummary: computeSelectionSummary(map, selection), gridSize: 16, showEditorGrid: false, cursorWorld: null,
      snapIndicator: null, smartGuides: [], marqueeBox: null, lassoPoints: null, laserPoints: null, laserPreview: [], draftPoints: [], brushRadius: null,
      axis: null, bothHalves: false, validationFocus: null, ghostBounds: null, playtest: null,
    });
    return calls;
  };
  const everything = polygons.map((_, i) => i), whole = { left: 0, right: 1200, top: 0, bottom: 900 };
  const all = paint(everything, whole, 'poly_tri');
  assert.equal(all.closePath, 1200, 'every triangle has its outline');
  assert.ok(all.stroke <= 60 && all.fill <= 60, `${all.stroke} strokes, ${all.fill} fills`);
  assert.equal(paint(everything, { left: 0, right: 59, top: 0, bottom: 29 }, 'poly_tri').closePath, 2, 'the others lie outside the view');
  // One selected polygon still shows with three ticks where it faces
  assert.equal(paint([0], whole, 'poly_tri').lineTo, 2 + 3);
  // With a brush every corner has one square, also where triangles share it
  const shared = { ...map, polygons: [polygons[0], polygons[0], polygons[1]] };
  map.polygons = shared.polygons;
  assert.equal(paint([], whole, 'color_brush').fillRect, 6);
});

test('smooth edges run where no other terrain covers the middle of a side, however the map is cut into cells', () => {
  let seed = 7;
  const random = (below: number) => { seed = (seed * 48271) % 2147483647; return (seed / 2147483647) * below; };
  const inside = (x: number, y: number, [a, b, c]: PmsMapData['polygons'][number]['vertices']) => {
    const side = (p: typeof a, q: typeof a) => (q.x - p.x) * (y - p.y) - (q.y - p.y) * (x - p.x) > 0;
    return side(a, b) === side(b, c) && side(b, c) === side(c, a);
  };
  const build = (SoldatWebGLRenderer.prototype as unknown as {
    buildGeometrySlice(map: PmsMapData, edge: { width: number; height: number }, live: boolean): { edgeBackCount: number; edgeFrontCount: number };
  }).buildGeometrySlice;
  for (const [count, spread, size] of [[1, 100, 80], [300, 900, 120], [300, 40000, 90], [80, 500, 900]]) {
    const polygons = Array.from({ length: count }, () => {
      const x = random(spread) - spread / 2, y = random(spread) - spread / 2;
      return createPolygonFromPoints([{ x, y }, { x: x + size * (0.3 + random(1)), y: y + random(size) }, { x: x + random(size), y: y + size * (0.3 + random(1)) }]);
    });
    let free = 0;
    polygons.forEach(({ vertices: v }, own) => {
      for (const [a, b] of [[v[0], v[1]], [v[1], v[2]], [v[2], v[0]]]) {
        const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
        if (!polygons.some((other, i) => i !== own && inside(x, y, other.vertices))) free++;
      }
    });
    const { edgeBackCount, edgeFrontCount } = build({ ...triangleMap(), polygons }, { width: 90, height: 4 }, true);
    assert.equal((edgeBackCount + edgeFrontCount) / 6, free, `${count} triangles over ${spread}`);
  }
});

test('in the whole program a typed stamp scale counts for the next click, and a locked layer lets go and says so', async t => {
  graphics(t);
  await openApp(t, [{ name: 'plank.png', isVanilla: false }]);
  await click(get('button', /Restore/));
  await settle(300);
  place();
  await press('e');
  await settle(60);
  const scale = [...document.querySelectorAll<HTMLInputElement>('input[inputmode="decimal"]')].find(field => field.closest('div')?.textContent?.includes('Scale X'))!;
  await type(scale, '3');
  await mouse('mousedown', 400, 300, { buttons: 1 });
  await mouse('mouseup', 400, 300, { on: document.body });
  await settle(60);
  const size = () => [...document.querySelectorAll<HTMLInputElement>('input[inputmode="decimal"]')].map(field => field.value).filter(value => value === '300');
  assert.match(document.body.textContent!, /Sceneries \(1\)/);
  assert.ok(size().length > 0, 'three times as large');

  const row = [...document.querySelectorAll('button[title^="Lock layer"]')].find(button => button.parentElement!.parentElement!.textContent!.includes('Middle scenery'))!;
  await click(row);
  await settle(60);
  assert.doesNotMatch(document.body.textContent!, /Sceneries \(1\)/);
  await mouse('mousedown', 600, 300, { buttons: 1 });
  await mouse('mouseup', 600, 300, { on: document.body });
  await settle(60);
  assert.match(all('any').filter(element => element.getAttribute('role') === 'status').map(element => element.textContent).join(' '), /Unlock the layer first: Middle scenery \(1\)\./);
});

test('the text at the pointer names only markers that are shown', async t => {
  graphics(t);
  const map = { ...triangleMap(), spawnpoints: [{ active: true, x: 1000, y: 700, team: 1 }, { active: true, x: 1010, y: 700, team: 5 }] } as PmsMapData;
  const off = { ...DEFAULT_RENDER_LAYERS, showFlags: false, showSpawns: false, showBonuses: false, showColliders: false };
  for (const [layers, expected] of [[off, /Polygon #1/], [{ ...off, showFlags: true }, /Alpha Flag/], [{ ...off, showSpawns: true }, /Alpha Spawn/]] as const) {
    const view = await openLibrary({ mapData: map, layers });
    await moveTo(400, 280);
    assert.match(pane().textContent!, expected);
    await view.close();
  }
});

test('markers on one spot stand side by side in the library and on their exact place in the editor', async t => {
  graphics(t);
  const written = new Map<string, number>(), getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string) {
    const context = getContext.call(this, kind as '2d') as unknown as Record<string, unknown>;
    if (kind === '2d') context.fillText = (text: string, x: number) => { written.set(text, x); };
    return context;
  } as unknown as typeof getContext;
  const map = { ...triangleMap(), spawnpoints: [1, 2].map((team, index) => ({ index, active: true, x: 1000, y: 700, team })) };
  const view = await openLibrary({ mapData: map, layers: { ...DEFAULT_RENDER_LAYERS, showSpawns: true } });
  assert.ok(written.get('A')! < written.get('B')!, JSON.stringify([...written]));
  await view.close();
  written.clear();
  const editor = await openEditor(t);
  await editor.act(() => editor.now.openMapInEditor({ map }));
  await settle(60);
  assert.ok(written.has('A') && written.get('A') === written.get('B'), JSON.stringify([...written]));
});

test('the minimap shows the front scenery whole, however faint it is made on the map', async t => {
  graphics(t);
  const opacities: unknown[] = [];
  (SoldatWebGLRenderer.prototype as unknown as Record<string, unknown>).render = (_view: unknown, layers: { frontSceneryOpacity: number }) => { opacities.push(layers.frontSceneryOpacity); };
  localStorage.setItem('soldat-map-studio.viewport.v1', JSON.stringify({ showMinimap: true }));
  await openLibrary({ layers: { ...DEFAULT_RENDER_LAYERS, frontSceneryOpacity: 0.3 } });
  assert.deepEqual([...new Set(opacities)].sort(), [0.3, 1]);
  assert.equal(opacities.at(-1), 0.3);
});

test('the inspector names the type of a polygon in the chosen language', async t => {
  graphics(t);
  speak({ id: 'pl', name: 'Polski', locale: 'pl-PL', texts: POLISH });
  t.after(() => speak(ENGLISH));
  await openLibrary();
  await mouse('mousedown', 400, 280, { buttons: 1 });
  await mouse('mouseup', 400, 280);
  const { type, name } = { type: POLISH.type, name: polyTypeName(POLY_TYPES[0]) };
  assert.notEqual(name, inEnglish(POLY_TYPES[0].nameKey));
  assert.ok(pane().parentElement!.textContent!.includes(`${type}0 (${name})`), pane().parentElement!.textContent!.slice(0, 400));
});

test('the inspector says how many maps have the scenery picture under the pointer and opens their list', async t => {
  graphics(t);
  const { calls, restore } = serve({ '/api/library/picture-use': { maps: { 'tree.png': 12 } } });
  t.after(restore);
  const scenery = [{ index: 1, filename: 'tree.png', date: 0, usedCount: 1 }], opened: string[] = [];
  const props = [{ index: 0, active: true, style: 1, width: 800, height: 800, x: -400, y: -400, rotation: 0, scaleX: 2, scaleY: 2, alpha: 255, color: { r: 255, g: 255, b: 255, a: 255 }, level: 2 }];
  await openLibrary({ mapData: { ...triangleMap(), scenery, props }, onPicture: (file) => opened.push(file) });
  await mouse('mousedown', 400, 280, { buttons: 1 });
  await mouse('mouseup', 400, 280);
  await settle(20);
  await click(get('button', 'Maps with this picture (12)'));
  assert.deepEqual([opened, calls.filter(({ path }) => path === '/api/library/picture-use').map(({ body }) => body)], [['tree.png'], [{ files: ['tree.png'] }]]);
});

test('a double click fits the map and leaves no inspector over it', async t => {
  graphics(t);
  await openLibrary();
  await click(pane(), { clientX: 400, clientY: 300 });
  await mouse('mousedown', 400, 300, { buttons: 1 });
  await mouse('mouseup', 400, 300);
  assert.match(pane().parentElement!.textContent!, /Objects at/);
  await mouse('dblclick', 400, 300);
  assert.doesNotMatch(pane().parentElement!.textContent!, /Objects at/);
});

test('the 1.7.1 button says that it works, that it found nothing and that it failed', async t => {
  graphics(t);
  let answer: () => unknown = () => new Promise(done => setTimeout(() => done({ issues: [] }), 60));
  const server = serve({ '/api/workshop/fix-analyze/a': () => answer(), '/api/workshop/fix-analyze/b': () => answer() });
  t.after(server.restore);
  const view = await openLibrary({ mapKey: 'a' });
  const chip = () => get('button', /^1\.7\.1 issues/), turnOn = async () => { await click(get('button', 'More')); await click(get('menuitem', '1.7.1 issues')); await press('Escape'); };
  await turnOn();
  assert.match(nameOf(chip()), /…$/);
  await settle(120);
  assert.match(nameOf(chip()), /nothing found$/);
  await click(chip());
  assert.deepEqual(all('button', /^1\.7\.1 issues/), [], 'only while it is on');
  await turnOn();
  await settle(20);
  assert.equal(server.calls.length, 1, 'a result is kept');
  answer = () => Response.json({ error: 'file is locked' }, { status: 500 });
  await view.show({ mapKey: 'b' });
  await settle(20);
  assert.match(nameOf(chip()), /failed$/);
  assert.match(chip().title, /file is locked/);
  answer = () => ({ issues: [] });
  await click(chip());
  await turnOn();
  await settle(20);
  assert.match(nameOf(chip()), /nothing found$/, 'a failure is not kept');
});

test('a panel that fails leaves the map and the list alone and offers to load the page again', async t => {
  graphics(t);
  t.mock.method(console, 'error', () => {});
  const { ErrorBoundary } = await import('../src/client/components/ErrorBoundary');
  const panel = async (reason: string) => {
    const Lost = lazy(() => Promise.reject(new Error(reason)));
    const page = await render(createElement('div', null, 'the list', createElement(ErrorBoundary, { className: 'w-72', children: createElement(Suspense, { fallback: null }, createElement(Lost)) })));
    await settle();
    get('button', 'Reload page');
    const found = [page.box.textContent!, all('button', 'Restore view').length] as const;
    await page.close();
    return found;
  };
  const [broken, restore] = await panel('x is undefined');
  assert.match(broken, /the list.*x is undefined/);
  assert.equal(restore, 1);
  const [outdated, again] = await panel('Failed to fetch dynamically imported module: http://127.0.0.1/assets/a.js');
  assert.match(outdated, /the list.*The program was updated.*older than the program/);
  assert.doesNotMatch(outdated, /assets/);
  assert.equal(again, 0, 'only a new page helps');

  await openApp(t, [], { modeGroups: [null] });
  assert.equal(all('button', 'Reload page').length, 1);
  assert.ok(document.querySelector('main canvas'), 'the map view is there');
  assert.equal(get('button', 'Settings').hasAttribute('disabled'), false);
});

test('the sidebar is drawn again for its own news only, and calls what is current', async () => {
  let drawn = 0;
  const groups = [{ id: 'ctf', name: 'CTF', shortName: 'CTF', isCustom: false, count: 3, prefixes: [], get badgeColor() { drawn++; return '#fff'; } }];
  const none: never[] = [], extra = {}, view = savedSidebar(undefined, {}), called: string[] = [];
  const sidebar = (who: string, more: object = {}) => createElement(PrefixSidebar, {
    totalMaps: 3, customMapsCount: 0, vanillaMapsCount: 3, brokenMapsCount: 0, duplicateMapsCount: 0, incompatibleMapsCount: 0, favoriteMapsCount: 0, userTags: none, onSearchTag() {},
    caseMismatchMapsCount: 0, selectedCount: 0, views: none, modeGroups: groups, sources: none, unavailableSources: none, selectedModeGroupIds: none, selectedPrefixes: none,
    selectedSourceIds: none, onToggleModeGroup: () => { called.push(who); }, onTogglePrefix() {}, onToggleSource() {},
    onClearCategories() {}, onSelectMaps() {}, onOpenPrefixStudio() {}, onOpenCaseTools() {}, statusFilter: 'all', onChangeStatusFilter() {},
    extraFilters: extra, onChangeExtraFilters() {}, aiCategories: none, onToggleAiCategory() {}, works: none, aiMinStars: 0, onChangeAiMinStars() {}, aiRefreshKey: 1, view, onChangeView() {}, ...more,
  } as unknown as Parameters<typeof PrefixSidebar>[0]);
  const page = await render(sidebar('first'));
  const before = drawn;
  assert.ok(before > 0);
  await page.rerender(sidebar('second'));
  assert.equal(drawn, before);
  await click(all('button', /^CTF/)[0]);
  assert.deepEqual(called, ['second']);
  await page.rerender(sidebar('second', { totalMaps: 4 }));
  assert.ok(drawn > before);
});

test('the view can be copied as a picture under More, and the film is told what it shows', async t => {
  graphics(t);
  const copied: Blob[] = [], films: string[] = [], shownView: { current: ShownView | null } = { current: null };
  const { toBlob } = HTMLCanvasElement.prototype;
  HTMLCanvasElement.prototype.toBlob = function (this: HTMLCanvasElement, done) { done(new Blob([`${this.width}x${this.height}`])); };
  Object.defineProperty(globalThis, 'ClipboardItem', { configurable: true, value: class { constructor(readonly parts: Record<string, Promise<Blob>>) {} } });
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: async ([item]: Array<{ parts: Record<string, Promise<Blob>> }>) => { copied.push(await item.parts['image/png']); } } });
  t.after(() => {
    HTMLCanvasElement.prototype.toBlob = toBlob;
    Reflect.deleteProperty(globalThis, 'ClipboardItem');
    Reflect.deleteProperty(navigator, 'clipboard');
  });
  const view = await openLibrary({ shownView, onMakeFilm: () => films.push('film') });
  const more = async (name: string) => { await click(get('button', 'More', get('any', 'Map view'))); await click(get('menuitem', name)); await settle(10); };
  await more('Copy this view as a picture');
  assert.equal(await copied[0].text(), '800x600');
  assert.match(document.querySelector('main [role=status]')!.textContent!, /^Copied \(800 × 600 px\)/);

  // A screen larger than a picture for the clipboard
  document.querySelector<HTMLCanvasElement>('main canvas')!.width = 8192;
  await more('Copy this view as a picture');
  assert.equal(await copied[1].text(), '4096x300');
  assert.match(document.body.textContent!, /made smaller to 4096 × 300 px/);

  await more('Make a short film');
  assert.deepEqual(films, ['film']);
  assert.equal(shownView.current!.map, view.map);
  assert.deepEqual(shownView.current!.bounds, { left: -240, right: 2240, top: -180, bottom: 1680 });
  await view.show({ shownView, mapData: null, mapKey: null });
  assert.equal(shownView.current, null);
});

test('in the whole program the right button opens the list on the map, a drag with it does not, and the brush has a palette of types', async t => {
  graphics(t);
  await openApp(t, []);
  await click(get('button', /Restore/));
  await settle(300);
  place();
  const right = async (from: [number, number], to = from) => {
    await mouse('mousedown', ...from, { button: 2, buttons: 2 });
    await mouse('contextmenu', ...to, { button: 2 });
    await settle(60);
    return all('menuitem').map(nameOf);
  };
  assert.deepEqual(await right([400, 300], [460, 300]), []);
  assert.ok((await right([10, 10])).includes('New collider here'));
  await click(get('menuitem', 'New collider here'));
  await settle(60);
  assert.deepEqual((await right([10, 10])).slice(0, 3), ['DuplicateCtrl+D', 'DeleteDel', 'Select similar objectsCtrl+Shift+A'], 'the new collider lies under the pointer');
  // Its key works with the list open
  await press('Delete');
  await settle(60);
  assert.deepEqual(all('menuitem').map(nameOf), []);
  assert.ok((await right([10, 10])).includes('New collider here'), 'the collider is gone');
  await press('Escape');

  await press('c', { on: document.body });
  await settle(60);
  await click(get('button', 'Polygon types', get('any', 'What the brush changes')));
  assert.equal(all('radio', undefined, get('any', 'Polygon type')).length, 26);
  await click(get('radio', 'Lava'));
  assert.equal(get('radio', 'Lava').getAttribute('aria-checked'), 'true');
  assert.deepEqual(unnamed(), []);
});
