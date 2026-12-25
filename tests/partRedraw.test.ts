/** "Draw a part again": the route of the Map AI, the frame on the map, the proposals in their place, and what is taken. */
import { all, click, get, press, serve, settle } from './dom';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import type { SoldatMapScanner } from '../src/server/soldatScanner';
import { drawnGrounds } from '../src/server/drawnGrounds';
import { trainingLocked } from '../src/server/trainingCheckpoint';
import type { MapAiStatus, PartTaken, Redrawn, RedrawRequest } from '../src/shared/mapgen/api';
import { DRAWN_PLANE_COUNT } from '../src/shared/mapgen/datasetPlanes';
import { rasterFrame } from '../src/shared/mapgen/raster';
import { cutDrawing, partOutline } from '../src/shared/mapgen/redraw';
import { makeQuadPolys } from '../src/shared/emptyMap';
import { uprightAxis } from '../src/shared/mirrorAxis';
import { computeMapBounds, prepareMapForSave } from '../src/shared/pmsCompiler';
import { parsePmsFull, parsePmsSummary, serializePms, type PmsMapData, type PmsPolygon, type PmsWaypoint } from '../src/shared/pmsParser';
import { pointInTriInclusive } from '../src/shared/polygonGeometry';
import { collectChoices } from '../src/client/editor/choiceHistory';
import { PartRedrawBar } from '../src/client/editor/components/PartRedrawBar';
import { DEFAULT_EDITOR_LOCKS } from '../src/client/editor/types';
import { joinPart, lassoFrame, lookAtPart, type JoinJob } from '../src/client/editor/partJoin';
import { drawingOf } from './drawnPlanes';
import { folder, post, withPictures, withRouter } from './mapAiRoutes';
import { FREE, LAYERS, mapOf, openEditor, picture, spawn } from './openEditor';

const quad = (x0: number, y0: number, x1: number, y1: number, polyType = 0) => makeQuadPolys(x0, y0, x1, y1, { polyType });
const bounded = (map: PmsMapData): PmsMapData => ({ ...map, ...computeMapBounds(map) });
/** A floor, and a ledge far above that keeps the air over the floor on the map */
const ground = (more: Parameters<typeof mapOf>[0] = {}) => bounded(mapOf({ polygons: [...quad(-600, 0, 600, 160), ...quad(-600, -400, -500, -380)], spawnpoints: [spawn(10, -20, 1), spawn(-450, -20, 2, 1)], ...more }));
const base64 = (map: PmsMapData) => Buffer.from(serializePms(prepareMapForSave(map))).toString('base64');
const covered = (map: PmsMapData, x: number, y: number) => map.polygons.filter(({ vertices: [a, b, c] }) => pointInTriInclusive(x, y, a, b, c)).length;

/** Answers "redraw" with empty planes, one start and two pictures, and writes down what it was asked for. */
const REDRAWS = "const fs=require('fs'),path=require('path');console.log(JSON.stringify({ready:true,device:'card'}));" +
  "require('readline').createInterface({input:process.stdin}).on('line',line=>{const r=JSON.parse(line);if(r.cmd==='quit')process.exit(0);" +
  "fs.writeFileSync(path.join(__dirname,'asked.json'),line);" +
  "if(r.seed===13){console.log(JSON.stringify({id:r.id,error:'This Map AI cannot draw a part of a map'}));return;}" +
  `const planes=path.join(r.out,'part.planes');fs.writeFileSync(planes,Buffer.alloc(${DRAWN_PLANE_COUNT}*r.map.width*r.map.height,3));` +
  "const prop=file=>({file,support:0,at:[0,-10],frame:'world',turn:0,box:[0,1,0,1],opacity:1,scaleX:1,scaleY:1,alpha:255,colour:[255,255,255],level:1,width:32,height:32});" +
  "console.log(JSON.stringify({id:r.id,maps:[{planes,seed:r.seed,index:0,spawns:r.map.inside,props:[prop('crate.bmp'),prop('gone.png')],colliders:[[0,-50,20]]}]}));});";

test('the part goes to the worker with what lies in it, and only what was drawn around it comes back', async (t) => {
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});
  const dir = folder();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const png = Buffer.alloc(33);
  png.writeUInt32BE(0x89504e47, 0); png.writeUInt32BE(32, 16); png.writeUInt32BE(24, 20);
  fs.writeFileSync(path.join(dir, 'picture.png'), png);
  const { getResolver } = withPictures(dir) as { getResolver: () => { findBestRenderFile: (category: string, name: string) => unknown } };
  const third = ground({ polygons: quad(-300, 0, 300, 120) }), groundIn = (map: PmsMapData) => parsePmsSummary(Buffer.from(base64(map), 'base64')).ground!;
  const scanner = { getMapEntry: () => ({ fullPath: path.join(dir, 'gone.pms'), ground: groundIn(ground({ polygons: quad(-600, 0, 600, 200) })) }), getResolver: () => ({ findBestRenderFile: (category: string, name: string) => (name === 'gone.png' ? undefined : getResolver().findBestRenderFile(category, name)) }) } as unknown as Partial<SoldatMapScanner>;
  await withRouter(REDRAWS, async (base, _started, dir) => {
    const map = ground({ props: [picture(0, -40, 40, 40), picture(50, -40, 40, 40), picture(-500, -40, 40, 40)], spawnpoints: [spawn(10, -20, 1), spawn(30, -20, 5, 1), spawn(-450, -20, 2, 2)] });
    const part: [number, number][] = [[-200, -200], [200, -200], [200, 100], [-200, 100]];
    const ask = async (more: Partial<RedrawRequest> = {}) => {
      const answer = await post(base + '/redraw', { requestId: 'request-1', mode: 'ctf', seed: 7, keep: 0.1, pmsBase64: base64(map), part, stay: { props: [1], spawns: [1] }, ...more });
      return { status: answer.status, body: await answer.json() as Redrawn & { error?: string } };
    };
    const { status, body } = await ask();
    assert.equal(status, 200, body.error);
    const asked = JSON.parse(fs.readFileSync(path.join(dir, 'asked.json'), 'utf8')), frame = rasterFrame(map.polyBounds)!;
    assert.deepEqual([asked.cmd, asked.id, asked.mode, asked.seed, asked.keep, asked.wanted, asked.map.inside, asked.map.spawns.length, asked.map.props.length],
      ['redraw', 'request-1', 'ctf', 7, 0.1, 1, [[1, 10, -20]], 3, 3]);
    assert.deepEqual([body.seed, body.frame, body.device, body.spawns, body.sizes, body.barred], [7, frame, 'card', [[1, 10, -20]], { 'crate.bmp': { width: 32, height: 24 } }, []]);
    const outline = partOutline(part.map(([x, y]) => ({ x, y })), frame), cut = cutDrawing(new Uint8Array(DRAWN_PLANE_COUNT * frame.width * frame.height).fill(3), frame, outline);
    assert.deepEqual([body.window, Buffer.from(body.planes, 'base64').equals(cut.planes)], [cut.window, true]);
    assert.equal(trainingLocked(dir), false);
    // A part of a drawing drawn again leaves a drawing, which no training learns from
    assert.equal(body.drawing, undefined);
    const other = ground({ polygons: quad(-600, 0, 600, 200) }), sent = Buffer.from(base64(other), 'base64');
    const outlines = [part.map(([x, y]) => ({ x, y }))];
    assert.equal((await post(base + '/redraw/taken', { pmsBase64: base64(other), outlines })).status, 204);
    assert.equal(drawnGrounds(dir).size, 0, 'a part of a map of his own makes no drawing of it');
    assert.equal((await post(base + '/redraw/taken', { pmsBase64: base64(other), outlines, drawn: true })).status, 204);
    assert.equal(drawnGrounds(dir).has(parsePmsSummary(sent).ground!), true);
    assert.equal((await ask({ pmsBase64: base64(other) })).body.drawing, true);
    // The file it was opened from is gone: no training may learn from the part all the same.
    assert.equal((await post(base + '/redraw/taken', { pmsBase64: base64(third), outlines, sourceMapId: 'gone', drawn: true })).ok, false);
    assert.ok(drawnGrounds(dir).has(groundIn(third)));
    for (const wrong of [{}, { pmsBase64: base64(other) }, { pmsBase64: base64(other), outlines: [[{ x: 0, y: 'a' }]] }])
      assert.equal((await post(base + '/redraw/taken', wrong)).status, 400);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'runtime')).length <= 1, true);

    for (const wrong of [{ keep: 0.5 }, { part: part.slice(2) }, { part: [[0, 0], [1, 'a'], [2, 2]] }, { stay: undefined }, { stay: { props: [-1], spawns: [] } }, { pmsBase64: 'AAAA' }, { mode: 'chess' }])
      assert.equal((await ask(wrong as never)).status, 400, JSON.stringify(wrong));
    const old = await ask({ seed: 13 });
    assert.deepEqual([old.status, old.body.error], [503, 'The installed Map AI has not learned to place scenery. Train it again under Settings → AI training.']);
    const wide = await ask({ pmsBase64: base64(bounded(mapOf({ polygons: quad(-15000, -15000, 15000, 15000) }))) });
    assert.deepEqual([wide.status, wide.body.error], [422, 'This map is too large for the Map AI.']);
  }, scanner);
});

const READY: MapAiStatus = { state: 'ready', model: { created: 'x', maps: 900, rated: 90, modes: { ctf: { maps: 500, liked: 50 }, rscs: { maps: 300, liked: 9 } } } };

/** What the Map AI answers when it draws the floor and a hill of another height each time. */
function answerTo({ part, pmsBase64, seed }: RedrawRequest, hill = 60 + 20 * (seed % 3), more: Partial<Redrawn> = {}): Redrawn {
  const map = parsePmsFull(Buffer.from(pmsBase64, 'base64')), frame = rasterFrame(map.polyBounds)!, outline = partOutline(part.map(([x, y]) => ({ x, y })), frame);
  const xs = part.map(([x]) => x), middle = (Math.min(...xs) + Math.max(...xs)) / 2;
  const { window, planes } = cutDrawing(drawingOf(bounded({ ...map, polygons: [...quad(-600, 0, 600, 160), ...(hill ? quad(middle - 40, -hill, middle + 40, 2) : [])] }), frame), frame, outline);
  return { seed, seconds: 12, device: 'card', frame, window, planes: Buffer.from(planes).toString('base64'), props: [], colliders: [], spawns: [], sizes: {}, barred: [], ...more };
}
/** The editor with the panel, and a Map AI that draws hills. The joins run as in the worker of the page. */
async function redrawing(t: TestContext, map: PmsMapData, answer: (request: RedrawRequest, signal?: AbortSignal | null) => unknown = (request) => answerTo(request), zoom = 1) {
  const before = globalThis.Worker;
  globalThis.Worker = class {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    over = false;
    postMessage(job: JoinJob) {
      const sent = structuredClone(job);
      setTimeout(() => { if (!this.over) this.onmessage?.({ data: structuredClone(joinPart(sent)) }); }, 1);
    }
    terminate() { this.over = true; }
  } as unknown as typeof Worker;
  t.after(() => { globalThis.Worker = before; });
  const editor = await openEditor(t, map, zoom, FREE, (now) => now.part.open && createElement(PartRedrawBar, { part: now.part }));
  const server = serve({ '/api/editor/map-ai': READY, '/api/editor/map-ai/progress': null, 'POST /api/editor/map-ai/sources': { sources: [] },
    'POST /api/editor/map-ai/redraw/taken': new Response(null, { status: 204 }),
    'POST /api/editor/map-ai/redraw': (request: RedrawRequest, _url: URL, signal?: AbortSignal | null) => answer(request, signal), '/api/editor/assets': { sceneries: [], textures: [], prefabs: [] } });
  t.after(server.restore);
  await editor.act(() => editor.now.drawPartAgain());
  await settle();
  const drawn = async (count: number) => { for (let i = 0; i < 300 && (editor.now.part.proposals.length < count || editor.now.part.job.running); i++) await settle(10); };
  return { editor, drawn, calls: server.calls, text: () => document.body.textContent!, sent: () => server.calls.filter((call) => call.path.endsWith('/redraw')).map((call) => call.body as RedrawRequest) };
}

test('a frame is drawn, moved and stretched, the proposals are shown in their place, and one is taken in one step', async (t) => {
  const map = ground({ props: [picture(-450, -40, 40, 40)] }), { editor, drawn, sent, text } = await redrawing(t, map), before = editor.map;
  assert.equal((get('button', 'Draw three') as HTMLButtonElement).disabled, true);
  await editor.drag([-150, -200], [150, 80]);
  // A click beside it does not throw it away, its middle moves it and a corner stretches it
  await editor.click(400, -300);
  await editor.drag([0, -100], [50, -100]);
  await editor.drag([200, 80], [220, 100]);
  const { frame } = editor.now.part;
  assert.deepEqual([frame!.x, frame!.y, frame!.width, frame!.height], [60, -50, 320, 300]);
  assert.deepEqual([editor.selection.polygons, editor.map], [[], before]);
  await click(get('button', 'Similar'));
  await editor.key('Enter');
  await drawn(3);
  assert.deepEqual(sent().map(({ keep, mode, stay }) => [keep, mode, stay]), Array(3).fill([0.1, 'ctf', { props: [], spawns: [] }]));
  assert.deepEqual([sent()[0].part.length, new Set(sent().map(({ seed }) => seed)).size], [4, 3]);

  // The first one is shown, the map does not have it
  assert.equal(editor.map, before);
  assert.equal(editor.now.part.at, 1);
  assert.equal(covered(editor.now.shownMap!, 63, -30), 1);
  assert.equal(covered(before, 63, -30), 0);
  const seen = [];
  for (const key of ['1', '2', '3', '0']) { await editor.key(key); seen.push(editor.now.shownMap!); }
  assert.deepEqual([new Set(seen).size, seen[3]], [4, before]);
  assert.equal((get('button', 'Take this one') as HTMLButtonElement).disabled, true);
  // Nothing else is edited meanwhile, and the map view gets the press
  await editor.key('Delete');
  await editor.key('v');
  assert.equal(editor.now.viewportBridge.onPointerDown({ worldX: 0, worldY: 0, clientX: 0, clientY: 0, button: 0, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, zoom: 1 }), false);
  await editor.key('9');
  assert.equal(editor.now.part.at, 0);

  await editor.key('2');
  const shown = editor.now.shownMap!;
  await click(get('button', 'Take this one'));
  assert.deepEqual([editor.map, editor.now.shownMap, editor.steps, editor.now.part.open], [shown, shown, 1, false]);
  assert.deepEqual([before.polygons.slice(2).every((p) => editor.map.polygons.includes(p)), editor.map.props], [true, before.props]);
  assert.deepEqual(editor.map.spawnpoints.map((s) => [s.index, s.x]), [[0, -450]]);
  assert.match(editor.said.at(-1)!, /^The part is on the map\. Ctrl\+Z/);
  assert.deepEqual(parsePmsFull(serializePms(prepareMapForSave(editor.map, { geometryDirty: true }))).parseWarnings, []);
  await editor.act(() => editor.now.undo());
  assert.equal(editor.map, before);
  assert.doesNotMatch(text(), /Take this one/);
});

test('three more keep the earlier ones, closing keeps all, and a change of the map puts them aside until it is taken back', async (t) => {
  const { editor, drawn, sent, text } = await redrawing(t, ground());
  await editor.drag([-150, -200], [150, 80]);
  await click(get('button', 'Draw three'));
  await drawn(3);
  await click(get('button', 'Near'));
  await click(get('button', 'Three more'));
  await drawn(6);
  assert.deepEqual([sent().map(({ keep }) => keep), editor.now.part.at, all('button', /^Drawing \d$/).length], [[0, 0, 0, 0.3, 0.3, 0.3], 4, 6]);
  await editor.key('Escape');
  assert.deepEqual([editor.now.part.open, editor.now.shownMap], [false, editor.map]);
  await editor.act(() => editor.now.drawPartAgain());
  await settle();
  await editor.key('5');
  assert.notEqual(editor.now.shownMap, editor.map);

  await editor.act(() => editor.now.updateHeader({ mapName: 'Another name' }));
  assert.equal(editor.now.shownMap, editor.map);
  assert.match(text(), /You changed the map after this was drawn/);
  assert.equal((get('button', 'Take this one') as HTMLButtonElement).disabled, true);
  await editor.key('z', { ctrlKey: true });
  assert.notEqual(editor.now.shownMap, editor.map);
  // The other outlines are made of the same drawing
  const few = editor.now.shownMap!, asked = sent().length, steps = editor.steps;
  await click(get('button', 'Finer outlines'));
  for (let i = 0; i < 100 && editor.now.part.joining; i++) await settle(10);
  assert.ok(editor.now.shownMap !== few && editor.now.shownMap!.polygons.length >= few.polygons.length);
  assert.equal(sent().length, asked);
  // Enter on the setting that was just clicked takes the drawing
  await press('Enter', { on: get('button', 'Finer outlines') });
  assert.deepEqual([editor.steps, editor.now.part.open], [steps + 1, false]);
  await editor.act(() => editor.now.undo());
  await editor.act(() => editor.now.drawPartAgain());
  await editor.drag([-150, -200], [150, 80]);
  await click(get('button', 'Draw three'));
  await drawn(3);
  await click(get('button', 'Another part'));
  assert.deepEqual([editor.now.part.frame, editor.now.part.proposals.length, editor.now.shownMap], [null, 0, editor.map]);
  await editor.drag([-150, -200], [150, 80]);
  await editor.act(() => editor.now.openMapInEditor({ map: ground() }));
  assert.deepEqual([editor.now.part.open, editor.now.part.frame], [false, null]);
});

test('saving the map between the drawing and the taking changes nothing for the proposals', async (t) => {
  const { editor, drawn, text } = await redrawing(t, ground());
  await editor.act(() => editor.now.updateHeader({ mapName: 'Mine' }));
  await editor.drag([-150, -200], [150, 80]);
  await click(get('button', 'Draw three'));
  await drawn(3);
  const saving = serve({ 'POST /api/editor/save': { baseName: 'mine', newMapId: null, crc32: 1 }, '/api/editor/map-ai': READY });
  t.after(saving.restore);
  const before = editor.map, shown = editor.now.shownMap!;
  const save = async () => { await editor.act(() => void editor.now.saveMapToDisk({ baseName: 'mine', destination: 'soldat_maps' })); await settle(20); };
  await save();
  await save();
  assert.notEqual(editor.map, before);
  assert.doesNotMatch(text(), /You changed the map after this was drawn/);
  assert.equal(editor.now.shownMap, shown);
  await editor.key('Escape');
  await editor.act(() => editor.now.drawPartAgain());
  await settle();
  const saved = editor.map, steps = editor.steps;
  await editor.key('Enter');
  assert.deepEqual([editor.map, editor.steps], [shown, steps + 1]);
  await editor.act(() => editor.now.undo());
  assert.equal(editor.map, saved);
});

test('stopping keeps what is there, and a refusal is said', async (t) => {
  let count = 0, refused = false;
  const { editor, drawn, text } = await redrawing(t, ground(), (request, signal) => {
    if (refused) return new Response(JSON.stringify({ error: 'A training run is using the graphics card. Try again when it has finished.' }), { status: 409 });
    if (++count === 1) return answerTo(request);
    return new Promise((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason)));
  });
  await editor.drag([-150, -200], [150, 80]);
  await click(get('button', 'Draw three'));
  for (let i = 0; i < 300 && count < 2; i++) await settle(10);
  assert.match(text(), /Drawing 2 of 3/);
  // The first one can be looked at while the second is drawn
  assert.deepEqual([editor.now.part.at, covered(editor.now.shownMap!, 0, -30)], [1, 1]);
  await click(get('button', 'Stop'));
  assert.deepEqual([editor.now.part.job.running, editor.now.part.proposals.length, editor.now.part.open], [false, 1, true]);
  refused = true;
  await click(get('button', 'Three more'));
  await drawn(1);
  assert.match(document.querySelector('[role=alert]')!.textContent!, /^A training run is using/);
  assert.equal(editor.now.part.proposals.length, 1);
});

test('the lasso outlines a part with few corners, and its key switches to it', async (t) => {
  const { editor, sent, drawn } = await redrawing(t, ground());
  await editor.key('q');
  assert.equal(get('button', 'Freehand').getAttribute('aria-pressed'), 'true');
  const at = (i: number): [number, number] => [180 * Math.cos(i / 20 * Math.PI), -60 + 140 * Math.sin(i / 20 * Math.PI)];
  await editor.down(...at(0));
  for (let i = 1; i < 40; i++) await editor.move(...at(i));
  await editor.up(...at(39));
  const { shape } = editor.now.part.frame!;
  assert.ok(shape.length > 6 && shape.length < 30, String(shape.length));
  await editor.drag([0, -60], [30, -60]);
  assert.ok(Math.abs(editor.now.part.frame!.x - 30) < 8);
  await click(get('button', 'Draw three'));
  await drawn(3);
  assert.equal(sent()[0].part.length, shape.length);
  assert.ok(lassoFrame(Array.from({ length: 5000 }, (_, i) => ({ x: i, y: 40 * (i % 2) }))).shape.length <= 400);
});

test('what stands in the way is said before anything is drawn', async (t) => {
  const map = ground({ props: [picture(0, -40, 40, 40)] }), { editor, text } = await redrawing(t, map);
  const blocked = () => (get('button', 'Draw three') as HTMLButtonElement).disabled;
  await editor.drag([-30, -30], [30, 30]);
  assert.ok(/The frame is too small/.test(text()) && blocked());
  await editor.drag([300, 700], [600, 1000]);
  assert.ok(/The frame lies beside the map/.test(text()) && blocked());
  await editor.drag([-160, -200], [200, 90]);
  assert.equal(blocked(), false);
  await editor.act(() => editor.now.setLocks((now) => ({ ...now, polygons: true })));
  assert.ok(/The polygons are locked/.test(text()) && blocked());
  await editor.act(() => editor.now.setLocks((now) => ({ ...now, polygons: false })));
  await editor.show({ showSceneryMid: false });
  assert.match(text(), /1 hidden thing in this part is drawn again too/);
  await editor.act(() => editor.now.setMirror({ ...uprightAxis(0), swapTeams: true }));
  assert.ok(/the frame has to lie on one half/.test(text()) && blocked());

  const locked = bounded({ ...map, polygons: map.polygons.map((p, i) => (i ? p : { ...p, group: 1 })), editorGroups: [{ id: 1, name: 'Base', locked: true }] });
  await editor.act(() => editor.now.openMapInEditor({ map: locked }));
  await editor.act(() => editor.now.drawPartAgain());
  await settle();
  await editor.drag([-160, -200], [200, 90]);
  assert.ok(/belongs to a locked group\. Unlock it first: Base\./.test(text()) && blocked());
  await editor.act(() => editor.now.openMapInEditor({ map: mapOf({}) }));
  await editor.act(() => editor.now.drawPartAgain());
  await settle();
  await editor.drag([-160, -200], [200, 90]);
  assert.ok(/The map has no terrain yet/.test(text()) && blocked());
});

test('locked scenery and spawn points of the part stay, and a group keeps its cut ground', async (t) => {
  const crate = { file: 'crate.png', support: 0, at: [100, -6], frame: 'world', turn: 0, box: [0, 1, 0, 1], opacity: 1, scaleX: 1, scaleY: 1, alpha: 255, colour: [9, 9, 9], level: 1, width: 20, height: 20 };
  const map = ground({ props: [picture(0, -40, 40, 40), picture(60, -40, 40, 40, { level: 2, index: 1 })] });
  map.polygons = map.polygons.map((p, i) => (i < 2 ? { ...p, group: 4 } : p));
  map.editorGroups = [{ id: 4, name: 'Floor' }];
  map.editorTunnels = [];
  const { editor, sent, drawn } = await redrawing(t, map, (request) => answerTo(request, 60, { props: [crate, { ...crate, level: 2 }] as unknown as Redrawn['props'], sizes: { 'crate.png': { width: 20, height: 20 } }, spawns: [[1, 90, -20]] }));
  await editor.act(() => editor.now.setLocks((now) => ({ ...now, sceneryFront: true, spawns: true })));
  await editor.drag([-150, -200], [150, 80]);
  await click(get('button', 'Draw three'));
  await drawn(3);
  assert.deepEqual(sent()[0].stay, { props: [1], spawns: [0] });
  await click(get('button', 'Take this one'));
  const names = (now: PmsMapData) => now.props.map((p) => [now.scenery[p.style - 1].filename, p.level]);
  assert.deepEqual(names(editor.map), [['plank.png', 2], ['crate.png', 1]]);
  assert.deepEqual([editor.map.props[0].x, editor.map.spawnpoints[0].x], [40, 10]);
  const [cut, fresh] = [editor.map.polygons.filter((p) => p.group === 4), editor.map.polygons.filter((p) => p.group === undefined)];
  assert.ok(cut.length > 2 && fresh.length > 4);
  assert.deepEqual([editor.map.editorGroups, editor.map.editorTunnels], [map.editorGroups, map.editorTunnels]);
  // The lessons of the scenery assistant take none of it for his own choice
  assert.deepEqual(collectChoices(editor.now.snapshot!.undoStack, 0, 'ctf'), { examples: [], skipped: 0 });
});

test('with both halves edited the proposal and the map get it on both sides', async (t) => {
  const { editor, drawn } = await redrawing(t, bounded(mapOf({ polygons: [...quad(-600, 0, 600, 160), ...quad(-600, -400, -500, -380), ...quad(500, -400, 600, -380)], spawnpoints: [spawn(-300, -20, 1), spawn(300, -20, 2, 1)] })),
    (request) => answerTo(request, 60, { spawns: [[1, -380, -20]] }));
  await editor.act(() => editor.now.setMirror({ ...uprightAxis(0), swapTeams: true }));
  await editor.drag([-450, -200], [-150, 80]);
  await click(get('button', 'Draw three'));
  await drawn(3);
  const shown = editor.now.shownMap!;
  for (const x of [-303, 303]) assert.equal(covered(shown, x, -30), 1, String(x));
  await click(get('button', 'Take this one'));
  assert.deepEqual([editor.map, editor.steps, editor.map.spawnpoints.map((s) => [s.team, s.x])], [shown, 1, [[1, -380], [2, 380]]]);
});

test('near the limit of the game it is said how much fits, and a drawing with a hole is not offered', async (t) => {
  const far: PmsPolygon[] = Array.from({ length: 2490 }, (_, i) => quad(-600 + 20 * (i % 60), 200 + 20 * Math.floor(i / 60), -585 + 20 * (i % 60), 215 + 20 * Math.floor(i / 60))).flat();
  const steps = (request: RedrawRequest) => {
    const { frame, window, ...rest } = answerTo(request, 0), map = parsePmsFull(Buffer.from(request.pmsBase64, 'base64'));
    const islands = Array.from({ length: 6 }, (_, i) => quad(-130 + 45 * i, -160 + 40 * (i % 3), -100 + 45 * i, -135 + 40 * (i % 3))).flat();
    const outline = partOutline(request.part.map(([x, y]) => ({ x, y })), frame);
    return { ...rest, frame, window, planes: Buffer.from(cutDrawing(drawingOf(bounded({ ...map, polygons: [...quad(-600, 0, 600, 160), ...islands] }), frame), frame, outline).planes).toString('base64') };
  };
  const { editor, drawn, text } = await redrawing(t, ground({ polygons: [...quad(-600, 0, 600, 160), ...quad(-600, -400, -500, -380), ...far] }), steps);
  await editor.drag([-150, -200], [150, 80]);
  assert.match(text(), /The game allows only 8 more polygons in this part/);
  await click(get('button', 'Draw three'));
  await drawn(3);
  assert.match(text(), /\d+ polygons? of this drawing (is|are) over the limit of the game.*Choose a smaller part/);
  assert.equal(editor.now.shownMap, editor.map);
  assert.equal((get('button', 'Take this one') as HTMLButtonElement).disabled, true);
});

test('a drawing that passes the limit with the pieces around a freehand outline is not offered', () => {
  const far = Array.from({ length: 2440 }, (_, i) => quad(-1200 + 20 * (i % 120), 620 + 20 * Math.floor(i / 120), -1185 + 20 * (i % 120), 635 + 20 * Math.floor(i / 120))).flat();
  const map = bounded(mapOf({ polygons: [...quad(-1200, -600, 1200, 600), ...far] })), frame = rasterFrame(map.polyBounds)!;
  const line = Array.from({ length: 90 }, (_, i) => ({ x: (400 + 40 * (i % 2)) * Math.cos(i / 45 * Math.PI), y: (400 + 40 * (i % 2)) * Math.sin(i / 45 * Math.PI) }));
  const free = Object.fromEntries(Object.keys(DEFAULT_EDITOR_LOCKS).map((layer) => [layer, false])) as unknown as typeof DEFAULT_EDITOR_LOCKS;
  const { outline, locks, room, problem } = lookAtPart(map, lassoFrame(line), free, LAYERS, null);
  assert.equal(problem, undefined);
  const { window, planes } = cutDrawing(drawingOf(map, frame), frame, outline);
  const { polygons, report } = joinPart({ map, outline, locks, room, detail: 'hand', mirror: null,
    drawn: { seed: 1, seconds: 1, device: 'card', frame, window, planes: Buffer.from(planes).toString('base64'), props: [], colliders: [], spawns: [], sizes: {}, barred: [] } });
  // The outline alone cuts the two polygons into more than a hundred
  assert.ok(room < 60 && polygons.length > 4960, `${room} ${polygons.length}`);
  assert.ok(polygons.length <= 5000 || report.unfit! >= polygons.length - 5000, `${polygons.length} ${report.unfit}`);
});

test('bot points that stand in the new ground are told and shown', async (t) => {
  const point = (x: number, y: number, index: number): PmsWaypoint => ({ index: index + 1, active: true, id: index + 1, x, y, left: false, right: false, up: false, down: false, jetpack: false, pathNum: 1, action: 0, connections: [] });
  const map = { ...ground(), waypoints: [point(0, -30, 0), point(120, -30, 1), point(0, 50, 2)] }, { editor, drawn, sent, calls } = await redrawing(t, map, (request) => answerTo(request, 60, { drawing: true }));
  const seen: unknown[] = [];
  await editor.act(() => editor.now.viewportBridge.onViewportStatus({ cursorWorld: null, zoom: 1, viewCenter: { x: 0, y: 0 }, focusBounds: (b) => seen.push(b) }));
  await editor.drag([-150, -200], [150, 80]);
  await click(get('button', 'Draw three'));
  await drawn(3);
  await editor.key('Enter');
  const toast = editor.now.toasts.at(-1)!;
  assert.deepEqual([toast.message, editor.map.waypoints], ['The part is on the map. 1 bot point stands in the new ground now.', map.waypoints]);
  // The ground it was drawn in was a drawing: the server hears what it is now, as the saved file will have it
  const taken = calls.filter((call) => call.path.endsWith('/taken')).map((call) => call.body as PartTaken), told = taken.map(({ pmsBase64 }) => Buffer.from(pmsBase64, 'base64'));
  assert.deepEqual(taken.map(({ outlines, drawn }) => [outlines.map((ring) => ring.map(({ x, y }) => [x, y])), drawn]), [[[sent()[0].part], true]]);
  assert.deepEqual(told.map((pms) => parsePmsSummary(pms).ground), [parsePmsSummary(serializePms(prepareMapForSave(editor.map, { geometryDirty: true }))).ground]);
  await editor.act(() => toast.action!.run());
  assert.deepEqual([editor.selection.waypoints, seen.length], [[0], 1]);
});
