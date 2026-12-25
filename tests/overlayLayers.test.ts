import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AllObjectsButton, OutlineColorChoice, overlayCounts, OverlayLayerChips, toggledObjects } from '../src/client/components/OverlayLayerChips';
import { arrangeFlags, renderMapOverlays, spreadMarkers } from '../src/client/renderer/OverlayRenderer';
import { terrainOutline } from '../src/client/renderer/terrainOutline';
import { anyOverlay, DEFAULT_RENDER_LAYERS, STAGE_OVERLAYS, type OverlayLayers } from '../src/client/renderer/types';
import { setOutlineColor } from '../src/client/utils/outlineColor';
import { createEmptyMap, makeQuadPolys } from '../src/shared/emptyMap';
import { groundShades } from '../src/shared/groundShades';
import { sceneryCorners } from '../src/shared/mapChanges';
import type { PmsMapData } from '../src/shared/pmsParser';
import { POLY_TYPES, SPAWN_TYPES } from '../src/shared/soldatConstants';

interface Drawn { op: string; args: unknown[]; fill: unknown; stroke: unknown; width?: unknown; mode?: unknown; alpha?: unknown }

/** A 2D context that only writes down what is drawn, with the colours set at that moment */
function recorder() {
  const drawn: Drawn[] = [];
  const state: Record<string, unknown> = {};
  const ctx = new Proxy(state, {
    get: (target, name: string) => name in target ? target[name] : (...args: unknown[]) => {
      drawn.push({ op: name, args, fill: target.fillStyle, stroke: target.strokeStyle, width: target.lineWidth,
        mode: target.globalCompositeOperation ?? 'source-over', alpha: target.globalAlpha ?? 1 });
      return name === 'measureText' ? { width: 10 } : undefined;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, drawn };
}

const map = createEmptyMap();
map.polygons = [...makeQuadPolys(0, 0, 400, 20), ...makeQuadPolys(0, 180, 400, 200, { polyType: 5 })];
map.spawnpoints = [3, 4, 1, 2, 14, 8, 5].map((team, index) => ({ index, active: true, x: 20 + index * 40, y: 100, team }));
map.spawnpoints.push({ index: 7, active: false, x: 380, y: 100, team: 1 });
map.colliders = [{ index: 0, active: true, x: 100, y: 50, radius: 40 }, { index: 1, active: false, x: 300, y: 50, radius: 40 }];
map.polyBounds = { left: 50, top: 10, right: 150, bottom: 60, width: 100, height: 50 };
// One world unit is two pixels
const bounds = { left: 0, top: 0, right: 400, bottom: 200 };
const draw = (layers: Partial<OverlayLayers>, mirrorX = false) => {
  const { ctx, drawn } = recorder();
  renderMapOverlays(ctx, 800, 400, map, { bounds, layers: { ...DEFAULT_RENDER_LAYERS, ...layers }, sprites: null, mirrorX });
  return drawn;
};
const only = (drawn: Drawn[], op: string) => drawn.filter((d) => d.op === op);

test('the markers of a preview are the main preview\'s own: team colours, short names and both collider circles', () => {
  // Nothing but the clearing of the canvas while every layer is off
  assert.deepEqual(draw({}).map((d) => d.op), ['clearRect']);
  const spawns = draw({ showSpawns: true });
  // Charlie is yellow and Delta green; flags, kits and switched-off spawn points are not spawn markers
  assert.deepEqual(only(spawns, 'stroke').map((d) => d.stroke), [3, 4, 1, 2].map((team) => SPAWN_TYPES[team].color));
  assert.deepEqual(only(spawns, 'stroke').slice(0, 2).map((d) => d.stroke), ['#eab308', '#22c55e']);
  assert.deepEqual(only(spawns, 'fillText').map((d) => d.args[0]), [3, 4, 1, 2].map((team) => SPAWN_TYPES[team].shortLabel));
  const flags = draw({ showFlags: true });
  assert.deepEqual(only(flags, 'fillText').map((d) => d.args[0]), ['FLAG', 'ALPHA']);
  // Without the game's pictures a kit is its short name in a box, twice when zoomed in: in the box and under it
  const kits = draw({ showBonuses: true });
  assert.deepEqual([...new Set(only(kits, 'fillText').map((d) => d.args[0]))], [SPAWN_TYPES[8].shortLabel]);
  assert.equal(only(kits, 'drawImage').length, 0);
  const picture = {} as HTMLCanvasElement;
  const { ctx, drawn } = recorder();
  renderMapOverlays(ctx, 800, 400, map, { bounds, layers: { ...DEFAULT_RENDER_LAYERS, showBonuses: true },
    sprites: { medikit: picture } as never });
  assert.equal(only(drawn, 'drawImage').length, 1);
  assert.equal(only(drawn, 'drawImage')[0].args[0], picture);
  // The stored size of a collider is a diameter: half of it stops players, diameter / 1.7 stops bullets
  const circles = only(draw({ showColliders: true }), 'arc');
  assert.deepEqual(circles.map((d) => d.args.slice(0, 3)), [[200, 100, 40], [200, 100, 40 / 1.7 * 2]]);
});

test('the wireframe is one pixel thin at any zoom and has the colours of the special types; the windows leave out faces for show', () => {
  const faces = { ...map, polygons: [0, 5, 3, 24, 25, 13, 99].flatMap((polyType, i) => makeQuadPolys(i * 50, 0, i * 50 + 40, 20, { polyType })) };
  const mesh = (solidMesh: boolean, zoom = 1) => {
    const { ctx, drawn } = recorder();
    renderMapOverlays(ctx, 800, 400, faces, { bounds: { left: 0, top: 0, right: 400 / zoom, bottom: 200 / zoom },
      layers: { ...DEFAULT_RENDER_LAYERS, showWireframe: true }, sprites: null, solidMesh });
    return { width: (ctx as unknown as { lineWidth: number }).lineWidth, colours: only(drawn, 'stroke').map((d) => d.stroke), triangles: only(drawn, 'closePath').length };
  };
  const plain = 'rgba(255, 255, 255, 0.25)';
  const [deadly, passable, bravo] = [5, 3, 13].map((type) =>
    `rgba(${[1, 3, 5].map((i) => parseInt(POLY_TYPES[type].color.slice(i, i + 2), 16)).join(', ')}, 0.6)`);
  // The main preview and the editor: every face; normal, background and unknown types plain, and those first
  assert.deepEqual(mesh(false), { width: 1, colours: [plain, deadly, passable, bravo], triangles: 14 });
  // The windows: no line on types 3, 24 and 25
  assert.deepEqual(mesh(true), { width: 1, colours: [plain, deadly, bravo], triangles: 8 });
  for (const solidMesh of [false, true]) assert.equal(mesh(solidMesh, 16).width, 1);
});

test('shading over solid ground has no colour of its own and is not counted, what juts out of the ground does', () => {
  const shaded = { ...map, polygons: [...makeQuadPolys(0, 0, 200, 100, { polyType: 4 }), ...makeQuadPolys(10, 0, 110, 60, { polyType: 3 }), ...makeQuadPolys(150, 50, 300, 90, { polyType: 3 })] };
  assert.deepEqual([...groundShades(shaded.polygons)], shaded.polygons.slice(2, 4));
  const { ctx, drawn } = recorder();
  renderMapOverlays(ctx, 800, 400, shaded, { bounds, layers: { ...DEFAULT_RENDER_LAYERS, showPolyTypes: true }, sprites: null });
  assert.equal(only(drawn, 'fill').length, 4);
  assert.equal(overlayCounts(shaded).specialPolys, 4);
  // A damaged map with a polygon as wide as the numbers go, and one without a place
  const [wide, lost, small] = [[-1e9, -1e9, 1e9, 1e9], [NaN, 0, 10, 10], [0, 0, 10, 10]].map(([x0, y0, x1, y1], i) => makeQuadPolys(x0, y0, x1, y1, { polyType: i === 2 ? 3 : 0 }));
  assert.equal(groundShades([...wide, ...lost, ...small]).size, 2);
});

test('the outline is drawn where the terrain ends, in the colours of the types on a dark edge, without what is not in view', () => {
  const outline = (shown = bounds, mirrorX = false, outlineColor?: string) => {
    const { ctx, drawn } = recorder();
    renderMapOverlays(ctx, 800, 400, map, { bounds: shown, layers: { ...DEFAULT_RENDER_LAYERS, showOutline: true }, sprites: null, mirrorX, outlineColor });
    return drawn;
  };
  const rounded = (line: number[]) => line.map((v) => Math.round(v * 1000) / 1000);
  /** What each stroke draws, with its colour and width */
  const strokes = (drawn: Drawn[]) => only(drawn, 'stroke').map((stroke, i, all) => {
    const from = i ? drawn.indexOf(all[i - 1]) : 0, path = drawn.slice(from, drawn.indexOf(stroke));
    return { color: stroke.stroke, width: stroke.width as number,
      lines: only(path, 'moveTo').map((d, n) => rounded([...d.args, ...only(path, 'lineTo')[n].args] as number[])) };
  });
  // Two strips of terrain, the lower one deadly
  const found = terrainOutline(map.polygons);
  const [normal, deadly] = [0, 5].map((type) => Array.from({ length: found.get(type)!.length / 4 }, (_, i) => rounded(found.get(type)!.slice(i * 4, i * 4 + 4).map((v) => v * 2))));
  assert.ok(normal.length >= 4 && deadly.length >= 4);
  const [edge, ...colours] = strokes(outline());
  assert.deepEqual([edge.color, edge.lines], ['rgba(9, 9, 11, 0.8)', [...normal, ...deadly]]);
  assert.deepEqual(colours.map(({ color, lines }) => ({ color, lines })), [{ color: '#ffffff', lines: normal }, { color: POLY_TYPES[5].color, lines: deadly }]);
  // Wider than the one pixel of the wireframe, so the two are easy to tell apart, and the dark edge wider still
  assert.ok(colours.every(({ width }) => width > 2 && width < edge.width));
  // One colour chosen for all of it: the same lines and widths, none of them in the colour of a type
  const width = colours[0].width;
  assert.deepEqual(strokes(outline(bounds, false, '#12ab9f')), [edge, { color: '#12ab9f', width, lines: [...normal, ...deadly] }]);
  // The lower strip is not in this view, and a mirrored picture has the same lines on the other side
  assert.deepEqual(strokes(outline({ left: 0, top: 0, right: 400, bottom: 100 })).map(({ lines }) => lines.length), [normal.length, normal.length, 0]);
  assert.deepEqual(strokes(outline(bounds, true))[2].lines, deadly.map(([x0, y0, x1, y1]) => rounded([800 - x0, y0, 800 - x1, y1])));
});

test('for a picture shown mirrored the markers change sides and nothing else', () => {
  const plain = draw({ showSpawns: true, showColliders: true, showFlags: true, showBonuses: true, showGrid: true });
  const mirrored = draw({ showSpawns: true, showColliders: true, showFlags: true, showBonuses: true, showGrid: true }, true);
  assert.deepEqual(mirrored.map((d) => d.op), plain.map((d) => d.op));
  const arcs = only(plain, 'arc'), turned = only(mirrored, 'arc');
  assert.ok(arcs.length > 8);
  arcs.forEach((arc, i) => {
    assert.equal(turned[i].args[0], 800 - (arc.args[0] as number));
    assert.deepEqual(turned[i].args.slice(1), arc.args.slice(1));
  });
  // The frame around the terrain keeps its size and goes to the other side with it
  assert.deepEqual(only(plain, 'strokeRect')[0].args, [100, 20, 200, 100]);
  assert.deepEqual(only(mirrored, 'strokeRect')[0].args, [500, 20, 200, 100]);
  // The names are written the right way round: the same texts, at the mirrored places
  assert.deepEqual(only(mirrored, 'fillText').map((d) => d.args[0]), only(plain, 'fillText').map((d) => d.args[0]));
});

test('the layer buttons name every layer once, with the numbers of the map', () => {
  assert.deepEqual(overlayCounts(map), { flags: 2, spawns: 4, bonuses: 1, colliders: 1, specialPolys: 2, waypoints: 0, gifs: 0 });
  const toggled: string[] = [];
  const row = (layers: OverlayLayers, counts?: ReturnType<typeof overlayCounts>) => renderToStaticMarkup(createElement('div', null,
    createElement(OverlayLayerChips, { layers, counts, onToggle: (layer) => toggled.push(layer) }),
    createElement(AllObjectsButton, { onClick() {} })));
  const html = row(STAGE_OVERLAYS, overlayCounts(map));
  const chips = [...html.matchAll(/<button type="button" aria-pressed="(true|false)" title="([^"]*)" data-layer-chip=""[^>]*>(?:<svg.*?<\/svg>)?<span>([^<]+)<\/span>(?:<span[^>]*>(\d+)<\/span>)?/g)];
  assert.deepEqual(chips.map((m) => [m[3], m[1] === 'true', m[4]]), [
    ['Flags', true, '2'], ['Spawn points', true, '4'], ['Bonuses', false, '1'], ['Colliders', false, '1'],
    ['Polygon types', false, '2'], ['Wireframe', false, undefined], ['Outline', false, undefined], ['Bots', false, undefined], ['Sectors', false, undefined],
  ]);
  assert.match(html, /data-layer-chip=""[^>]*>All objects<\/button>/);
  assert.doesNotMatch(row(STAGE_OVERLAYS), /font-mono/);
});

test('every layer has a button that lights up with it and switches it, and is enough to draw over a picture', () => {
  const names = Object.keys(STAGE_OVERLAYS) as Array<keyof OverlayLayers>;
  const only = (...on: string[]) => Object.fromEntries(names.map((name) => [name, on.includes(name)])) as unknown as OverlayLayers;
  for (const name of names) {
    const clicked: string[] = [];
    const chips: Array<{ props: { active: boolean; onClick: () => void } }> = OverlayLayerChips({ layers: only(name), onToggle: (layer) => clicked.push(layer) }).props.children;
    const lit = chips.filter((chip) => chip.props.active);
    assert.equal(lit.length, 1, name);
    lit[0].props.onClick();
    assert.deepEqual(clicked, [name]);
    assert.equal(anyOverlay(only(name)), true);
  }
  assert.equal(anyOverlay(only()), false);
});

test('the colour of the outline is chosen beside its button: by type at first, or one colour with a picker', () => {
  const choice = (layers: OverlayLayers = { ...STAGE_OVERLAYS, showOutline: true }) => {
    const html = renderToStaticMarkup(createElement(OverlayLayerChips, { layers, onToggle() {} }));
    return { pressed: [...html.matchAll(/aria-pressed="(true|false)" class="[^"]*" title="[^"]*">([^<]+)</g)].map((m) => [m[2], m[1] === 'true']),
      picker: /<input[^>]*type="color"[^>]*value="([^"]+)"/.exec(html)?.[1], html };
  };
  // Nothing to choose while the outline is off
  assert.deepEqual([choice(STAGE_OVERLAYS).pressed, choice(STAGE_OVERLAYS).picker], [[], undefined]);
  assert.deepEqual([choice().pressed, choice().picker], [[['By type', true], ['One colour', false]], undefined]);
  // Directly after the button of the layer
  assert.match(choice().html, /<span>Outline<\/span><\/button><span [^>]*role="group" aria-label="Colour of the outline"/);
  /** The two buttons and the picker as they are now, to use them */
  const parts = () => {
    let shown: Array<{ props: { onClick(): void; onChange(event: { target: { value: string } }): void } }> = [];
    renderToStaticMarkup(createElement(() => { const group = OutlineColorChoice(); shown = group.props.children; return group; }));
    return { byType: shown[0].props, one: shown[1].props, picker: shown[2].props };
  };
  parts().one.onClick();
  assert.deepEqual([choice().pressed, choice().picker], [[['By type', false], ['One colour', true]], '#ffffff']);
  parts().picker.onChange({ target: { value: '#12ab9f' } });
  assert.equal(choice().picker, '#12ab9f');
  // Back to the types and again to one colour: the chosen one is still there
  parts().byType.onClick();
  assert.deepEqual([choice().pressed, choice().picker], [[['By type', true], ['One colour', false]], undefined]);
  parts().one.onClick();
  assert.equal(choice().picker, '#12ab9f');
  setOutlineColor({ byType: true, color: '#ffffff' });
});

test('the colour of the outline is kept for the next visit', async (t) => {
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });
  let visits = 0;
  const visit = async (saved: string | null) => {
    const store = { saved };
    Object.defineProperty(globalThis, 'window', { configurable: true, value: {
      localStorage: { getItem: () => store.saved, setItem: (_: string, value: string) => { store.saved = value; } },
    } });
    // The module as a freshly opened page has it
    const page = await import(`../src/client/utils/outlineColor.ts?${visits++}`) as typeof import('../src/client/utils/outlineColor');
    let now: unknown[] = [];
    const read = () => { renderToStaticMarkup(createElement(() => { now = [page.useOutlineColor(), page.useDrawnOutlineColor()]; return null; })); return now; };
    return { store, page, read };
  };
  const first = await visit(null), byType = [{ byType: true, color: '#ffffff' }, undefined], one = { byType: false, color: '#12ab9f' };
  assert.deepEqual(first.read(), byType);
  first.page.setOutlineColor(one);
  assert.deepEqual(first.read(), [one, '#12ab9f']);
  const second = await visit(first.store.saved);
  assert.deepEqual(second.read(), [one, '#12ab9f']);
  // The colour is remembered while the types have the say
  second.page.setOutlineColor({ ...one, byType: true });
  assert.deepEqual((await visit(second.store.saved)).read(), [{ byType: true, color: '#12ab9f' }, undefined]);
  for (const broken of ['', 'null', '{}', '7', '{"byType":false}', '{"byType":false,"color":"red"}']) assert.deepEqual((await visit(broken)).read(), byType, broken);
});

test('"All objects" hides the four object layers while any shows and brings all four back otherwise', () => {
  const objects = (layers: OverlayLayers) => [layers.showFlags, layers.showSpawns, layers.showBonuses, layers.showColliders];
  const off = toggledObjects({ ...STAGE_OVERLAYS, showWaypoints: true });
  assert.deepEqual(objects(off), [false, false, false, false]);
  assert.equal(off.showWaypoints, true);
  assert.deepEqual(objects(toggledObjects(off)), [true, true, true, true]);
  assert.deepEqual(objects(toggledObjects({ ...off, showColliders: true })), [false, false, false, false]);
  // A longer set of layers keeps its other entries
  assert.equal(toggledObjects({ ...DEFAULT_RENDER_LAYERS, frontSceneryOpacity: 0.35 }).frontSceneryOpacity, 0.35);
});

test('markers of different kinds on nearly the same spot stand side by side, in their order from left to right', () => {
  const size = 20;
  // Alone, far apart, or of one kind: every marker stays on its point
  assert.deepEqual(spreadMarkers([{ x: 5, y: 5, kind: 1 }], size), [{ x: 5, y: 5 }]);
  assert.deepEqual(spreadMarkers([{ x: 0, y: 0, kind: 1 }, { x: 12, y: 0, kind: 2 }], size), [{ x: 0, y: 0 }, { x: 12, y: 0 }]);
  assert.deepEqual(spreadMarkers([{ x: 0, y: 0, kind: 1 }, { x: 0, y: 12, kind: 2 }], size), [{ x: 0, y: 0 }, { x: 0, y: 12 }]);
  assert.deepEqual(spreadMarkers([{ x: 0, y: 0, kind: 1 }, { x: 3, y: 2, kind: 1 }], size), [{ x: 0, y: 0 }, { x: 3, y: 2 }]);
  // Two kinds on one point: one marker to each side of it
  assert.deepEqual(spreadMarkers([{ x: 100, y: 50, kind: 2 }, { x: 100, y: 50, kind: 1 }], size), [{ x: 110, y: 50 }, { x: 90, y: 50 }]);
  // The one that stands further left stays on the left, whatever its kind
  assert.deepEqual(spreadMarkers([{ x: 104, y: 50, kind: 1 }, { x: 96, y: 54, kind: 2 }], size), [{ x: 110, y: 52 }, { x: 90, y: 52 }]);
  // Three kinds make a row around the middle; equal markers share one place
  assert.deepEqual(spreadMarkers([{ x: 0, y: 0, kind: 8 }, { x: 0, y: 0, kind: 1 }, { x: 0, y: 0, kind: 7 }, { x: 0, y: 0, kind: 1 }], size),
    [{ x: 20, y: 0 }, { x: -20, y: 0 }, { x: 0, y: 0 }, { x: -20, y: 0 }]);
  // A marker is grouped with the first of a group only: a chain of neighbours is not pulled together
  const chain = spreadMarkers([{ x: 0, y: 0, kind: 1 }, { x: 10, y: 0, kind: 2 }, { x: 20, y: 0, kind: 3 }], size);
  assert.deepEqual(chain, [{ x: -5, y: 0 }, { x: 15, y: 0 }, { x: 20, y: 0 }]);
});

test('flags that stand close together fly to different sides, with their names one above the other', () => {
  const alone: ReturnType<typeof arrangeFlags> = [{ side: 1, lift: 0, ring: 0 }, { side: 1, lift: 0, ring: 0 }];
  assert.deepEqual(arrangeFlags([{ x: 0, y: 0, team: 5 }, { x: 200, y: 0, team: 6 }], 1), alone);
  assert.deepEqual(arrangeFlags([{ x: 0, y: 0, team: 5 }, { x: 0, y: 40, team: 6 }], 1), alone);
  // On the very same spot: Alpha to the left, Bravo to the right, a wider ring and a higher name for the second
  assert.deepEqual(arrangeFlags([{ x: 50, y: 50, team: 6 }, { x: 50, y: 50, team: 5 }], 1),
    [{ side: 1, lift: 1, ring: 1 }, { side: -1, lift: 0, ring: 0 }]);
  // Next to each other: the left one flies to the left, whatever its team; the rings do not touch
  assert.deepEqual(arrangeFlags([{ x: 30, y: 0, team: 5 }, { x: 10, y: 5, team: 6 }], 1),
    [{ side: 1, lift: 1, ring: 0 }, { side: -1, lift: 0, ring: 0 }]);
  // The distances grow with the size of the markers
  assert.deepEqual(arrangeFlags([{ x: 0, y: 0, team: 5 }, { x: 60, y: 0, team: 6 }], 1), alone);
  assert.equal(arrangeFlags([{ x: 0, y: 0, team: 5 }, { x: 60, y: 0, team: 6 }], 1.5)[0].side, -1);
  // Three in a row: one to the left, two to the right, three names
  assert.deepEqual(arrangeFlags([{ x: 0, y: 0, team: 5 }, { x: 40, y: 0, team: 14 }, { x: 80, y: 0, team: 6 }], 1).map((p) => [p.side, p.lift]),
    [[-1, 0], [1, 1], [1, 2]]);
});

test('the picture shows both flags and both teams of one spot, and keeps exact places while editing', () => {
  const crowded = { ...map,
    colliders: [],
    spawnpoints: [[6, 100, 100], [5, 100, 100], [2, 300, 100], [1, 300, 100], [8, 300, 100]].map(([team, x, y], index) => ({ index, active: true, x, y, team })) };
  const render = (options: object, sprites: object | null = null) => {
    const { ctx, drawn } = recorder();
    renderMapOverlays(ctx, 800, 400, crowded, { bounds, layers: { ...DEFAULT_RENDER_LAYERS, showFlags: true, showSpawns: true, showBonuses: true },
      sprites: sprites as never, ...options });
    return drawn;
  };
  // One world unit is two pixels, so the markers are 2 ** 0.35 times their basic size
  const scale = 2 ** 0.35;
  const close = (a: unknown, b: number) => assert.ok(Math.abs((a as number) - b) < 1e-9, a + ' is not ' + b);
  const drawn = render({});
  // Flags: the wider ring first, the cloths to both sides, Bravo's name one row above Alpha's
  const rings = only(drawn, 'arc').filter((d) => d.args[0] === 200);
  // A ring takes its colour after its circle is laid out: the colour is that of the next stroke
  const strokeAfter = (ring: Drawn) => drawn.slice(drawn.indexOf(ring)).find((d) => d.op === 'stroke')!.stroke;
  assert.deepEqual(rings.map(strokeAfter), [SPAWN_TYPES[6].color, SPAWN_TYPES[5].color]);
  close(rings[0].args[2], 9.5 * scale);
  close(rings[1].args[2], 6 * scale);
  const tips = only(drawn, 'lineTo').map((d) => d.args[0] as number).filter((x) => Math.abs(x - 200) > 1 && Math.abs(x - 200) < 40);
  assert.deepEqual(tips.map((x) => Math.sign(x - 200)), [1, -1]);
  const names = only(drawn, 'fillText').filter((d) => d.args[0] === 'BRAVO' || d.args[0] === 'ALPHA');
  assert.deepEqual(names.map((d) => d.args[0]), ['BRAVO', 'ALPHA']);
  close((names[1].args[2] as number) - (names[0].args[2] as number), 18 * scale);
  // With the game's pictures the left cloth is the picture turned over
  const pictures = render({}, { alphaFlag: { width: 1, height: 1 }, bravoFlag: { width: 2, height: 2 } });
  assert.deepEqual(only(pictures, 'scale').map((d) => d.args), [[-1, 1]]);
  assert.deepEqual(only(pictures, 'drawImage').map((d) => d.args[1]), [201, 0]);
  // Alpha, Bravo and a medikit on one point: three places in a row around it, in the order of their kinds
  const spawns = only(drawn, 'fillText').filter((d) => d.args[0] === 'A' || d.args[0] === 'B' || d.args[0] === SPAWN_TYPES[8].shortLabel);
  const at = (label: string) => spawns.find((d) => d.args[0] === label)!.args[1] as number;
  close(at('A'), 600 - 24 * scale);
  close(at('B'), 600);
  close(at(SPAWN_TYPES[8].shortLabel), 600 + 24 * scale);
  // While editing nothing leaves its point and no flag is turned
  const exact = render({ exactPlaces: true });
  assert.deepEqual([...new Set(only(exact, 'fillText').filter((d) => d.args[0] === 'A' || d.args[0] === 'B').map((d) => d.args[1]))], [600]);
  assert.deepEqual(only(exact, 'arc').filter((d) => d.args[0] === 200).map((d) => d.args[2]), [6 * scale, 6 * scale]);
});

test('spawn points are drawn above the bonuses and the flags above both, so a crowd of kits hides neither', () => {
  const kits = Array.from({ length: 30 }, (_, i) => ({ index: i + 2, active: true, x: 180 + (i % 10) * 4, y: 90 + Math.floor(i / 10) * 4, team: 7 }));
  const crowd = { ...map, colliders: [], spawnpoints: [
    { index: 0, active: true, x: 200, y: 95, team: 1 }, { index: 1, active: true, x: 200, y: 95, team: 6 }, ...kits] };
  const { ctx, drawn } = recorder();
  renderMapOverlays(ctx, 800, 400, crowd, { bounds, layers: { ...DEFAULT_RENDER_LAYERS, showFlags: true, showSpawns: true, showBonuses: true }, sprites: null });
  const texts = only(drawn, 'fillText').map((d) => d.args[0]);
  assert.ok(texts.lastIndexOf(SPAWN_TYPES[7].shortLabel) < texts.indexOf('A'));
  assert.ok(texts.indexOf('A') < texts.indexOf('BRAVO'));
});

const RED = '#ff0000', GREEN = '#00ff00', VEIL = 'rgba(9, 9, 11, 0.45)', EDGE = 'rgba(9, 9, 11, 0.7)';
const drawMarked = (marks: ReadonlyMap<object, string>, layers: Partial<OverlayLayers> = {}, shown: PmsMapData = map, view = bounds, mirrorX = false) => {
  const { ctx, drawn } = recorder();
  renderMapOverlays(ctx, 800, 400, shown, { bounds: view, layers: { ...DEFAULT_RENDER_LAYERS, ...layers }, sprites: null, mirrorX, changes: marks });
  return drawn;
};
/** What is painted, with the shapes of its path: the corners of each, or the middle and the radius of a circle */
function painted(drawn: Drawn[]) {
  let shapes: number[][] = [], dash: unknown;
  return drawn.flatMap(({ op, args, ...how }) => {
    const numbers = args as number[];
    if (op === 'beginPath') shapes = [];
    else if (op === 'moveTo') shapes.push([...numbers]);
    else if (op === 'lineTo') shapes.at(-1)!.push(...numbers);
    else if (op === 'arc') shapes = [...(shapes.at(-1)?.length === 2 ? shapes.slice(0, -1) : shapes), numbers.slice(0, 3)];
    else if (op === 'setLineDash') dash = args[0];
    return op === 'stroke' || op === 'fill' ? [{ op, color: op === 'stroke' ? how.stroke : how.fill, ...how, dash, shapes }] : [];
  });
}
const lines = (drawn: Drawn[]) => painted(drawn).filter((p) => p.op === 'stroke');
const middles = (shapes: number[][]) => shapes.map((s) => [0, 1].map((k) => s.filter((_, i) => i % 2 === k).reduce((sum, n) => sum + n, 0) / (s.length / 2)));

test('changed terrain is tinted, with one line around it and a veil over the rest', () => {
  // The second triangle of the ceiling goes the other way round, as after a save in another editor
  const [a, b, ...floor] = map.polygons, turned = { ...b, vertices: [...b.vertices].reverse() as typeof b.vertices };
  const shown = { ...map, polygons: [a, turned, ...floor] };
  const drawn = drawMarked(new Map([[a, RED], [turned, RED]]), {}, shown);
  assert.deepEqual(only(drawn, 'fillRect').map((d) => [d.args, d.fill, d.mode]), [[[0, 0, 800, 400], VEIL, 'source-over']]);
  const marks = painted(drawn);
  // The line is twice as wide as it is to be seen: its half inside goes, and with it the line between the triangles
  assert.deepEqual(marks.map((m) => [m.op, m.color, m.mode, m.alpha]),
    [['stroke', RED, 'source-over', 1], ['fill', '#000', 'destination-out', 1], ['fill', RED, 'source-over', 0.3]]);
  assert.equal(marks[0].width, 5);
  for (const { shapes } of marks) {
    assert.deepEqual(middles(shapes).map((m) => m.map(Math.round)), middles(marks[0].shapes).map((m) => m.map(Math.round)));
    // In one path two triangles that go different ways round cancel each other where they overlap
    const turns = shapes.map(([ax, ay, bx, by, cx, cy]) => Math.sign((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)));
    assert.deepEqual(turns, [1, 1]);
  }
  // The rarest colour comes last, or the terrain around it would swallow its line
  const [, , c, d] = map.polygons;
  assert.deepEqual(lines(drawMarked(new Map([[a, GREEN], [c, RED], [d, RED]]))).map((m) => [m.color, m.shapes.length]), [[RED, 2], [GREEN, 1]]);
  // Nothing marked on this map while the other one has marks: both lie under the veil
  assert.deepEqual(drawMarked(new Map()).filter((d) => d.op.startsWith('fill') || d.op === 'stroke').map((d) => d.op), ['fillRect']);
  assert.deepEqual(only(draw({ showSpawns: true }), 'fillRect'), []);
});

test('a change too small for the view gets a circle, unless it is a part of a larger area', () => {
  const lone = makeQuadPolys(100, 50, 103, 52), strip = Array.from({ length: 8 }, (_, i) => makeQuadPolys(200 + i * 4, 100, 204 + i * 4, 104)).flat();
  const dots = { ...map, polygons: [...lone, ...strip] }, marks = new Map(dots.polygons.map((p) => [p, RED]));
  const [area, circles, ...more] = lines(drawMarked(marks, {}, dots));
  assert.deepEqual([area.shapes.length, circles.shapes, more], [16, [[203, 102, 8]], []]);
  // Closer, the same marks have their own shapes, and what is out of view is not drawn
  const near = lines(drawMarked(marks, {}, dots, { left: 90, top: 40, right: 130, bottom: 60 }));
  assert.deepEqual(near.map((m) => m.shapes.length), [2]);
  assert.ok(near[0].shapes.every((s) => s.length === 6));
  // The end of the strip in another colour is a change of its own, and its circle lies on the rest of the strip
  const two = lines(drawMarked(new Map(strip.map((p, i) => [p, i < 14 ? RED : GREEN])), {}, dots));
  assert.deepEqual(two.map((m) => [m.color, m.shapes.length, m.shapes[0].length]), [[RED, 14, 6], [GREEN, 1, 3]]);
  // Beside the map there is nothing to circle
  assert.deepEqual(lines(drawMarked(new Map(lone.map((p) => [p, RED])), {}, { ...dots, polygons: lone }, { left: 200, top: 0, right: 600, bottom: 200 })), []);
});

test('a changed scenery has a dashed box around its picture, and the veil is off there', () => {
  const scenery = (x: number, y: number, width: number, rotation = 0) => ({ index: 0, active: true, style: 1, width, height: 25, x, y, rotation, scaleX: 1, scaleY: 1,
    alpha: 255, color: { r: 255, g: 255, b: 255, a: 255 }, level: 0 }) as PmsMapData['props'][number];
  const [crate, far, tiny, same] = [scenery(100, 50, 50, 0.4), scenery(900, 50, 50), { ...scenery(300, 100, 2), height: 2 }, scenery(200, 150, 50)];
  const shown = { ...map, props: [crate, far, tiny, same] };
  const [first, second, dark, dashed, ...more] = painted(drawMarked(new Map([crate, far, tiny].map((p) => [p, GREEN])), {}, shown));
  const box = sceneryCorners(crate).map((n) => n * 2), circle = [602, 202, 8];
  assert.deepEqual([first, second].map((m) => [m.op, m.mode, m.shapes]), [['fill', 'destination-out', [box]], ['fill', 'destination-out', [circle]]]);
  assert.deepEqual([dark, dashed].map((m) => [m.op, m.color, m.dash, m.shapes]), [['stroke', EDGE, [], [box, circle]], ['stroke', GREEN, [6, 4], [box, circle]]]);
  assert.deepEqual(more, []);
  // Drawn after the tint of changed terrain, its lines are as strong as ever
  const both = lines(drawMarked(new Map<object, string>([[map.polygons[0], RED], [crate, GREEN]]), {}, shown));
  assert.deepEqual(both.map((m) => [m.color, m.alpha]), [[RED, 1], [EDGE, 1], [GREEN, 1]]);
});

test('an object that differs has a ring, also while its layer is off, and nothing else of that layer shows', () => {
  const waypoint = (id: number, x: number, connections: number[]) => ({ index: id, active: true, id, x, y: 150, left: false, right: true, up: false, down: false,
    jetpack: false, pathNum: 1, action: 0, connections }) as unknown as PmsMapData['waypoints'][number];
  const shown = { ...map, waypoints: [waypoint(1, 50, [2]), waypoint(2, 350, [])] };
  const [charlie, , , , flag, kit] = shown.spawnpoints, [collider] = shown.colliders;
  const marked = new Map<object, string>([[charlie, RED], [flag, GREEN], [kit, RED], [collider, GREEN], [shown.waypoints[0], RED]]);
  const rings = (drawn: Drawn[]) => lines(drawn).filter((m) => m.width === 2.5 && (m.color === RED || m.color === GREEN));
  const places = [[200, 100, GREEN], [100, 300, RED], [440, 200, RED], [40, 200, RED], [360, 200, GREEN]];
  const all = { showSpawns: true, showFlags: true, showBonuses: true, showColliders: true, showWaypoints: true };
  for (const layers of [{}, all]) {
    const drawn = drawMarked(marked, layers, shown);
    assert.deepEqual(rings(drawn).map((m) => [...m.shapes[0].slice(0, 2), m.color]), places);
    // Each ring lies outside its marker, on a dark edge of its own
    for (const ring of rings(drawn)) assert.ok(lines(drawn).some((m) => m.width === 5 && m.color === 'rgba(9, 9, 11, 0.8)' && m.shapes[0].join() === ring.shapes[0].join()));
    for (const { shapes: [[x, y, radius]] } of rings(drawn))
      for (const { args } of only(drawn, 'arc')) if (args[0] === x && args[1] === y && args[2] !== radius) assert.ok((args[2] as number) < radius, JSON.stringify([x, y, radius, args]));
  }
  const labels = (drawn: Drawn[]) => [...new Set(only(drawn, 'fillText').map((d) => d.args[0]))].sort();
  assert.deepEqual(labels(drawMarked(marked, {}, shown)), [SPAWN_TYPES[3].shortLabel, 'FLAG', SPAWN_TYPES[8].shortLabel].sort());
  assert.ok(!only(drawMarked(marked, {}, shown), 'arc').some((d) => d.args[0] === 700 && d.args[1] === 300), 'the waypoint that is the same');
  // What is not shown takes no room: a marked spawn point stands aside for a kit on its spot only when that one shows
  const crowd = { ...shown, spawnpoints: [charlie, { ...kit, x: charlie.x, y: charlie.y }] }, alone = new Map([[charlie, RED]]);
  assert.deepEqual(rings(drawMarked(alone, {}, crowd)).map((m) => m.shapes[0][0]), [40]);
  assert.notDeepEqual(rings(drawMarked(alone, { showBonuses: true }, crowd)).map((m) => m.shapes[0][0]), [40]);
  // The links between the waypoints belong to the layer
  const links = (layers: Partial<OverlayLayers>) => lines(drawMarked(new Map([[shown.waypoints[0], RED]]), layers, shown)).filter((m) => m.shapes.some((s) => s.join() === '100,300,700,300')).length;
  assert.equal(links({}), 0);
  assert.ok(links({ showWaypoints: true }) > 0);
  // Without marks the same layers draw the same as ever
  const { ctx, drawn } = recorder();
  renderMapOverlays(ctx, 800, 400, shown, { bounds, layers: { ...DEFAULT_RENDER_LAYERS, ...all }, sprites: null });
  assert.deepEqual([rings(drawn), only(drawn, 'fillRect').filter((d) => d.fill === VEIL)], [[], []]);
  assert.deepEqual(labels(drawn), labels(drawMarked(marked, all, shown)));
});

test('for a picture shown mirrored the marks change sides with the map', () => {
  const [a, b] = map.polygons, charlie = map.spawnpoints[0], marks = new Map<object, string>([[a, RED], [charlie, GREEN]]);
  const [plain, turned] = [false, true].map((mirrorX) => painted(drawMarked(marks, {}, { ...map, polygons: [a, b] }, bounds, mirrorX)));
  const corners = (shape: number[], turn: boolean) => [0, 2, 4].map((i) => Math.round(turn ? 800 - shape[i] : shape[i]) + ' ' + Math.round(shape[i + 1])).sort();
  assert.deepEqual(corners(turned[0].shapes[0], true), corners(plain[0].shapes[0], false));
  const ring = (marks_: typeof plain) => marks_.find((m) => m.color === GREEN && m.width === 2.5)!.shapes[0][0];
  assert.deepEqual([ring(plain), ring(turned)], [40, 760]);
});
