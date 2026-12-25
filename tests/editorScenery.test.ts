import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computePropAabb, parsePmsFull, PmsMapData } from '../src/shared/pmsParser';
import { adjustColor, hexToRgb, hexToRgbOr, hsvToRgb, parseHexColor, rgbToHex, rgbToHsv } from '../src/client/editor/colorTools';
import { traceImageToPolygons } from '../src/shared/imageTracer';
import { computePropQuadCenter, EditorDocument, emptySelection, selectSimilarObjects, stretchSinglePropLocal } from '../src/client/editor/EditorDocument';
import type { GizmoHandleKind } from '../src/client/editor/types';
import {
  applyDepthHaze,
  flipProps,
  gradientProps,
  propDegrees,
  propsUsingScenery,
  randomizeProps,
  replacePropsScenery,
  rotatePropsInPlace,
  scaleProps,
  sceneryUsageCounts,
  setPropsAlpha,
  setPropsLevel,
  setPropSize,
  setPropsRotation,
  setPropsTint,
} from '../src/client/editor/sceneryOps';
import { sample } from './fixtures/maps';
import { buildSyntheticPms } from './helpers';

function sceneryMap(): PmsMapData {
  return parsePmsFull(
    buildSyntheticPms({
      props: 3,
      scenery: ['tree.bmp', 'rock.png'],
      propPositions: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 200, y: 0 },
      ],
    })
  );
}

test('propDegrees gives the turn one sees, from -180 to 180', () => {
  const stored = (degrees: number) => Math.fround((-degrees * Math.PI) / 180);
  for (const [turn, seen] of [[0, 0], [45.5, 45.5], [180, 180], [-180, -180], [315, -45], [-315, 45], [720, 0], [359.96, 0], [190, -170], [1000, -80]]) {
    assert.ok(Object.is(propDegrees(stored(turn)), seen), `${turn} -> ${propDegrees(stored(turn))}`);
  }
});

test('colour helpers: hex parsing, HSV round trip and relative adjustments', () => {
  assert.deepEqual(parseHexColor('#0f8'), { r: 0, g: 255, b: 136 });
  assert.equal(parseHexColor('nope'), null);
  assert.equal(rgbToHex({ r: 255, g: 128, b: 0 }), '#ff8000');
  for (const hex of ['#ff0000', '#12ab34', '#808080', '#ffffff', '#000000', '#3b82f6']) {
    const c = hexToRgb(hex);
    assert.equal(rgbToHex(hsvToRgb(rgbToHsv(c))), hex, hex);
  }
  // Hue shift by 120° turns red into green; brightness -1 gives black but keeps alpha
  assert.equal(rgbToHex(adjustColor(hexToRgb('#ff0000'), { hueShift: 120 })), '#00ff00');
  const dark = adjustColor({ r: 200, g: 100, b: 50, a: 77 }, { brightness: -1 });
  assert.deepEqual(dark, { r: 0, g: 0, b: 0, a: 77 });
});

test('image trace solid colour keeps zero channels: black and primaries reach the traced polygons', () => {
  const fallback = { r: 220, g: 226, b: 234, a: 255 };
  // A 6×6 opaque square inside a transparent 10×10 image traces to at least one polygon
  const w = 10;
  const h = 10;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 2; y < 8; y++) for (let x = 2; x < 8; x++) rgba.set([90, 90, 90, 255], (y * w + x) * 4);
  for (const [hex, want] of [
    ['#000000', { r: 0, g: 0, b: 0 }],
    ['#ff0000', { r: 255, g: 0, b: 0 }],
    ['#00ff00', { r: 0, g: 255, b: 0 }],
    ['#0000ff', { r: 0, g: 0, b: 255 }],
  ] as const) {
    const flatColor = hexToRgbOr(hex, fallback);
    assert.deepEqual(flatColor, { ...want, a: 255 }, hex);
    const traced = traceImageToPolygons(rgba, w, h, {
      mode: 'alpha',
      minIslandPixels: 1,
      sampleImageColors: false,
      flatColor,
    });
    assert.ok(traced.polygons.length > 0, `${hex}: something was traced`);
    for (const poly of traced.polygons) {
      for (const v of poly.vertices) assert.deepEqual({ r: v.color.r, g: v.color.g, b: v.color.b }, want, hex);
    }
  }
  // Text that is not a colour falls back to the default instead of black
  assert.deepEqual(hexToRgbOr('#12', fallback), fallback);
});

test('scenery tint, gradient and depth haze only touch the intended props', () => {
  const map = sceneryMap();
  const tinted = setPropsTint(map, [1], { r: 10, g: 20, b: 30, a: 255 });
  assert.deepEqual(
    { r: tinted.props[1].color.r, g: tinted.props[1].color.g, b: tinted.props[1].color.b },
    { r: 10, g: 20, b: 30 }
  );
  assert.equal(tinted.props[0], map.props[0], 'unselected props keep their identity (and file record)');
  assert.equal(tinted.props[1].raw, undefined);

  const grad = gradientProps(map, [0, 1, 2], {
    axis: 'x',
    tint: true,
    from: { r: 255, g: 255, b: 255, a: 255 },
    to: { r: 0, g: 0, b: 0, a: 255 },
    alphaFrom: 255,
    alphaTo: 55,
  });
  assert.deepEqual(grad.props.map((p) => p.color.r), [255, 128, 0]);
  assert.deepEqual(grad.props.map((p) => p.alpha), [255, 155, 55]);

  const leveled = { ...map, props: map.props.map((p, i) => ({ ...p, level: i, color: { r: 255, g: 255, b: 255, a: 255 } })) };
  const hazy = applyDepthHaze(leveled, { color: { r: 0, g: 0, b: 255, a: 255 }, back: 0.5, middle: 0.25, front: 0 });
  assert.deepEqual(hazy.props.map((p) => p.color.r), [128, 191, 255]);
  assert.equal(hazy.props[2], leveled.props[2], 'front layer with strength 0 is untouched');
});

test('scaling, rotating and flipping props keep each prop centred', () => {
  const map = sceneryMap();
  const before = computePropQuadCenter(map.props[0]);
  const close = (a: { x: number; y: number }, b: { x: number; y: number }) =>
    Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;

  const bigger = scaleProps(map, [0], 2, 2);
  assert.equal(bigger.props[0].scaleX, map.props[0].scaleX * 2);
  assert.ok(close(computePropQuadCenter(bigger.props[0]), before));

  const flipped = flipProps(map, [0], 'x');
  assert.equal(flipped.props[0].scaleX, -map.props[0].scaleX);
  assert.ok(close(computePropQuadCenter(flipped.props[0]), before));
  // Scaling a flipped prop keeps the flip
  const absolute = scaleProps(flipped, [0], 1.5, 1.5, 'absolute');
  assert.equal(absolute.props[0].scaleX, -1.5);

  const turned = rotatePropsInPlace(map, [0], 90);
  assert.ok(Math.abs(turned.props[0].rotation - (map.props[0].rotation - Math.PI / 2)) < 1e-9);
  assert.ok(close(computePropQuadCenter(turned.props[0]), before));
});

test('a turned and mirrored scenery keeps its centre and its flip when the inspector sets a size, an angle or a value', () => {
  const start = sceneryMap(), tilted = { ...start.props[0], width: 40, height: 20, scaleX: -1.5, scaleY: 2, rotation: 0.7 };
  const map = { ...start, props: [tilted, ...start.props.slice(1)] };
  const middle = computePropQuadCenter(tilted);
  const inPlace = (next: PmsMapData) => {
    const c = computePropQuadCenter(next.props[0]);
    assert.ok(Math.hypot(c.x - middle.x, c.y - middle.y) < 1e-6);
    assert.equal(next.props[1], map.props[1], 'the others stay as they are');
    assert.equal(next.props[0].raw, undefined);
    return next.props[0];
  };
  assert.equal(inPlace(setPropSize(map, 0, 'width', 80)).scaleX, -2);
  assert.equal(inPlace(setPropSize(map, 0, 'height', 80)).scaleY, 4);
  assert.equal(inPlace(setPropSize(map, 0, 'height', 0)).scaleY, 0.1, 'two units at least');
  const turned = inPlace(setPropsRotation(map, [0], 90));
  assert.ok(Math.abs(turned.rotation + Math.PI / 2) < 1e-9);
  assert.deepEqual([turned.scaleX, turned.scaleY], [-1.5, 2]);
  assert.equal(inPlace(setPropsAlpha(map, [0], 300)).alpha, 255);
  assert.equal(inPlace(setPropsLevel(map, [0], 2)).level, 2);
});

test('randomize is deterministic per seed and stays within the requested ranges', () => {
  const map = sceneryMap();
  const opts = { seed: 42, scale: 0.2, rotationDeg: 10, hue: 20, brightness: 0.1, alpha: 30 };
  const a = randomizeProps(map, [0, 1, 2], opts);
  const b = randomizeProps(map, [0, 1, 2], opts);
  assert.deepEqual(a.props, b.props);
  for (let i = 0; i < 3; i++) {
    const ratio = Math.abs(a.props[i].scaleX / map.props[i].scaleX);
    assert.ok(ratio >= 0.8 - 1e-9 && ratio <= 1.2 + 1e-9, `scale ratio ${ratio}`);
    assert.ok(Math.abs(a.props[i].rotation - map.props[i].rotation) <= (10 * Math.PI) / 180 + 1e-9);
  }
});

test('scenery usage lookups and image replacement', () => {
  const map = sceneryMap();
  const counts = sceneryUsageCounts(map);
  const total = [...counts.values()].reduce((s, n) => s + n, 0);
  assert.equal(total, 3);
  const trees = propsUsingScenery(map, 'TREE.BMP');
  const swapped = replacePropsScenery(map, trees, 'bush.png');
  for (const i of trees) assert.equal(swapped.scenery[swapped.props[i].style - 1].filename, 'bush.png');
  assert.deepEqual(propsUsingScenery(swapped, 'tree.bmp'), []);
});

test('bulk scenery operations keep case variants and inactive instances separate', () => {
  const map = sceneryMap();
  map.scenery = ['Tree.png', 'tree.png', 'Tree.tga'].map((filename, i) => ({ ...map.scenery[0], filename, index: i + 1 }));
  map.props = [1, 2, 3, 1].map((style, i) => ({ ...map.props[0], style, active: i !== 3, index: i }));
  assert.deepEqual(propsUsingScenery(map, 'Tree.png'), [0]);
  assert.deepEqual(propsUsingScenery(map, 'tree.bmp'), [1]);
  assert.deepEqual(propsUsingScenery(map, 'TREE.PNG'), []);
  assert.deepEqual(selectSimilarObjects(map, { ...emptySelection(), props: [0] }).props, [0]);
  assert.deepEqual([...sceneryUsageCounts(map).values()], [1, 1, 1]);
});

test('every stretch handle scales its own side and keeps the opposite side anchored', () => {
  const base = {
    index: 0,
    active: true,
    style: 1,
    width: 100,
    height: 50,
    x: 0,
    y: 0,
    rotation: 0,
    scaleX: 1,
    scaleY: 1,
    alpha: 255,
    color: { r: 255, g: 255, b: 255, a: 255 },
    level: 1,
  };
  const cases: Array<[GizmoHandleKind, number, number, [number, number, number, number]]> = [
    ['scale_e', 110, 25, [0, 110, 0, 50]],
    ['scale_w', -10, 25, [-10, 100, 0, 50]],
    ['scale_n', 50, -10, [0, 100, -10, 50]],
    ['scale_s', 50, 60, [0, 100, 0, 60]],
    ['scale_se', 110, 60, [0, 110, 0, 60]],
    ['scale_nw', -10, -10, [-10, 100, -10, 50]],
    ['scale_ne', 110, -10, [0, 110, -10, 50]],
    ['scale_sw', -10, 60, [-10, 100, 0, 60]],
  ];
  for (const [handle, wx, wy, [left, right, top, bottom]] of cases) {
    const b = computePropAabb(stretchSinglePropLocal(base, handle, wx, wy));
    const got = [b.left, b.right, b.top, b.bottom].map((v) => Math.round(v * 1000) / 1000);
    assert.deepEqual(got, [left, right, top, bottom], handle);
  }
});

test('editor scenery cleanup creates one reversible history entry and a repeat is a no-op', () => {
    const map = parsePmsFull(sample(['old.png', 'up.png'], [2]));
    const doc = new EditorDocument({ map, initialBaseName: 'cleanup' });
    const { snapshot, removedCount } = doc.removeUnusedScenery();
    assert.equal(removedCount, 1);
    assert.equal(snapshot.undoStack.length, 1);
    assert.equal(snapshot.map.props[0].style, 1);
    assert.equal(snapshot.map.scenery[0].filename, 'up.png');
    assert.equal(doc.removeUnusedScenery().snapshot, snapshot);
    assert.equal(doc.undo().map, map);
    assert.deepEqual(doc.redo().map.scenery.map(x => x.filename), ['up.png']);
});

test('the cleanup also drops an object that points at no entry of the scenery list instead of failing', () => {
    const map = parsePmsFull(sample(['old.png', 'up.png'], [2, 2]));
    Object.assign(map.props[0], { style: 7, raw: undefined });
    const { snapshot, removedCount } = new EditorDocument({ map, initialBaseName: 'lost' }).removeUnusedScenery();
    assert.equal(removedCount, 1);
    assert.deepEqual(snapshot.map.props.map(prop => [prop.index, prop.style]), [[0, 1]]);
});

test('a ragged picture whose outlines touch themselves is traced without a long wait', () => {
    let seed = 3;
    const size = 96, rgba = new Uint8ClampedArray(size * size * 4);
    for (let i = 3; i < rgba.length; i += 4) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        rgba[i] = seed / 0x7fffffff < 0.6 ? 255 : 0;
    }
    const start = performance.now();
    const { polygons } = traceImageToPolygons(rgba, size, size, { simplifyEpsilonPx: 1.6, smoothPasses: 1, minIslandPixels: 12, worldScale: 4 });
    assert.ok(polygons.length > 1000);
    assert.ok(performance.now() - start < 4000, 'about 0.2 s, and 10 s while the outlines swap the same sides again and again');
});
