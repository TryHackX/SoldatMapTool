import assert from 'node:assert/strict';
import test from 'node:test';
import { clearSoldatAssetCache } from '../src/client/renderer/assetLoader';
import { SoldatWebGLRenderer } from '../src/client/renderer/SoldatWebGLRenderer';
import { DEFAULT_RENDER_LAYERS } from '../src/client/renderer/types';
import { WeatherFrame } from '../src/client/renderer/weatherFrame';
import {
  loadWeatherTexture, makeWeatherTexture, WEATHER_SIZE, weatherKind,
} from '../src/client/renderer/weatherTexture';
import { parsePmsFull } from '../src/shared/pmsParser';
import { buildSyntheticPms } from './helpers';

test('only the three effects of the game are weather', () => {
  assert.deepEqual([0, 1, 2, 3, 99, 1.5].map(weatherKind), [null, 1, 2, 3, null, null]);
});

test('missing and malformed particle sheets yield deterministic, distinct local textures', () => {
  const opaque = { width: 576, height: 576, premultipliedData: new Uint8ClampedArray(576 * 576 * 4).fill(255) };
  const masks = new Set<number>();
  for (const kind of [1, 2, 3] as const) {
    const tile = makeWeatherTexture(kind, null);
    assert.deepEqual(makeWeatherTexture(kind, opaque), tile);
    assert.equal(tile.length, WEATHER_SIZE * WEATHER_SIZE * 4);
    let visible = 0;
    for (let i = 3; i < tile.length; i += 4) if (tile[i]) visible++;
    assert.ok(visible > 100 && visible < 10000);
    masks.add(visible);
  }
  assert.equal(masks.size, 3);
});

test('an installed particle retains premultiplied RGBA and is not modified in place', () => {
  const pixels = new Uint8ClampedArray(576 * 576 * 4);
  const color = [17, 100, 26, 126];
  pixels.set(color, 0);
  const source = pixels.slice();
  const tile = makeWeatherTexture(3, { width: 576, height: 576, premultipliedData: pixels });
  const first = tile.indexOf(126) - 3;
  assert.ok(first >= 0);
  assert.deepEqual([...tile.slice(first, first + 4)], color);
  assert.deepEqual(pixels, source);
});

test('particle tiles are shared between views and refreshed when changing game directories', async t => {
  const paths: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    paths.push(url);
    return new Response(null, { status: 404 });
  });
  clearSoldatAssetCache();
  try {
    const tile = await loadWeatherTexture(2);
    assert.equal(await loadWeatherTexture(2), tile);
    assert.equal(paths.length, 2); // Original file and the loader's PNG conversion fallback.
    assert.ok(paths.every(url => url.startsWith('/api/assets?category=sparks-gfx&name=sand.png')));
    clearSoldatAssetCache();
    assert.notEqual(await loadWeatherTexture(2), tile);
    assert.equal(paths.length, 4);
  } finally {
    clearSoldatAssetCache();
  }
});

test('camera motion follows the world, zooming preserves the center and distant particles stay readable', () => {
  for (const kind of [1, 2, 3] as const) {
    const frame = new WeatherFrame(kind, new Uint8ClampedArray());
    const camera = { centerX: 24, centerY: -10, zoom: 1 };
    frame.update(camera, 800, 600, 0);
    const center = frame.center.slice(), axes = frame.axes.slice();
    frame.update({ ...camera, zoom: 0.02 }, 800, 600, 0);
    assert.deepEqual(frame.center, center);
    assert.deepEqual(frame.axes, axes);
    frame.update({ ...camera, centerX: 34 }, 800, 600, 0);
    assert.ok(Math.abs(frame.center[0] - center[0] - axes[0] / 40) < 1e-6);
    frame.update(camera, 800, 600, 0);
    assert.deepEqual(frame.center, center);
    frame.update(camera, 800, 600, 1000 / 60);
    assert.notDeepEqual(frame.center, center);
    frame.update({ ...camera, centerX: 250000, centerY: -250000 }, 1600, 900, 1e10);
    assert.ok(frame.center.every(n => n >= 0 && n <= 1));
    assert.ok(frame.axes.every(Number.isFinite));
    assert.ok(frame.opacity[0] > frame.opacity[1] && frame.opacity[1] > frame.opacity[2]);
  }
});

test('WebGL pass is opt-in, drawn between back and mid scenery, reused across frames and released on teardown', async t => {
  // Record actual render submissions, using the normal missing-art fallback in this DOM-free test.
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  const draws: number[] = [];
  const deleted: number[] = [];
  let active = 0, programs = 0, uploads = 0;
  const gl = new Proxy<Record<string, unknown>>({
    getProgramParameter: () => true, getShaderParameter: () => true, isContextLost: () => false,
    createTexture: () => ({}), createProgram: () => ++programs,
    useProgram: (program: number) => { active = program; },
    deleteProgram: (program: number) => { deleted.push(program); },
    texImage2D: () => { uploads++; }, drawArrays: () => { draws.push(active); },
  }, { get: (obj, key) => obj[String(key)] ?? (() => {}) });
  const canvas = {
    width: 800, height: 600, getContext: () => gl, addEventListener() {}, removeEventListener() {},
  } as unknown as HTMLCanvasElement;
  const renderer = new SoldatWebGLRenderer(canvas);
  try {
    const map = parsePmsFull(buildSyntheticPms({ props: 3 }));
    map.weather = 3;
    assert.ok(await renderer.loadMap(map));
    const layers = { ...DEFAULT_RENDER_LAYERS, showBackground: false, showPolygons: false };
    renderer.render(map.polyBounds, layers);
    assert.equal(renderer.hasWeatherPass(), false);
    assert.deepEqual(draws.splice(0), [1, 1, 1]);
    const initial = uploads;
    const weather = new WeatherFrame(3, makeWeatherTexture(3, null));
    for (let i = 0; i < 2; i++) {
      weather.update({ centerX: 0, centerY: 0, zoom: 1 }, 800, 600, i * 16);
      renderer.render(map.polyBounds, layers, { weather });
      assert.equal(renderer.hasWeatherPass(), true);
      assert.deepEqual(draws.splice(0), [1, 2, 1, 1]);
    }
    assert.equal(uploads, initial + 1);
    renderer.render(map.polyBounds, layers);
    assert.deepEqual(draws, [1, 1, 1]);
  } finally {
    renderer.destroy();
    clearSoldatAssetCache();
  }
  assert.deepEqual(deleted.sort(), [1, 2]);
  assert.equal(renderer.hasWeatherPass(), false);
});
