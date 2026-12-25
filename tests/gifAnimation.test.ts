import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { overlayCounts, SceneryMotionChip } from '../src/client/components/OverlayLayerChips';
import { clearSoldatAssetCache, loadSoldatAssetImage } from '../src/client/renderer/assetLoader';
import { readGifAnimation } from '../src/client/renderer/gifAnimation';
import { SoldatWebGLRenderer } from '../src/client/renderer/SoldatWebGLRenderer';
import { DEFAULT_RENDER_LAYERS } from '../src/client/renderer/types';
import { playScenery, restartScenery, sceneryTime, setSceneryMotion } from '../src/client/utils/sceneryMotion';
import { parsePmsFull } from '../src/shared/pmsParser';
import { BLUE, gif, GREEN, RED, WHITE, type Picture } from './fixtures/gif';
import { buildSyntheticPms } from './helpers';

/** What an animation shows now: the number of the colour of every pixel, and a dot where nothing is */
function seen(animation: { pixels: ArrayLike<number>; width: number }, palette = [RED, GREEN, BLUE, WHITE]): string[] {
  const rows: string[] = [];
  for (let i = 0; i < animation.pixels.length; i += 4) {
    if (i / 4 % animation.width === 0) rows.push('');
    const at = palette.findIndex((c) => c.every((value, k) => value === animation.pixels[i + k]));
    assert.ok(animation.pixels[i + 3] === 255 ? at >= 0 : !animation.pixels[i + 3]);
    rows[rows.length - 1] += animation.pixels[i + 3] ? at : '.';
  }
  return rows;
}
function all(bytes: Uint8Array): string[][] {
  const animation = readGifAnimation(bytes)!;
  return Array.from({ length: animation.length }, (_, i) => { animation.show(i); return seen(animation); });
}

test('every picture of a GIF is laid over the one before it by the rules of the game', () => {
  // A small second picture with a see-through pixel, over a first one that stays (1), goes (2), or brings back what was before it (3)
  const pair = (disposal: number): Picture[] => [
    { rows: ['000', '000'], disposal: 1 }, { rows: ['12'], left: 1, top: 1, transparent: 2, disposal }, { rows: ['3'], disposal: 1 }];
  assert.deepEqual(all(gif(3, 2, pair(1))), [['000', '000'], ['000', '010'], ['300', '010']]);
  assert.deepEqual(all(gif(3, 2, pair(2))), [['000', '000'], ['000', '010'], ['300', '0..']]);
  assert.deepEqual(all(gif(3, 2, pair(3))), [['000', '000'], ['000', '010'], ['300', '000']]);
  // Without a rule (0) nothing stays. A browser would keep the picture.
  assert.deepEqual(all(gif(3, 2, pair(0))), [['000', '000'], ['000', '010'], ['3..', '...']]);
  // A first picture smaller than the screen of the file leaves the rest empty, whatever the background colour is
  assert.deepEqual(all(gif(3, 2, [{ rows: ['1'], left: 2 }, { rows: ['2'] }])), [['..1', '...'], ['2.1', '...']]);
  // Colours of its own, and rows that come in the interlaced order: every eighth, then the ones between
  assert.deepEqual(all(gif(1, 9, [
    { rows: ['0', '1', '2', '3', '3', '2', '1', '0', '0'], interlaced: true }, { rows: ['0'], palette: [BLUE, RED, RED, RED] },
  ])), [['0', '2', '3', '1', '2', '0', '3', '0', '1'], ['2', '2', '3', '1', '2', '0', '3', '0', '1']]);
});

test('the game\'s clock chooses the picture', () => {
  // OpenSoldat, UpdateProps: a picture is left only once more than its time has passed, and one without a time is passed over
  const animation = readGifAnimation(gif(1, 1, [
    { rows: ['0'], delay: 10 }, { rows: ['1'], delay: 0 }, { rows: ['2'], delay: 5 }, { rows: ['3'], delay: 20 }]))!;
  assert.equal(animation.duration, 35);
  const at = (hundredths: number) => animation.frameAt(hundredths / 100 + 1e-6);
  assert.deepEqual([0, 10, 11, 15, 16, 34, 35, 45, 46, 3500 + 12].map(at), [0, 0, 2, 2, 3, 3, 0, 0, 2, 2]);
  assert.equal(animation.frameAt(0), 0);
});

test('an animation goes forward picture by picture, starts over at the end and keeps to its time for decoding', () => {
  const bytes = gif(2, 1, [{ rows: ['00'] }, { rows: ['1'] }, { rows: ['2'], left: 1 }, { rows: ['3'] }]);
  const animation = readGifAnimation(bytes)!;
  assert.deepEqual([animation.shown, seen(animation)], [0, ['00']]);
  animation.show(2);
  assert.deepEqual([animation.shown, seen(animation)], [2, ['12']]);
  animation.show(1);
  assert.deepEqual([animation.shown, seen(animation)], [1, ['10']], 'an earlier picture is made anew, without the later ones');
  // Without time left it still goes on by one picture, so it never stands still for good
  animation.show(3, 0);
  assert.equal(animation.shown, 2);
  animation.show(3, -5);
  assert.deepEqual([animation.shown, seen(animation)], [3, ['32']]);
});

test('a broken picture ends the round, as in the game', () => {
  const good: Picture[] = [{ rows: ['0'], delay: 3 }, { rows: ['1'], delay: 4 }];
  const lengths = (bytes: Uint8Array) => {
    const animation = readGifAnimation(bytes)!;
    animation.show(animation.length - 1);
    return [animation.length, animation.duration, animation.shown, seen(animation)[0]];
  };
  assert.deepEqual(lengths(gif(1, 1, good)), [2, 7, 1, '1']);
  // Pixels before the table is emptied first, and a code that does not exist yet
  for (const codes of [[1, 5], [4, 0, 7, 5]]) {
    assert.deepEqual(lengths(gif(1, 1, [...good, { rows: ['2'], codes }, { rows: ['3'] }])), [2, 7, 0, '0']);
  }
  // A picture beyond the screen of the file, or a file that breaks off, ends the list at once
  assert.deepEqual(lengths(gif(1, 1, [...good, { rows: ['2'], left: 1 }, { rows: ['3'] }])), [2, 7, 1, '1']);
  const whole = gif(1, 1, [...good, { rows: ['2'] }]);
  assert.deepEqual(lengths(whole.subarray(0, whole.length - 12)), [2, 7, 1, '1']);
  assert.equal(readGifAnimation(gif(1, 1, [{ rows: ['0'], codes: [1, 5] }, ...good])), undefined);
});

test('only a GIF with two pictures and a time is an animation', () => {
  assert.equal(readGifAnimation(gif(1, 1, [{ rows: ['0'] }])), undefined);
  assert.equal(readGifAnimation(gif(1, 1, [{ rows: ['0'], delay: 0 }, { rows: ['1'], delay: 0 }])), undefined);
  assert.equal(readGifAnimation(gif(0, 1, [{ rows: ['0'] }, { rows: ['1'] }])), undefined);
  assert.equal(readGifAnimation(Uint8Array.from(Buffer.from('\x89PNG\r\n\x1a\n and more than fourteen bytes'))), undefined);
  assert.equal(readGifAnimation(new Uint8Array(3)), undefined);
});

test('a GIF packed by another program is read to the pixel', async () => {
  // Noise fills the table of the packing several times, with codes of every length, and soft areas use its long ones
  const width = 160, height = 110, count = 4, raw = Buffer.alloc(width * height * count * 4);
  let seed = 7;
  for (let i = 0; i < width * height * count; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const c = i % width < 100 ? (seed >> 8) % 200 : Math.floor(i / width / 9) * 10;
    raw.set([c, (c * 7) & 255, (c * 13) & 255, i % 31 && c !== 60 ? 255 : 0], i * 4);
  }
  for (const interFrameMaxError of [0, 8]) {
    const file = await sharp(raw, { raw: { width, height: height * count, channels: 4, pageHeight: height } })
      .gif({ delay: [50, 80, 30, 20], dither: 0, effort: 1, interFrameMaxError }).toBuffer();
    const other = await sharp(file, { animated: true }).ensureAlpha().raw().toBuffer();
    const animation = readGifAnimation(new Uint8Array(file))!;
    assert.deepEqual([animation.length, animation.width, animation.height, animation.duration], [count, width, height, 18]);
    // Twice round, to start over as well
    for (let i = 0; i < count * 2; i++) {
      animation.show(i % count);
      const page = other.subarray(i % count * width * height * 4, (i % count + 1) * width * height * 4);
      const wrong = Array.from({ length: width * height }, (_, p) => p * 4)
        .filter((p) => animation.pixels[p + 3] !== page[p + 3] || (page[p + 3] && [0, 1, 2].some((k) => animation.pixels[p + k] !== page[p + k])));
      assert.equal(wrong.length, 0, `picture ${i}`);
    }
  }
});

/** The renderer over a graphics card that only notes what is put on it */
function fakeCard() {
  const uploads: Array<{ texture: unknown; x: number; y: number; rows: string[] }> = [];
  let bound: unknown, textures = 0;
  const gl = new Proxy<Record<string, unknown>>({
    getProgramParameter: () => true, getShaderParameter: () => true, isContextLost: () => false,
    createTexture: () => ++textures, bindTexture: (_: unknown, texture: unknown) => { bound = texture; },
    FRAMEBUFFER_COMPLETE: 1, checkFramebufferStatus: () => 1,
    texSubImage2D: (_t: unknown, _l: unknown, x: number, y: number, width: number, _h: unknown, _f: unknown, _b: unknown, pixels: Uint8ClampedArray) => {
      uploads.push({ texture: bound, x, y, rows: seen({ pixels: pixels.slice(), width }) });
    },
  }, { get: (obj, key) => obj[String(key)] ?? (() => {}) });
  const canvas = { width: 80, height: 60, getContext: () => gl, addEventListener() {}, removeEventListener() {} } as unknown as HTMLCanvasElement;
  return { renderer: new SoldatWebGLRenderer(canvas), uploads: () => uploads.splice(0) };
}
/** The game folder of a test: the scenery files by name, every other picture is missing */
function serve(files: Record<string, Uint8Array>) {
  return async (url: string) => {
    const file = files[new URL(url, 'http://test').searchParams.get('name') ?? ''];
    return file ? new Response(Uint8Array.from(file)) : new Response(null, { status: 404 });
  };
}
const flame = gif(2, 1, [{ rows: ['00'], delay: 10 }, { rows: ['11'], delay: 10 }, { rows: ['22'], delay: 10 }]);

test('a scenery file is an animation by what it holds; what stands still keeps the first picture', async (t) => {
  clearSoldatAssetCache();
  t.mock.method(globalThis, 'fetch', serve({ 'flame.bmp': flame }));
  try {
    const asset = (await loadSoldatAssetImage('scenery-gfx', 'flame.bmp', true))!;
    assert.deepEqual([asset.width, asset.height, seen({ pixels: asset.premultipliedData, width: 2 })], [2, 1, ['00']]);
    asset.animation!.show(1);
    // Pure green is a colour of an animation. Only single pictures have the colour key.
    assert.deepEqual(seen(asset.animation!), ['11']);
    assert.deepEqual(seen({ pixels: asset.premultipliedData, width: 2 }), ['00'], 'the first picture is kept apart');
    assert.equal(await loadSoldatAssetImage('scenery-gfx', 'flame.bmp', true), asset, 'all previews share one decoder');
  } finally { clearSoldatAssetCache(); }
});

test('a picture too large for the graphics card is refused before any memory is taken for it', async (t) => {
  clearSoldatAssetCache();
  const bomb = gif(9000, 9000, [{ rows: ['0'], delay: 5 }, { rows: ['1'], delay: 5 }]);
  assert.ok(readGifAnimation(bomb) === undefined);
  const png = Buffer.alloc(33);
  png.write('\x89PNG\r\n\x1a\n', 'latin1'); png.write('IHDR', 12); png.writeUInt32BE(20000, 16); png.writeUInt32BE(100, 20);
  const bmp = Buffer.alloc(54);
  bmp.write('BM'); bmp.writeInt32LE(9000, 18); bmp.writeInt32LE(-9000, 22);
  let decoded = 0, closed = 0;
  globalThis.createImageBitmap = (async () => { decoded++; return { width: 16369, height: 1, close: () => { closed++; } }; }) as unknown as typeof createImageBitmap;
  t.after(() => { Reflect.deleteProperty(globalThis, 'createImageBitmap'); });
  t.mock.method(globalThis, 'fetch', serve({ 'bomb.gif': bomb, 'wide.png': png, 'big.bmp': bmp, 'photo.jpg': Buffer.from('any other picture') }));
  try {
    for (const name of ['bomb.gif', 'wide.png', 'big.bmp']) assert.equal(await loadSoldatAssetImage('scenery-gfx', name, true), null, name);
    assert.equal(decoded, 0);
    assert.equal(await loadSoldatAssetImage('scenery-gfx', 'photo.jpg', true), null);
    assert.deepEqual([decoded, closed], [1, 1]);
  } finally { clearSoldatAssetCache(); }
});

test('a preview shows the picture of its time, and everything without a time shows the first one', async (t) => {
  clearSoldatAssetCache();
  t.mock.method(globalThis, 'fetch', serve({ 'flame.gif': flame }));
  const left = fakeCard(), right = fakeCard();
  try {
    const map = parsePmsFull(buildSyntheticPms({ props: 4, scenery: ['flame.gif', 'stone.png'] }));
    for (const { renderer } of [left, right]) {
      assert.equal(renderer.hasAnimations(), false);
      assert.ok(await renderer.loadMap(map));
      assert.equal(renderer.hasAnimations(), true);
    }
    const draw = ({ renderer, uploads }: typeof left, time?: number) => {
      const due = renderer.hasNextPicture(time);
      renderer.render(map.polyBounds, DEFAULT_RENDER_LAYERS, { time });
      assert.equal(renderer.hasNextPicture(time), false);
      const done = uploads();
      assert.equal(done.length, due ? 1 : 0, 'the card gets a picture only when another one is due, once for all placements');
      return done[0]?.rows[0];
    };
    assert.equal(draw(left), undefined, 'loaded with the first picture');
    assert.equal(draw(left, 0.05), undefined);
    left.renderer.render(map.polyBounds, DEFAULT_RENDER_LAYERS, { time: 0.15 });
    const [upload] = left.uploads();
    assert.deepEqual([upload.x, upload.y, upload.rows], [8, 8, ['11']], 'inside the empty border of the texture');
    assert.equal(draw(left, 0.18), undefined);
    assert.equal(draw(left, 0.25), '22');
    // The other map stays in step, however far the shared file has been decoded
    assert.equal(draw(right, 0.25), '22');
    // The minimap, a screenshot or motion turned off: the first picture, and the preview goes on where it was
    assert.equal(draw(left), '00');
    assert.equal(draw(right, 0.25), undefined);
    assert.equal(draw(left, 0.25), '22');
    left.renderer.renderOffscreenUnpremultiplied(map.polyBounds, DEFAULT_RENDER_LAYERS, 4, 4);
    assert.deepEqual(left.uploads().map((u) => u.rows[0]), ['00'], 'baked layers too');
    assert.equal(draw(left, 0.35), undefined, 'the next round starts with the first picture');
    assert.equal(draw(left, 0.45), '11');
    // An editor that takes away the last flame stops the motion without loading the map again
    const without = { ...map, props: map.props.filter((prop) => prop.style !== 1) };
    assert.equal(left.renderer.updateMapFast(without), true);
    assert.deepEqual([left.renderer.hasAnimations(), left.renderer.hasNextPicture(0.55)], [false, false]);
    assert.equal(left.renderer.updateMapFast(map), true);
    assert.equal(left.renderer.hasAnimations(), true);
  } finally {
    left.renderer.destroy();
    right.renderer.destroy();
    clearSoldatAssetCache();
  }
});

test('one clock for the page: it never goes back, stands during a pause and starts again with a map', () => {
  const start = sceneryTime(1e6);
  const after = (now: number) => Math.round((sceneryTime(1e6 + now) - start) * 1000);
  assert.deepEqual([after(16), after(16), after(10), after(33)], [16, 16, 16, 33], 'two pictures of one frame have one time');
  assert.equal(after(60033), 283, 'a minute under another window is no minute of play');
  restartScenery();
  assert.equal(sceneryTime(1e6 + 60033), 0);
  assert.equal(Math.round(sceneryTime(1e6 + 60053) * 1000), 20);
});

test('a stage draws once, and again only when a GIF has another picture', (t) => {
  // Node has no animation frames
  let waiting = new Map<number, FrameRequestCallback>(), ids = 0;
  const browser: Pick<Window, 'requestAnimationFrame' | 'cancelAnimationFrame'> = {
    requestAnimationFrame: (callback) => { waiting.set(++ids, callback); return ids; },
    cancelAnimationFrame: (id) => { waiting.delete(id); },
  };
  Object.assign(globalThis, browser);
  t.after(() => { for (const name of Object.keys(browser)) Reflect.deleteProperty(globalThis, name); });
  let now = 5e6, due = false, gifs = true;
  const renderer = { hasAnimations: () => gifs, hasNextPicture: () => due };
  const drawn: Array<number | undefined> = [];
  const frame = () => { const ready = waiting; waiting = new Map(); now += 16; ready.forEach((callback) => callback(now)); return [drawn.length, waiting.size]; };
  sceneryTime(now);
  restartScenery();
  const draw = (time?: number) => { drawn.push(time); };
  const stop = playScenery(renderer, true, draw);
  assert.deepEqual([frame(), frame()], [[1, 1], [1, 1]]);
  due = true;
  assert.deepEqual(frame(), [2, 1]);
  assert.deepEqual(drawn, [0.016, 0.048]);
  stop();
  assert.deepEqual(frame(), [2, 0]);
  // Turned off, or without a GIF: one drawing, and no loop
  playScenery(renderer, false, draw);
  assert.deepEqual([frame(), drawn[2]], [[3, 0], undefined]);
  gifs = false;
  playScenery(renderer, true, draw);
  assert.deepEqual(frame(), [4, 0]);
});

test('a system that asks for less motion is heard until somebody chooses, and the choice is kept', async (t) => {
  const start = async (saved: string | null, matches: boolean) => {
    const store = { saved };
    Object.defineProperty(globalThis, 'window', { configurable: true, value: {
      matchMedia: () => ({ matches, addEventListener() {}, removeEventListener() {} }),
      localStorage: { getItem: () => store.saved, setItem: (_: string, value: string) => { store.saved = value; } },
    } });
    // The module as a freshly opened page has it
    const file = `../src/client/utils/sceneryMotion.ts?${saved}-${matches}`;
    const page = await import(file) as typeof import('../src/client/utils/sceneryMotion');
    return { store, page, moves: () => renderToStaticMarkup(createElement(() => String(page.useSceneryMotion()))) };
  };
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });
  assert.equal((await start(null, false)).moves(), 'true');
  const calm = await start(null, true);
  assert.equal(calm.moves(), 'false');
  calm.page.setSceneryMotion(true);
  assert.deepEqual([calm.moves(), calm.store.saved], ['true', '1']);
  assert.equal((await start('1', true)).moves(), 'true');
  assert.equal((await start('0', false)).moves(), 'false');
});

test('one button in every window turns the GIFs on and off', () => {
  const chip = (count?: number) => renderToStaticMarkup(createElement(SceneryMotionChip, { count }));
  assert.match(chip(3), /aria-pressed="true"[^>]*title="Play the animated GIF scenery[^>]*>.*<span>GIFs<\/span><span[^>]*>3<\/span>/);
  setSceneryMotion(false);
  assert.match(chip(), /aria-pressed="false".*<span>GIFs<\/span><\/button>/);
  setSceneryMotion(true);
  const map = parsePmsFull(buildSyntheticPms({ props: 6, scenery: ['Flame.GIF', 'stone.png', 'gif.bmp'] }));
  assert.equal(overlayCounts(map).gifs, 2);
  map.props[0].active = false;
  assert.equal(overlayCounts(map).gifs, 1);
});
