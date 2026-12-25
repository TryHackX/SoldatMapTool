import { all, click, get, render, serve, settle, type } from './dom';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createElement } from 'react';
import { TunnelDock } from '../src/client/editor/components/TunnelComposer';
import { TunnelWorkspaceDock } from '../src/client/editor/components/TunnelWorkspaceDock';
import { EditorSaveModal } from '../src/client/editor/components/EditorSaveModal';
import { decodeProjectFile, encodeProjectFile } from '../src/client/editor/projectFile';
import { tunnelSectionPolygonIndices } from '../src/shared/tunnelProject';
import { prepareMapForSave } from '../src/shared/pmsCompiler';
import { mapOf, openEditor, spawn, triangle } from './openEditor';

const ground = () => mapOf({ polygons: [triangle([-900, 900], [-700, 900], [-800, 1000])], spawnpoints: [spawn(-800, 880)] });

/** The tunnel tool on a map, with its panel as the App shows it. */
async function tunnelTool(t: TestContext, map = ground()) {
  const editor = await openEditor(t, map);
  await editor.tool('climb_tunnel');
  const node = () => {
    const now = editor.now, open = now.snapshot!.map;
    return createElement(TunnelWorkspaceDock, { workspace: now.tunnelWorkspace, map: open, locked: now.locks.polygons, focus: now.focusWorldRect, onFinish: now.finishTunnel,
      children: createElement(TunnelDock, { settings: now.tunnelSettings, setSettings: now.setTunnelSettings, method: now.tunnelMethod, setMethod: now.setTunnelMethod,
        path: now.tunnelPath, setPath: now.setTunnelPath, draft: now.tunnelDraft, onExample: now.useTunnelExample, onApply: now.applyTunnel, locked: now.locks.polygons, contextMap: open, workspace: now.tunnelWorkspace }) });
  };
  const page = await render(node());
  const draw = async (ms = 0) => { await settle(ms); await page.rerender(node()); };
  /** Long enough for a run that starts by itself, and for its answer. */
  const rest = async () => { await draw(450); await draw(80); };
  const press = async (name: string) => { await click(get('button', name)); await draw(); };
  const look = (x: number, y: number) => editor.act(() => { editor.now.viewportBridge.onViewportStatus({ cursorWorld: null, zoom: 1, viewCenter: { x, y }, focusBounds: () => {} }); });
  const route = async () => { await editor.act(() => editor.now.setTunnelPath([{ x: 0, y: 0 }, { x: 300, y: -30 }, { x: 620, y: 20 }])); await draw(); };
  const dirty = () => editor.now.isDirty;
  /** Saves a .pms the way the save window does. */
  const savePms = async () => {
    const before = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ baseName: 'ctf_done', newMapId: 'ctf_done', crc32: 1 }))) as typeof fetch;
    try { await editor.act(() => { void editor.now.saveMapToDisk({ baseName: 'ctf_done', destination: 'soldat_maps' }).catch(() => {}); }); await draw(); }
    finally { globalThis.fetch = before; }
  };
  return { editor, press, look, route, dirty, draw, rest, savePms, width: () => get('slider', 'Tunnel width') as HTMLInputElement };
}

test('undo of the first tunnel setting brings the old value back, and settings alone are nothing unsaved', async t => {
  const { editor, width, draw, dirty } = await tunnelTool(t);
  const first = width().value;
  await type(width(), '180');
  await draw();
  assert.equal(width().value, '180');
  assert.equal(dirty(), false);
  await editor.act(() => editor.now.undo());
  await draw();
  assert.equal(width().value, first);
  assert.equal(editor.now.canUndo, false);
});

test('a drawn tunnel counts as unsaved until Escape clears it', async t => {
  const { editor, route, dirty, draw } = await tunnelTool(t);
  await route();
  assert.equal(dirty(), true);
  await editor.key('Escape');
  await draw();
  assert.equal(editor.now.tunnelPath.length, 0);
  assert.equal(dirty(), false);
});

test('the panel shows the few things needed, the rest opens under More, and nothing measures the library', async t => {
  await tunnelTool(t);
  const asked: string[] = [];
  const server = serve({ '/api/editor/climb-profile': () => { asked.push('profile'); return {}; }, '/api/editor/climb-collections': [] });
  t.after(server.restore);
  assert.deepEqual(all('slider').map(slider => slider.getAttribute('aria-label')), ['Tunnel width']);
  assert.ok(get('button', 'Another version') && get('button', 'Expert') && get('button', 'Glacier'));
  await click(get('button', 'More'));
  assert.ok(get('slider', 'Rock roughness') && get('button', 'Natural cave') && get('button', 'Rolling hills'));
  assert.deepEqual(asked, []);
  await click(get('button', 'More'));
  assert.equal(all('slider').length, 1);
});

test('another version changes the tunnel and undo brings the first one back', async t => {
  const { editor, press, route, draw } = await tunnelTool(t);
  await route();
  const seed = editor.now.tunnelSettings.seed;
  await press('Another version');
  assert.notEqual(editor.now.tunnelSettings.seed, seed);
  await editor.act(() => editor.now.undo());
  await draw();
  assert.equal(editor.now.tunnelSettings.seed, seed);
});

test('an automatic tunnel is added to the open map in the middle of the view and stays editable after saving', async t => {
  const map = ground();
  const { editor, press, look } = await tunnelTool(t, map);
  await press('Automatic route');
  await look(3000, -1200);
  await press('Insert tunnel');
  const now = editor.map, tunnel = now.editorTunnels![0];
  assert.deepEqual(now.polygons[0], map.polygons[0]);
  assert.deepEqual(now.spawnpoints, map.spawnpoints);
  assert.equal(tunnel.method, 'auto');
  const xs = tunnel.restKnots.map(p => p.x), ys = tunnel.restKnots.map(p => p.y);
  assert.ok(Math.abs((Math.min(...xs) + Math.max(...xs)) / 2 - 3000) <= 1 && Math.abs((Math.min(...ys) + Math.max(...ys)) / 2 + 1200) <= 1);
  const opened = decodeProjectFile(encodeProjectFile('ctf_auto', prepareMapForSave(now, { geometryDirty: true })));
  for (let knot = 1; knot < tunnel.knots.length - 1; knot++) {
    assert.deepEqual(tunnelSectionPolygonIndices(opened.map, opened.map.editorTunnels![0], knot), tunnelSectionPolygonIndices(now, tunnel, knot));
  }
  const owned = new Set(tunnel.knots.slice(1, -1).flatMap((_, i) => tunnelSectionPolygonIndices(now, tunnel, i + 1)));
  assert.ok(owned.size > 50 && !owned.has(0));
  await editor.act(() => editor.now.undo());
  assert.equal(editor.map.polygons.length, 1);
});

test('the next tunnel starts with the settings of the last one', async t => {
  const { editor, press, route, width, draw } = await tunnelTool(t);
  await route();
  await type(width(), '150');
  await draw(200);
  await press('Insert tunnel');
  assert.equal(editor.map.editorSketch, undefined);
  await editor.act(() => editor.now.tunnelWorkspace.choose(null));
  await draw();
  assert.equal(width().value, '150');
});

test('a finished tunnel is ordinary terrain: the saved .pms is clean, and undo brings the editing back', async t => {
  const { editor, press, route, dirty, savePms, draw } = await tunnelTool(t);
  await route();
  await press('Insert tunnel');
  await savePms();
  assert.equal(dirty(), true, 'a .pms cannot hold the editing of the tunnel');
  const { polygons } = editor.map;
  await press('Finish tunnel');
  assert.deepEqual(editor.map.polygons, polygons);
  assert.equal(editor.map.editorTunnels?.length ?? 0, 0);
  await savePms();
  assert.equal(dirty(), false);
  await editor.act(() => editor.now.undo());
  await draw();
  assert.equal(editor.map.editorTunnels?.length, 1);
  assert.equal(dirty(), true);
  assert.ok(get('button', 'Finish tunnel'));
});

test('a section edit opens its part, and the map is not saved without it silently', async t => {
  const { editor, press, route, draw } = await tunnelTool(t);
  await route();
  await press('Insert tunnel');
  assert.equal(all('button', 'Rebuild this section').length, 0);
  await editor.act(() => editor.now.tunnelWorkspace.setSection(1, { widthOffset: 6 }));
  await draw();
  assert.ok(get('button', 'Rebuild this section'));
  await assert.rejects(editor.now.saveMapToDisk({ baseName: 'ctf_done', destination: 'soldat_maps' }), /section preview before saving the map/);
  await press('Cancel');
  assert.equal(all('button', 'Rebuild this section').length, 0);
});

test('the save window says that a drawn tunnel is not on the map yet', async t => {
  const { editor, route, press } = await tunnelTool(t);
  const page = () => createElement(EditorSaveModal, { open: true, leaveAfterSave: false, onClose() {}, snapshot: editor.now.snapshot!, onSave: editor.now.saveMapToDisk });
  const warned = async () => { const { box, close } = await render(page()); const text = box.textContent!; await close(); return /not part of the map yet/.test(text); };
  assert.equal(await warned(), false);
  await route();
  assert.equal(await warned(), true);
  await press('Insert tunnel');
  assert.equal(await warned(), false);
});

type Place = { x: number; y: number };
const passed = (ticks: number) => ({ reached: true, progress: 1, ticks, trace: [{ x: 0, y: 0 }, { x: 310, y: -40 }, { x: 620, y: 20 }],
  splits: [{ knotIndex: 1, lastKnotIndex: 1, status: 'complete', ticks, cumulativeTicks: ticks, point: { x: 620, y: 20 } }] });
const stoppedAt = (point: Place) => ({ reached: false, progress: 0.5, reason: 'pilot-stalled', ticks: 90, trace: [{ x: 0, y: 0 }, point],
  splits: [{ knotIndex: 1, lastKnotIndex: 1, status: 'stopped', ticks: 90, cumulativeTicks: 90, point }] });

/** Stands in for the workers. `answer` says what one of them sends back. */
function workers(t: TestContext, answer: (script: string, message: any) => unknown[]) {
  const started: string[] = [];
  const before = globalThis.Worker;
  globalThis.Worker = class {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    ended = false;
    constructor(private url: URL) {}
    postMessage(message: unknown) {
      const script = /(\w+)\.worker/.exec(this.url.href)![1];
      started.push(script);
      setTimeout(() => { for (const data of answer(script, message)) if (!this.ended) this.onmessage?.({ data }); }, 30);
    }
    terminate() { this.ended = true; }
  } as unknown as typeof Worker;
  t.after(() => { globalThis.Worker = before; });
  return started;
}

/** What is drawn on the map: the ends of lines and the middles of circles, in map units. */
function drawnOnMap(editor: Awaited<ReturnType<typeof openEditor>>) {
  const lines: Place[] = [], circles: Place[] = [];
  const pen = new Proxy({} as Record<string, unknown>, { get: (kept, name: string) => kept[name] ?? ((x: number, y: number) => {
    if (name === 'lineTo') lines.push({ x, y: y - 300 });
    if (name === 'arc') circles.push({ x, y: y - 300 });
    return { width: 0, addColorStop() {} };
  }) });
  editor.now.viewportBridge.renderOverlay(pen as unknown as CanvasRenderingContext2D, 800, 600, { left: 0, right: 800, top: -300, bottom: 300 });
  const has = (list: Place[], p: Place) => list.some(q => Math.abs(q.x - p.x) < 0.01 && Math.abs(q.y - p.y) < 0.01);
  return { line: (p: Place) => has(lines, p), circle: (p: Place) => has(circles, p) };
}

test('the soldier runs by himself after a change, his way and his stop are on the map, and a better version is offered', async t => {
  const stop = { x: 333, y: -77 };
  const started = workers(t, () => [stoppedAt(stop)]);
  const { editor, route, rest, press } = await tunnelTool(t);
  await route();
  await rest();
  assert.deepEqual(started, ['tunnelTrial']);
  assert.ok(drawnOnMap(editor).line(stop) && drawnOnMap(editor).circle(stop));
  assert.ok(get('button', 'Find a variant the pilot can finish'));
  await press('Insert tunnel');
  assert.equal(drawnOnMap(editor).line(stop), false, 'the old way is gone until the new run is over');
  await rest();
  assert.ok(drawnOnMap(editor).circle(stop));
  assert.ok(get('button', 'Show stopping point on the map'));
});

test('where a polygon of the map stands in the tunnel, the panel offers to show it and no repair of a jump', async t => {
  const stop = { x: 0, y: 0 };
  workers(t, () => [stoppedAt(stop)]);
  const { editor, route, draw, rest, press } = await tunnelTool(t);
  await route();
  await press('Insert tunnel');
  Object.assign(stop, editor.map.editorTunnels![0].knots[1]);
  await rest();
  assert.ok(get('button', 'Test targeted repairs from start'));
  const own = editor.map.polygons.length, seen: number[] = [];
  await editor.act(() => editor.now.commitMutation('add', { ...editor.map, polygons: [...editor.map.polygons,
    triangle([stop.x - 60, stop.y - 200], [stop.x + 60, stop.y - 200], [stop.x, stop.y + 200])] }));
  await draw();
  await rest();
  assert.equal(editor.map.polygons.length, own + 1);
  assert.equal(all('button', 'Test targeted repairs from start').length, 0);
  assert.match(document.body.textContent!, /Something of the map stands in the way here/);
  await editor.act(() => editor.now.viewportBridge.onViewportStatus({ cursorWorld: null, zoom: 1, viewCenter: { x: 0, y: 0 }, focusBounds: box => { seen.push(box.left, box.right); } }));
  await press('Show it');
  assert.deepEqual(seen, [stop.x - 140, stop.x + 140]);
});

test('a cancelled run does not start again by itself, and another tab of the panel does not end one', async t => {
  const started = workers(t, () => [passed(600)]);
  const { editor, route, rest, press } = await tunnelTool(t);
  await route();
  await press('Insert tunnel');
  await press('Check this section');
  await press('Cancel');
  await rest();
  await editor.act(() => editor.now.setRightTab('history'));
  await rest();
  const reports = editor.now.tunnelWorkspace.fullRun;
  assert.equal(reports.report?.trial.ticks, 600);
  await editor.act(() => { reports.measure(editor.map, editor.map.editorTunnels![0]); });
  await editor.act(() => editor.now.tunnelWorkspace.fullRun.cancel());
  const runs = started.length;
  await rest();
  assert.equal(started.length, runs);
});

test('a tunnel in a locked group is not rebuilt, and its section edit waits', async t => {
  const { editor, press, route, draw } = await tunnelTool(t);
  await route();
  await press('Insert tunnel');
  const { map } = editor;
  await editor.act(() => { editor.now.commitMutation('group', { ...map, polygons: map.polygons.map(poly => ({ ...poly, group: 1 })), editorGroups: [{ id: 1, name: 'Cave', locked: true }] }); });
  await editor.act(() => editor.now.tunnelWorkspace.setSection(1, { widthOffset: 6 }));
  await draw();
  const before = editor.map;
  await press('Rebuild this section');
  assert.equal(editor.map, before);
  assert.equal(editor.said.at(-1), 'Unlock the group first: Cave.');
  await editor.act(() => editor.now.groups.close(1, { locked: false }));
  await draw();
  await press('Rebuild this section');
  assert.notEqual(editor.map.polygons, before.polygons);
  assert.ok(editor.map.polygons.every(({ group }) => group === 1));
});

test('a section edit is compared with the run before it, and applying it keeps the result', async t => {
  let ticks = 625;
  const started = workers(t, () => [passed(ticks)]);
  const { editor, route, draw, rest, press } = await tunnelTool(t);
  await route();
  await press('Insert tunnel');
  await rest();
  ticks = 600;
  await editor.act(() => editor.now.tunnelWorkspace.setSection(1, { widthOffset: 6 }));
  await rest();
  const measured = () => { const { report } = editor.now.tunnelWorkspace.fullRun; return [report?.trial.ticks, report?.reference?.ticks]; };
  assert.deepEqual(measured(), [600, 625]);
  const runs = started.length;
  await press('Rebuild this section');
  await rest();
  assert.deepEqual(measured(), [600, 625]);
  assert.equal(started.length, runs, 'the same terrain is not run again');
  await editor.act(() => editor.now.undo());
  await draw();
  assert.deepEqual(measured(), [625, undefined]);
});

test('the tested repairs stay in the list while one is previewed and after Cancel, and go with an edit', async t => {
  workers(t, script => script === 'tunnelTrial' ? [stoppedAt({ x: 300, y: -30 })] : [
    { report: { kind: 'lower', knot: 1, change: { landingHeight: -12 }, changedPolygons: 4, trial: passed(610) } },
    { report: { kind: 'roof', knot: 1, change: { widthOffset: 18 }, changedPolygons: 4, trial: passed(620) } },
    { done: true }]);
  const { editor, route, draw, rest, press } = await tunnelTool(t);
  await route();
  await press('Insert tunnel');
  await rest();
  await press('Test targeted repairs from start');
  await draw(50);
  const offers = () => all('button', 'Preview');
  assert.equal(offers().length, 2);
  await click(offers()[0]);
  await draw();
  assert.equal(editor.now.tunnelWorkspace.landingHeight, -12);
  assert.equal(offers().length, 2);
  await click(offers()[1]);
  await draw();
  assert.equal(editor.now.tunnelWorkspace.widthOffset, 18);
  await press('Cancel');
  assert.equal(offers().length, 2);
  await click(offers()[1]);
  await draw();
  await press('Apply repair');
  assert.equal(offers().length, 0);
});

test('a tunnel is built after the slider has rested, and only then it can be inserted', async t => {
  const { editor, route, draw, press, width } = await tunnelTool(t);
  await route();
  const first = editor.now.tunnelDraft;
  for (const value of ['140', '150', '160']) await type(width(), value);
  await draw();
  assert.equal(width().value, '160');
  assert.equal(editor.now.tunnelDraft, first);
  assert.equal((get('button', 'Insert tunnel') as HTMLButtonElement).disabled, true);
  await draw(200);
  assert.notEqual(editor.now.tunnelDraft, first);
  await press('Insert tunnel');
  assert.equal(editor.map.editorTunnels![0].settings.clearance, 160);
});
