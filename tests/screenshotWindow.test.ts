import { all, click, get, render, serve, settle } from './dom';
import { graphics } from './graphicsCard';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, type ComponentProps } from 'react';
import { ScreenshotModal, type ScreenshotMode } from '../src/client/components/ScreenshotModal';
import { speak } from '../src/client/i18n';
import { filmSize, type ShownView, walkAlong } from '../src/client/renderer/mapFilm';
import { sheetLayout } from '../src/client/renderer/mapSheet';
import { clearSoldatAssetCache } from '../src/client/renderer/assetLoader';
import { drawPictureToCopy, generateFullSizeScreenshot, resolveScreenshotSubfolder } from '../src/client/renderer/FullSizeExporter';
import { SoldatWebGLRenderer } from '../src/client/renderer/SoldatWebGLRenderer';
import { DEFAULT_RENDER_LAYERS, type RenderLayerVisibility } from '../src/client/renderer/types';
import { copyPicture } from '../src/client/utils/copyPicture';
import { setOutlineColor } from '../src/client/utils/outlineColor';
import type { MapCompactEntry } from '../src/shared/apiTypes';
import { folderName } from '../src/shared/folderNames';
import { LanguageStore } from '../src/server/languages';
import { ENGLISH } from '../src/shared/i18n';
import { parsePmsFull } from '../src/shared/pmsParser';
import { BUILTIN_MODE_GROUPS } from '../src/shared/prefixUtils';
import { buildSyntheticPms } from './helpers';

const bytes = buildSyntheticPms({ props: 1 });
const map = parsePmsFull(bytes);
const bounds = (width: number, height: number) => ({ left: 0.5, top: 0.5, right: width + 0.5, bottom: height + 0.5, width, height });
const entry = (id: string, width = 1000, height = 600) => ({ id, baseName: id, prefix: 'ctf_', modeGroupId: 'ctf', modeGroupName: 'Capture the Flag (CTF)',
  polyBounds: bounds(width, height), fullBounds: bounds(width + 500, height), polyWidth: width, polyHeight: height }) as MapCompactEntry;

/** The window on a page with a stand-in for the graphics card; `folder` is what the output folder holds */
async function open(t: TestContext, { maps = [], current = entry('ctf_x'), layers = DEFAULT_RENDER_LAYERS, existing = [], freeBytes = 1e12, routes = {}, data = map, mode = maps.length ? 'batch' : 'single', view = null }: {
  maps?: MapCompactEntry[]; current?: MapCompactEntry; layers?: RenderLayerVisibility; existing?: number[]; freeBytes?: number; routes?: Parameters<typeof serve>[0]; data?: typeof map;
  mode?: ScreenshotMode; view?: ShownView | null } = {}) {
  const card = graphics(t);
  const server = serve({
    '/api/assets': new Response(null, { status: 404 }),
    '/api/screenshots/check': { folder: 'C:\\screens', existing, freeBytes },
    '/api/screenshots/save-direct': (_body: unknown, url: URL) =>
      ({ outputPath: 'C:\\screens\\' + url.searchParams.get('fileName'), fileName: url.searchParams.get('fileName'), sizeBytes: 7, downloadUrl: '/file' }),
    ...Object.fromEntries(maps.map((m) => [`/api/maps/${m.id}/raw`, () => new Response(bytes as BodyInit)])),
    ...routes,
  });
  t.after(() => { server.restore(); clearSoldatAssetCache(); });
  const drawn: RenderLayerVisibility[] = [];
  const real = SoldatWebGLRenderer.prototype.render;
  t.mock.method(SoldatWebGLRenderer.prototype, 'render', function (this: SoldatWebGLRenderer, ...a: Parameters<typeof real>) {
    assert.equal(a[2]?.time, undefined, 'a GIF stands still in a saved picture');
    drawn.push(a[1]);
    real.apply(this, a);
  });
  const props: ComponentProps<typeof ScreenshotModal> = { open: true, initialMode: mode, shownView: { current: view }, onClose() {}, currentMapEntry: current, currentMapData: data,
    currentLayers: layers, batchCount: maps.length, batchSourceLabel: 'filter', onResolveBatchCandidates: async () => maps };
  await render(createElement(ScreenshotModal, props));
  await settle();
  get('dialog', 'Screenshots of maps');
  const asked = (path: string) => server.calls.filter((call) => call.path === path);
  return { card, drawn, asked, saved: () => asked('/api/screenshots/save-direct').map((call) => call.query.get('fileName')), calls: server.calls };
}
const page = () => document.body.textContent!;
const start = () => get('button', /^Make (a|\d+) screenshots?/) as HTMLButtonElement;
const pressed = (name: string) => get('button', name).getAttribute('aria-pressed') === 'true';
/** Waits until nothing runs any more */
async function finished() {
  for (let i = 0; i < 100 && all('button', /^(Stop|Drawing)/).length; i++) await settle(20);
}

test('the folders of the categories keep their names whatever the texts say, and an own category keeps its own', () => {
  const polish = new LanguageStore().get('pl')!;
  const folders = () => Object.fromEntries(BUILTIN_MODE_GROUPS.map((group) =>
    [group.id, resolveScreenshotSubfolder({ subfolderMode: 'mode' }, { prefix: 'ctf_', modeGroupId: group.id, modeGroupName: group.name })]));
  const same = { ctf: 'Capture the Flag (CTF)', rscs: 'RSCS (Counter-Strike)', trenchwars: 'Trenchwars (TW  TTW)', climb: 'Climb  Kreedz  Race',
    inf: 'Infiltration (INF)', htf: 'Hold the Flag (HTF)', dm: 'Deathmatch  TM  PM  RM', hns_zombie: 'Hide & Seek  Zombie  RPG', kb: 'Knife Basketball (KB)' };
  const byPrefix = (prefix: string) => resolveScreenshotSubfolder({ subfolderMode: 'prefix' }, { prefix, modeGroupId: 'ctf', modeGroupName: 'x' });
  const own = () => resolveScreenshotSubfolder({ subfolderMode: 'mode' }, { prefix: 'x_', modeGroupId: 'custom:1', modeGroupName: 'Realistic / Tactical?' });
  assert.deepEqual(folders(), { ...same, sniper: 'Longshot  Sniper', weapon_arena: 'Weapon Arenas (Knife  M79  Saw)', sports_fun: 'Dodgeball  Sports  Fun',
    realistic: 'Realistic  Tactical', other: 'Other  Custom Prefixes' });
  assert.deepEqual([byPrefix('__none__'), byPrefix('_'), byPrefix('ctf_cs_'), own()], ['no_prefix', 'other', 'ctf_cs', 'Realistic  Tactical']);
  try {
    speak({ ...polish, texts: Object.fromEntries(Object.entries(polish.texts).map(([key, words]) => [key, typeof words === 'string' ? 'Reworded' : words])) });
    assert.deepEqual(folders(), { ...same, sniper: 'Longshot  Snajperskie', weapon_arena: 'Areny Broni (Knife  M79  Saw)', sports_fun: 'Dodgeball  Sportowe  Fun',
      realistic: 'Realistic  Taktyczne', other: 'Inne  Niestandardowe Prefixy' });
    assert.deepEqual([byPrefix('__none__'), byPrefix('_'), own()], ['bez_prefixu', 'inne', 'Realistic  Tactical']);
  } finally { speak(ENGLISH); }
  assert.deepEqual([ENGLISH, polish].flatMap((language) => [folderName('packs_by_mode', language), folderName('packs_by_prefix', language)]), ['by_mode', 'by_prefix', 'wg_trybu', 'wg_prefixu']);
  // A language file cannot send the pictures into another folder
  const names = (packs_by_mode: string) => folderName('packs_by_mode', { folders: { packs_by_mode } });
  assert.deepEqual(['nach_Modus', '../..', '..', ' ', 'a/b'].map(names), ['nach_Modus', 'by_mode', 'by_mode', 'by_mode', 'ab']);
});

test('one picture: the window names the size of the file, and a taken name is never replaced', async (t) => {
  const parsed = { ...entry('ctf_x'), polyBounds: map.polyBounds, fullBounds: map.fullBounds };
  const { saved, asked } = await open(t, { current: parsed });
  const [, width, height] = /(\d+) × (\d+) px, about/.exec(page())!;
  assert.equal(Number(width), Math.ceil(map.polyBounds.right + 64) - Math.floor(map.polyBounds.left - 64));
  await click(start());
  await finished();
  assert.match(page(), new RegExp(`ctf_x_100pct\\.png \\(${width} × ${height} px`));
  assert.deepEqual(saved(), ['ctf_x_100pct.png']);
  assert.equal(asked('/api/screenshots/save-direct')[0].query.get('ifExists'), 'number');
  assert.equal(get('link', 'Download').getAttribute('href'), '/file');
});

test('a large picture is drawn in pieces with the same choices, and a lost graphics card saves nothing', async (t) => {
  setOutlineColor({ byType: false, color: '#12ab9f' });
  t.after(() => setOutlineColor({ byType: true, color: '#ffffff' }));
  const wide = parsePmsFull(buildSyntheticPms({ props: 2, propPositions: [{ x: 0, y: 0 }, { x: 5000, y: 0 }] }));
  const { card, asked, calls } = await open(t, { data: wide, current: { ...entry('ctf_x'), polyBounds: wide.polyBounds, fullBounds: wide.fullBounds },
    layers: { ...DEFAULT_RENDER_LAYERS, showOutline: true }, routes: {
      '/api/screenshots/tile-session/start': { sessionId: 'one' },
      '/api/screenshots/tile-session/one/tile': { ok: true },
      '/api/screenshots/tile-session/one/finalize': { outputPath: 'C:\\screens\\ctf_x_100pct-2.png', fileName: 'ctf_x_100pct-2.png', sizeBytes: 9, downloadUrl: '/file' },
      'DELETE /api/screenshots/tile-session/one': { ok: true },
    } });
  await click(get('button', 'Full (+Sceneries)'));
  await click(start());
  await finished();
  assert.equal(asked('/api/screenshots/tile-session/one/tile').length, 3);
  assert.equal((asked('/api/screenshots/tile-session/one/finalize')[0].body as { ifExists: string }).ifExists, 'number');
  assert.ok(card.colours.has('#12ab9f'), 'the outline has the chosen colour');
  assert.match(page(), /ctf_x_100pct-2\.png \(/, 'the name the server gave');
  card.onDraw = () => { if (asked('/api/screenshots/tile-session/one/tile').length === 5) setTimeout(() => { card.lost = true; }); };
  await click(start());
  await finished();
  assert.match(page(), /graphics card stopped/);
  assert.equal(asked('/api/screenshots/tile-session/one/finalize').length, 1);
  assert.equal(calls.at(-1)!.method, 'DELETE');
});

test('the pieces of a large picture cover it once without a gap, and a stopped one leaves nothing on the server', async (t) => {
  graphics(t);
  const tiles: number[][] = [], stop = new AbortController();
  let stopAt = 0;
  const server = serve({
    '/api/assets': new Response(null, { status: 404 }),
    '/api/screenshots/tile-session/start': { sessionId: 'one' },
    '/api/screenshots/tile-session/one/tile': (_body: unknown, url: URL) => {
      tiles.push([Number(url.searchParams.get('left')), Number(url.searchParams.get('top'))]);
      if (tiles.length === stopAt) stop.abort();
      return { ok: true };
    },
    '/api/screenshots/tile-session/one/finalize': { fileName: 'x.png' },
    'DELETE /api/screenshots/tile-session/one': { ok: true },
  });
  t.after(() => { server.restore(); clearSoldatAssetCache(); });
  const views: Array<{ left: number; right: number; top: number; bottom: number; w: number; h: number }> = [];
  t.mock.method(SoldatWebGLRenderer.prototype, 'render', function (this: SoldatWebGLRenderer, world: (typeof views)[0]) {
    views.push({ ...world, w: this.getCanvas().width, h: this.getCanvas().height });
  });
  const make = () => generateFullSizeScreenshot({ ...map, polyBounds: { ...bounds(5000, 3000), left: -100, right: 4900, top: 50, bottom: 3050 } }, 'x', {
    scale: 1, boundsMode: 'poly', paddingPx: 0, format: 'png', layers: DEFAULT_RENDER_LAYERS, includeWatermark: true, subfolderMode: 'none', ifExists: 'number',
  }, { prefix: 'ctf_', modeGroupId: 'ctf', modeGroupName: 'x', signal: stop.signal });
  const { width, height } = await make();
  assert.deepEqual([width, height], [5000, 3000]);
  assert.deepEqual(tiles, [[0, 0], [2048, 0], [4096, 0], [0, 2048], [2048, 2048], [4096, 2048]]);
  assert.deepEqual(views.map(({ w, h }) => [w, h]), [[2048, 2048], [2048, 2048], [904, 2048], [2048, 952], [2048, 952], [904, 952]]);
  views.forEach(({ left, right, top, bottom, w, h }, i) => assert.deepEqual([left, top, right, bottom].map(Math.round),
    [tiles[i][0] - 100, tiles[i][1] + 50, tiles[i][0] - 100 + w, tiles[i][1] + 50 + h]));
  stopAt = tiles.length + 2;
  await assert.rejects(make(), { name: 'AbortError' });
  assert.equal(tiles.length, stopAt);
  assert.equal(server.calls.filter((call) => call.path.endsWith('/finalize')).length, 1);
  assert.equal(server.calls.at(-1)!.method, 'DELETE');
});

test('X-ray and sharp pixels of the preview are named in the window and can be switched off', async (t) => {
  const { drawn } = await open(t, { layers: { ...DEFAULT_RENDER_LAYERS, frontSceneryOpacity: 0.35, pixelatedFilter: true, showSpawns: true } });
  assert.match(page(), /The cover will be see-through \(X-ray\)\. Pixels will have sharp edges\./);
  await click(get('checkbox', 'See-through cover (X-ray)'));
  assert.doesNotMatch(page(), /cover will be/);
  assert.deepEqual([pressed('As in the preview'), pressed('Map only')], [false, false]);
  await click(start());
  await finished();
  await click(get('button', 'Map only'));
  assert.doesNotMatch(page(), /Pixels will/);
  await click(start());
  await finished();
  await click(get('button', 'As in the preview'));
  await click(start());
  await finished();
  assert.deepEqual(drawn.map((l) => [l.frontSceneryOpacity, l.pixelatedFilter, l.showSpawns]), [[1, true, true], [1, false, false], [0.35, true, true]]);
});

test('the folder and the grouping are named by their labels, and nothing can be chosen while pictures are made', async (t) => {
  let done = () => {};
  await open(t, { routes: { '/api/screenshots/save-direct': () => new Promise((answer) => { done = () => answer({ outputPath: 'x', fileName: 'x', sizeBytes: 1 }); }) } });
  assert.equal(get('field', /^Folder to save in/).tagName, 'INPUT');
  assert.equal(get('field', 'Subfolder grouping').tagName, 'SELECT');
  const locked = () => get('button', '200%').closest('fieldset')!.disabled;
  await click(start());
  await settle(50);
  assert.equal(locked(), true);
  assert.equal(get('button', 'Cancel').closest('fieldset'), null, 'the way out stays');
  done();
  await finished();
  assert.equal(locked(), false);
});

test('a picture larger than its file format allows cannot be started', async (t) => {
  const { calls } = await open(t, { current: entry('ctf_long', 16300, 800) });
  assert.equal(start().disabled, false);
  await click(get('button', 'WEBP'));
  assert.match(page(), /is over the limit of 16383 px per side/);
  assert.equal(start().disabled, true);
  await click(get('button', 'PNG'));
  assert.equal(start().disabled, false);
  assert.deepEqual(calls, []);
});

test('a small batch starts at once, asks for all existing pictures in one request and loads only the other maps', async (t) => {
  setOutlineColor({ byType: false, color: '#12ab9f' });
  t.after(() => setOutlineColor({ byType: true, color: '#ffffff' }));
  const maps = ['ctf_a', 'ctf_b', 'ctf_c'].map((id) => entry(id));
  const { card, calls, asked, saved } = await open(t, { maps, existing: [1], layers: { ...DEFAULT_RENDER_LAYERS, showOutline: true } });
  assert.match(page(), /3 pictures, about \d/);
  await click(start());
  await finished();
  assert.equal(all('button', 'Make them').length, 0);
  assert.deepEqual((asked('/api/screenshots/check')[0].body as { files: unknown[] }).files.length, 3);
  assert.equal(asked('/api/screenshots/check').length, 1);
  assert.deepEqual(calls.filter((c) => c.path.endsWith('/raw')).map((c) => c.path), ['/api/maps/ctf_a/raw', '/api/maps/ctf_c/raw']);
  assert.deepEqual(saved(), ['ctf_a_100pct.png', 'ctf_c_100pct.png']);
  assert.equal(asked('/api/screenshots/save-direct')[0].query.get('ifExists'), 'skip');
  assert.equal(card.contexts, 1, 'one graphics context for the whole batch');
  assert.match(page(), /Processed 3 \/ 3 maps \(skipped: 1, errors: 0\)/);
  assert.ok(card.colours.has('#12ab9f'), 'the outline has the chosen colour');
});

test('a batch goes on with a new graphics context after a lost one', async (t) => {
  const { card, saved } = await open(t, { maps: ['ctf_a', 'ctf_b', 'ctf_c'].map((id) => entry(id)) });
  card.onDraw = (context) => { if (context === 1) card.lostContexts.add(context); };
  await click(start());
  await finished();
  assert.deepEqual(saved(), ['ctf_b_100pct.png', 'ctf_c_100pct.png']);
  assert.equal(card.contexts, 2);
  assert.match(page(), /errors: 1/);
});

test('a large batch says how many pictures and how much space before it starts, and offers a smaller size', async (t) => {
  const maps = Array.from({ length: 201 }, (_, i) => entry('ctf_m' + i, 4000, 3000));
  const { calls, saved, asked } = await open(t, { maps, existing: Array.from({ length: 190 }, (_, i) => i), freeBytes: 1e8 });
  await click(start());
  await settle(20);
  assert.match(page(), /This will make 11 pictures, about .*190 pictures exist already.*Free space on that disk: 95\.4 MB.*They do not fit there/);
  assert.equal((get('button', 'Make them') as HTMLButtonElement).disabled, true);
  assert.equal((get('button', /^Make them at 25%/) as HTMLButtonElement).disabled, true, 'all 201 of them at a quarter do not fit either');
  assert.equal(start().disabled, true);
  await click(get('button', 'Cancel'));
  assert.equal(all('button', 'Make them').length, 0);
  assert.deepEqual([saved(), calls.filter((c) => c.path.endsWith('/raw'))], [[], []]);
  assert.equal(localStorage.getItem('soldat-map-studio.screenshot-batch.v1'), null, 'nothing to resume');
  assert.equal(asked('/api/screenshots/check').length, 1);
});

test('more than 200 pictures ask first also when they are small', async (t) => {
  const { saved } = await open(t, { maps: Array.from({ length: 201 }, (_, i) => entry('ctf_m' + i, 10, 10)) });
  await click(start());
  await settle(20);
  assert.equal((get('button', 'Make them') as HTMLButtonElement).disabled, false);
  assert.deepEqual(saved(), []);
});

test('a batch that fails ten times in a row stops, and Resume makes the missing pictures', async (t) => {
  const maps = Array.from({ length: 11 }, (_, i) => entry('ctf_m' + i));
  let broken = true;
  const { saved } = await open(t, { maps, routes: {
    '/api/screenshots/save-direct': (_body: unknown, url: URL) => broken ? Response.json({ error: 'The folder is read-only' }, { status: 500 })
      : { outputPath: 'C:\\screens\\x', fileName: url.searchParams.get('fileName'), sizeBytes: 7 },
    '/api/maps/query-compacts': { items: maps },
  } });
  await click(start());
  await finished();
  assert.match(page(), /Processed 10 \/ 11 maps.*errors: 10.*Stopped after 10 errors in a row\..*The folder is read-only/);
  assert.equal(saved().length, 10);
  broken = false;
  await click(get('button', 'Resume'));
  await finished();
  assert.match(page(), /Processed 11 \/ 11 maps \(skipped: 0, errors: 0\)/);
  assert.equal(saved().length, 21);
  assert.equal(all('button', 'Resume').length, 0);
});

test('Stop keeps what is done, and Resume goes on with the map after it and the same settings', async (t) => {
  const maps = ['ctf_a', 'ctf_b', 'ctf_c'].map((id) => entry(id));
  const stopping = { on: true };
  const { saved } = await open(t, { maps, routes: {
    '/api/screenshots/save-direct': async (_body: unknown, url: URL) => {
      if (stopping.on) { stopping.on = false; all('button', /^Stop/)[0].click(); }
      return { outputPath: 'C:\\screens\\x', fileName: url.searchParams.get('fileName'), sizeBytes: 7 };
    },
    '/api/maps/query-compacts': { items: [...maps].reverse() },
  } });
  await click(get('button', '50%'));
  await click(start());
  await finished();
  assert.match(page(), /Stopped after processing 1 \/ 3 maps|Processed 1 \/ 3 maps/);
  await click(get('button', '100%'));
  await click(get('button', 'Resume'));
  await finished();
  assert.deepEqual(saved(), ['ctf_a_50pct.png', 'ctf_b_50pct.png', 'ctf_c_50pct.png']);
  assert.match(page(), /Processed 3 \/ 3 maps/);
});

test('the answer to the question starts the batch at the chosen size', async (t) => {
  const { saved } = await open(t, { maps: ['ctf_a', 'ctf_b'].map((id) => entry(id, 1000, 600)), freeBytes: 1e6 });
  await click(start());
  await settle(20);
  await click(get('button', /^Make them at 50%/));
  await finished();
  assert.deepEqual(saved(), ['ctf_a_50pct.png', 'ctf_b_50pct.png']);
  assert.equal(pressed('50%'), true);
});

test('maps too large for the file format are counted before a batch and left out of it', async (t) => {
  const { saved } = await open(t, { maps: [entry('ctf_wide', 17000, 10), entry('ctf_a')] });
  await click(get('button', 'WEBP'));
  assert.match(page(), /1 picture, about .*1 map is too large for this file type/);
  await click(start());
  await finished();
  assert.deepEqual(saved(), ['ctf_a_100pct.webp']);
});

/** A clipboard that keeps what is put on it; `refuse` is the browser that does not allow it */
function clipboard(t: TestContext, refuse = false) {
  const copied: Blob[] = [];
  class Item { constructor(readonly parts: Record<string, Promise<Blob>>) {} }
  Object.defineProperty(globalThis, 'ClipboardItem', { value: Item, configurable: true });
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: async ([item]: Item[]) => {
    if (refuse) throw new Error('NotAllowedError');
    copied.push(await item.parts['image/png']);
  } } });
  t.after(() => { Reflect.deleteProperty(globalThis, 'ClipboardItem'); Reflect.deleteProperty(navigator, 'clipboard'); });
  return copied;
}

test('a picture 1920 or 3840 px wide has that width whatever the size of the map, also in a batch', async (t) => {
  const wide = await open(t, { current: { ...entry('ctf_x'), polyBounds: map.polyBounds, fullBounds: map.fullBounds } });
  await click(get('button', '1920 px wide'));
  assert.match(page(), /1920 × \d+ px, about/);
  await click(start());
  await finished();
  assert.match(page(), /ctf_x_1920px\.png \(1920 × \d+ px/);
  assert.deepEqual(wide.saved(), ['ctf_x_1920px.png']);
  await click(get('button', '200%'));
  assert.deepEqual([pressed('200%'), pressed('1920 px wide')], [true, false]);
});

test('a batch in 4K asks before it takes much space, offers only smaller sizes and goes on with that width', async (t) => {
  // In 4K each of these is a picture of about 180 MB; the maps that are read are small
  const maps = Array.from({ length: 13 }, (_, i) => entry('ctf_m' + i, 100, 3500));
  const { saved } = await open(t, { maps });
  await click(get('button', '4K (3840 px wide)'));
  await click(start());
  await settle(20);
  assert.match(page(), /This will make 13 pictures, about 2\.\d GB/);
  assert.deepEqual(all('button', /^Make them at/).map((button) => button.textContent!.slice(0, 16)), ['Make them at 50%', 'Make them at 25%']);
  await click(get('button', 'Make them'));
  await finished();
  assert.deepEqual(saved(), maps.map(({ id }) => id + '_3840px.png'));
  assert.equal(pressed('4K (3840 px wide)'), true);
});

test('the picture just made can be copied, and a large one is copied smaller', async (t) => {
  const copied = clipboard(t);
  const { asked } = await open(t, { current: { ...entry('ctf_x'), polyBounds: map.polyBounds, fullBounds: map.fullBounds } });
  await click(start());
  await finished();
  await click(get('button', 'Copy the picture'));
  await settle(20);
  assert.equal(copied.length, 1);
  assert.match(page(), /Copied \(\d+ × \d+ px\)\. Paste it/);
  assert.equal(asked('/api/screenshots/save-direct').length, 1, 'copying saves nothing');

  const settings = { boundsMode: 'poly', paddingPx: 0, format: 'png', layers: DEFAULT_RENDER_LAYERS, includeWatermark: false, subfolderMode: 'none', ifExists: 'number' } as const;
  const big = { ...map, polyBounds: { ...bounds(5000, 3000), left: 0, right: 5000, top: 0, bottom: 3000 } };
  const { width, height, smaller } = await drawPictureToCopy(big, 'x', { ...settings, scale: 2 });
  assert.deepEqual([width, height, smaller], [4096, 2458, true]);
  assert.match(await copyPicture(drawPictureToCopy(big, 'x', { ...settings, scale: 2 })), /made smaller to 4096 × 2458 px/);
});

test('a copy the browser refuses is said in the window, and the reason of a failed drawing comes first', async (t) => {
  clipboard(t, true);
  await open(t);
  await click(start());
  await finished();
  await click(get('button', 'Copy the picture'));
  await settle(20);
  assert.match(page(), /The browser did not let the picture be copied/);
  await assert.rejects(copyPicture(Promise.reject(new Error('no card'))), /no card/);
});

test('without its background a picture is drawn see-through, only as PNG or WEBP', async (t) => {
  const { drawn } = await open(t);
  const kinds: unknown[] = [], real = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, options?: { alpha: boolean; antialias: boolean }) {
    if (kind === 'webgl2') kinds.push([options?.alpha, options?.antialias]);
    return real.call(this, kind as '2d');
  } as typeof real;
  const box = () => get('checkbox', 'Transparent background') as HTMLInputElement;
  assert.equal(box().checked, false);
  await click(get('button', 'JPG'));
  await click(box());
  assert.deepEqual([box().checked, pressed('PNG')], [true, true], 'a JPG cannot be see-through');
  await click(start());
  await finished();
  await click(get('button', 'JPG'));
  assert.equal(box().checked, false);
  await click(start());
  await finished();
  await click(get('button', 'PNG'));
  await click(box());
  await click(start());
  await finished();
  assert.deepEqual(kinds, [[true, true], [false, true], [false, true]]);
  assert.deepEqual(drawn.map((layers) => layers.showBackground), [false, false, true]);
});

test('one sheet holds the maps of the list with names and stars, and names a map that cannot be drawn', async (t) => {
  const maps = [{ ...entry('ctf_a'), rating: 4.5 }, entry('ctf_broken'), entry('ctf_c')];
  const written: string[] = [];
  const { saved, card } = await open(t, { maps, mode: 'sheet', routes: { '/api/maps/ctf_broken/raw': () => new Response(null, { status: 500 }) } });
  const flat = document.createElement('canvas').getContext('2d')!;
  flat.fillText = (text: string) => { written.push(text); };
  await click(get('checkbox', 'Show my stars beside the names'));
  assert.match(page(), /3 maps, 1316 × 872 px/);
  await click(get('button', 'Make the sheet'));
  for (let i = 0; i < 50 && !all('button', 'Show folder').length; i++) await settle(20);
  assert.deepEqual(written, ['ctf_a', '★ 4.5', 'ctf_broken', 'ctf_c']);
  assert.deepEqual(saved(), ['sheet_3_maps.png']);
  assert.match(page(), /1 map could not be drawn and left an empty place: ctf_broken\./);
  assert.equal(card.contexts, 1, 'one graphics context for the whole sheet');
  assert.equal(all('button', 'Copy the picture').length, 1);
});

test('a sheet that is cancelled saves nothing', async (t) => {
  // Names no other test has read: maps are kept in memory
  const maps = ['ctf_first', 'ctf_second', 'ctf_third'].map((id) => entry(id));
  const { saved, calls } = await open(t, { maps, mode: 'sheet', routes: {
    '/api/maps/ctf_second/raw': () => { all('button', 'Cancel')[0].click(); return new Response(bytes as BodyInit); },
  } });
  await click(get('button', 'Make the sheet'));
  await settle(100);
  assert.deepEqual([saved(), calls.filter((call) => call.path.endsWith('/raw')).length], [[], 2]);
  assert.equal((get('button', 'Make the sheet') as HTMLButtonElement).disabled, false);
  assert.equal(all('button', 'Cancel').length, 0);
});

test('101 maps are too many for a sheet', async (t) => {
  await open(t, { maps: Array.from({ length: 101 }, (_, i) => entry('ctf_m' + i)), mode: 'sheet' });
  assert.match(page(), /101 maps are too many for one sheet\. Tick up to 100/);
  assert.equal((get('button', 'Make the sheet') as HTMLButtonElement).disabled, true);
});

const shown: ShownView = { map, bounds: { left: 0, right: 800, top: 0, bottom: 600 }, layers: DEFAULT_RENDER_LAYERS, weather: null };

test('a browser that cannot record films says so on the button', async (t) => {
  await open(t, { mode: 'film', view: shown });
  assert.equal((get('button', 'This browser cannot record films') as HTMLButtonElement).disabled, true);
  assert.equal(all('button', /^Make (a|\d+) screenshots?/).length, 0);
});

test('a film of the view plays its seconds, is saved as WebM and gives everything back; Cancel saves nothing', async (t) => {
  const recorder = { made: [] as Array<{ type: string; bits: number }>, stopped: 0, tracks: 0 };
  class Recorder {
    static isTypeSupported = (type: string) => type === 'video/webm;codecs=vp8';
    state = 'inactive'; ondataavailable?: (e: { data: Blob }) => void; onstop?: () => void;
    constructor(_stream: unknown, { mimeType, videoBitsPerSecond }: { mimeType: string; videoBitsPerSecond: number }) { recorder.made.push({ type: mimeType, bits: videoBitsPerSecond }); }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; recorder.stopped++; setTimeout(() => { this.ondataavailable?.({ data: new Blob(['film']) }); this.onstop?.(); }); }
  }
  let now = 0, step = 250;
  const frame = globalThis.requestAnimationFrame, forget = globalThis.cancelAnimationFrame;
  Object.assign(HTMLCanvasElement.prototype, { captureStream: () => ({ getTracks: () => [{ stop() { recorder.tracks++; } }] }) });
  Object.assign(globalThis, { MediaRecorder: Recorder, requestAnimationFrame: (next: (now: number) => void) => setTimeout(() => next(now += step), 1), cancelAnimationFrame: clearTimeout });
  t.after(() => {
    Reflect.deleteProperty(HTMLCanvasElement.prototype, 'captureStream');
    Reflect.deleteProperty(globalThis, 'MediaRecorder');
    Object.assign(globalThis, { requestAnimationFrame: frame, cancelAnimationFrame: forget });
  });
  const { saved, asked } = await open(t, { mode: 'film', view: shown, current: entry('ctf_x') });
  const times: Array<number | undefined> = [];
  t.mock.method(SoldatWebGLRenderer.prototype, 'render', (_bounds: unknown, _layers: unknown, options?: { time?: number }) => { times.push(options?.time); });
  await click(get('button', '5 s'));
  assert.match(page(), /1440 × 1080 px, WebM/, 'the shape of the view');
  await click(get('button', 'Record the film'));
  for (let i = 0; i < 100 && !all('button', 'Show folder').length; i++) await settle(20);
  assert.deepEqual(saved(), ['ctf_x_5s.webm']);
  assert.equal(asked('/api/screenshots/save-direct')[0].query.get('ifExists'), 'number');
  assert.deepEqual([times[0], times[1], times.at(-1)], [0, 0.25, 4.75]);
  assert.deepEqual(recorder, { made: [{ type: 'video/webm;codecs=vp8', bits: 8_000_000 }], stopped: 1, tracks: 1 });
  assert.equal(all('button', 'Copy the picture').length, 0);

  step = 1;
  await click(get('button', '20 s'));
  await click(get('button', 'Record the film'));
  await settle(10);
  await click(get('button', 'Cancel'));
  await settle(50);
  assert.deepEqual([saved().length, recorder.stopped, recorder.tracks], [1, 2, 2]);
  assert.ok(recorder.made[1].bits * 20 / 8 < 10e6, '20 seconds stay under 10 MB');

  await click(get('button', 'Record the film'));
  await settle(10);
  Object.defineProperty(document, 'hidden', { value: true, configurable: true });
  t.after(() => { Reflect.deleteProperty(document, 'hidden'); });
  document.dispatchEvent(new Event('visibilitychange'));
  await settle(50);
  assert.match(page(), /The film was stopped because the page was hidden/);
  assert.equal(saved().length, 1);
});

test('the camera walks from end to end, keeps to the players and never leaves the map', () => {
  const spots = (...places: number[][]) => places.map(([x, y]) => ({ active: true, x, y, team: 1 })) as typeof map.spawnpoints;
  const box = (width: number, height: number) => ({ left: 0, top: 0, right: width, bottom: height, width, height });
  const long = walkAlong({ polyBounds: box(4000, 2000), spawnpoints: spots([200, 1700], [3800, 300]) }, 20);
  assert.deepEqual([long(0).left, long(1).right], [0, 4000]);
  assert.deepEqual([long(0), long(1)].map((b) => Math.round(b.bottom - b.top)), [720, 720]);
  assert.ok(long(0).bottom > 1900 && long(1).top < 100, 'down where the first spawn is, up where the last one is');
  for (let i = 0; i <= 20; i++) {
    const { top, bottom } = long(i / 20);
    assert.ok(top >= -1e-6 && bottom <= 2000 + 1e-6);
    if (i) assert.ok(Math.abs(top - long((i - 1) / 20).top) < 360, 'no jump');
  }
  const tower = walkAlong({ polyBounds: box(1000, 15000), spawnpoints: [] }, 10);
  assert.deepEqual([Math.round(tower(0).top), Math.round(tower(1).bottom), (tower(0).left + tower(0).right) / 2], [0, 15000, 500]);
  assert.ok(tower(0).bottom > 3000, 'a very high map is seen from farther away');
  const small = walkAlong({ polyBounds: box(600, 400), spawnpoints: [] }, 5);
  assert.deepEqual(small(0), small(1), 'a small map is seen whole');
  assert.deepEqual([filmSize(long(0)), filmSize({ left: 0, right: 333, top: 0, bottom: 999 })], [{ width: 1920, height: 1080 }, { width: 360, height: 1080 }]);
});

test('a sheet is never wider or higher than a picture that can be copied whole', () => {
  for (let count = 1; count <= 100; count++) {
    const sheet = sheetLayout(count), last = sheet.at(count - 1);
    assert.ok(sheet.width <= 4096 && sheet.height <= 4096 && sheet.columns * sheet.rows >= count && sheet.w >= 390, `${count}`);
    assert.ok(last.x + sheet.w < sheet.width && last.y + sheet.h < sheet.height);
  }
});
