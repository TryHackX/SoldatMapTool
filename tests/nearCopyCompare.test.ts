import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { chooseMap, CompareWindow, NearCopyCompare, PairDifferences, PlayCaution, readLayers, SceneryAge } from '../src/client/components/NearCopyCompare';
import { pickMap, SelectedMapsCompare, SelectedPairs, stepFrom } from '../src/client/components/SelectedMapsCompare';
import { changeMarks, readChangeChoice, seenChanges, ShowChanges, storeChangeChoice, storedChangeChoice, type ChangeChoice, type SeenChanges } from '../src/client/components/ShowChanges';
import { MapStage, StageControls } from '../src/client/components/MapStage';
import { TerrainLegend } from '../src/client/components/TerrainLegend';
import { STAGE_OVERLAYS } from '../src/client/renderer/types';
import {
  around, cameraOn, fitStage, mirroredCamera, movePairView, NEW_PAIR_VIEW, pairCameras, pairFrames, stageCamera, visibleWorld, WHOLE_STAGE, zoomStageAt,
  type PairView, type StageBox, type StageCamera, type WorldFrame,
} from '../src/client/utils/stageCamera';
import { createEmptyMap, makeQuadPolys } from '../src/shared/emptyMap';
import { mapMove } from '../src/shared/mapMove';
import { changesPlay, playLabels, playsDifferently, type MapDifference, type NearCopyMember, type SelectedMaps } from '../src/shared/nearCopyTypes';

const near = (a: number, b: number) => Math.abs(a - b) < 1e-12;
const same = (a: StageCamera, b: StageCamera) => near(a.zoom, b.zoom) && near(a.u, b.u) && near(a.v, b.v);

test('a stage camera never looks past the stage', () => {
  assert.deepEqual(stageCamera(1, .4, -.2), WHOLE_STAGE);
  assert.deepEqual(stageCamera(4, .9, -.1), { zoom: 4, u: .75, v: 0 });
  assert.deepEqual(stageCamera(2, .25, .5), { zoom: 2, u: .25, v: .5 });
});

test('zooming keeps the place under the cursor and stays between the whole view and the limit', () => {
  const start = stageCamera(2, .3, .1);
  const fx = .25, fy = .6;
  const closer = zoomStageAt(start, fx, fy, 3, 32);
  assert.equal(closer.zoom, 6);
  // The stage point under the cursor: the window's corner plus the cursor's share of the window
  assert.ok(near(start.u + fx / start.zoom, closer.u + fx / closer.zoom));
  assert.ok(near(start.v + fy / start.zoom, closer.v + fy / closer.zoom));
  assert.equal(zoomStageAt(start, fx, fy, 100, 32).zoom, 32);
  assert.deepEqual(zoomStageAt(start, fx, fy, .01, 32), WHOLE_STAGE);
});

test('the camera of a mirrored copy shows the same place from the other side', () => {
  const camera = stageCamera(4, .1, .3);
  const twin = mirroredCamera(camera);
  // The window [u, u + 1/zoom] of one map is the window [1 - u - 1/zoom, 1 - u] of its mirror image
  assert.ok(same(twin, { zoom: 4, u: 1 - .1 - .25, v: .3 }));
  assert.ok(same(mirroredCamera(twin), camera));
  assert.ok(same(mirroredCamera(WHOLE_STAGE), WHOLE_STAGE));
  // A window that touches the left edge touches the right edge of the mirrored copy
  assert.ok(same(mirroredCamera(stageCamera(8, 0, 0)), { zoom: 8, u: .875, v: 0 }));
});

test('linked maps share one camera, and a new map starts both from the whole view', () => {
  const moved = movePairView(pairCameras(NEW_PAIR_VIEW, 'a', 'b', true, false), 'right', stageCamera(4, .5, .25), true, false);
  assert.deepEqual(moved, { leftId: 'a', rightId: 'b', left: { zoom: 4, u: .5, v: .25 }, right: { zoom: 4, u: .5, v: .25 } });
  assert.deepEqual(pairCameras(moved, 'a', 'b', true, false), moved);
  // The next map of the group comes on the right: neither pane keeps a close-up of a map that is gone
  assert.deepEqual(pairCameras(moved, 'a', 'c', true, false), { leftId: 'a', rightId: 'c', left: WHOLE_STAGE, right: WHOLE_STAGE });
  assert.deepEqual(pairCameras(moved, 'c', 'b', true, false), { leftId: 'c', rightId: 'b', left: WHOLE_STAGE, right: WHOLE_STAGE });
});

test('a linked mirrored copy follows the other way, whichever map is moved', () => {
  const start = pairCameras(NEW_PAIR_VIEW, 'a', 'b', true, true);
  const byLeft = movePairView(start, 'left', stageCamera(4, .1, .3), true, true);
  assert.ok(same(byLeft.left, { zoom: 4, u: .1, v: .3 }) && same(byLeft.right, { zoom: 4, u: .65, v: .3 }));
  const byRight = movePairView(start, 'right', stageCamera(4, .65, .3), true, true);
  assert.ok(same(byRight.left, byLeft.left) && same(byRight.right, byLeft.right));
  // The comparison that says "mirrored" arrives after the maps: the right camera is worked out when it is read
  const early = movePairView(pairCameras(NEW_PAIR_VIEW, 'a', 'b', true, false), 'left', stageCamera(4, .1, .3), true, false);
  assert.ok(same(pairCameras(early, 'a', 'b', true, true).right, { zoom: 4, u: .65, v: .3 }));
});

test('unlinked maps move on their own and each keeps its view while its map stays', () => {
  const start = pairCameras(NEW_PAIR_VIEW, 'a', 'b', false, false);
  const left = movePairView(start, 'left', stageCamera(2, .5, 0), false, false);
  assert.deepEqual(left.right, WHOLE_STAGE);
  const both = movePairView(left, 'right', stageCamera(8, .2, .2), false, false);
  assert.deepEqual([both.left, both.right], [{ zoom: 2, u: .5, v: 0 }, { zoom: 8, u: .2, v: .2 }]);
  const next = pairCameras(both, 'a', 'c', false, false);
  assert.deepEqual([next.left, next.right], [{ zoom: 2, u: .5, v: 0 }, WHOLE_STAGE]);
  // Linking brings the right map to the place the left one shows
  const linked: PairView = pairCameras(both, 'a', 'b', true, false);
  assert.deepEqual(linked.right, linked.left);
  assert.deepEqual(linked.left, { zoom: 2, u: .5, v: 0 });
});

const bounds = (left: number, top: number, right: number, bottom: number): WorldFrame => ({ left, top, right, bottom, width: right - left, height: bottom - top });

/** A stage as MapStage measures it: a frame fitted into a picture of this size on the screen */
function stageOn(frame: WorldFrame, width: number, height: number, whole = frame): StageBox {
  const { left, top, width: w, height: h } = fitStage(frame, Math.max(80, Math.round(1000 * height / width)));
  return { left, top, width: w, height: h, pixels: width / w, maxZoom: 32, content: around(frame, whole) };
}

/** The part of the world in the picture and the size of a world pixel on the screen */
function picture({ zoom, u, v, on }: StageCamera) {
  assert.ok(on);
  const left = on.left + u * on.width, top = on.top + v * on.height;
  return { left, top, right: left + on.width / zoom, bottom: top + on.height / zoom, pixels: on.pixels * zoom };
}

/** The camera that puts a point of the world at (fx, fy) of the picture, as far as the stage goes */
function lookAt(on: StageBox, zoom: number, x: number, y: number, fx = .5, fy = .5): StageCamera {
  return { ...stageCamera(zoom, (x - on.left) / on.width - fx / zoom, (y - on.top) / on.height - fy / zoom), on };
}

const close = (a: number, b: number, tolerance = 1e-6) => Math.abs(a - b) <= tolerance;

test('the other view shows the same place of the map in the same size', () => {
  // ctf__ac_9 in a window 1600 x 900: both views are 591 pixels high, and the slider is twice as wide
  const frame = bounds(-7952, -2432, 7952, 2432), flag = { x: 7360, y: 2160 };
  const side = stageOn(frame, 761, 591), slider = stageOn(frame, 1538, 591);
  const near = lookAt(side, 6.05, flag.x, flag.y, .95, .67), before = picture(near);
  const shows = (p: ReturnType<typeof picture>) => p.left < flag.x && flag.x < p.right && p.top < flag.y && flag.y < p.bottom;
  assert.ok(shows(before));
  // The numbers of one stage mean another place on the other: the flags were gone from the picture
  assert.ok(!shows(picture({ ...near, on: slider })));
  const after = picture(cameraOn(near, slider));
  assert.ok(shows(after));
  assert.ok(close(after.pixels, before.pixels));
  assert.ok(close((after.top + after.bottom) / 2, (before.top + before.bottom) / 2, 2), 'the same height in the picture');
  // From the slider the picture is half as wide: the same part of the map, not the middle of it without the flags
  const wide = lookAt(slider, 9.4, flag.x, flag.y, .95, .85);
  const half = cameraOn(wide, side);
  assert.ok(shows(picture(wide)) && shows(picture(half)));
  assert.ok(close(half.zoom, 9.4));
});

test('whatever a view shows of a map is still there on a stage of any other shape', () => {
  const sizes: Array<[number, number]> = [[761, 591], [1538, 591], [644, 395], [1304, 392], [758, 202], [400, 700]];
  const maps: Array<[WorldFrame, WorldFrame]> = [
    [bounds(-7952, -2432, 7952, 2432), bounds(-7953, -2435, 7956, 2441)], // very wide
    [bounds(-672, -1400, 280, 1400), bounds(-672, -1400, 280, 1404)], // tall
    [bounds(0, 0, 900, 900), bounds(-300, -250, 950, 900)], // scenery and spawn points beside the polygons
  ];
  let kept = 0, fitted = 0;
  for (const [frame, whole] of maps) for (const [fw, fh] of sizes) for (const [tw, th] of sizes) {
    const from = stageOn(frame, fw, fh, whole), to = stageOn(frame, tw, th, whole);
    for (const zoom of [1.2, 3, 9, 32]) for (const x of [0, .4, .5, 1]) for (const y of [0, .5, .8, 1]) {
      const camera = { ...stageCamera(zoom, x * (1 - 1 / zoom), y * (1 - 1 / zoom)), on: from };
      const next = cameraOn(camera, to), a = picture(camera), b = picture(next);
      const where = JSON.stringify({ frame, from: [fw, fh], to: [tw, th], zoom, x, y });
      assert.equal(next.on, to);
      assert.ok(next.zoom >= 1 && next.zoom <= 32, where);
      assert.ok(next.u >= 0 && next.v >= 0 && next.u <= 1 - 1 / next.zoom + 1e-12 && next.v <= 1 - 1 / next.zoom + 1e-12, where);
      const seen = [Math.max(a.left, from.content.left), Math.max(a.top, from.content.top), Math.min(a.right, from.content.right), Math.min(a.bottom, from.content.bottom)];
      if (seen[2] <= seen[0] || seen[3] <= seen[1]) continue;
      // What lies beyond the edge of the other stage cannot be shown on it at any zoom
      const edge = [Math.max(seen[0], to.left), Math.max(seen[1], to.top), Math.min(seen[2], to.left + to.width), Math.min(seen[3], to.top + to.height)];
      assert.ok(b.left <= edge[0] + 1e-6 && b.top <= edge[1] + 1e-6 && b.right >= edge[2] - 1e-6 && b.bottom >= edge[3] - 1e-6, where);
      // Nothing is blown up, unless the whole view of this stage is larger already
      assert.ok(next.zoom === 1 || b.pixels <= a.pixels + 1e-9, where);
      if ((seen[2] - seen[0]) * a.pixels <= tw && (seen[3] - seen[1]) * a.pixels <= th && a.pixels <= to.pixels * 32 && a.pixels >= to.pixels) {
        assert.ok(close(b.pixels, a.pixels, 1e-9), where);
        fitted++;
      }
      kept++;
    }
  }
  assert.ok(kept > 3000 && fitted > 1000, `${kept} ${fitted}`);
});

test('the empty room beside a tall map does not shrink the picture', () => {
  const frame = bounds(-672, -1400, 280, 1400);
  const slider = stageOn(frame, 1538, 543), side = stageOn(frame, 761, 543);
  // Twice as wide as the other view, but the map fills only the middle of it
  const wide = lookAt(slider, 2.2, -196, -400), next = cameraOn(wide, side);
  assert.ok(picture(wide).right - picture(wide).left > side.width / 2.2 * 1.9);
  assert.ok(close(picture(next).pixels, picture(wide).pixels));
  // A window with nothing of the map in it is kept as it is, as far as the other stage goes
  const beside = cameraOn({ ...stageCamera(8, 0, .4), on: slider }, side);
  assert.ok(beside.zoom >= 1 && beside.u === 0);
});

test('the whole view stays whole, and a stage of the same size changes nothing', () => {
  const frame = bounds(0, 0, 4000, 1200), side = stageOn(frame, 761, 591), slider = stageOn(frame, 1538, 591);
  assert.ok(same(cameraOn({ ...WHOLE_STAGE, on: side }, slider), WHOLE_STAGE));
  const near = lookAt(side, 7.3, 3100, 900);
  assert.equal(cameraOn(near, side), near);
  assert.equal(cameraOn(near, undefined), near);
  const again = cameraOn(near, stageOn(frame, 761, 591));
  assert.ok(close(again.zoom, near.zoom, 1e-9) && close(again.u, near.u, 1e-9) && close(again.v, near.v, 1e-9));
  // A camera set before the stage was measured belongs to the stage that comes
  assert.deepEqual(cameraOn({ zoom: 4, u: .5, v: .25 }, side), { zoom: 4, u: .5, v: .25, on: side });
});

test('changing the view and back leaves both maps where they were, linked or not', () => {
  const frame = bounds(-2698, -723, 2698, 723);
  const side = () => ({ left: stageOn(frame, 761, 540), right: stageOn(frame, 761, 540) });
  const split = { left: stageOn(frame, 1538, 540), right: stageOn(frame, 1538, 540) };
  const start = side();
  let view = pairCameras(NEW_PAIR_VIEW, 'a', 'b', false, false, start);
  view = movePairView(view, 'left', lookAt(start.left, 4, -2400, -50), false, false, start);
  view = movePairView(view, 'right', lookAt(start.right, 6, 500, 90), false, false, start);
  // One picture: the right map goes where the left one is, with the very same numbers, or the two would not lie on each other
  const inSlider = pairCameras(view, 'a', 'b', true, false, split);
  assert.deepEqual([inSlider.right.zoom, inSlider.right.u, inSlider.right.v], [inSlider.left.zoom, inSlider.left.u, inSlider.left.v]);
  // The height of a stage is rounded to whole units, so the size may differ by a thousandth
  assert.ok(close(picture(inSlider.left).pixels / picture(view.left).pixels, 1, .002));
  const mirrored = pairCameras(view, 'a', 'b', true, true, split), twin = mirroredCamera(mirrored.left);
  assert.deepEqual([mirrored.right.zoom, mirrored.right.u, mirrored.right.v], [twin.zoom, twin.u, twin.v]);
  // Back without a move, on new stages of the old size: each map where it was
  const back = pairCameras(view, 'a', 'b', false, false, side());
  for (const name of ['left', 'right'] as const) for (const key of ['zoom', 'u', 'v'] as const) assert.ok(close(back[name][key], view[name][key], 1e-9), name + key);
  // After a move in the slider both maps show the place seen there
  const moved = movePairView(inSlider, 'left', zoomStageAt(inSlider.left, .3, .5, 2, 32), true, false, split);
  const after = pairCameras(moved, 'a', 'b', false, false, side()), there = picture(moved.left);
  for (const shown of [picture(after.left), picture(after.right)]) {
    assert.ok(shown.left <= Math.max(there.left, frame.left) + 1e-6 && shown.right >= Math.min(there.right, frame.right) - 1e-6);
  }
});

const map = createEmptyMap();
map.polygons = makeQuadPolys(0, 0, 350, 100);
const frame = { left: 0, top: 0, right: 350, bottom: 100, width: 350, height: 100 };

test('a stage draws the camera its caller keeps, and its own camera without one', () => {
  const own = renderToStaticMarkup(createElement(MapStage, { map, frame }));
  assert.match(own, />1×</);
  const kept = renderToStaticMarkup(createElement(MapStage, {
    map, frame, camera: { zoom: 4, u: .25, v: .5 }, onCamera() {},
  }));
  assert.match(kept, />4×</);
  // A camera nobody can move would leave the zoom buttons of the stage dead
  const fixed = renderToStaticMarkup(createElement(MapStage, { map, frame, camera: { zoom: 4, u: 0, v: 0 } }));
  assert.match(fixed, />1×</);
  assert.deepEqual(visibleWorld({ left: 100, top: 50, width: 400, height: 200 }, { zoom: 4, u: .25, v: .5 }), { left: 200, top: 150, right: 300, bottom: 200 });
});

test('the left map of a comparison is the one before the arrow in the listed values', async () => {
  const { compareMaps } = await import('../src/server/nearCopies');
  const { prepareMapForSave } = await import('../src/shared/pmsCompiler');
  const { serializePms } = await import('../src/shared/pmsParser');
  const leftMap = createEmptyMap({ texture: 'rock.bmp', title: 'left' });
  leftMap.polygons = makeQuadPolys(0, 0, 350, 100);
  leftMap.medikits = 0;
  const rightMap = structuredClone(leftMap);
  rightMap.mapName = 'right';
  rightMap.medikits = 6;
  const save = (m: typeof leftMap) => serializePms(prepareMapForSave(m, { geometryDirty: true }));
  const { differences } = compareMaps(save(leftMap), save(rightMap));
  assert.deepEqual(differences.find((d) => d.params?.label === 'Medikits')?.params, { label: 'Medikits', left: '0', right: '6' });
  assert.deepEqual(differences.find((d) => d.params?.label === 'Map description')?.params, { label: 'Map description', left: 'left', right: 'right' });
});

test('in the list of differences the left map stands before the arrow', () => {
  const list = (differences: MapDifference[], identicalBytes = false) => renderToStaticMarkup(createElement(PairDifferences, {
    comparison: { score: 1, terrain: 1, scenery: 1, mirrored: false, identicalBytes, shared: 1, alike: true, differences },
  }));
  const changed: MapDifference = { message: '{label}: {count} of {total} changed', params: { label: 'Polygons', count: 1, total: 571 } };
  // The server compares the map on the left with the map on the right, and the caption over the list uses the labels above the two maps
  const values = list([{ message: '{label}: {left} → {right}', params: { label: 'Grenades', left: 0, right: 8 } }, changed]);
  assert.match(values, /<ul[^>]*><li[^>]*>Grenades: 0 → 8<\/li><li[^>]*>Polygons: 1 of 571 changed<\/li>/);
  assert.match(list([{ message: '{label}: {left} → {right}, {same} unchanged', params: { label: 'Colliders', left: 4, right: 6, same: 3 } }]), />Colliders: 4 → 6, 3 unchanged</);
  assert.match(list([{ message: 'Scenery files: {count} differ', params: { count: 1 } }, { message: '{file}', params: { file: 'a.png → b.bmp' } }]), />a\.png → b\.bmp</);
  assert.match(list([]), />No differences in the compared map data; the files differ in other bytes\.</);
  assert.match(list([], true), />No differences in the map data\.</);
});

test('a pair plays differently when a listed difference changes the game, not when the map was only moved', () => {
  const line = (label: string): MapDifference => ({ message: '{label}: {left} → {right}', params: { label, left: 5, right: 8 } });
  for (const label of ['Jet fuel', 'Grenades', 'Medikits', 'Walls players walk through', 'Spawn points', 'Colliders', 'Waypoints']) assert.ok(changesPlay(line(label)), label);
  for (const label of ['Map description', 'Texture', 'Top background colour', 'Weather', 'Steps', 'Map size', 'Polygons', 'Gaps inside walls', 'Sceneries placed'])
    assert.ok(!changesPlay(line(label)), label);
  for (const message of ['Whole map moved by {dx}, {dy} px', 'Part of the map moved by {dx}, {dy} px'])
    assert.ok(!changesPlay({ message, params: { dx: 3, dy: 0 } }), message);
  assert.ok(!changesPlay({ message: '{file}', params: { file: 'a.png → b.bmp' } }));
  const moved = { gameplay: 'one' }, original = { gameplay: 'two' };
  // A copy saved with the whole map moved has another digest and the same game: the comparison knows
  assert.equal(playsDifferently(original, moved, { differences: [{ message: 'Whole map moved by {dx}, {dy} px', params: { dx: 3, dy: 0 } }, line('Texture')] }), false);
  assert.equal(playsDifferently(original, original, { differences: [line('Texture'), line('Spawn points')] }), true);
  assert.equal(playsDifferently(original, original, { differences: [{ message: '{label}: {count} of {total} changed', params: { label: 'Waypoints', count: 2, total: 40 } }] }), true);
  // No comparison (the request failed): the digests of the search decide, and an unknown digest is no proof of sameness
  assert.equal(playsDifferently(original, moved), true);
  assert.equal(playsDifferently(original, { gameplay: 'two' }), false);
  assert.equal(playsDifferently({ gameplay: '' }, { gameplay: '' }), true);
});

test('the warning names the reason, and the list marks the lines that change the game', () => {
  const caution = renderToStaticMarkup(createElement(PlayCaution, { labels: [] }));
  assert.match(caution, /title="These two maps do not play the same[^"]*"/);
  assert.match(caution, />Plays differently<\/span>/);
  // Most pairs left for the owner differ in something: the warning says in what, so bots and spawn points read apart
  assert.match(renderToStaticMarkup(createElement(PlayCaution, { labels: ['Spawn points', 'Waypoints'] })),
    />Plays differently: Spawn points, Waypoints<\/span>/);
  assert.deepEqual(playLabels({ differences: [
    { message: '{label}: {left} → {right}', params: { label: 'Texture', left: 'a', right: 'b' } },
    { message: '{label}: {left} → {right}', params: { label: 'Spawn points', left: 5, right: 8 } },
    { message: '{label}: {count} of {total} changed', params: { label: 'Waypoints', count: 2, total: 40 } },
    { message: '{file}', params: { file: 'a.png → b.bmp' } },
  ] }), ['Spawn points', 'Waypoints']);
  assert.deepEqual(playLabels(), []);
  const html = renderToStaticMarkup(createElement(PairDifferences, { comparison: { score: 1, terrain: 1, scenery: 1, mirrored: false, identicalBytes: false, shared: 1, alike: true,
    differences: [
      { message: '{label}: {left} → {right}', params: { label: 'Grenades', left: 0, right: 8 } },
      { message: '{label}: {count} of {total} changed', params: { label: 'Polygons', count: 1, total: 571 } },
      { message: '{label}: {left} → {right}', params: { label: 'Spawn points', left: 5, right: 8 } },
      { message: '{file}', params: { file: 'a.png → b.bmp' } },
    ] } }));
  assert.deepEqual([...html.matchAll(/<li class="([^"]*)">([^<]*)</g)].map((m) => [m[2], m[1].includes('text-amber-200'), m[1].includes('font-mono')]),
    [['Grenades: 0 → 8', true, false], ['Polygons: 1 of 571 changed', false, false], ['Spawn points: 5 → 8', true, false], ['a.png → b.bmp', false, true]]);
});

const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom, width: right - left, height: bottom - top });

test('the frames of a pair hold everything of both maps, at one scale and with the same places', () => {
  const original = box(0, 0, 400, 200);
  // The same map twice: one frame
  assert.deepEqual(pairFrames(original, original, { dx: 0, dy: 0 }), { left: original, right: original });
  // A copy saved somewhere else: its frame goes with it
  assert.deepEqual(pairFrames(original, box(1404.5, 0, 1804.5, 200), { dx: 1404.5, dy: 0 }), { left: original, right: box(1404.5, 0, 1804.5, 200) });
  // A piece added above makes the copy taller: nothing is moved, and one frame holds both maps
  assert.deepEqual(pairFrames(original, box(0, -300, 400, 200), { dx: 0, dy: 0 }), { left: box(0, -300, 400, 200), right: box(0, -300, 400, 200) });
  // Moved and taller: the frame grows in the coordinates of the left map, and the right frame is moved with the copy
  assert.deepEqual(pairFrames(original, box(100, -300, 500, 200), { dx: 100, dy: 0 }), { left: box(0, -300, 400, 200), right: box(100, -300, 500, 200) });
  // Mirrored with a room added on its left, which belongs on the right of the original: x is at 1400 - x
  assert.deepEqual(pairFrames(original, box(950, 10, 1400, 210), { dx: 1400, dy: 10 }, true), { left: box(0, 0, 450, 200), right: box(950, 10, 1400, 210) });
  // The copies above in the other order: the added room is on the left map then
  assert.deepEqual(pairFrames(box(950, 10, 1400, 210), original, { dx: 1400, dy: -10 }, true), { left: box(950, 10, 1400, 210), right: box(0, 0, 450, 200) });
  // Nothing in common to tell a move from, as in a copy saved in another size: each map fills its own frame
  assert.deepEqual(pairFrames(original, box(7, 3, 900, 650)), { left: original, right: box(7, 3, 900, 650) });
  assert.deepEqual(pairFrames(original, box(7, 3, 900, 650), undefined, true), { left: original, right: box(7, 3, 900, 650) });
});

test('in both views the two maps of a pair show the same place at the same spot, whatever was added to one', () => {
  const room = (left: number, top: number, right: number, bottom: number) => makeQuadPolys(left, top, right, bottom);
  const original = [...room(0, 0, 350, 100), ...room(400, 50, 620, 300), ...room(700, -80, 760, 410), ...room(-300, 500, 900, 560)];
  const extra = room(-900, 40, -420, 90);
  const boundsOf = (polygons: typeof original) => polygons.flatMap((p) => p.vertices).reduce((b, v) => around(b, bounds(v.x, v.y, v.x, v.y)),
    bounds(polygons[0].vertices[0].x, polygons[0].vertices[0].y, polygons[0].vertices[0].x, polygons[0].vertices[0].y));
  for (const mirrored of [false, true]) for (const added of ['left', 'right', 'none']) {
    const there = ({ x, y }: { x: number; y: number }) => ({ x: (mirrored ? 1700 - x : x + 633.5), y: y - 41 });
    const left = added === 'left' ? [...original, ...extra] : original;
    const right = structuredClone(added === 'right' ? [...extra, ...original] : original).reverse();
    for (const p of right) for (const v of p.vertices) Object.assign(v, there(v));
    const move = mapMove(left, right, mirrored);
    assert.ok(move, `${mirrored} ${added}`);
    assert.deepEqual([move.dx, move.dy], [mirrored ? 1700 : 633.5, -41]);
    const frames = pairFrames(boundsOf(left), boundsOf(right), move, mirrored);
    // Side by side the two pictures may differ in shape; the slider lays two equal ones on each other
    for (const [w, h] of [[870, 720], [1760, 700]] as const) {
      const on = { left: stageOn(frames.left, w, h), right: stageOn(frames.right, w, h) };
      const view = movePairView({ leftId: 'a', rightId: 'b', left: WHOLE_STAGE, right: WHOLE_STAGE }, 'left', { zoom: 4, u: .31, v: .42 }, true, mirrored, on);
      const cameras = pairCameras(view, 'a', 'b', true, mirrored, on);
      const seen = (stage: StageBox, camera: StageCamera, p: { x: number; y: number }) =>
        ({ x: ((p.x - stage.left) / stage.width - camera.u) * camera.zoom, y: ((p.y - stage.top) / stage.height - camera.v) * camera.zoom });
      for (const p of original.flatMap((q) => q.vertices)) {
        const a = seen(on.left, cameras.left, p), b = seen(on.right, cameras.right, there(p));
        assert.ok(close(a.x, mirrored ? 1 - b.x : b.x, 1e-9) && close(a.y, b.y, 1e-9), `${mirrored} ${added} ${JSON.stringify([a, b])}`);
      }
    }
  }
});

test('two stages laid on each other share one set of zoom buttons', () => {
  const stage = (controls?: boolean) => renderToStaticMarkup(createElement(MapStage, { map, frame, controls }));
  assert.match(stage(), /aria-label="Zoom out"[^>]*>.*aria-label="Zoom in"/);
  assert.doesNotMatch(stage(false), /aria-label="Zoom (?:in|out)"|title="Fit map"/);
  const buttons = (zoom: number) => renderToStaticMarkup(createElement(StageControls, { camera: { zoom, u: 0, v: 0 }, onCamera() {} }));
  assert.match(buttons(1), /aria-label="Zoom out" disabled=""/);
  assert.doesNotMatch(buttons(1), /aria-label="Zoom in" disabled/);
  assert.match(buttons(32), /aria-label="Zoom in" disabled=""/);
  assert.match(buttons(2.5), />2[.,]5×</);
});

test('the window offers both ways to compare', () => {
  const member = (id: string): NearCopyMember => ({
    id, name: id, file: id + '.pms', size: 2048, mtimeMs: 0, polygons: 10, props: 2, waypoints: 0, gameplay: '', suggested: false,
  });
  const html = renderToStaticMarkup(createElement(NearCopyCompare, {
    groups: [{ members: [member('a'), member('b')], pairs: [{ a: 'a', b: 'b', score: 1 }], best: 1 }],
    start: 0, canDelete: false, onDelete: async () => undefined, onBoth: async () => undefined, onClose() {},
  }));
  assert.match(html, /aria-label="How to compare"><button type="button" aria-pressed="true"[^>]*>(?:<svg.*?<\/svg>)?Side by side<\/button><button type="button" aria-pressed="false"[^>]*>(?:<svg.*?<\/svg>)?Slider<\/button>/);
  // The two headings share a grid row, so the pictures stand level however long a heading is
  assert.match(html, /lg:grid-flow-col lg:grid-cols-2 lg:grid-rows-\[auto_minmax\(0,1fr\)\]/);
  assert.equal(html.match(/lg:contents/g)?.length, 2);
});

test('two stages laid on each other share one legend, without counts', () => {
  const special = { ...map, polygons: [...makeQuadPolys(0, 0, 50, 100, { polyType: 5 }), ...makeQuadPolys(60, 0, 350, 100)] };
  const stage = (controls: boolean) => renderToStaticMarkup(createElement(MapStage, {
    map: special, frame, overlays: { ...STAGE_OVERLAYS, showPolyTypes: true }, controls }));
  assert.match(stage(true), /Polygon types on the map/);
  assert.doesNotMatch(stage(false), /Polygon types on the map/);
  const legend = (counts?: boolean) => renderToStaticMarkup(createElement(TerrainLegend, { polygons: special.polygons, counts }));
  assert.match(legend(), /Deadly[^<]*<span class="text-zinc-400">2<\/span>/);
  assert.match(legend(false), /Deadly/);
  assert.doesNotMatch(legend(false), /text-zinc-400/);
});

test('the window has the layer buttons of the main preview', () => {
  const member = (id: string): NearCopyMember => ({
    id, name: id, file: id + '.pms', size: 2048, mtimeMs: 0, polygons: 10, props: 2, waypoints: 0, gameplay: '', suggested: false,
  });
  const html = renderToStaticMarkup(createElement(NearCopyCompare, {
    groups: [{ members: [member('a'), member('b')], pairs: [{ a: 'a', b: 'b', score: 1 }], best: 1 }],
    start: 0, canDelete: false, onDelete: async () => undefined, onBoth: async () => undefined, onClose() {},
  }));
  const row = html.match(/aria-label="Show on the maps">(.*?)<\/div>/)?.[1] ?? '';
  const chips = [...row.matchAll(/<button type="button"(?: aria-pressed="(true|false)")?(?: title="[^"]*")? data-layer-chip=""[^>]*>(?:<svg.*?<\/svg>)?(?:<span>)?([^<]+)/g)];
  assert.deepEqual(chips.map((m) => m[2]), ['Flags', 'Spawn points', 'Bonuses', 'Colliders', 'Polygon types', 'Outline', 'Bots', 'GIFs', 'All objects']);
  // Flags and spawn points show at first, as they always did here; no numbers, since the row stands for two maps
  assert.deepEqual(chips.filter((m) => m[1] === 'true').map((m) => m[2]), ['Flags', 'Spawn points', 'GIFs']);
  assert.doesNotMatch(row, /font-mono/);
  assert.doesNotMatch(html, /type="checkbox"/);
});

test('the layers left in the window come back', () => {
  assert.deepEqual(readLayers(null), STAGE_OVERLAYS);
  assert.deepEqual(readLayers('nonsense'), STAGE_OVERLAYS);
  assert.deepEqual(readLayers({ showFlags: false, showWaypoints: true, showGrid: 'yes', unknown: true }),
    { ...STAGE_OVERLAYS, showFlags: false, showWaypoints: true });
});

const records = (count: number) => Array.from({ length: count }, () => ({}));
const differing = (left = 0, right = 0, changed = 0) => ({ left: records(left), right: records(right), changed: records(changed).map((p): [object, object] => [p, {}]) });

test('"Show changes" is one button at first; switched on it has a switch for each kind and says what the colours mean', () => {
  const seen: SeenChanges = { polygons: differing(1, 2, 3), scenery: differing(0, 4), objects: differing(), bots: differing(0, 0, 1200) };
  const view = (choice: ChangeChoice, found?: SeenChanges) => {
    const html = renderToStaticMarkup(createElement(ShowChanges, { choice, seen: found, onChoice() {} }));
    const hidden = /<div class="invisible contents">/.test(html), text = (part: string) => part.replace(/<svg.*?<\/svg>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return {
      buttons: [...html.matchAll(/<button[^>]*aria-pressed="(true|false)"[^>]*>(.*?)<\/button>/g)].map((m) => text(m[2]) + (m[1] === 'true' ? ' *' : '')),
      rest: text(html.replace(/<button.*?<\/button>/g, '')), colours: [...html.matchAll(/background-color:(#\w+)/g)].map((m) => m[1]),
      // The arrow keys keep leading to the next pair after a click on any of them
      own: html.match(/data-layer-chip/g)?.length, hidden,
    };
  };
  const first = readChangeChoice(null), on = { ...first, on: true };
  // Everything but the button is hidden and keeps its room, so the button does not move away from under the mouse
  const off = view(first, seen);
  assert.deepEqual([off.hidden, off.buttons], [true, ['Show changes', 'Polygons 6 *', 'Scenery 4 *', 'Objects 0 *', 'Bots 1,200']]);
  assert.match(renderToStaticMarkup(createElement(ShowChanges, { choice: first, onChoice() {} })), /^<div[^>]*><button[^>]*>.*?<\/button><div class="invisible contents">.*<\/div><\/div>$/);
  const all = view(on, seen);
  assert.equal(all.hidden, false);
  assert.deepEqual(all.buttons, ['Show changes *', 'Polygons 6 *', 'Scenery 4 *', 'Objects 0 *', 'Bots 1,200']);
  assert.deepEqual([all.rest, all.own], ['Only on the left 1 Only on the right 6 Changed 3', 5]);
  // The legend counts only what is marked now
  assert.equal(view({ ...on, polygons: false }, seen).rest, 'Only on the left 0 Only on the right 4 Changed 0');
  assert.equal(view({ ...on, polygons: false, scenery: false, bots: true }, seen).rest, 'Only on the left 0 Only on the right 0 Changed 1,200');
  // Something else differs, so it is not said that there is nothing to mark
  assert.equal(view({ ...on, polygons: false, scenery: false }, seen).rest, 'Only on the left 0 Only on the right 0 Changed 0');
  const nothing = { polygons: differing(), scenery: differing(), objects: differing(), bots: differing() };
  assert.equal(view(on, nothing).rest, 'Nothing to mark on the maps');
  // Until both maps are there nothing is known
  assert.deepEqual([view(on).buttons, view(on).rest], [['Show changes *', 'Polygons *', 'Scenery *', 'Objects *', 'Bots'], 'Only on the left Only on the right Changed']);

  // Each button changes its own part of the choice, there and back
  const click = (choice: ChangeChoice, title: string) => {
    let next: ChangeChoice | undefined;
    type Part = { type?: unknown; props?: { title?: string; onClick?: () => void; children?: unknown } };
    const find = (part: unknown): Part | undefined => Array.isArray(part) ? part.map(find).find(Boolean)
      : (part as Part)?.props?.title?.startsWith(title) ? part as Part : (part as Part)?.props ? find((part as Part).props!.children) : undefined;
    find(ShowChanges({ choice, seen, onChoice: (made) => { next = made; } }))!.props!.onClick!();
    return next;
  };
  assert.deepEqual([click(first, 'Marks on both maps'), click(on, 'Marks on both maps')], [on, first]);
  assert.deepEqual([click(on, 'Terrain that differs'), click({ ...on, polygons: false }, 'Terrain that differs')], [{ ...on, polygons: false }, on]);
  assert.deepEqual(click(on, 'Bot waypoints'), { ...on, bots: true });

  // On the maps: the colours of the legend, each on its own map, and a changed record on both
  const marks = changeMarks(seen, on)!, [red, green, yellow] = all.colours;
  assert.deepEqual([...marks.left.entries()], [[seen.polygons.left[0], red], ...seen.polygons.changed.map(([p]) => [p, yellow])]);
  assert.deepEqual([...marks.right.entries()], [...seen.polygons.right.map((p) => [p, green]), ...seen.polygons.changed.map(([, q]) => [q, yellow]),
    ...seen.scenery.right.map((p) => [p, green])]);
  assert.equal(changeMarks(seen, { ...on, polygons: false })!.left.size, 0);
  assert.equal(changeMarks(seen, { ...on, polygons: false })!.right.size, 4);
  // Of the chosen kinds none differs: the maps stay as they are, without the veil
  assert.equal(changeMarks(seen, { ...on, polygons: false, scenery: false }), undefined);
});

test('a scenery drawn anew has a colour of its own on each map: which one has the newer picture is seen at once', () => {
  const pair = (newer: 'left' | 'right'): [object, object, 'left' | 'right'] => [{}, {}, newer];
  const drawn = [pair('right'), pair('right'), pair('left')], first = readChangeChoice(null), on = { ...first, on: true };
  const seen: SeenChanges = { polygons: differing(), scenery: { ...differing(0, 0, 1), pictures: drawn }, objects: differing(), bots: differing() };
  const view = (choice: ChangeChoice, found = seen) => {
    const html = renderToStaticMarkup(createElement(ShowChanges, { choice, seen: found, onChoice() {} }));
    return { text: html.replace(/<svg.*?<\/svg>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(), colours: [...html.matchAll(/background-color:(#\w+)/g)].map((m) => m[1]) };
  };
  const all = view(on);
  assert.match(all.text, /Scenery 4 .*Only on the left 0 Only on the right 0 Changed 1 Newer picture Older picture 3$/);
  assert.equal(new Set(all.colours).size, 5);
  const marks = changeMarks(seen, on)!, [, , yellow, cyan, purple] = all.colours, [changed] = seen.scenery.changed;
  assert.deepEqual([...marks.left.entries()], [[changed[0], yellow], [drawn[0][0], purple], [drawn[1][0], purple], [drawn[2][0], cyan]]);
  assert.deepEqual([...marks.right.entries()], [[changed[1], yellow], [drawn[0][1], cyan], [drawn[1][1], cyan], [drawn[2][1], purple]]);
  // Only pictures differ: that is something to mark, as long as the scenery is chosen
  const only = { ...seen, scenery: { ...differing(), pictures: drawn } };
  assert.equal(changeMarks(only, on)!.left.size, 3);
  assert.equal(changeMarks(only, { ...on, scenery: false }), undefined);
  assert.match(view(on, only).text, /Changed 0 Newer picture Older picture 3$/);
  assert.match(view({ ...on, scenery: false }, only).text, /Changed 0 Newer picture Older picture 0$/);
  // Without such a pair the legend does not speak of pictures
  assert.doesNotMatch(view(on, { ...seen, scenery: differing(0, 0, 1) }).text, /picture/);

  // Over the maps it is said without a click, and in a mixed pair each map has both
  const age = (newer: number, older: number) => renderToStaticMarkup(createElement(SceneryAge, { newer, older })).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  assert.deepEqual([age(0, 0), age(12, 0), age(0, 1234), age(2, 1)], ['', 'New scenery: 12', 'Old scenery: 1,234', 'New scenery: 2 Old scenery: 1']);
  const [left, right] = ['a', 'b'].map(selectedMap), otherPictures = drawn.map(([, , newer], i) => ({ left: i + '.png', right: i + '.bmp', newer }));
  const heads = renderToStaticMarkup(createElement(CompareWindow, { label: '', left, right, members: [left, right], onPick() {}, place: null, hint: '', onKey: () => false, onClose() {},
    result: { settled: true, comparison: { score: 1, terrain: 1, scenery: 1, mirrored: false, identicalBytes: false, shared: 1, alike: true, differences: [], otherPictures } } }));
  assert.deepEqual(heads.match(/On the (?:left|right)<|(?:New|Old) scenery: \d/g)?.slice(0, 6), ['On the left<', 'New scenery: 1', 'Old scenery: 2', 'On the right<', 'New scenery: 2', 'Old scenery: 1']);
});

test('what cannot be seen on the maps is not marked, and flags, spawn points and colliders are the objects', () => {
  const left = createEmptyMap();
  left.polygons = makeQuadPolys(0, 0, 400, 200);
  left.scenery = [{ index: 1, filename: 'tree.png', date: 0, usedCount: 1 }] as unknown as typeof left.scenery;
  const tree = (x: number, more = {}) => ({ index: 0, active: true, style: 1, width: 32, height: 32, x, y: 50, rotation: 0, scaleX: 1, scaleY: 1, alpha: 255,
    color: { r: 255, g: 255, b: 255, a: 255 }, level: 0, ...more }) as typeof left.props[number];
  left.props = [tree(10), tree(60)];
  left.spawnpoints = [{ index: 0, active: true, x: 20, y: 20, team: 5 }];
  const right = structuredClone(left), [corner] = right.polygons[0].vertices;
  // Three corners on one line, a scenery that is fully clear, one without a file and one far off the map
  const line = { ...right.polygons[0], vertices: [0, 10, 20].map((n) => ({ ...corner, x: 300 + n, y: 50 })) as typeof right.polygons[0]['vertices'] };
  right.polygons = [...right.polygons, line, ...makeQuadPolys(500, 0, 600, 100)];
  right.props = [...right.props, tree(100, { alpha: 0 }), tree(150, { style: 9 }), tree(1e9), tree(200)];
  right.spawnpoints = [...right.spawnpoints, { index: 1, active: true, x: 90, y: 20, team: 1 }];
  right.colliders = [{ index: 0, active: true, x: 90, y: 90, radius: 20 }];
  const seen = seenChanges(left, right, undefined, false);
  assert.deepEqual(seen.polygons, { left: [], right: right.polygons.slice(3), changed: [] });
  assert.deepEqual(seen.scenery, { left: [], right: [right.props[5]], changed: [], pictures: [] });
  assert.deepEqual(seen.objects, { left: [], right: [right.spawnpoints[1], right.colliders[0]], changed: [] });
  assert.deepEqual(seen.bots, { left: [], right: [], changed: [] });
  // Records are paired where the move of the whole map puts them
  const moved = structuredClone(left);
  for (const p of moved.polygons) for (const v of p.vertices) v.x += 40;
  for (const p of [...moved.props, ...moved.spawnpoints]) p.x += 40;
  const none = { left: [], right: [], changed: [] };
  const nothing = { ...none, pictures: [] };
  assert.deepEqual(seenChanges(left, moved, mapMove(left.polygons, moved.polygons), false), { polygons: none, scenery: nothing, objects: none, bots: none });
  // The same records with another picture are marked; the same picture under another name is not
  const palm = structuredClone(left), files = { left: 'tree.png', right: 'palm.png' };
  palm.scenery[0].filename = 'palm.png';
  const both = [[left.props[0], palm.props[0]], [left.props[1], palm.props[1]]];
  assert.deepEqual(seenChanges(left, palm, undefined, false).scenery, nothing);
  assert.deepEqual(seenChanges(left, palm, undefined, false, [files]).scenery, { ...nothing, changed: both });
  assert.deepEqual(seenChanges(left, palm, undefined, false, [{ ...files, left: 'bush.png' }]).scenery, nothing);
  assert.deepEqual(seenChanges(left, palm, undefined, false, [{ ...files, right: 'bush.png' }]).scenery, nothing);
  // Another variant of the file, further down the list of the right map
  const variant = structuredClone(left), fine = 's_tree_3dt8zndavgb2o.png';
  variant.scenery = ['stone.png', fine].map((filename) => ({ ...left.scenery[0], filename }));
  for (const p of variant.props) p.style = 2;
  assert.deepEqual(seenChanges(left, variant, undefined, false, [{ left: 'tree.png', right: fine, newer: 'right' }]).scenery,
    { ...nothing, pictures: left.props.map((p, i) => [p, variant.props[i], 'right']) });
  // A newer drawing of the same thing is told apart, also of a scenery that was turned as well: each is marked once
  palm.props[1].rotation = 1;
  assert.deepEqual(seenChanges(left, palm, undefined, false).scenery, { ...nothing, changed: [both[1]] });
  assert.deepEqual(new Set(seenChanges(left, palm, undefined, false, [{ ...files, newer: 'right' }]).scenery.pictures), new Set(both.map((pair) => [...pair, 'right'])));
  assert.deepEqual(seenChanges(left, palm, undefined, false, [{ ...files, newer: 'right' }]).scenery.changed, []);
  // Nobody sees the picture of a scenery that is clear in both maps
  const clear = [left, palm].map((map) => ({ ...map, props: map.props.map((p) => ({ ...p, alpha: 0 })) }));
  assert.deepEqual(seenChanges(clear[0], clear[1], undefined, false, [{ ...files, newer: 'left' }]).scenery, nothing);
  // A scenery that became clear is a change that the other map shows
  const faded = structuredClone(left);
  faded.props[1].alpha = 0;
  assert.deepEqual(seenChanges(left, faded, undefined, false).scenery.changed, [[left.props[1], faded.props[1]]]);
});

test('the choice what to mark is kept for the next window', (t) => {
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });
  const first = { on: false, polygons: true, scenery: true, objects: true, bots: false };
  for (const nonsense of [null, 'nonsense', 7, [], { on: 'yes', polygons: 0 }]) assert.deepEqual(readChangeChoice(nonsense), first);
  assert.deepEqual(readChangeChoice({ on: true, scenery: false, more: true }), { ...first, on: true, scenery: false });
  const store = new Map<string, string>();
  const localStorage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage } });
  assert.deepEqual(storedChangeChoice(), first);
  storeChangeChoice({ ...first, on: true, bots: true });
  assert.deepEqual(storedChangeChoice(), { ...first, on: true, bots: true });
  store.set([...store.keys()][0], '{broken');
  assert.deepEqual(storedChangeChoice(), first);
});

test('the button for the changes stands over the list for every pair', () => {
  const html = renderToStaticMarkup(createElement(NearCopyCompare, {
    groups: [{ members: ['a', 'b'].map((id) => selectedMap(id)), pairs: [{ a: 'a', b: 'b', score: 1 }], best: 1 }],
    start: 0, canDelete: false, onDelete: async () => undefined, onBoth: async () => undefined, onClose() {},
  }));
  // In the row over the list, which is there for every pair: before the comparison comes back and when nothing differs
  assert.match(html, /<p[^>]*>On the left → On the right<\/p><div[^>]*aria-label="Places that differ".*?<\/div><div[^>]*aria-label="Changes marked on the maps">.*?>Show changes<.*?<\/div><\/div><\/div><span[^>]*>Comparing…</);
});

const selectedMap = (id: string): NearCopyMember => ({
  id, name: 'ctf_' + id, file: id + '.pms', size: 2048, mtimeMs: 0, polygons: 10, props: 2, waypoints: 0, gameplay: id, suggested: false,
});

test('the maps selected on the list are gone through in pairs, and any two of them can be chosen', () => {
  const steps: SelectedMaps['steps'] = [['a', 'b'], ['b', 'c'], ['x', 'y']];
  assert.deepEqual([0, 1, 2].map((step) => stepFrom(steps, { step }, 1)), [{ step: 1 }, { step: 2 }, undefined]);
  assert.deepEqual([0, 1, 2].map((step) => stepFrom(steps, { step }, -1)), [undefined, { step: 0 }, { step: 1 }]);
  // The first against the last version: beside the steps, and back leads to the step it was chosen at
  const own = pickMap(steps, { step: 1 }, 'right', 'a');
  assert.deepEqual(own, { step: 1, chosen: ['b', 'a'] });
  assert.deepEqual([stepFrom(steps, own, -1), stepFrom(steps, own, 1)], [{ step: 1 }, { step: 2 }]);
  // Also when there is no step after it, or only one step at all
  assert.deepEqual([stepFrom(steps, { ...own, step: 2 }, 1), stepFrom([['a', 'b']], { step: 0, chosen: ['b', 'a'] }, 1)], [{ step: 2 }, { step: 0 }]);
  // A pair that is a step again is that step
  assert.deepEqual(pickMap(steps, own, 'left', 'x'), { step: 1, chosen: ['x', 'a'] });
  assert.deepEqual(pickMap(steps, { step: 1, chosen: ['x', 'a'] }, 'right', 'y'), { step: 2 });
  assert.deepEqual([chooseMap('a', 'b', 'left', 'c'), chooseMap('a', 'b', 'right', 'c')], [['c', 'b'], ['a', 'c']]);
  // The map of the other side: the two change places, never the same map twice
  assert.deepEqual([chooseMap('a', 'b', 'left', 'b'), chooseMap('a', 'b', 'right', 'a')], [['b', 'a'], ['b', 'a']]);
});

test('the window of the selected maps has the whole selection on both sides and nothing that deletes', () => {
  const show = (maps: Partial<SelectedMaps>) => renderToStaticMarkup(createElement(SelectedPairs, { onClose() {}, maps: {
    members: ['a', 'b', 'x'].map(selectedMap), steps: [['a', 'b']], apart: [], unreadable: [], ...maps } }));
  const html = show({ apart: ['ctf_x'], unreadable: ['ctf_broken'] });
  assert.match(html, /aria-label="Compare selected maps"/);
  // Only the ways that lead to another pair are open
  const open = (page: string) => ['Previous pair', 'Next pair'].map((label) => !page.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`))![0].includes('disabled=""'));
  assert.deepEqual([open(html), open(show({ steps: [['a', 'b'], ['b', 'x']] }))], [[false, false], [false, true]]);
  assert.match(html, />Pair 1 of 1<.*>3 selected maps<span title="ctf_x"> · 1 is like no other<.*>Could not read: ctf_broken</);
  const sides = [...html.matchAll(/<select[^>]*aria-label="(Map on the (?:left|right))">(.*?)<\/select>/g)];
  assert.deepEqual(sides.map((m) => [m[1], [...m[2].matchAll(/<option value="(\w+)"( selected="")?>([^<]*)</g)].map((o) => [o[1], !!o[2], o[3]])]), [
    ['Map on the left', [['a', true, 'ctf_a'], ['b', false, 'ctf_b'], ['x', false, 'ctf_x']]],
    ['Map on the right', [['a', false, 'ctf_a'], ['b', true, 'ctf_b'], ['x', false, 'ctf_x']]]]);
  assert.match(html, /How to compare/);
  // No button and no key keeps or deletes a map: the word stands only in the note that says so
  assert.doesNotMatch(html, /Keep left|Keep right|Suggested|Map management/);
  assert.equal(html.match(/delete/gi)?.length, 1);
  assert.match(html, />↑ ↓ go through the pairs[^<]*Nothing is deleted here\. Hold V: /);
  // Two maps: their names, without a choice that could only swap them
  const two = show({ members: ['a', 'b'].map(selectedMap) });
  assert.doesNotMatch(two, /<select|like no other|Could not read/);
  assert.match(two, />The older map is on the left\. Nothing is deleted here\. Hold V: /);
  // Before the answer of the server there is a way out
  assert.match(renderToStaticMarkup(createElement(SelectedMapsCompare, { ids: ['a', 'b'], onClose() {} })), /role="status">Comparing…<.*>Close<\/button>/);
});

test('a window that has the focus itself is not framed', () => {
  // The page of the tests knows no style sheets.
  assert.match(fs.readFileSync('src/client/index.css', 'utf8'), /\[aria-modal="true"\]:focus-visible \{ outline: none; \}/);
});

test('two maps with little in common are said to be so, without the warning that they play differently', () => {
  const [left, right] = ['a', 'b'].map(selectedMap);
  const show = (alike: boolean) => renderToStaticMarkup(createElement(CompareWindow, { label: '', left, right, members: [left, right], onPick() {}, place: null, hint: '',
    onKey: () => false, onClose() {}, result: { settled: true, comparison: { score: 0.1, terrain: 0, scenery: 0, mirrored: false, identicalBytes: false, shared: 1, alike,
      differences: [{ message: '{label}: {left} → {right}', params: { label: 'Spawn points', left: 5, right: 8 } }] } } }));
  const texts = (html: string) => [/>Little in common</, />Plays differently: Spawn points</].map((text) => text.test(html));
  assert.deepEqual([texts(show(false)), texts(show(true))], [[true, false], [false, true]]);
});
