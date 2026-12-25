import { all, click, get, press, render, serve, settle, type } from './dom';
import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement, type FC } from 'react';
import { EditorLeftDock } from '../src/client/editor/components/EditorLeftDock';
import { EditorRightDock } from '../src/client/editor/components/EditorRightDock';
import { computePropQuadCenter, computeSelectionSummary, EditorDocument, emptySelection, translateSelection, type StepName } from '../src/client/editor/EditorDocument';
import { DEFAULT_BRUSH_SETTINGS, DEFAULT_EDITOR_LOCKS, DEFAULT_EDITOR_SNAP, DEFAULT_PLACEMENT_SETTINGS, type EditorPlacementDefaults } from '../src/client/editor/types';
import { setMapAssetSource } from '../src/client/renderer/mapAssetSource';
import { DEFAULT_RENDER_LAYERS } from '../src/client/renderer/types';
import { createEmptyMap } from '../src/shared/emptyMap';
import type { PmsMapData, PmsProp } from '../src/shared/pmsParser';
import { createPolygonFromPoints } from '../src/shared/pmsCompiler';

const white = { r: 255, g: 255, b: 255, a: 255 };
const plank = (x: number): PmsProp => ({ index: 0, active: true, style: 1, width: 40, height: 20, x, y: 0, rotation: 0, scaleX: 1, scaleY: 1, alpha: 255, color: white, level: 1 });

/** An open map with one selected scenery, and a list of pictures that counts how often its names are read. */
function openDocument() {
  const map = { ...createEmptyMap(), scenery: [{ index: 1, filename: 'plank.bmp', date: 0, usedCount: 1 }], props: [plank(0), plank(200)] };
  const document = new EditorDocument({ map });
  document.setSelection({ ...emptySelection(), props: [0] });
  const reads = { count: 0 };
  const picture = (name: string) => ({ isVanilla: false, get name() { reads.count++; return name; } });
  const catalog = { textures: [], prefabs: [], sceneries: ['plank.bmp', 'plank.png', 'tree.bmp', 'wall.png'].map(picture) };
  const drag = () => {
    const { map: now, selection } = document.getSnapshot();
    document.commit({ label: 'move_selection', nextMap: translateSelection(now, selection, 5, 0), transactionId: 'obj_move_1' });
  };
  return { document, catalog, reads, drag };
}

function propertiesDock(open: EditorDocument, more: Record<string, unknown>) {
  const snapshot = open.getSnapshot();
  return createElement(EditorRightDock as unknown as FC<Record<string, unknown>>, {
    activeTab: 'properties', snapshot, activeTool: 'scenery', selectionSummary: computeSelectionSummary(snapshot.map, snapshot.selection),
    brush: DEFAULT_BRUSH_SETTINGS, placement: DEFAULT_PLACEMENT_SETTINGS, assetCatalog: null, texDims: { w: 128, h: 128 }, sceneryPreviewDims: { w: 64, h: 64 },
    preferClassicBmp: false, validationIssues: [], groups: {}, getViewCenter: () => null, weldSharedVertices: true, playtest: null, playtestTeam: 1, playtestCarryingFlag: false, ...more,
  });
}

test('the names of the scenery pictures are offered in both fields and are not listed again at every step of a drag', async () => {
  const { document: open, catalog, reads, drag } = openDocument();
  const dock = () => propertiesDock(open, { assetCatalog: catalog });
  const page = await render(dock());
  const fields = [...document.querySelectorAll('input[list="sms-editor-sceneries"]')];
  assert.equal(fields.length, 2, 'the stamp and the selected scenery');
  const offered = () => [...document.querySelectorAll('datalist#sms-editor-sceneries option')].map(option => option.getAttribute('value'));
  assert.deepEqual(offered(), ['plank.bmp', 'plank.png', 'tree.bmp', 'wall.png']);
  reads.count = 0;
  for (let step = 0; step < 5; step++) { drag(); await page.rerender(dock()); }
  assert.equal(reads.count, 0);
  assert.equal(offered().length, 4);
});

/** The Inspector on a map: what a field or button commits is in the map right away. */
async function openInspector(parts: Partial<PmsMapData>, selection: Partial<ReturnType<typeof emptySelection>>, more: Record<string, unknown> = {}) {
  const open = new EditorDocument({ map: { ...createEmptyMap(), spawnpoints: [], scenery: [{ index: 1, filename: 'plank.bmp', date: 0, usedCount: 2 }], ...parts } });
  open.setSelection({ ...emptySelection(), ...selection });
  let page!: Awaited<ReturnType<typeof render>>;
  const dock = () => propertiesDock(open, { activeTool: 'select', onCommitMutation: (label: StepName, nextMap: PmsMapData, nextSelection: ReturnType<typeof emptySelection>, transactionId: string) => {
    open.commit({ label, nextMap, nextSelection, transactionId });
  }, ...more });
  page = await render(dock());
  const after = async (work: Promise<unknown>) => { await work; await page.rerender(dock()); };
  return { get map() { return open.getSnapshot().map; }, get steps() { return open.getSnapshot().undoStack.length; }, after,
    write: async (field: Element, text: string) => { await type(field, text); await after(press('Enter', { on: field })); },
    select: async (next: Partial<ReturnType<typeof emptySelection>>) => { open.setSelection({ ...emptySelection(), ...next }); await page.rerender(dock()); },
    tool: (activeTool: string) => page.rerender(propertiesDock(open, { ...more, activeTool })) };
}
const field = (name: string | RegExp) => get('field', name) as HTMLInputElement;

test('values in which the selected sceneries differ are shown as mixed, and a typed value goes to all of them', async () => {
  const inspector = await openInspector({ scenery: ['plank.bmp', 'tree.bmp'].map((filename, i) => ({ index: i + 1, filename, date: 0, usedCount: 1 })),
    props: [plank(0), { ...plank(100), style: 2, alpha: 100, rotation: 1, scaleX: 2, level: 2 }] }, { props: [0, 1] });
  const picture = document.querySelector<HTMLInputElement>('input[list="sms-editor-sceneries"]')!;
  const fields = [picture, field('Rotation (°)'), field('Opacity')];
  for (const one of fields) assert.deepEqual([one.value, one.placeholder], ['', 'mixed']);
  assert.equal(all('field').filter(one => (one as HTMLInputElement).placeholder === 'mixed').length, 4, 'and the size in percent');
  assert.ok(['Back (0)', 'Middle (1)', 'Front (2)'].every(name => !get('button', name).className.includes('cyan')), 'no layer is the layer of both');
  // Leaving a field without typing changes nothing
  for (const one of fields) await inspector.after(press('Enter', { on: one }));
  assert.equal(inspector.steps, 0);
  // The value of the first one is a value like any other
  await inspector.write(picture, 'plank.bmp');
  await inspector.write(field('Rotation (°)'), '0');
  await inspector.write(field('Opacity'), '255');
  assert.deepEqual(inspector.map.props.map(p => [p.style, Math.abs(p.rotation), p.alpha]), [[1, 0, 255], [1, 0, 255]]);
  assert.equal(field('Opacity').value, '255');
});

test('vertices of different opacity are shown as mixed', async () => {
  const corner = (x: number, y: number, a: number) => ({ x, y, color: { ...white, a } });
  const triangle = createPolygonFromPoints([corner(0, 0, 255), corner(60, 0, 255), corner(0, 60, 255)]);
  const faded = { ...triangle, vertices: triangle.vertices.map((v, i) => ({ ...v, color: { ...v.color, a: i ? 255 : 90 } })) as typeof triangle.vertices };
  const inspector = await openInspector({ polygons: [faded] }, { polygons: [0] });
  const mixed = () => (all('field') as HTMLInputElement[]).filter(one => one.placeholder === 'mixed');
  assert.equal(mixed().length, 1);
  await inspector.write(mixed()[0], '90');
  assert.deepEqual(inspector.map.polygons[0].vertices.map(v => v.color.a), [90, 90, 90]);
  assert.equal(mixed().length, 0);
});

test('a scenery turned by 315 degrees stands at -45 on the slider and in the field, and stays as it is stored', async () => {
  const inspector = await openInspector({ props: [{ ...plank(0), rotation: (-315 * Math.PI) / 180 }] }, { props: [0] });
  const slider = get('slider', 'Rotation (°)') as HTMLInputElement;
  assert.deepEqual([slider.value, field('Rotation (°)').value], ['-45', '-45']);
  await inspector.after(press('Enter', { on: field('Rotation (°)') }));
  assert.equal(inspector.steps, 0);
  await inspector.after(type(slider, '-44'));
  assert.equal(Math.round((-inspector.map.props[0].rotation * 180) / Math.PI), -44);
});

test('each kind of flip says what it does: what one sees, or the picture in its place', async () => {
  const tilted = { ...plank(0), rotation: (-30 * Math.PI) / 180 };
  const degrees = (p: PmsProp) => Math.round((-p.rotation * 180) / Math.PI);
  const seen = await openInspector({ props: [tilted] }, { props: [0] });
  await seen.after(click(get('button', 'Flip what is selected left to right')));
  assert.deepEqual([seen.map.props[0].scaleX, degrees(seen.map.props[0])], [-1, -30]);
  document.body.replaceChildren();
  const own = await openInspector({ props: [tilted, { ...plank(300), rotation: 1 }] }, { props: [0, 1] });
  await click(get('button', 'Mirror the image itself'));
  await own.after(click(get('button', 'Left to right')));
  assert.deepEqual(own.map.props.map(p => p.scaleX), [-1, -1]);
  assert.deepEqual(own.map.props.map(degrees), [30, -57]);
  const middle = (p: PmsProp) => { const c = computePropQuadCenter(p); return [c.x, c.y].map(Math.round); };
  assert.deepEqual(own.map.props.map(middle), [tilted, { ...plank(300), rotation: 1 }].map(middle), 'in its place');
});

test('a colour comes back from the bottom of the saturation and brightness sliders', async () => {
  const blue = { r: 59, g: 130, b: 246, a: 255 };
  const inspector = await openInspector({ props: [{ ...plank(0), color: blue }, { ...plank(200), color: { r: 90, g: 90, b: 90, a: 255 } }] }, { props: [0] });
  // Hue, saturation, brightness: the three sliders with a colour of their own, named by the text beside them
  const slider = (name: string) => (all('slider') as HTMLInputElement[]).find(one => one.previousElementSibling?.textContent === name)!;
  const slide = async (name: string, ...values: number[]) => {
    await press('ArrowLeft', { on: slider(name) });
    for (const value of values) { await inspector.after(type(slider(name), String(value))); assert.equal(slider(name).value, String(value), 'the handle stays where it is put'); }
  };
  const colour = () => { const { r, g, b } = inspector.map.props[0].color; return [r, g, b]; };
  await slide('Saturation', 40, 0, 40, 76);
  colour().forEach((part, i) => assert.ok(Math.abs(part - [59, 130, 246][i]) <= 2, `${colour()}`));
  await slide('Brightness', 5, 0, 50, 96);
  colour().forEach((part, i) => assert.ok(Math.abs(part - [59, 130, 246][i]) <= 2, `${colour()}`));
});

test('one drag of a colour slider is one undo step also after a rest, colours picked apart are steps of their own', async t => {
  const inspector = await openInspector({ props: [{ ...plank(0), color: { r: 59, g: 130, b: 246, a: 255 } }] }, { props: [0] });
  let rest = 0;
  const start = Date.now();
  t.mock.method(Date, 'now', () => start + rest);
  const hue = () => (all('slider') as HTMLInputElement[]).find(one => one.previousElementSibling?.textContent === 'Hue')!;
  await press('ArrowLeft', { on: hue() });
  await inspector.after(type(hue(), '100'));
  rest = 5000;
  await inspector.after(type(hue(), '140'));
  assert.equal(inspector.steps, 1);
  const picker = () => document.querySelector<HTMLInputElement>('input[type="color"][title="Pick a colour"]')!;
  await inspector.after(act(async () => { picker().focus(); }));
  for (const [wait, colour, steps] of [[6000, '#ff0000', 2], [6500, '#ff2000', 2], [12000, '#00ff00', 3]] as const) {
    rest = wait;
    await inspector.after(type(picker(), colour));
    assert.equal(inspector.steps, steps, colour);
  }
});

test('the Inspector begins with what is selected, and what is rarely needed stays closed', async () => {
  const triangle = createPolygonFromPoints([{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 0, y: 60 }]);
  let asked: string[] = [];
  const more = { onDuplicate: () => asked.push('duplicate'), onDelete: () => asked.push('delete') };
  const inspector = await openInspector({ polygons: [triangle] }, { polygons: [0] }, more);
  const headings = () => [...document.querySelectorAll('.uppercase')].map(one => one.textContent);
  const closed = ['Colour gradient', 'Texture and corner order', 'Terrain effects'];
  assert.deepEqual(headings(), ['Polygons (1)', 'Place and alignment', ...closed]);
  const order = ['Polygon type (0–25)', 'Colour and opacity of the corners', 'Bring to front'].map(name => document.body.innerHTML.indexOf(name.replace('&', '&amp;')));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  for (const name of closed) assert.equal(get('button', name).getAttribute('aria-expanded'), 'false');
  await click(get('button', 'Duplicate'));
  await click(get('button', 'Delete'));
  assert.deepEqual(asked, ['duplicate', 'delete']);

  // An open part is still open for the next polygon
  await click(get('button', 'Terrain effects'));
  get('button', 'Extrude');
  await inspector.select({});
  assert.deepEqual(headings(), ['Map settings', 'Atmosphere'], 'nothing is selected');
  await inspector.select({ polygons: [0] });
  get('button', 'Extrude');
  assert.equal(all('button', 'Island or rock').length, 0, 'the island has nothing to do with the selected polygon');
  await inspector.tool('poly_tri');
  get('button', 'Island or rock');
});

test('the haze counts the sceneries it changes', async () => {
  await openInspector({ props: [0, 1, 1, 2, 2, 2].map((level, i) => ({ ...plank(i * 50), level })) }, {});
  await click(get('button', 'Atmosphere'));
  const button = () => get('button', /^Apply haze/) as HTMLButtonElement;
  assert.equal(button().textContent, 'Apply haze to 3 sceneries');
  const slider = (name: string) => (all('slider') as HTMLInputElement[]).find(one => one.previousElementSibling?.textContent === name)!;
  await type(slider('Front (2)'), '10');
  assert.equal(button().textContent, 'Apply haze to 6 sceneries');
  for (const name of ['Back (0)', 'Middle (1)', 'Front (2)']) await type(slider(name), '0');
  assert.equal(button().disabled, true);
});

test('a spawn has one pair of position fields, which keeps it in the usable range, and shows a type the game does not know', async () => {
  const spawn = { index: 0, active: true, x: 100, y: 50, team: 22 };
  const inspector = await openInspector({ spawnpoints: [spawn] }, { spawns: [0] });
  assert.equal(all('field', 'X').length, 1);
  const kind = [...document.querySelectorAll('select')].find(select => [...select.options].some(option => option.textContent === 'Type 22'))!;
  assert.equal(kind.value, '22');
  await inspector.write(field('X'), '99999999');
  assert.equal(inspector.map.spawnpoints[0].x, 1_999_999);
  const [byX] = (all('field') as HTMLInputElement[]).filter(one => one.placeholder === 'ΔX');
  await inspector.write(byX, '1500000');
  await inspector.after(click(get('button', 'Move Δ')));
  assert.equal(inspector.map.spawnpoints[0].x, 1_999_999);
  await inspector.after(type(kind, '1'));
  assert.equal(inspector.map.spawnpoints[0].team, 1);
});

test('dragging a scenery sorts the pictures of the Assets tab again only while it shows the used ones', async () => {
  const { document: open, catalog, reads, drag } = openDocument(), opened: string[] = [];
  const dock = (activeTab: string) => {
    const snapshot = open.getSnapshot();
    return createElement(EditorLeftDock as unknown as FC<Record<string, unknown>>, {
      documentState: snapshot, activeTab, map: snapshot.map, selection: snapshot.selection, layers: DEFAULT_RENDER_LAYERS, locks: DEFAULT_EDITOR_LOCKS,
      snap: DEFAULT_EDITOR_SNAP, overlayShown: true, onShowOverlay() {}, onChangeOverlay() {}, onOverlayHome() {}, onRemoveOverlay() {}, onChooseDrawing() {}, onDrawOverlay() {}, assetCatalog: catalog, placement: DEFAULT_PLACEMENT_SETTINGS, activePrefab: null, recentSceneries: [], onChangeTab() {}, onPicture: (file: string) => opened.push(file),
    });
  };
  const page = await render(dock('layers'));
  reads.count = 0;
  for (let step = 0; step < 5; step++) { drag(); await page.rerender(dock('layers')); }
  assert.equal(reads.count, 0);
  await page.rerender(dock('assets'));
  get('button', /Sceneries \(3\)/); // the .bmp and the .png of the plank are one picture
  for (const name of ['plank.bmp', 'tree.bmp', 'wall.png']) assert.ok(document.body.textContent!.includes(name), name);
  const uses = all('button', 'Which maps use this picture');
  assert.equal(uses.length, 3, 'every picture leads to its maps');
  await click(uses[1]);
  assert.deepEqual(opened, ['tree.bmp']);
});

test('the stamp card takes a name when it is complete and keeps proportions and mirroring', async () => {
  const { document: open, catalog } = openDocument();
  open.setSelection(emptySelection());
  let placement: EditorPlacementDefaults = { ...DEFAULT_PLACEMENT_SETTINGS, sceneryFilename: 'plank.bmp', sceneryScaleX: -2, sceneryScaleY: 1 };
  const names: string[] = [];
  const dock = () => propertiesDock(open, {
    assetCatalog: catalog, placement, onChangePlacement: (next: EditorPlacementDefaults) => { placement = next; names.push(next.sceneryFilename); },
  });
  const page = await render(dock());
  const name = document.querySelector('input[list="sms-editor-sceneries"]')!;
  for (const text of ['w', 'wall', 'wall.png']) await type(name, text);
  assert.deepEqual(names, ['wall.png'], 'nothing is asked for a half-typed name');

  const scale = () => [placement.sceneryScaleX, placement.sceneryScaleY].map(value => Number(value.toFixed(3)));
  await page.rerender(dock());
  const [fieldX] = [...document.querySelectorAll<HTMLInputElement>('input[inputmode="decimal"]')].filter(field => field.value === '-2');
  await press('ArrowUp', { on: fieldX, shiftKey: true });
  assert.deepEqual(scale(), [-1.5, 0.75]);
  await page.rerender(dock());
  await click(get('button', '1×'));
  assert.deepEqual(scale(), [-1, 0.5]);
});

test('Re-roll varies what is selected and replaces only its own last roll, also while both halves are edited', async () => {
  for (const mirrored of [false, true]) {
    const map = { ...createEmptyMap(), scenery: [{ index: 1, filename: 'plank.bmp', date: 0, usedCount: 1 }], props: [-400, -300, -200, -100].map(plank) };
    const open = new EditorDocument({ map });
    if (mirrored) open.setMirror({ kind: 'upright', x: 0, y: 0, swapTeams: true });
    const dock = () => propertiesDock(open, {
      activeTool: 'select',
      onCommitMutation: (label: StepName, nextMap: typeof map, nextSelection: ReturnType<typeof emptySelection>, transactionId: string) =>
        open.commit({ label, nextMap, nextSelection, transactionId }),
    });
    const at = (x: number) => open.getSnapshot().map.props.findIndex(p => Math.abs(p.x + (p.width * p.scaleX) / 2 - x - 20) < 12);
    const sizes = () => [-400, -300, -200, -100].map(x => open.getSnapshot().map.props[at(x)].scaleX);
    const steps = () => open.getSnapshot().undoStack.length;
    open.setSelection({ ...emptySelection(), props: [0, 1] });
    const page = await render(dock());
    const variation = get('button', /Random variation/);
    if (variation.getAttribute('aria-expanded') === 'false') await click(variation);
    const roll = async (name: string) => { await click(get('button', name)); await page.rerender(dock()); };
    await roll('Apply');
    const first = sizes();
    assert.equal(steps(), 1);
    assert.deepEqual(first.map(size => size === 1), [false, false, true, true]);
    for (let i = 0; i < 12; i++) await roll('Roll again');
    assert.equal(steps(), 1, 'the same step');
    assert.ok(sizes().every(size => Math.abs(size - 1) <= 0.1501), `within 15 % of the start: ${sizes()}`);

    const trees = sizes().slice(0, 2);
    open.setSelection({ ...emptySelection(), props: [at(-200), at(-100)] });
    await page.rerender(dock());
    await roll('Roll again');
    assert.deepEqual(sizes().slice(0, 2), trees, 'the row varied before stays as it is');
    assert.deepEqual(sizes().slice(2).map(size => size === 1), [false, false]);
    assert.equal(steps(), 2);
    await page.close();
  }
});

test('the Assets and Prefabs tabs say when they load, fail or find nothing', async t => {
  const { document: open, catalog } = openDocument();
  let answer: unknown = new Response('', { status: 500 });
  const server = serve({ '/api/editor/prefabs': () => answer });
  t.after(server.restore);
  let refreshed = 0;
  const dock = (activeTab: string, more: Record<string, unknown> = {}) => {
    const snapshot = open.getSnapshot();
    return createElement(EditorLeftDock as unknown as FC<Record<string, unknown>>, {
      documentState: snapshot, activeTab, map: snapshot.map, selection: snapshot.selection, layers: DEFAULT_RENDER_LAYERS, locks: DEFAULT_EDITOR_LOCKS,
      snap: DEFAULT_EDITOR_SNAP, overlayShown: true, onShowOverlay() {}, onChangeOverlay() {}, onOverlayHome() {}, onRemoveOverlay() {}, onChooseDrawing() {}, onDrawOverlay() {}, assetCatalog: null, assetsFailed: false, placement: DEFAULT_PLACEMENT_SETTINGS, activePrefab: null,
      recentSceneries: ['plank.bmp'], onChangeTab() {}, onRefreshAssets: () => { refreshed++; }, ...more,
    });
  };
  const text = () => document.body.textContent!;
  const page = await render(dock('assets'));
  assert.ok(text().includes('Loading…'));
  await page.rerender(dock('assets', { assetsFailed: true }));
  assert.ok(text().includes('Could not read the files.') && !text().includes('Loading…'));
  await click(get('button', 'Try again'));
  assert.equal(refreshed, 1);
  await page.rerender(dock('assets', { assetCatalog: catalog }));
  assert.ok(!text().includes('No files match'));
  await type(get('field', 'Search pictures'), 'nothing like it');
  assert.ok(text().includes('No files match'));

  const none = /Select any map elements and save them here/;
  await page.rerender(dock('prefabs'));
  await settle();
  assert.ok(text().includes('Could not read your prefabs.'));
  assert.doesNotMatch(text(), none, 'nobody has to think that his prefabs are gone');
  answer = { prefabs: [] };
  await click(get('button', 'Try again'));
  await settle();
  assert.match(text(), none);
});

test('the pictures stamped last come from the own scenery folder of the map, like the grid below', async () => {
  const { document: open, catalog } = openDocument();
  const snapshot = open.getSnapshot();
  setMapAssetSource(snapshot.map, 'pack/map', 'k1');
  await render(createElement(EditorLeftDock as unknown as FC<Record<string, unknown>>, {
    documentState: snapshot, activeTab: 'assets', map: snapshot.map, selection: snapshot.selection, layers: DEFAULT_RENDER_LAYERS, locks: DEFAULT_EDITOR_LOCKS,
    snap: DEFAULT_EDITOR_SNAP, overlayShown: true, onShowOverlay() {}, onChangeOverlay() {}, onOverlayHome() {}, onRemoveOverlay() {}, onChooseDrawing() {}, onDrawOverlay() {}, assetCatalog: catalog, assetsFailed: false, placement: DEFAULT_PLACEMENT_SETTINGS, activePrefab: null, recentSceneries: ['plank.bmp'], onChangeTab() {},
  }));
  const [recent, below] = [...document.querySelectorAll<HTMLImageElement>('img[alt="plank.bmp"]')].map(picture => picture.getAttribute('src'));
  assert.match(below!, /mapId=pack%2Fmap/);
  assert.equal(recent, below);
});
