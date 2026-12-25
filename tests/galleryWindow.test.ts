import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { click, get, press, render, serve, settle, type, unnamed } from './dom';
import { graphics } from './graphicsCard';
import { createElement } from 'react';
import { EditorNewMapModal } from '../src/client/editor/components/EditorNewMapModal';
import { LibraryTopBar } from '../src/client/components/LibraryTopBar';
import { galleryWanted } from '../src/client/utils/gallery';
import { createEmptyMap } from '../src/shared/emptyMap';
import type { GalleryDrawing, GalleryState } from '../src/shared/mapgen/api';
import { createPolygonFromPoints } from '../src/shared/pmsCompiler';
import type { DrawingCheck } from '../src/shared/mapgen/drawingCheck';
import { parsePmsFull, serializePms, type PmsWaypoint } from '../src/shared/pmsParser';

const drawing = (n: number, patch: Partial<GalleryDrawing> = {}): GalleryDrawing => ({ id: 'gallery-' + n + '-0', at: `2026-12-25T0${9 - n}:00:00Z`, seed: n, seconds: 40, device: 'card', detail: 'normal',
  picture: true, layoutOf: 'ctf_ash', request: { requestId: 'gallery-' + n, mode: 'ctf', seed: n, layout: 'library' }, ...patch });
const file = Buffer.from(serializePms({ ...createEmptyMap(), polygons: [createPolygonFromPoints([{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 0, y: 100 }], { polyType: 0 })] })).toString('base64');
const report = { polygons: 1, props: 0, scenery: 0, starts: 1, flags: 2, light: 1.6 };

const part = (name: string) => document.querySelector(`[aria-label="${name}"]`)!;

/** The gallery as the server would keep it, with three drawings of which the second has stars */
async function open(t: TestContext, { state = {}, unsaved = false, names = [] as string[], checks = {}, waypoints = [] as PmsWaypoint[] }: { state?: Partial<GalleryState>; unsaved?: boolean; names?: string[]; checks?: Record<number, DrawingCheck>; waypoints?: PmsWaypoint[] } = {}) {
  graphics(t);
  const drawings = [drawing(1), drawing(2, { stars: 4 }), drawing(3)], said: string[] = [], opened: Array<{ initialBaseName: string; drawing?: string }> = [], saved: string[] = [], points: number[] = [];
  for (const d of drawings) d.check = checks[d.seed];
  let now: GalleryState = { total: 0, done: 0, paused: false, bytes: 5e6, most: 2 * 1024 ** 3, drawings: 3, unrated: 2, change: 1, ...state };
  const does = (what: string, work: (body: any) => void) => ({ ['POST /api/editor/map-ai/gallery/' + what]: (body: any) => {
    said.push(what + ' ' + JSON.stringify(body)); work(body); now = { ...now, change: now.change + 1 }; return now; } });
  const find = (id: string) => drawings.find((d) => d.id === id)!;
  const { restore } = serve({
    '/api/editor/map-ai': { state: 'ready', model: { created: 'x', modes: { ctf: { maps: 900, liked: 90 }, climb: { maps: 800, liked: 80 } }, maps: 1700, rated: 170 } },
    '/api/editor/map-ai/drawings': { drawings: [] }, '/api/editor/versions': { files: [] },
    '/api/editor/map-ai/gallery': () => now,
    '/api/editor/map-ai/gallery/drawings': () => ({ drawings: structuredClone(drawings), change: now.change, scores: [{ of: 'mode', name: 'ctf', rated: 1, average: 4, good: 1 },
      { of: 'layout', name: 'ctf_ash', mode: 'ctf', rated: 1, average: 4, good: 1 }, { of: 'model', name: '2026-12-20T20:00:00Z', rated: 1, average: 4, good: 1 }] }),
    ...does('order', ({ count }) => { now = { ...now, total: count, done: 0, now: { mode: 'ctf' } }; }),
    ...does('pause', ({ paused }) => { now = { ...now, paused }; }), ...does('clear', () => { now = { ...now, total: 0, done: 0 }; }),
    ...does('room', () => {}), ...does('more', () => {}), ...does('empty', () => {}),
    ...does('rate', ({ id, stars }) => { find(id).stars = stars || undefined; }),
    ...does('delete', ({ ids, deleted }) => { for (const id of ids) find(id).deleted = deleted ? 'x' : undefined; }),
    ...Object.fromEntries(drawings.flatMap(({ id, seed }) => [['POST /api/editor/map-ai/drawings/' + id + '/check', checks[seed] ? { check: checks[seed], waypoints } : null], ['POST /api/editor/map-ai/drawings/' + id + '/map', { pmsBase64: file, report, detail: 'normal' }],
      ['POST /api/editor/map-ai/drawings/' + id + '/opened', new Response(null, { status: 204 })]])),
    'POST /api/editor/scenery-corrections/draft': new Response(null, { status: 204 }),
    'POST /api/editor/save': ({ baseName, drawing, pmsBase64 }: any) => {
      if (names.includes(baseName)) return Response.json({ error: 'There is one.' }, { status: 409 });
      saved.push(baseName + ' of ' + drawing);
      points.push(parsePmsFull(Buffer.from(pmsBase64, 'base64')).waypoints.length);
      return { baseName, meta: undefined };
    },
  });
  t.after(restore);
  galleryWanted.now = true;
  let closed = 0;
  const laid: unknown[][] = [];
  await render(createElement(EditorNewMapModal, { open: true, onClose: () => { closed++; }, availableTextures: [], hasUnsavedChanges: unsaved, onSaveFirst() {}, mapOpen: unsaved,
    onUseAsOverlay: async ({ map, initialBaseName, mapAiMode, drawing }, wish) => {
      laid.push([initialBaseName, mapAiMode, drawing, map.polygons.length, wish]);
      if (laid.length === 1) throw new Error('No room on the card');
      return laid.length > 2;
    },
    onCreateMap: ({ initialBaseName, drawing }) => { opened.push({ initialBaseName, drawing }); } }));
  await settle(20);
  return { said, opened, saved, points, laid, closed: () => closed, names: () => [...document.querySelectorAll('[role=group][aria-label*="· Seed"]')].filter((tile) => !tile.getAttribute('aria-label')!.startsWith('Stars')).map((tile) => tile.getAttribute('aria-label')) };
}

test('an order names modes, number and settings, and the work can be paused and dropped', async (t) => {
  const page = await open(t);
  const draw = () => get('button', /^Draw \d+ maps?$/) as HTMLButtonElement;
  assert.ok(draw().disabled, 'no mode is chosen yet');
  await click(get('button', 'CTF · Capture the Flag'));
  await click(get('button', 'Climb'));
  await type(get('field', 'Number of maps'), '201');
  assert.ok(draw().disabled);
  await type(get('field', 'Number of maps'), '40');
  assert.match(document.body.textContent!, /about 27 minutes/);
  await click(draw());
  assert.deepEqual(page.said, ['order {"modes":["ctf","climb"],"count":40,"layout":"library","layoutDetail":"normal","detail":"normal"}']);
  assert.match(part('What the gallery is doing').textContent!, /0 of 40 maps drawn.*Drawing CTF/);
  await click(get('button', 'Pause'));
  await click(get('button', 'Go on'));
  await click(get('button', 'Do not draw the 40 left'));
  assert.deepEqual(page.said.slice(1), ['pause {"paused":true}', 'pause {"paused":false}', 'clear {}']);
  assert.equal(document.querySelector('[aria-label="What the gallery is doing"]'), null);
  assert.deepEqual(unnamed(), []);
});

test('on the sheet keys give stars and throw out, every step can be taken back, and nothing moves', async (t) => {
  const page = await open(t);
  assert.match(part('Which settings draw well').textContent!, /No training learns from them/);
  await click(get('button', 'Rate 2 drawings'));
  assert.deepEqual(page.names(), ['CTF · Capture the Flag · Seed 1', 'CTF · Capture the Flag · Seed 3']);
  await press('4', { code: 'Digit4' });
  await press('ArrowRight');
  await press('Delete');
  await settle(20);
  assert.deepEqual(page.said, ['rate {"id":"gallery-1-0","stars":4}', 'delete {"ids":["gallery-3-0"],"deleted":true}']);
  await settle(450);
  assert.deepEqual(page.names(), ['CTF · Capture the Flag · Seed 1'], 'the rated one stays, the other place says that it is in the bin');
  await press('Backspace');
  await press('Backspace');
  await settle(20);
  assert.deepEqual(page.said.slice(2), ['delete {"ids":["gallery-3-0"],"deleted":false}', 'rate {"id":"gallery-1-0","stars":0}']);
  assert.equal(page.names().length, 2);
  await press('x', { code: 'KeyX' });
  assert.equal(page.said.length, 4, 'X means nothing here');
  await type(get('field', 'Show'), 'all');
  assert.equal(page.names().length, 3);
  assert.deepEqual(unnamed(), []);
  await press('Escape');
  assert.equal(page.names().length, 0);
  assert.equal(page.closed(), 0, 'the New map window is still open');
});

test('a drawing is saved under a free name, opened in the editor and drawn again in other ways', async (t) => {
  const page = await open(t, { names: ['ctf_ai_1'] });
  await click(get('button', 'Rate 2 drawings'));
  await press(' ');
  await settle(20);
  const large = () => get('dialog', 'Drawing of the gallery');
  assert.match(large().textContent!, /Colours made 60% lighter/);
  await click(get('button', 'Save to the library'));
  await click(get('button', 'Save', large()));
  await settle();
  assert.match(large().querySelector('[role=alert]')!.textContent!, /ctf_ai_1 is already there/);
  await type(get('field', 'File name (without .pms)', large()), 'ctf_Mine');
  await click(get('button', 'Save', large()));
  await settle();
  assert.deepEqual(page.saved, ['ctf_Mine of gallery-1-0']);
  await click(get('button', /More like this/, large()));
  await click(get('menuitem', /Only small changes/));
  assert.deepEqual(page.said, ['more {"id":"gallery-1-0","use":"near","count":4}']);
  await click(get('button', 'Open in the editor'));
  assert.deepEqual(page.opened, [{ initialBaseName: 'ctf_ai_1', drawing: 'gallery-1-0' }]);
  assert.equal(page.closed(), 1);
});

test('a sign on the picture says whether all flags can be reached, a filter shows those, and a drawing is saved with its paths for bots', async (t) => {
  const point = { index: 1, active: true, id: 1, x: 10, y: 0, left: false, right: true, up: false, down: false, jetpack: false, pathNum: 1, action: 0, connections: [] };
  const bad = { detail: 'normal' as const, problems: [{ what: 'take' as const, team: 1 as const, flag: 6 as const, x: 5, y: 5 }], points: 0 }, good = { detail: 'normal' as const, problems: [], points: 1 };
  const page = await open(t, { checks: { 1: bad, 2: good, 3: { ...good, detail: 'low' } }, waypoints: [point] });
  await click(get('button', 'All (3)'));
  assert.deepEqual([...document.querySelectorAll('[role=img][title*="flag"]')].map((sign) => sign.getAttribute('title')), ['Alpha cannot reach the flag of Bravo', 'All flags can be reached'],
    'the third was checked with another number of polygons');
  await type(get('field', 'Show'), 'flags');
  assert.deepEqual(page.names(), ['CTF · Capture the Flag · Seed 2']);
  get('dialog', 'Gallery of drawings').focus();
  await press(' ');
  await settle(20);
  assert.match(get('dialog', 'Drawing of the gallery').textContent!, /Paths for bots with 1 point.*All flags can be reached/);
  await click(get('button', 'Save to the library'));
  await click(get('button', 'Save', get('dialog', 'Drawing of the gallery')));
  await settle();
  assert.deepEqual(page.points, [1]);
});

test('a map with unsaved changes in the editor is asked about before a drawing takes its place', async (t) => {
  const page = await open(t, { unsaved: true });
  await click(get('button', 'Rate 2 drawings'));
  await press(' ');
  await settle(20);
  await click(get('button', 'Open in the editor'));
  assert.equal(page.opened.length, 0);
  await click(get('button', 'Go back'));
  await click(get('button', 'Open in the editor'));
  await click(get('button', 'Discard changes and open'));
  assert.equal(page.opened.length, 1);
});

test('the bar on top shows the gallery at work, with why it waits and a button to pause it', async (t) => {
  let now: Partial<GalleryState> = { total: 40, done: 12, paused: false, now: { mode: 'ctf' } };
  const { restore, calls } = serve({ '/api/editor/map-ai/gallery': () => now, 'POST /api/editor/map-ai/gallery/pause': () => (now = { ...now, now: undefined, paused: true }) });
  t.after(restore);
  let asked = 0;
  const nothing = () => {};
  await render(createElement(LibraryTopBar, { meta: null, scanning: false, panels: { sidebar: true, inspector: true }, listShown: false, onTogglePanel: nothing, onToggleList: nothing, onNewMap: nothing,
    onGallery: () => { asked++; }, onAddMaps: nothing, onCleanUp: nothing, onRefresh: nothing, wrong: 0, onSettings: nothing, onFindCommand: nothing }));
  await settle();
  const button = get('button', 'Gallery of drawings, 12 of 40 maps drawn');
  assert.equal(button.textContent, '12/40');
  await click(button);
  assert.equal(asked, 1);
  await click(get('button', 'Pause the gallery'));
  assert.equal(calls.at(-1)?.path, '/api/editor/map-ai/gallery/pause');
  assert.ok(get('button', 'Go on with the gallery'));
  assert.match(get('button', /^Gallery of drawings/).title, /Paused/);
});

test('a drawing becomes an overlay over the open map without a question, and over a new one after it', async (t) => {
  const page = await open(t, { unsaved: true });
  await click(get('button', 'Rate 2 drawings'));
  await press(' ');
  await settle(20);
  const choose = async (group: string) => {
    await click(get('button', 'Use as an overlay', get('dialog', 'Drawing of the gallery')));
    await click(get('menuitem', 'Only the picture', document.querySelector(`[role=group][aria-label^="${group}"]`)!));
    await settle(20);
  };
  await choose('Over the open map');
  assert.deepEqual(page.laid, [['ctf_ai_1', 'ctf', undefined, 1, { marks: false, here: true }]]);
  assert.match(get('dialog', 'Drawing of the gallery').textContent!, /No room on the card/);
  await choose('Over the open map');
  assert.equal(page.closed(), 0, 'he did not want the other overlay replaced');
  await choose('A new empty map');
  assert.equal(page.laid.length, 2, 'the map in the editor has changes nobody saved');
  await click(get('button', 'Discard changes and open'));
  await settle(20);
  assert.deepEqual([page.laid.length, page.laid[2][4], page.closed(), page.opened], [3, { marks: false, here: false }, 1, []]);
});
