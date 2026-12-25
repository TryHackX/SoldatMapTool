/** "Decorate the map": the route of the Map AI, what lies over the map in the editor, and the panel. */
import { all, click, get, serve, settle, type } from './dom';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { DrawingGallery } from '../src/server/drawingGallery';
import type { SoldatMapScanner } from '../src/server/soldatScanner';
import { trainingLocked } from '../src/server/trainingCheckpoint';
import type { Decorated, DecorateRequest, MapAiStatus } from '../src/shared/mapgen/api';
import { parsePmsFull, serializePms, type PmsMapData } from '../src/shared/pmsParser';
import { prepareMapForSave } from '../src/shared/pmsCompiler';
import { makeQuadPolys } from '../src/shared/emptyMap';
import { uprightAxis } from '../src/shared/mirrorAxis';
import { DecorateMap } from '../src/client/editor/components/DecorateMap';
import { collectChoices } from '../src/client/editor/choiceHistory';
import { modeOfDocument } from '../src/client/editor/useMapMode';
import { FREE, mapOf, openEditor, picture, spawn } from './openEditor';
import { DRAWS, drawingIn, folder, post, until, withPictures, withRouter } from './mapAiRoutes';

const floor = () => makeQuadPolys(-400, 0, 400, 120, { polyType: 0 });
const ground = (more: Parameters<typeof mapOf>[0] = {}): PmsMapData => mapOf({ polygons: floor(), spawnpoints: [spawn(10, -20, 1)], ...more });
const base64 = (map: PmsMapData) => Buffer.from(serializePms(prepareMapForSave(map))).toString('base64');

/** Answers "decorate" with crates on the floor, and writes down what it was asked for and whether the map was there. */
const DECORATES = "const fs=require('fs'),path=require('path');console.log(JSON.stringify({ready:true,device:'card'}));" +
  "require('readline').createInterface({input:process.stdin}).on('line',line=>{const r=JSON.parse(line);if(r.cmd==='quit')process.exit(0);" +
  "fs.writeFileSync(path.join(__dirname,'asked.json'),JSON.stringify({...r,bytes:r.map&&fs.statSync(r.map.planes).size}));" +
  "if(r.seed===13){console.log(JSON.stringify({id:r.id,error:'This Map AI cannot decorate a map'}));return;}" +
  "const prop=(file,x)=>({file,support:0,at:[x,-10],frame:'world',turn:0,box:[0,1,0,1],opacity:1,scaleX:1,scaleY:1,alpha:255,colour:[255,255,255],level:1,width:32,height:32,collider:[0,0,.5]});" +
  "console.log(JSON.stringify({id:r.id,decoration:{props:[prop('crate.bmp',-200),prop('gone.png',-100),prop('Crate.bmp',200)],colliders:[],kits:[[8,-300,-16],[8,300,-16]]}}));});";

async function pictures(t: TestContext) {
  const dir = folder();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const png = Buffer.alloc(33);
  png.writeUInt32BE(0x89504e47, 0); png.writeUInt32BE(32, 16); png.writeUInt32BE(32, 20);
  fs.writeFileSync(path.join(dir, 'picture.png'), png);
  const { getResolver } = withPictures(dir) as { getResolver: () => { findBestRenderFile: (category: string, name: string) => unknown } };
  return { isIndexReady: () => true, getAllEntries: () => [],
    getResolver: () => ({ findBestRenderFile: (category: string, name: string) => (name === 'gone.png' ? undefined : getResolver().findBestRenderFile(category, name)) }),
  } as unknown as Partial<SoldatMapScanner>;
}

test('the map of the editor is sent to the worker as it is, and what comes back are pieces with pictures of this computer', async t => {
  t.mock.method(console, 'warn', () => {});
  await withRouter(DECORATES, async (base, _started, dir) => {
    const map = ground({ props: [picture(0, -200, 40, 40)] });
    const ask = async (more: Partial<DecorateRequest> = {}) => {
      const answer = await post(base + '/decorate', { requestId: 'request-1', mode: 'ctf', seed: 7, amount: 'much', pmsBase64: base64(map), ...more });
      return { status: answer.status, body: await answer.json() as Decorated & { error?: string } };
    };
    const { status, body } = await ask();
    assert.equal(status, 200, body.error);
    const asked = JSON.parse(fs.readFileSync(path.join(dir, 'asked.json'), 'utf8'));
    assert.deepEqual([asked.cmd, asked.id, asked.mode, asked.seed, asked.amount, asked.room, asked.map.spawns, asked.bytes > 0],
      ['decorate', 'request-1', 'ctf', 7, 'much', 499, [[1, 10, -20]], true]);
    assert.deepEqual(body.bundle.props.map(p => [p.sceneryName, Math.round(p.x + 16)]), [['crate.bmp', -200], ['crate.bmp', 200]]);
    assert.deepEqual([body.bundle.colliders.length, body.owners, body.bundle.spawns.map(s => s.x), body.device], [2, [0, 1], [-300, 300], 'card']);
    assert.equal(trainingLocked(dir), false);
    // The half that is not edited stays out
    const half = (await ask({ mirror: uprightAxis(0) })).body;
    assert.deepEqual([half.bundle.props.map(p => Math.round(p.x + 16)), half.owners, half.bundle.spawns.map(s => s.x)], [[-200], [0], [-300]]);

    for (const wrong of [{ amount: 'all' }, { pmsBase64: 'AAAA' }, { pmsBase64: '' }, { mode: 'chess' }, { seed: -1 }, { mirror: { kind: 'upright', x: null, y: 0 } }])
      assert.equal((await ask(wrong as never)).status, 400, JSON.stringify(wrong));
    const old = await ask({ seed: 13 });
    assert.deepEqual([old.status, old.body.error], [503, 'The installed Map AI has not learned to place scenery. Train it again under Settings → AI training.']);
    const wide = await ask({ pmsBase64: base64(mapOf({ polygons: makeQuadPolys(-15000, -15000, 15000, 15000, { polyType: 0 }) })) });
    assert.deepEqual([wide.status, wide.body.error], [422, 'This map is too large for the Map AI.']);
  }, await pictures(t));
});

test('decorating waits for the drawing the gallery is at and comes before its next one', async t => {
  const both = DRAWS.replace("if(r.cmd==='quit')process.exit(0);", "if(r.cmd==='quit')process.exit(0);if(r.cmd==='decorate'){fs.writeFileSync(path.join(__dirname,'order.txt'),fs.readdirSync(path.join(__dirname,'drawings')).filter(f=>f.endsWith('.json')).length+'');console.log(JSON.stringify({id:r.id,decoration:{props:[],colliders:[],kits:[]}}));return;}")
    .replace('console.log(JSON.stringify({id:r.id,maps}));', 'setTimeout(()=>console.log(JSON.stringify({id:r.id,maps})),300);');
  await withRouter(both, async (base, started, dir) => {
    drawingIn(dir);
    await post(base + '/gallery/order', { modes: ['ctf'], count: 2, layout: 'free' });
    await until(() => fs.existsSync(path.join(dir, 'asked.json')));
    const answer = await post(base + '/decorate', { requestId: 'request-1', mode: 'ctf', seed: 7, amount: 'little', pmsBase64: base64(ground()) });
    assert.equal(answer.status, 200, await answer.clone().text());
    assert.deepEqual([fs.readFileSync(path.join(dir, 'order.txt'), 'utf8'), started()], ['1', 1]);
    await until(async () => (await (await fetch(base + '/gallery')).json()).drawings === 2);
  }, { ...await pictures(t) }, dir => ({ gallery: new DrawingGallery(dir, 20) }));
});

const READY: MapAiStatus = { state: 'ready', model: { created: 'x', maps: 900, rated: 90, modes: { ctf: { maps: 500, liked: 50 }, climb: { maps: 300, liked: 9 }, symmetric: { maps: 100, liked: 9 } } } };
const crate = (x: number, file = 'crate.bmp') => ({ sceneryName: file, width: 32, height: 32, x: x - 16, y: -32, rotation: 0, scaleX: 1, scaleY: 1, alpha: 255, color: { r: 255, g: 255, b: 255, a: 255 }, level: 1 });
const PROPOSED: Decorated = { seconds: 12, device: 'card', owners: [0, 1],
  bundle: { props: [crate(-200), crate(200), crate(-100, 'car.png')], colliders: [{ x: -200, y: -16, radius: 10 }, { x: 200, y: -16, radius: 10 }], spawns: [{ x: 300, y: -16, team: 8 }] } };

/** The editor with the panel, and a Map AI that proposes `PROPOSED`. */
async function decorating(t: TestContext, map: PmsMapData, more: Record<string, unknown> = {}) {
  const editor = await openEditor(t, map, 1, FREE, now => now.decoration.open && createElement(DecorateMap, { decoration: now.decoration, snapshot: now.snapshot! }));
  const server = serve({ '/api/editor/map-ai': READY, '/api/editor/map-ai/progress': null, 'POST /api/editor/map-ai/sources': { sources: [] },
    'POST /api/editor/map-ai/decorate': PROPOSED, '/api/editor/assets': { sceneries: [], textures: [], prefabs: [] }, ...more });
  t.after(server.restore);
  await editor.act(() => editor.now.decorate());
  await settle();
  return { editor, sent: () => server.calls.filter(call => call.path.endsWith('/decorate')).map(call => call.body as DecorateRequest) };
}
const count = (map: PmsMapData) => [map.props.length, map.colliders.length, map.spawnpoints.length];

test('a proposal lies over the map, is thinned by picture and piece by piece, and is taken in one step', async t => {
  const map = ground({ props: [picture(0, -200, 40, 40)] }), { editor, sent } = await decorating(t, map);
  const before = editor.map;
  await click(get('button', 'Propose'));
  assert.deepEqual(count(parsePmsFull(Buffer.from(sent()[0].pmsBase64, 'base64'))), [1, 0, 1]);
  assert.deepEqual([sent()[0].mode, sent()[0].amount, sent()[0].mirror], ['symmetric', 'normal', undefined]);
  // The view shows it, the map does not have it
  assert.equal(editor.map, before);
  assert.deepEqual(count(editor.now.shownMap!), [4, 2, 2]);
  get('button', 'Take what is ticked · 6');

  await click(get('checkbox', /car\.png/));
  await click(get('checkbox', /Grenades and medikits/));
  assert.deepEqual(count(editor.now.shownMap!), [3, 2, 1]);
  // A click takes a single crate out, its collider with it; another one brings both back
  await editor.click(200, -16);
  assert.deepEqual(count(editor.now.shownMap!), [2, 1, 1]);
  assert.equal((get('checkbox', /crate\.bmp/) as HTMLInputElement).indeterminate, true);
  assert.match(get('checkbox', /crate\.bmp/).closest('label')!.textContent!, /1 of 2/);
  await editor.click(200, -16);
  assert.deepEqual(count(editor.now.shownMap!), [3, 2, 1]);
  await editor.click(-200, -16, { altKey: true });
  assert.deepEqual(count(editor.now.shownMap!), [3, 1, 1]);
  assert.deepEqual([editor.selection.props, editor.steps], [[], 0]);
  // Beside the pieces a click means the map
  await editor.click(0, -200);
  assert.deepEqual(editor.selection.props, [0]);

  await click(get('button', 'Take what is ticked · 3'));
  assert.deepEqual([count(editor.map), editor.steps, editor.map.editorGroups], [[3, 1, 1], 1, undefined]);
  assert.deepEqual([editor.selection.props, editor.selection.colliders, editor.selection.polygons], [[1, 2], [0], []]);
  assert.deepEqual([editor.map.polygons, editor.map.props[0], editor.map.texture], [before.polygons, before.props[0], before.texture]);
  assert.equal(editor.now.shownMap, editor.map);
  assert.equal(all('button', 'Propose').length, 0);
  await editor.act(() => editor.now.undo());
  assert.equal(editor.map, before);
});

test('another proposal keeps the earlier one, and an empty one or a refusal says what is wrong', async t => {
  let answer: unknown = PROPOSED;
  const { editor, sent } = await decorating(t, ground(), { 'POST /api/editor/map-ai/decorate': () => answer });
  await type(document.querySelector('select')!, 'climb');
  assert.match(document.body.textContent!, /only a few small things come out/);
  await click(get('button', 'A little'));
  await click(get('button', 'Propose'));
  await click(get('checkbox', /car\.png/));
  answer = { ...PROPOSED, owners: [], bundle: { props: [crate(0, 'bush.png')], colliders: [], spawns: [] } };
  await click(get('button', 'Another proposal'));
  assert.deepEqual(sent().map(({ mode, amount }) => [mode, amount]), [['climb', 'little'], ['climb', 'little']]);
  assert.notEqual(sent()[0].seed, sent()[1].seed);
  assert.deepEqual([count(editor.now.shownMap!), all('checkbox').length], [[1, 0, 1], 1]);
  await click(get('button', 'Earlier proposal'));
  assert.match(document.body.textContent!, /Proposal 1 of 2/);
  assert.deepEqual(count(editor.now.shownMap!), [2, 2, 2]);

  answer = { ...PROPOSED, owners: [], bundle: { props: [], colliders: [], spawns: [] } };
  await click(get('button', 'Another proposal'));
  assert.match(document.querySelector('[role=alert]')!.textContent!, /^Nothing fits on this map now/);
  answer = new Response(JSON.stringify({ error: 'A training run is using the graphics card. Try again when it has finished.' }), { status: 409 });
  await click(get('button', 'Another proposal'));
  assert.match(document.querySelector('[role=alert]')!.textContent!, /^A training run is using/);
  assert.match(document.body.textContent!, /Proposal 1 of 2/);
  // In another tab of the panel nothing of it is on the map; there it is again when he comes back
  await editor.act(() => editor.now.setLeftTab('layers'));
  assert.equal(editor.now.shownMap, editor.map);
  await editor.act(() => editor.now.setLeftTab('assistant'));
  assert.deepEqual(count(editor.now.shownMap!), [2, 2, 2]);
  await editor.act(() => editor.now.openMapInEditor({ map: ground() }));
  assert.equal(editor.now.decoration.proposals, 0);
});

test('what is ticked off while another proposal is drawn stays off', async t => {
  let send!: (answer: unknown) => void;
  let answer: unknown = PROPOSED;
  const { editor } = await decorating(t, ground(), { 'POST /api/editor/map-ai/decorate': () => answer });
  await click(get('button', 'Propose'));
  answer = new Promise(resolve => { send = resolve; });
  await click(get('button', 'Another proposal'));
  await click(get('checkbox', /car\.png/));
  assert.deepEqual(count(editor.now.shownMap!), [2, 2, 2]);
  await editor.act(() => send(PROPOSED));
  await settle();
  assert.match(document.body.textContent!, /Proposal 2 of 2/);
  await click(get('button', 'Earlier proposal'));
  assert.deepEqual(count(editor.now.shownMap!), [2, 2, 2]);
});

test('two quick clicks on a piece leave the group below closed', async t => {
  const { editor } = await decorating(t, ground(), { 'POST /api/editor/map-ai/decorate': { ...PROPOSED, owners: [],
    bundle: { props: [{ ...crate(-200), y: -16 }], colliders: [], spawns: [] } } });
  await editor.select({ polygons: [0, 1] });
  await editor.act(() => editor.now.groups.join());
  await click(get('button', 'Propose'));
  const twice = async (x: number, y: number) => {
    await editor.click(x, y);
    await editor.click(x, y);
    await editor.act(() => { editor.now.viewportBridge.onDoubleClick({ worldX: x, worldY: y, zoom: 1 } as never); });
  };
  // Beside the crate, then on its foot, which stands in the grouped floor
  await twice(0, 40);
  assert.notEqual(editor.now.snapshot!.openGroup, null);
  await editor.act(() => editor.now.groups.leave());
  await twice(-200, 8);
  assert.equal(editor.now.snapshot!.openGroup, null);
  assert.deepEqual(count(editor.now.shownMap!), [1, 0, 1]);
});

test('the category of the map chooses the mode', async t => {
  const { editor } = await decorating(t, ground(), { 'POST /api/editor/map-ai/sources': (body: { ids: string[] }) => ({ sources: body.ids.map(mapId => ({ mapId, mode: 'climb' })) }) });
  await editor.act(() => editor.now.openMapInEditor({ map: ground(), sourceMapId: 'maps/ctf_up.pms', initialBaseName: 'ctf_up' }));
  await editor.act(() => editor.now.decorate());
  await settle();
  assert.equal(document.querySelector('select')!.value, 'climb');
});

test('drawing a part again puts the proposal aside, and decorating brings it back', async t => {
  const { editor } = await decorating(t, ground());
  await click(get('button', 'Propose'));
  await editor.act(() => editor.now.drawPartAgain());
  assert.equal(editor.now.shownMap, editor.map);
  await editor.act(() => editor.now.decorate());
  assert.deepEqual([editor.now.part.open, count(editor.now.shownMap!)], [false, [3, 2, 2]]);
});

test('while both halves are edited, the pieces of the left one stand on both sides', async t => {
  const left: Decorated = { ...PROPOSED, owners: [0], bundle: { props: [crate(-200)], colliders: [PROPOSED.bundle.colliders[0]], spawns: [{ x: -300, y: -16, team: 8 }] } };
  const { editor, sent } = await decorating(t, ground({ spawnpoints: [] }), { 'POST /api/editor/map-ai/decorate': left });
  await editor.act(() => editor.now.setMirror({ ...uprightAxis(0), swapTeams: true }));
  await click(get('button', 'Propose'));
  assert.deepEqual(sent()[0].mirror, { kind: 'upright', x: 0, y: 0 });
  const places = (map: PmsMapData) => [map.props.map(p => p.x + 16 * Math.sign(p.scaleX)), map.colliders.map(c => c.x), map.spawnpoints.map(s => s.x)].map(list => list.sort((a, b) => a - b));
  assert.deepEqual(places(editor.now.shownMap!), [[-200, 200], [-200, 200], [-300, 300]]);
  await editor.click(200, -16);
  assert.deepEqual(places(editor.now.shownMap!), [[], [], [-300, 300]]);
  await editor.click(-200, -16);
  const shown = editor.now.shownMap!;
  await click(get('button', /^Take what is ticked/));
  assert.deepEqual([count(editor.map), places(editor.map), editor.steps], [count(shown), places(shown), 1]);
});

test('a proposal made for both halves stays what is shown when only one is edited later', async t => {
  const { editor } = await decorating(t, ground());
  await click(get('button', 'Propose'));
  await editor.act(() => editor.now.setMirror({ ...uprightAxis(0), swapTeams: false }));
  assert.deepEqual(count(editor.now.shownMap!), [3, 2, 2]);
  await click(get('button', /^Take what is ticked/));
  assert.deepEqual(count(editor.map), [3, 2, 2]);
});

test('a full map, a map without terrain and a locked layer are said before anything is lost', async t => {
  const full = ground({ props: Array.from({ length: 500 }, (_, i) => picture(i, -200, 10, 10)) }), { editor } = await decorating(t, full);
  assert.match(document.body.textContent!, /No scenery fits any more/);
  assert.equal((get('button', 'Propose') as HTMLButtonElement).disabled, true);
  await editor.act(() => editor.now.openMapInEditor({ map: mapOf({}) }));
  await editor.act(() => editor.now.decorate());
  await settle();
  assert.match(document.body.textContent!, /Draw some terrain first/);
  await editor.act(() => editor.now.openMapInEditor({ map: ground({ colliders: Array.from({ length: 128 }, (_, i) => ({ index: i, active: true, x: i, y: 0, radius: 5 })) }) }));
  await editor.act(() => editor.now.decorate());
  await settle();
  assert.match(document.body.textContent!, /sceneries 500, colliders 0, new pictures 499\. Colliders are left out/);
  await click(get('button', 'Propose'));
  await editor.act(() => editor.now.setLocks(now => ({ ...now, sceneryMid: true })));
  await click(get('button', /^Take what is ticked/));
  assert.match(editor.said.at(-1)!, /^Unlock the layer first/);
  assert.equal(editor.now.decoration.proposals, 1);
});

test('without a model the panel says what is missing', async t => {
  await decorating(t, ground(), { '/api/editor/map-ai': { state: 'no-model' } });
  assert.match(document.body.textContent!, /The Map AI has not been trained yet/);
  assert.equal((get('button', 'Propose') as HTMLButtonElement).disabled, true);
});

test('a picture that is never to be used again leaves all proposals, and Undo brings it back', async t => {
  const asked: unknown[] = [];
  const { editor } = await decorating(t, ground(), { 'POST /api/editor/scenery-labels/picture': (body: { barred: boolean }) => {
    asked.push(body);
    return { barred: body.barred, count: 3, undo: ['before'] };
  } });
  await click(get('button', 'Propose'));
  await click(get('button', 'Another proposal'));
  await click(get('button', 'More for car.png'));
  await click(get('menuitem', 'Never use this picture in generated maps'));
  assert.deepEqual(asked, [{ file: 'car.png', barred: true }]);
  assert.deepEqual(count(editor.now.shownMap!), [2, 2, 2]);
  await click(get('button', 'Undo'));
  assert.deepEqual([asked[1], count(editor.now.shownMap!)], [{ file: 'car.png', barred: false, undo: ['before'] }, [3, 2, 2]]);
  await click(get('button', 'Earlier proposal'));
  assert.deepEqual(count(editor.now.shownMap!), [3, 2, 2]);
});

test('lessons from edits learn nothing from what the Map AI placed', async t => {
  const { editor } = await decorating(t, ground({ props: [picture(0, -200, 40, 40)] }));
  await click(get('button', 'Propose'));
  await click(get('button', /^Take what is ticked/));
  const learned = () => collectChoices(editor.now.snapshot!.undoStack, 0, 'ctf').examples;
  assert.deepEqual(learned(), []);
  await editor.select({ props: [0] });
  await editor.act(() => editor.now.handleDeleteSelection());
  assert.deepEqual(learned().map(({ before, after }) => [before?.file, after?.file]), [['plank.png', undefined]]);
});

test('a map is taken for what it was drawn as, or for what its name says', async t => {
  const editor = await openEditor(t, ground()), doc = editor.now.snapshot!;
  const named = (currentBaseName: string, more = {}) => modeOfDocument({ ...doc, currentBaseName, ...more });
  assert.deepEqual(['ctf_ls_hill', 'ctf_cs_office', 'ctf_kz_up', 'kz_up', 'ctf_Craven', 'dm_pit', 'Arena2'].map(name => named(name)),
    ['sniper', 'rscs', 'climb', 'climb', 'ctf', 'symmetric', 'other']);
  assert.equal(named('ctf_Craven', { mapAiMode: 'inf' }), 'inf');
});
