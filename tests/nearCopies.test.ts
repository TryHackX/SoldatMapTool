import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findSimilarPairs, gameplayKey, groupPairs, mapSignature, mapSimilarity, sceneryOverlap } from '../src/server/copySignature';
import { mapChanges, pairSceneryFiles, sceneryBaseName, sceneryCorners, type RecordChanges } from '../src/shared/mapChanges';
import { mapMove } from '../src/shared/mapMove';
import { mulberry32 } from '../src/shared/random';
import { inEnglish } from '../src/shared/i18n';

type MapInput = Parameters<typeof mapSignature>[0];
const colour = (r: number, g: number, b: number) => ({ r, g, b, a: 255 });

/** A map made of axis-aligned boxes (two triangles each) with optional scenery */
function boxMap(boxes: Array<[number, number, number, number]>, scenery: string[] = [], texture = 'rock.bmp'): MapInput {
  const vertex = (x: number, y: number) => ({ x, y, z: 0, rhw: 1, color: colour(255, 255, 255), u: 0, v: 0 });
  const polygons = boxes.flatMap(([x0, y0, x1, y1]) => [
    { vertices: [vertex(x0, y0), vertex(x1, y0), vertex(x1, y1)] },
    { vertices: [vertex(x0, y0), vertex(x1, y1), vertex(x0, y1)] },
  ]);
  const xs = boxes.flatMap(([x0, , x1]) => [x0, x1]), ys = boxes.flatMap(([, y0, , y1]) => [y0, y1]);
  const left = Math.min(...xs), top = Math.min(...ys);
  return {
    polygons, texture, bgColorTop: colour(40, 60, 120), bgColorBtm: colour(200, 180, 120),
    scenery: [...new Set(scenery)].map((filename, i) => ({ index: i + 1, filename, date: 0, usedCount: 0 })),
    props: scenery.map((name, i) => ({ active: true, style: [...new Set(scenery)].indexOf(name) + 1, index: i })),
    polyBounds: { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top, right: Math.max(...xs), bottom: Math.max(...ys) },
  } as unknown as MapInput;
}

const arena = [[0, 900, 2000, 1000], [0, 0, 100, 1000], [1900, 0, 2000, 1000], [300, 600, 700, 650]] as Array<[number, number, number, number]>;

test('near copies: copies score 1, also when they point at another archive variant of a scenery file', () => {
  const a = mapSignature(boxMap(arena, ['tree.png', 'tree.png', 's_crate_3dt8zndavgb2o.png']));
  const same = mapSimilarity(a, mapSignature(boxMap(arena, ['tree.png', 'tree.png', 's_crate_3dt8zndavgb2o.png'])));
  assert.ok(same.score > 0.999, `copy scored ${same.score}`);
  assert.equal(same.mirrored, false);
  const variant = mapSimilarity(a, mapSignature(boxMap(arena, ['tree.png', 'tree.png', 's_crate_2s1hh7khp1g9y.bmp'])));
  assert.ok(variant.score > 0.999, `archive variant scored ${variant.score}`);
  const otherArt = mapSimilarity(a, mapSignature(boxMap(arena, ['tree.png', 'tree.png', 'barrel.bmp'])));
  assert.ok(otherArt.score < 0.95, `other scenery scored ${otherArt.score}`);
  assert.equal(sceneryBaseName('s_alc_barbwires_3tiy89om5al6v.bmp'), sceneryBaseName('S_ALC_BARBWIRES_2TZBKUZ3AZT7G.png'));
  assert.equal(sceneryBaseName('palm.gif'), 'palm');
});

test('near copies: a mirrored copy is recognised, an unrelated layout is not', () => {
  const a = mapSignature(boxMap(arena));
  const flipped = arena.map(([x0, y0, x1, y1]) => [2000 - x1, y0, 2000 - x0, y1]) as Array<[number, number, number, number]>;
  const mirror = mapSimilarity(a, mapSignature(boxMap(flipped)));
  assert.equal(mirror.mirrored, true);
  assert.ok(mirror.score > 0.95, `mirror scored ${mirror.score}`);
  const other = mapSimilarity(a, mapSignature(boxMap([[0, 0, 400, 1000], [800, 200, 2000, 400]], ['lamp.png'], 'grass.png')));
  assert.ok(other.score < 0.7, `unrelated map scored ${other.score}`);
});

test('near copies: pairs above the threshold form groups, maps without polygons are skipped', async () => {
  const signatures = [
    mapSignature(boxMap(arena, ['tree.png'])),
    mapSignature(boxMap([[0, 0, 500, 100], [0, 400, 500, 500]], ['lamp.png'], 'grass.png')),
    mapSignature(boxMap(arena, ['tree.png'])),
    mapSignature(boxMap([])),
    mapSignature(boxMap([])),
  ];
  const pairs = await findSimilarPairs(signatures, 0.9);
  assert.deepEqual(pairs.map(({ a, b }) => [a, b].sort()), [[0, 2]]);
  assert.deepEqual(groupPairs(signatures.length, pairs).map((g) => [...g].sort()), [[0, 2]]);
});

test('near copies: scenery overlap', () => {
  assert.equal(sceneryOverlap({}, {}), 1);
  assert.equal(sceneryOverlap({ a: 2, b: 1 }, { a: 1, b: 1 }), 2 / 3);
});

test('near copies: the suggested map to keep is rated, then without a copy suffix, then not cut short', async () => {
  const { keepOrder } = await import('../src/shared/nearCopyTypes');
  const member = (name: string, keep = 0, mtimeMs = 1) =>
    ({ id: name, name, file: name + '.pms', size: 1, mtimeMs, keep, polygons: 1, props: 0, waypoints: 0, gameplay: '', suggested: false });
  const order = (members: ReturnType<typeof member>[]) => [...members].sort(keepOrder(members)).map((m) => m.name);
  assert.deepEqual(order([member('ctf_cs_mil'), member('ctf_cs_mil_ed6d1', 0, 9), member('ctf_cs_militia')]),
    ['ctf_cs_militia', 'ctf_cs_mil', 'ctf_cs_mil_ed6d1']);
  assert.deepEqual(order([member('tw_crecent', 0, 9), member('ctf_tw_crescent', 2)])[0], 'ctf_tw_crescent');
  // A longer variant after a separator does not make the base name a cut copy; the newest file wins
  assert.deepEqual(order([member('ctf_cs_milp', 2, 1), member('ctf_cs_militia', 2, 9), member('ctf_cs_militia_p', 2, 1),
    member('ctf_cs_mil', 2, 1)])[0], 'ctf_cs_militia');
  assert.deepEqual(order([member('a_map', 0, 1), member('b_map', 0, 5)])[0], 'b_map');
  // Excluded (2) loses to a rated map and wins against a favourite and a map without any word
  assert.deepEqual(order([member('a', 0, 9), member('b', 1, 8), member('c_9437b', 2, 1), member('d_9437b', 3, 1)]), ['d_9437b', 'c_9437b', 'b', 'a']);
});

test('near copies: signatures count active spawn points, bot waypoints and colliders', () => {
  const map = { ...boxMap(arena), spawnpoints: [{ active: true }, { active: false }], waypoints: [{ active: true }, { active: true }], colliders: [] };
  assert.deepEqual(mapSignature(map as unknown as MapInput).gameplay, [1, 2, 0]);
  assert.deepEqual(mapSignature(boxMap(arena)).gameplay, [0, 0, 0]);
});

test('near copies: comparing a re-saved copy ignores a sub-pixel shift and the order of triangle corners', async () => {
  const { compareMaps } = await import('../src/server/nearCopies');
  const { createPolygonFromPoints, prepareMapForSave } = await import('../src/shared/pmsCompiler');
  const { createEmptyMap } = await import('../src/shared/emptyMap');
  const { serializePms } = await import('../src/shared/pmsParser');
  const original = createEmptyMap({ texture: 'rock.bmp', title: '' });
  original.polygons = arena.flatMap(([x0, y0, x1, y1]) => [
    createPolygonFromPoints([{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }]),
    createPolygonFromPoints([{ x: x0, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]),
  ]);
  const copy = structuredClone(original);
  for (const p of copy.polygons) for (const v of p.vertices) { v.x += 0.5; v.y -= 0.75; }
  const [first, ...rest] = copy.polygons[0].vertices;
  copy.polygons[0].vertices = [...rest, first];
  const save = (m: typeof original) => serializePms(prepareMapForSave(m, { geometryDirty: true }));
  const result = compareMaps(save(original), save(copy));
  assert.ok(!result.differences.some((d) => d.params?.label === 'Polygons'), JSON.stringify(result.differences));
  assert.ok(result.differences.some((d) => d.message === 'whole_map_moved_by_dx_dy_px'), JSON.stringify(result.differences));
  // A real change is still reported
  copy.polygons[3].vertices[1].y += 40;
  assert.ok(compareMaps(save(original), save(copy)).differences.some((d) => d.params?.label === 'Polygons'));
});

test('near copies: a moved copy with a room added is compared at the place its triangles moved to', async () => {
  const { compareMaps } = await import('../src/server/nearCopies');
  const { createPolygonFromPoints, prepareMapForSave } = await import('../src/shared/pmsCompiler');
  const { createEmptyMap } = await import('../src/shared/emptyMap');
  const { serializePms } = await import('../src/shared/pmsParser');
  const box = ([x0, y0, x1, y1]: readonly number[]) => [
    createPolygonFromPoints([{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }]),
    createPolygonFromPoints([{ x: x0, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]),
  ];
  const map = (boxes: ReadonlyArray<readonly number[]>, spawns: ReadonlyArray<readonly [number, number]>, dx = 0, dy = 0) => {
    const made = createEmptyMap({ texture: 'rock.bmp', title: '' });
    made.polygons = boxes.flatMap(([a, b, c, d]) => box([a + dx, b + dy, c + dx, d + dy]));
    made.spawnpoints = spawns.map(([x, y], index) => ({ index, active: true, x: x + dx, y: y + dy, team: 0 }));
    return serializePms(prepareMapForSave(made, { geometryDirty: true }));
  };
  const spawns = [[100, 780], [1700, 780], [900, 300]] as const;
  const about = (bytes: Uint8Array, original = map(arena, spawns)) => compareMaps(original, bytes).differences;
  // The first room comes before the others, so no triangle has the number it has in the original
  const grown = about(map([[2300, 100, 2650, 180], ...arena], spawns, 80, -30));
  assert.deepEqual(grown.find((d) => d.message === 'whole_map_moved_by_dx_dy_px')?.params, { dx: 80, dy: -30 });
  assert.equal(grown.find((d) => d.params?.label === 'Polygons')?.params?.right, (arena.length + 1) * 2);
  assert.ok(!grown.some((d) => d.params?.label === 'Spawn points'), 'the spawn points moved with the map: ' + JSON.stringify(grown));
  assert.match(String(grown.find((d) => d.params?.label === 'Map size')?.params?.right), /^2650 × /);
  // Only three of five boxes moved, as in a map widened in the middle: the list must not say that of the whole map
  const parted = about(map([...arena.slice(0, 3).map(([a, b, c, d]) => [a + 60, b, c + 60, d]), arena[3], [900, 300, 1230, 340]], spawns),
    map([...arena, [900, 300, 1230, 340]], spawns));
  assert.deepEqual(parted.find((d) => d.message === 'part_of_the_map_moved_by_dx_dy_px')?.params, { dx: 60, dy: 0 });
  assert.ok(!parted.some((d) => d.message === 'whole_map_moved_by_dx_dy_px'));
  // A copy at half the size shares no triangle: nothing is said of a move, and its size is listed
  const small = about(map(arena.map((b) => b.map((n) => n / 2)), spawns.map(([x, y]) => [x / 2, y / 2] as const)));
  assert.ok(!small.some((d) => /moved_by/.test(d.message)), JSON.stringify(small));
  assert.ok(small.some((d) => d.params?.label === 'Map size') && small.some((d) => d.params?.label === 'Spawn points'));
  assert.ok(!about(map(arena, spawns, 5, 5)).some((d) => d.params?.label === 'Map size'), 'a moved copy has its size');
});

// Boxes on whole raster cells of a 2000 × 1000 map (31.25 × 15.625 px per cell), so splitting a box into two
// adds corners only inside cells that are already filled and leaves the raster unchanged
const aligned = [[0, 875, 2000, 1000], [0, 0, 125, 1000], [1875, 0, 2000, 1000], [250, 625, 750, 687.5]] as Array<[number, number, number, number]>;
const alignedSplit = [[0, 875, 1000, 1000], [1000, 875, 2000, 1000], ...aligned.slice(1)] as Array<[number, number, number, number]>;

test('near copies: identical maps score exactly 100 % and are found at 100 %', async () => {
  const a = mapSignature(boxMap(aligned, ['tree.png'])), b = mapSignature(boxMap(aligned, ['tree.png']));
  assert.equal(mapSimilarity(a, b).score, 1);
  assert.deepEqual((await findSimilarPairs([a, b], 1)).map(({ a, b }) => [a, b].sort()), [[0, 1]]);
});

test('near copies: a map with one box split into two triangles more is scored, not cut off by the polygon count', async () => {
  const eight = mapSignature(boxMap(aligned)), ten = mapSignature(boxMap(alignedSplit));
  assert.equal([eight.polygons, ten.polygons].join(), '8,10');
  const result = mapSimilarity(eight, ten);
  assert.equal(result.terrain, 1, 'the split box fills the same cells');
  // terrain 5 + scenery 2 + size 1 + polygons 0.8 + look 1, out of 10
  assert.ok(Math.abs(result.score - 0.98) < 1e-12, `scored ${result.score}`);
  assert.equal((await findSimilarPairs([eight, ten], 0.97)).length, 1, 'found at the default 97 %');
  assert.equal((await findSimilarPairs([eight, ten], 0.98)).length, 1, 'a pair exactly on the threshold counts');
  assert.equal((await findSimilarPairs([ten, eight], 0.98)).length, 1, 'whatever the input order');
  assert.equal((await findSimilarPairs([eight, ten], 0.99)).length, 0);
});

test('near copies: the pair search finds every pair a full comparison of all pairs finds', async () => {
  // Layouts of different sizes, fill and polygon counts, scored both ways
  const layouts: Array<Array<[number, number, number, number]>> = [aligned, alignedSplit, arena,
    [[0, 0, 400, 1000], [800, 200, 2000, 400]], [[0, 900, 2000, 1000], [0, 0, 100, 1000]],
    [[0, 900, 1800, 1000], [0, 0, 100, 1000], [1700, 0, 1800, 1000]], [[0, 875, 1000, 1000], [0, 0, 125, 1000]]];
  const signatures = layouts.flatMap((boxes) => [mapSignature(boxMap(boxes)), mapSignature(boxMap(boxes, ['tree.png']))]);
  for (const threshold of [0.5, 0.8, 0.9, 0.97, 1]) {
    const expected: string[] = [];
    for (let i = 0; i < signatures.length; i++) {
      for (let j = i + 1; j < signatures.length; j++) {
        if (mapSimilarity(signatures[i], signatures[j]).score >= threshold - 1e-9) expected.push(`${i}-${j}`);
      }
    }
    const found = (await findSimilarPairs(signatures, threshold)).map(({ a, b }) => `${Math.min(a, b)}-${Math.max(a, b)}`).sort();
    assert.deepEqual(found, expected.sort(), `threshold ${threshold}`);
  }
});

async function savedMap(spawns: Array<[number, number, number]>) {
  const { createPolygonFromPoints, prepareMapForSave } = await import('../src/shared/pmsCompiler');
  const { createEmptyMap } = await import('../src/shared/emptyMap');
  const { serializePms } = await import('../src/shared/pmsParser');
  const map = createEmptyMap({ texture: 'rock.bmp', title: '' });
  map.polygons = arena.flatMap(([x0, y0, x1, y1]) => [
    createPolygonFromPoints([{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }]),
    createPolygonFromPoints([{ x: x0, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]),
  ]);
  map.spawnpoints = spawns.map(([x, y, team], index) => ({ index, active: true, x, y, team }));
  return serializePms(prepareMapForSave(map, { geometryDirty: true }));
}

test('near copies: a long search lets other work in between, ends when nobody waits for it, and can look only outside the library', async () => {
  // Maps of one size with random ground: at this threshold every pair has to be scored
  const random = mulberry32(5), base = mapSignature(boxMap(arena));
  const signatures = Array.from({ length: 1200 }, () => ({ ...base, raster: Uint32Array.from(base.raster, () => random() * 2 ** 32), mirrored: Uint32Array.from(base.raster, () => random() * 2 ** 32) }));
  let turns = 0, searching = true;
  const other = () => { turns++; if (searching) setImmediate(other); };
  setImmediate(other);
  const pairs = await findSimilarPairs(signatures, 0.6);
  assert.ok(turns >= 3, `${turns} turns for others`);
  const key = ({ a, b }: { a: number; b: number }) => `${Math.min(a, b)}-${Math.max(a, b)}`;
  assert.deepEqual((await findSimilarPairs(signatures, 0.6, { outside: 3 })).map(key).sort(), pairs.filter(({ a, b }) => (a < 3) !== (b < 3)).map(key).sort());
  const controller = new AbortController(), before = turns, search = findSimilarPairs(signatures, 0.6, { signal: controller.signal });
  controller.abort();
  await assert.rejects(search, { name: 'AbortError' });
  assert.ok(turns - before <= 3);
  searching = false;
});

test('near copies: a moved flag is a difference and changes the gameplay digest', async () => {
  const { compareMaps } = await import('../src/server/nearCopies');
  const { parsePmsFull } = await import('../src/shared/pmsParser');
  const original = await savedMap([[90, 800, 5], [1800, 800, 6], [500, 800, 1]]);
  const moved = await savedMap([[310, 800, 5], [1800, 800, 6], [500, 800, 1]]);
  const otherTeam = await savedMap([[90, 800, 5], [1800, 800, 6], [500, 800, 2]]);
  const result = compareMaps(original, moved);
  assert.ok(result.differences.some((d) => d.message === 'label_of_total_changed' &&
    d.params?.label === 'Spawn points' && d.params.count === 1), JSON.stringify(result.differences));
  assert.ok(compareMaps(original, otherTeam).differences.some((d) => d.params?.label === 'Spawn points'));
  assert.ok(!compareMaps(original, await savedMap([[90, 800, 5], [1800, 800, 6], [500, 800, 1]]))
    .differences.some((d) => d.params?.label === 'Spawn points'), 'an unchanged copy has no spawn difference');
  const key = (bytes: Uint8Array) => mapSignature(parsePmsFull(bytes)).gameplayKey;
  assert.equal(key(original), key(await savedMap([[500, 800, 1], [90, 800, 5], [1800, 800, 6]])), 'the order of the records does not matter');
  assert.notEqual(key(original), key(moved));
  assert.notEqual(key(original), key(otherTeam));
  assert.deepEqual(mapSignature(parsePmsFull(original)).gameplay, mapSignature(parsePmsFull(moved)).gameplay, 'the counts alone are equal');
});

test('near copies: the gameplay digest covers collider size and waypoint links', () => {
  const collider = (radius: number) => ({ index: 0, active: true, x: 10, y: 20, radius });
  const waypoint = (connections: number[]) => ({ index: 0, active: true, id: 1, x: 5, y: 6, left: true, right: false, up: false,
    down: false, jetpack: false, pathNum: 1, action: 0, connections });
  assert.notEqual(gameplayKey({ colliders: [collider(40)] }), gameplayKey({ colliders: [collider(60)] }));
  assert.notEqual(gameplayKey({ waypoints: [waypoint([2, 3])] }), gameplayKey({ waypoints: [waypoint([2, 4])] }));
  assert.equal(gameplayKey({ waypoints: [waypoint([2, 3])] }), gameplayKey({ waypoints: [waypoint([3, 2])] }));
  assert.equal(gameplayKey({ colliders: [{ ...collider(40), active: false }] }), gameplayKey({}), 'inactive records do not count');
});

test('near copies: the gameplay digest covers what polygons do, jet fuel and kits, and no other look of them', () => {
  const polygons = (types: number[], move = 0, bounciness = 1.5) => boxMap(arena).polygons.map((p, i) => ({ ...p, polyType: types[i] ?? 0, bounciness,
    vertices: p.vertices.map((v) => ({ ...v, x: v.x + (i === 0 ? move : 0) })) })) as unknown as MapInput['polygons'];
  const key = (...of: Parameters<typeof polygons>) => gameplayKey({ polygons: polygons(...of) });
  assert.notEqual(key([5]), key([]), 'deadly ground');
  assert.notEqual(key([5, 0]), key([0, 5]), 'as many deadly polygons elsewhere');
  assert.notEqual(key([24]), key([]), 'ground nobody can stand on');
  assert.equal(key([24]), key([25]), 'both kinds of background are looked through alike');
  assert.notEqual(key([5], 90), key([5]), 'a longer deadly polygon');
  assert.equal(key([5], 0.3), key([5]), 'saved again a fraction aside');
  assert.notEqual(key([18], 0, 2), key([18]), 'another bounce');
  assert.equal(key([5], 0, 2), key([5]), 'only bouncy polygons have a bounce');
  const [first, ...others] = polygons([5, 4]);
  assert.equal(gameplayKey({ polygons: [...others, { ...first, vertices: [first.vertices[2], first.vertices[0], first.vertices[1]] }] }), key([5, 4]), 'any order');
  const kit = { startJet: 100, grenadePacks: 1, medikits: 1 };
  for (const change of [{ startJet: 200 }, { grenadePacks: 2 }, { medikits: 0 }]) assert.notEqual(gameplayKey({ ...kit, ...change }), gameplayKey(kit));
});

type Member = import('../src/shared/nearCopyTypes').NearCopyMember;
const member = (name: string, opts: Partial<Member> = {}): Member => ({ id: name, name, file: name + '.pms', size: 1, mtimeMs: 1, polygons: 1,
  props: 0, waypoints: 0, gameplay: 'same', suggested: false, ...opts });
const pair = (a: string, b: string, score: number) => ({ a, b, score });

test('near copies: bulk removal needs a certain direct pair with the suggested map and the same gameplay', async () => {
  const { bulkRemovals } = await import('../src/shared/nearCopyTypes');
  // B copies A; C is a sky-colour variant that only reaches 99.5 % against B
  const group = { members: [member('a', { suggested: true }), member('b'), member('c'), member('d', { gameplay: 'moved flag' })],
    pairs: [pair('a', 'b', 1), pair('b', 'c', 0.996), pair('a', 'c', 0.983), pair('a', 'd', 1)], best: 1 };
  assert.deepEqual(bulkRemovals([group]).map((m) => m.id), ['b']);
  // A pair exactly on 99.5 % counts, also with the rounding of a weighted sum
  assert.deepEqual(bulkRemovals([{ ...group, pairs: [pair('a', 'c', 0.9949999999999999)] }]).map((m) => m.id), ['c']);
  // No suggested map, no removal
  assert.deepEqual(bulkRemovals([{ ...group, members: group.members.map((m) => ({ ...m, suggested: false })) }]), []);
});

test('near copies: after a manual removal the group, its best score and the suggestion are worked out again', async () => {
  const { bulkRemovals, withoutMembers } = await import('../src/shared/nearCopyTypes');
  const group = { members: [member('ctf_a', { suggested: true }), member('ctf_a_9437b49f'), member('ctf_a_night')],
    pairs: [pair('ctf_a', 'ctf_a_9437b49f', 1), pair('ctf_a', 'ctf_a_night', 0.983), pair('ctf_a_9437b49f', 'ctf_a_night', 0.983)], best: 1 };
  // The owner keeps the copy over the suggested map: it becomes the suggestion and the variant still needs a review
  const [kept] = withoutMembers([group], new Set(['ctf_a']), 'ctf_a_9437b49f');
  assert.deepEqual(kept.members.map((m) => [m.id, m.suggested]), [['ctf_a_9437b49f', true], ['ctf_a_night', false]]);
  assert.equal(kept.best, 0.983);
  assert.deepEqual(kept.pairs.map((p) => [p.a, p.b]), [['ctf_a_9437b49f', 'ctf_a_night']]);
  assert.deepEqual(bulkRemovals([kept]), []);
  // Without a choice of the owner the suggestion follows the usual order (no copy suffix, then the shorter name)
  const [plain] = withoutMembers([{ ...group, members: [member('ctf_a_9437b49f', { suggested: true }), member('ctf_a_night'), member('ctf_a')] }],
    new Set(['ctf_a_9437b49f']));
  assert.equal(plain.members.find((m) => m.suggested)?.id, 'ctf_a');
  // The last map of a group is never left to remove
  assert.deepEqual(withoutMembers([{ members: [member('x', { suggested: true }), member('y')], pairs: [pair('x', 'y', 1)], best: 1 }], new Set(['y']), 'x'), []);
  // A chain falls apart when its middle map goes
  const chain = { members: [member('p', { suggested: true }), member('q'), member('r'), member('s')],
    pairs: [pair('p', 'q', 1), pair('q', 'r', 0.99), pair('r', 's', 0.996)], best: 1 };
  const parts = withoutMembers([chain], new Set(['q']), 'p');
  assert.deepEqual(parts.map((g) => [g.members.map((m) => m.id), g.best]), [[['r', 's'], 0.996]]);
  assert.equal(parts[0].members.filter((m) => m.suggested).length, 1);
  // Untouched groups stay as they are
  assert.equal(withoutMembers([chain], new Set(['zzz']))[0], chain);
});

type FullMap = import('../src/shared/pmsParser').PmsMapData;
/** Saves a map of boxes with sceneries, spawn points, colliders and waypoints as the editor would */
async function versionOf(change: (map: FullMap) => void = () => {}, boxes: ReadonlyArray<readonly number[]> = arena) {
  const { createPolygonFromPoints, prepareMapForSave } = await import('../src/shared/pmsCompiler');
  const { createEmptyMap } = await import('../src/shared/emptyMap');
  const { serializePms } = await import('../src/shared/pmsParser');
  const map = createEmptyMap({ texture: 'rock.bmp', title: '' });
  map.polygons = boxes.flatMap(([x0, y0, x1, y1]) => [
    createPolygonFromPoints([{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }]),
    createPolygonFromPoints([{ x: x0, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]),
  ]);
  map.scenery = ['tree.png', 'rock.png', 'lamp.png'].map((filename, index) => ({ index: index + 1, filename, date: 0, usedCount: 0 }));
  map.props = [1, 2, 3, 1].map((style, i) => propAt(100 + i * 200, 850, style));
  map.spawnpoints = [[200, 5], [1700, 6], [400, 1], [1500, 2]].map(([x, team], index) => ({ index, active: true, x, y: 800, team }));
  map.colliders = [300, 900, 1300].map((x, index) => ({ index, active: true, x, y: 700, radius: 40 }));
  map.waypoints = [200, 500, 800, 1100].map((x, i) => waypointAt(i + 1, x, i < 3 ? [i + 2] : []));
  change(map);
  return serializePms(prepareMapForSave(map, { geometryDirty: true }));
}
const propAt = (x: number, y: number, style: number) => ({ index: 0, active: true, style, width: 32, height: 32, x, y, rotation: 0, scaleX: 1, scaleY: 1,
  alpha: 255, color: colour(255, 255, 255), level: 0 }) as unknown as FullMap['props'][number];
const waypointAt = (id: number, x: number, connections: number[]) => ({ index: id, active: true, id, x, y: 820, left: false, right: true, up: false, down: false,
  jetpack: false, pathNum: 1, action: 0, connections }) as unknown as FullMap['waypoints'][number];

/** The lines of the list as they read in English */
async function differences(left: Uint8Array, right: Uint8Array) {
  const { compareMaps } = await import('../src/server/nearCopies');
  return compareMaps(left, right).differences.map(({ message, params = {} }) => (message === '{file}' ? String(params.file) : inEnglish(message, params)));
}

test('versions of a map: one record more or less does not make all the others look changed', async () => {
  const first = await versionOf();
  assert.deepEqual(await differences(first, await versionOf()), []);
  // A box, a scenery file with its scenery, a spawn point, a collider and a waypoint, each put before the others
  const grown = await versionOf((map) => {
    map.scenery = ['bush.png', ...map.scenery.map((s) => s.filename)].map((filename, index) => ({ index: index + 1, filename, date: 0, usedCount: 0 }));
    map.props = [propAt(950, 640, 1), ...map.props.map((p) => ({ ...p, style: p.style + 1 }))];
    map.spawnpoints = [{ index: 0, active: true, x: 1000, y: 500, team: 3 }, ...map.spawnpoints];
    map.colliders = [{ index: 0, active: true, x: 1000, y: 400, radius: 20 }, ...map.colliders];
    map.waypoints = [waypointAt(1, 60, [2]), ...map.waypoints.map((w) => waypointAt(w.id + 1, w.x, w.connections.map((n) => n + 1)))];
  }, [[900, 650, 1000, 700], ...arena]);
  assert.deepEqual(await differences(first, grown), ['Polygons: 8 → 10, 8 unchanged', 'Sceneries placed: 4 → 5, 4 unchanged', 'Spawn points: 4 → 5, 4 unchanged',
    'Colliders: 3 → 4, 3 unchanged', 'Waypoints: 4 → 5, 4 unchanged', 'Scenery files: 1 differ', '— → bush.png']);
  // The other way round the same records are gone
  assert.deepEqual((await differences(grown, first)).slice(-2), ['Scenery files: 1 differ', 'bush.png → —']);
  // As many as before, one of them another one at another number: one changed, not every one after it
  const swapped = await versionOf((map) => {
    map.props = [...map.props.slice(1), propAt(1500, 640, 2)];
    map.spawnpoints = [...map.spawnpoints.slice(1), { index: 0, active: true, x: 1000, y: 500, team: 3 }];
  }, [...arena.slice(1), [100, 900, 1900, 1000]]);
  const said = await differences(first, swapped);
  for (const line of ['Polygons: 2 of 8 changed', 'Sceneries placed: 1 of 4 changed', 'Spawn points: 1 of 4 changed']) assert.ok(said.includes(line), said.join(' | '));
  // Two of a kind on one spot: a single one there on the other side is the same as one of them, not as both
  const twice = await versionOf((map) => { map.spawnpoints[1] = { ...map.spawnpoints[0] }; });
  assert.deepEqual(await differences(twice, first), ['Spawn points: 1 of 4 changed']);
  // A corner a third of a pixel aside is no change, also where the middle of its triangle rounds to the next pixel
  const corner = (x: number, boxes = arena) => versionOf((map) => { for (const p of map.polygons.slice(-2)) for (const v of p.vertices) if (v.x === 300) v.x = x; }, boxes);
  assert.deepEqual(await differences(await corner(299.35), await corner(299.65)), []);
  assert.deepEqual(await differences(await corner(299.35), await corner(299.65, [[900, 650, 1000, 700], ...arena])), ['Polygons: 8 → 10, 8 unchanged']);
  // Nothing in common, and nothing on one side
  const other = await differences(first, await versionOf((map) => { map.waypoints = []; map.colliders = map.colliders.slice(1).map((c) => ({ ...c, radius: 90 })); }));
  assert.deepEqual(other, ['Colliders: 3 → 2, 0 unchanged', 'Waypoints: 4 → 0']);
});

test('versions of a map: polygons that do something else are named with their types, and change how it plays', async () => {
  const { compareMaps } = await import('../src/server/nearCopies');
  const { playLabels } = await import('../src/shared/nearCopyTypes');
  const typed = (types: Record<number, number>, bounciness = 1.5, boxes: ReadonlyArray<readonly number[]> = arena) => versionOf((map) => {
    for (const [i, polyType] of Object.entries(types)) map.polygons[+i] = { ...map.polygons[+i], polyType, bounciness };
  }, boxes);
  const first = await typed({ 0: 5, 1: 5, 2: 24 });
  assert.deepEqual(await differences(first, await typed({ 1: 4, 2: 25, 3: 24 })),
    ['Polygons: 4 of 8 changed', 'Polygon types: Deadly → Normal (1)', 'Polygon types: Deadly → Ice (1)', 'Polygon types: Normal → Background (1)']);
  assert.deepEqual(playLabels(compareMaps(first, await typed({ 1: 5, 2: 24 }))), ['Polygon types']);
  // The other kind of background is a matter of looks
  assert.deepEqual(playLabels(compareMaps(first, await typed({ 0: 5, 1: 5, 2: 25 }))), []);
  // A room added: only its two deadly polygons are told
  assert.deepEqual(await differences(first, await typed({ 0: 5, 1: 5, 2: 5, 3: 5, 4: 24 }, 1.5, [arena[0], [900, 300, 1200, 400], ...arena.slice(1)])),
    ['Polygons: 8 → 10, 8 unchanged', 'Polygon types: — → Deadly (2)']);
  assert.deepEqual(await differences(await typed({ 0: 18, 1: 18 }), await typed({ 0: 18, 1: 18 }, 2)), ['Bounce: 2 of 2 changed']);
  assert.deepEqual(playLabels(compareMaps(await typed({ 0: 18 }), await typed({ 0: 18 }, 2))), ['Bounce']);
});

test('versions of a map: what is drawn first matters for polygons and scenery only, and records that are off only by their number', async () => {
  const first = await versionOf();
  const turned = await versionOf((map) => { map.polygons.reverse(); map.props.reverse(); map.spawnpoints.reverse(); map.colliders.reverse(); });
  assert.deepEqual(await differences(first, turned), ['Polygons: in another order', 'Sceneries placed: in another order']);
  const off = (x: number) => versionOf((map) => { map.spawnpoints.push({ index: 4, active: false, x, y: 0, team: 1 }); });
  assert.deepEqual(await differences(await off(100), await off(900)), []);
  assert.deepEqual(await differences(first, await versionOf((map) => { map.spawnpoints[2].active = false; })), ['Spawn points: 1 of 4 changed']);
  // A link that leads somewhere else is a change; the same links under new numbers are not
  assert.deepEqual(await differences(first, await versionOf((map) => { map.waypoints[0].connections = [3]; })), ['Waypoints: 1 of 4 changed']);
  const renumbered = await versionOf((map) => { map.waypoints = [...map.waypoints].reverse().map((w, i) => waypointAt(i + 1, w.x, w.connections.map((n) => 5 - n))); });
  assert.deepEqual(await differences(first, renumbered), []);
  // A waypoint that moved is one change, though its neighbour is linked to it
  assert.deepEqual(await differences(first, await versionOf((map) => { map.waypoints[1].x += 30; })), ['Waypoints: 1 of 4 changed']);
});

test('versions of a map: scenery files are paired by name, then by archive variant, then by their place in the list', async () => {
  assert.deepEqual(pairSceneryFiles(['a.png', 'b.png', 'c.png'], ['x.png', 'A.PNG', 'c.png', 'b.png']), [1, 3, 2]);
  assert.deepEqual(pairSceneryFiles(['s_crate_3dt8zndavgb2o.png', 'tree.png'], ['tree.png', 's_crate_2s1hh7khp1g9y.bmp']), [1, 0]);
  // The exact name goes before a variant, and a file listed twice keeps its places
  assert.deepEqual(pairSceneryFiles(['s_crate_3dt8zndavgb2o.png', 'crate.png'], ['crate.png', 'crate.bmp']), [1, 0]);
  assert.deepEqual(pairSceneryFiles(['a.png', 'a.png'], ['a.png', 'a.png']), [0, 1]);
  assert.deepEqual(pairSceneryFiles(['old.png', 'a.png'], ['a.png', 'a.png']), [0, 1]);
  assert.deepEqual(pairSceneryFiles(['a.png', 'old.png', 'gone.png'], ['a.png', 'new.png']), [0, 1, -1]);
  const first = await versionOf();
  // Another file in its place is one line about the file, not a change of every scenery that uses it
  assert.deepEqual(await differences(first, await versionOf((map) => { map.scenery[0].filename = 'palm.png'; })), ['Scenery files: 1 differ', 'tree.png → palm.png']);
  // Another file chosen for one scenery is a change of that scenery
  assert.deepEqual(await differences(first, await versionOf((map) => { map.props[0].style = 2; })), ['Sceneries placed: 1 of 4 changed']);
});

/** A version read back, as the comparison window has it */
const readBack = async (...args: Parameters<typeof versionOf>) => (await import('../src/shared/pmsParser')).parsePmsFull(await versionOf(...args));
const still = { dx: 0, dy: 0 };
const KINDS = ['polygons', 'scenery', 'spawns', 'colliders', 'waypoints'] as const;
const told = ({ same, changed, onlyLeft, onlyRight }: RecordChanges) => ({ same: same.length, changed, onlyLeft, onlyRight });

test('the changes of a map: what is different in its place is changed, anything else is gone or new', async () => {
  const first = await readBack();
  const second = await readBack((map) => {
    map.polygons[0].polyType = 3;
    map.polygons[3].vertices[1].color = colour(9, 9, 9);
    map.props[0] = { ...map.props[0], scaleX: 2 };
    map.props[1] = { ...map.props[1], color: colour(200, 255, 255) };
    // The fourth byte of a tint means nothing: the opacity is stored on its own
    map.props[2] = { ...map.props[2], color: { ...map.props[2].color, a: 7 } };
    map.props[3] = propAt(1500, 400, 1);
    map.spawnpoints[0].team = 14;
    map.spawnpoints[3].x += 90;
    map.colliders[1].radius = 90;
    map.colliders[2].y += 2;
    map.waypoints[0].jetpack = true;
  }, [...arena, [900, 300, 1230, 340]]);
  const found = mapChanges(first, second, still);
  assert.deepEqual(told(found.polygons), { same: 6, changed: [[0, 0], [3, 3]], onlyLeft: [], onlyRight: [8, 9] });
  assert.deepEqual(told(found.scenery), { same: 1, changed: [[0, 0], [1, 1]], onlyLeft: [3], onlyRight: [3] });
  assert.deepEqual(told(found.spawns), { same: 2, changed: [[0, 0]], onlyLeft: [3], onlyRight: [3] });
  assert.deepEqual(told(found.colliders), { same: 1, changed: [[1, 1]], onlyLeft: [2], onlyRight: [2] });
  assert.deepEqual(told(found.waypoints), { same: 3, changed: [[0, 0]], onlyLeft: [], onlyRight: [] });
  // The other way round what was new is gone
  const back = mapChanges(second, first, still);
  for (const kind of KINDS) assert.deepEqual([back[kind].onlyLeft, back[kind].onlyRight, back[kind].same.length], [found[kind].onlyRight, found[kind].onlyLeft, found[kind].same.length], kind);
  // The size on the map counts: a file twice as large is drawn the same at half the scale, and twice as large at the old one
  const resized = mapChanges(first, await readBack((map) => {
    map.props[0] = { ...map.props[0], width: 64, height: 64, scaleX: 0.5, scaleY: 0.5 };
    map.props[1] = { ...map.props[1], width: 64 };
    map.props[2] = { ...map.props[2], height: 64 };
    map.props[3] = { ...map.props[3], scaleX: 1.002 };
  }), still);
  assert.deepEqual(told(resized.scenery), { same: 2, changed: [[1, 1], [2, 2]], onlyLeft: [], onlyRight: [] });
  // Moved as a whole and listed the other way round: each record is found where the move put it
  const moved = structuredClone(first);
  for (const p of moved.polygons) for (const v of p.vertices) { v.x += 80; v.y -= 30; }
  for (const spot of [...moved.props, ...moved.spawnpoints, ...moved.colliders, ...moved.waypoints]) { spot.x += 80; spot.y -= 30; }
  for (const list of [moved.polygons, moved.props, moved.spawnpoints, moved.colliders]) list.reverse();
  const there = mapChanges(first, moved, { dx: 80, dy: -30 });
  for (const kind of KINDS) assert.deepEqual([there[kind].changed, there[kind].onlyLeft, there[kind].onlyRight], [[], [], []], kind);
  // Another picture in the same place changes the scenery; the list says no more of it than that one of them changed
  const swapped = mapChanges(first, await readBack((map) => { map.props[0].style = 2; }), still);
  assert.deepEqual(told(swapped.scenery), { same: 3, changed: [[0, 0]], onlyLeft: [], onlyRight: [] });
});

test('the changes of a map: of several records on nearly one spot the exact one is the same, and flat triangles are told apart', async () => {
  const first = await readBack(), second = structuredClone(first);
  first.colliders = [{ index: 0, active: true, x: 300, y: 700, radius: 40 }];
  second.colliders = [300.3, 300].map((x, index) => ({ index, active: true, x, y: 700, radius: 40 }));
  assert.deepEqual(mapChanges(first, second, still).colliders, { same: [[0, 1]], changed: [], onlyLeft: [], onlyRight: [0] });
  // Saved again, the only one there may lie up to half a pixel aside
  second.colliders.pop();
  assert.deepEqual(mapChanges(first, second, still).colliders, { same: [[0, 0]], changed: [], onlyLeft: [], onlyRight: [] });
  // Two sceneries on one spot, both resized and drawn in the other order: each is held against the one with its picture
  first.props = [propAt(100, 100, 1), propAt(100, 100, 2)];
  second.props = [{ ...propAt(100, 100, 2), scaleX: 2 }, { ...propAt(100, 100, 1), scaleX: 2 }];
  assert.deepEqual(mapChanges(first, second, still).scenery, { same: [], changed: [[0, 1], [1, 0]], onlyLeft: [], onlyRight: [] });
  // The pairs come in the order of the left map, whichever rule found them
  first.colliders = [300, 500, 700].map((x, index) => ({ index, active: true, x, y: 700, radius: 40 }));
  second.colliders = first.colliders.map((c) => (c.x === 300 ? { ...c, x: 300.3 } : c));
  assert.deepEqual(mapChanges(first, second, still).colliders.same, [[0, 0], [1, 1], [2, 2]]);
  // With two corners on one spot a triangle has every corner of its own in the whole one
  const triangle = (...corners: Array<[number, number]>) => ({ ...first.polygons[0],
    vertices: corners.map(([x, y], i) => ({ ...first.polygons[0].vertices[i], x, y, u: 0, v: 0 })) }) as FullMap['polygons'][number];
  first.polygons = [triangle([0, 0], [60, 0], [0, 0])];
  second.polygons = [triangle([0, 0], [60, 0], [60, 30])];
  for (const [left, right] of [[first, second], [second, first]])
    assert.deepEqual(told(mapChanges(left, right, still).polygons), { same: 0, changed: [], onlyLeft: [0], onlyRight: [0] });
});

test('the changes of a map: a copy mirrored by the editor has none, whichever way its texture runs', async () => {
  const { mirrorMapElements } = await import('../src/shared/pmsCompiler');
  const first = await readBack((map) => {
    map.props[0] = { ...map.props[0], rotation: 0.6, scaleX: 1.5 };
    map.waypoints[1].left = true;
    map.waypoints[1].right = false;
  });
  assert.ok(first.polygons.some((p) => p.vertices.some((v) => Math.abs(v.u) > 0.01)), 'the terrain has a texture to turn');
  const turn = (mirrorUvs: boolean) => mirrorMapElements(first, { mode: 'flip_in_place', axis: { kind: 'upright', x: 1000, y: 0 }, swapTeams: false, mirrorUvs }).nextMap;
  for (const second of [turn(true), turn(false)]) {
    const move = mapMove(first.polygons, second.polygons, true);
    assert.ok(move && Math.abs(move.dx - 2000) < 0.01, JSON.stringify(move));
    const found = mapChanges(first, second, move, true);
    for (const kind of KINDS) assert.deepEqual([found[kind].changed, found[kind].onlyLeft, found[kind].onlyRight], [[], [], []], kind);
    // The mark of a scenery goes around the picture where it is, turned over or not
    const [ax, ay, bx, by, cx, cy, dx, dy] = sceneryCorners(first.props[0]);
    sceneryCorners(second.props[0]).forEach((n, i) => assert.ok(Math.abs(n - [2000 - ax, ay, 2000 - bx, by, 2000 - cx, cy, 2000 - dx, dy][i]) < 0.01));
  }
  // What was not turned over with the map is a change of its own
  const half = turn(true);
  half.props[0] = { ...half.props[0], scaleX: -half.props[0].scaleX };
  half.waypoints[0] = { ...half.waypoints[0], left: half.waypoints[0].right, right: half.waypoints[0].left };
  const { scenery, waypoints } = mapChanges(first, half, { dx: 2000, dy: 0 }, true);
  assert.deepEqual([scenery.changed, waypoints.changed], [[[0, 0]], [[0, 0]]]);
});

test('the pictures of two maps: a newer drawing of the same thing, something else, and the same picture saved again', async (t) => {
  const { otherPictures } = await import('../src/server/nearCopies');
  const { default: sharp } = await import('sharp');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-pictures-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const shapes = { tree: '<circle cx="32" cy="20" r="18" fill="#2e7d32"/><rect x="28" y="36" width="8" height="28" fill="#6d4c41"/>',
    wall: '<rect x="0" y="44" width="64" height="20" fill="#bdbdbd"/>' };
  const picture = async (file: string, shape: keyof typeof shapes, size = 64) => {
    const to = path.join(folder, file);
    await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">${shapes[shape]}</svg>`)).resize(size, size).png().toFile(to);
    return to;
  };
  const tree = await picture('tree.png', 'tree'), fine = await picture('fine.png', 'tree', 192), wall = await picture('wall.png', 'wall'), fineWall = await picture('finewall.png', 'wall', 192);
  const asset = (referencedName: string, diskFullPath: string | null, usedCount = 1) => ({ referencedName, diskFullPath, usedCount }) as import('../src/shared/apiTypes').ResolvedAssetInfo;
  // Under other names: the same tree drawn finer, and a wall in the place of a tree
  assert.deepEqual(await otherPictures([asset('tree.png', tree), asset('oak.png', tree), asset('ash.png', tree)], [asset('pine.png', fine), asset('wall.png', wall), asset('brick.png', fineWall)]),
    [{ left: 'tree.png', right: 'pine.png', newer: 'right' }, { left: 'oak.png', right: 'wall.png' }, { left: 'ash.png', right: 'brick.png' }]);
  // Under one name, also with the ending an archive adds, it is the same thing however much of it was drawn anew
  assert.deepEqual(await otherPictures([asset('s_oak_3dt8zndavgb2o.png', fineWall), asset('tree.bmp', tree)], [asset('tree.png', wall), asset('s_oak_2s1hh7khp1g9y.bmp', tree)]),
    [{ left: 's_oak_3dt8zndavgb2o.png', right: 's_oak_2s1hh7khp1g9y.bmp', newer: 'left' }, { left: 'tree.bmp', right: 'tree.png' }]);
  // Saved again it is the same picture, also a little larger; with twice as many pixels it is a finer one
  const again = await picture('again.png', 'tree', 90), finer = await picture('finer.png', 'tree', 91);
  assert.deepEqual(await otherPictures([asset('a.png', tree), asset('b.png', tree), asset('c.png', finer)], [asset('d.png', again), asset('e.png', finer), asset('f.png', tree)]),
    [{ left: 'b.png', right: 'e.png', newer: 'right' }, { left: 'c.png', right: 'f.png', newer: 'left' }]);
  // The picture the game shows is the PNG beside the listed file
  assert.deepEqual(await otherPictures([asset('tree.bmp', wall)], [{ ...asset('oak.bmp', tree), pngOverrideFullPath: wall }]), []);
  assert.deepEqual(await otherPictures([{ ...asset('tree.bmp', wall), pngOverrideFullPath: fine }], [asset('tree.jpg', tree)]), [{ left: 'tree.bmp', right: 'tree.jpg', newer: 'left' }]);
  // Nobody sees a file that no scenery uses, and nothing is known of one that is missing or broken
  assert.deepEqual(await otherPictures([asset('a.png', tree, 0), asset('b.png', null), asset('c.png', tree), asset('d.png', tree), asset('i.png', tree)],
    [asset('e.png', wall), asset('f.png', wall), asset('g.png', null), asset('h.png', wall, 0)]), []);
  // Of a drawing too large to be looked at only its size is known, which is enough under one name
  const huge = path.join(folder, 'huge.png'), other = path.join(folder, 'huge2.png');
  for (const file of [huge, other]) await sharp({ create: { width: 3000, height: 2000, channels: 4, background: '#2e7d32' } }).png().toFile(file);
  assert.deepEqual(await otherPictures([asset('s_oak_3dt8zndavgb2o.png', huge), asset('b.png', huge), asset('c.png', huge)], [asset('s_oak_2s1hh7khp1g9y.png', fine), asset('d.png', fine), asset('c.png', other)]),
    [{ left: 's_oak_3dt8zndavgb2o.png', right: 's_oak_2s1hh7khp1g9y.png', newer: 'left' }]);
  const broken = path.join(folder, 'broken.png');
  fs.writeFileSync(broken, 'no picture');
  assert.deepEqual(await otherPictures([asset('a.png', broken), asset('b.png', tree), asset('c.png', tree)], [asset('d.png', tree), asset('e.png', broken), asset('f.png', wall)]), [{ left: 'c.png', right: 'f.png' }]);
});

test('near copies: maps that only look mirrored are compared as they lie, and a mirrored copy turned over', async () => {
  const { compareMaps } = await import('../src/server/nearCopies');
  const { mirrorMapElements } = await import('../src/shared/pmsCompiler');
  const { parsePmsFull, serializePms } = await import('../src/shared/pmsParser');
  const { createPolygonFromPoints, prepareMapForSave } = await import('../src/shared/pmsCompiler');
  // The big block went to the other side and the small ones stayed: the whole picture is closer to a mirrored one.
  // The roofs in the middle look the same from both sides, so they alone would do for a mirrored copy.
  const small = [[0, 980, 2000, 1000], [800, 100, 840, 120], [1100, 300, 1140, 320], [900, 500, 940, 520]] as const;
  const roofs = (map: FullMap) => { map.polygons.push(...[100, 300, 500, 700].map((y) => createPolygonFromPoints([{ x: 1000, y }, { x: 1020, y: y + 30 }, { x: 980, y: y + 30 }]))); };
  const left = await versionOf(roofs, [[0, 0, 700, 980], ...small]), right = await versionOf(roofs, [[1300, 0, 2000, 980], ...small]);
  assert.ok(mapMove(parsePmsFull(left).polygons, parsePmsFull(right).polygons, true));
  assert.equal(mapSimilarity(mapSignature(parsePmsFull(left)), mapSignature(parsePmsFull(right))).mirrored, true);
  assert.equal(compareMaps(left, right).mirrored, false);
  assert.deepEqual(await differences(left, right), ['Polygons: 2 of 14 changed']);
  const turned = serializePms(prepareMapForSave(mirrorMapElements(parsePmsFull(left), { mode: 'flip_in_place', axis: { kind: 'upright', x: 1000, y: 0 }, swapTeams: false }).nextMap, { geometryDirty: true }));
  const result = compareMaps(left, turned);
  assert.deepEqual([result.mirrored, result.alike, result.differences], [true, true, []]);
});

test('the selected maps: versions stand together from the oldest to the newest, and the rest comes last', async (t) => {
  const { compareSelection } = await import('../src/server/nearCopies');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-selected-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const put = (name: string, bytes: Uint8Array | string, day: number) => {
    const file = path.join(folder, name + '.pms');
    fs.writeFileSync(file, bytes);
    return { id: 'id-' + name, name, file, size: bytes.length, mtimeMs: day * 86_400_000 };
  };
  const names = (maps: Awaited<ReturnType<typeof compareSelection>>) => ({ members: maps.members.map((m) => m.name),
    steps: maps.steps.map((pair) => pair.map((id) => id.replace('id-', ''))), apart: maps.apart, unreadable: maps.unreadable });
  const other = [[0, 0, 400, 1000], [800, 200, 2000, 400]], third = [[0, 0, 3000, 90], [700, 300, 900, 2500], [40, 1700, 90, 2500]];
  // A long wing and other scenery: little of the picture is left in its place, but every polygon is
  const grown = [...arena, [2000, 900, 9000, 1000], [8900, 0, 9000, 900]];
  const a1 = put('ctf_a1', await versionOf(), 1), a2 = put('ctf_a2', await versionOf((map) => { map.props = []; }, grown), 5);
  const a3 = put('ctf_a3', await versionOf((map) => { map.props = []; map.mapName = 'final'; }, grown), 9);
  const b1 = put('ctf_b1', await versionOf(() => {}, other), 2), b2 = put('ctf_b2', await versionOf((map) => { map.medikits = 3; }, other), 3);
  const lone = put('ctf_lone', await versionOf(() => {}, third), 1), broken = put('ctf_broken', 'not a map', 4);
  const { compareMaps } = await import('../src/server/nearCopies');
  const pair = compareMaps(fs.readFileSync(a1.file), fs.readFileSync(a2.file));
  assert.ok(pair.score < 0.6 && pair.alike, `scored ${pair.score}`);
  assert.equal(compareMaps(fs.readFileSync(a1.file), fs.readFileSync(b1.file)).alike, false);
  // The same map in another size: no triangle is as large as before, but it is much the same picture
  const larger = compareMaps(fs.readFileSync(a1.file), await versionOf(() => {}, arena.map((sides) => sides.map((v) => v * 1.3) as typeof sides)));
  assert.ok(larger.alike && larger.differences.some((d) => String(d.params?.label) === 'Polygons' && d.params?.count === 8), JSON.stringify(larger));
  // Selected in any order; the larger group first, each from the oldest file on
  const mixed = await compareSelection([b2, a3, broken, lone, a1, b1, a2]);
  assert.deepEqual(names(mixed), { members: ['ctf_a1', 'ctf_a2', 'ctf_a3', 'ctf_b1', 'ctf_b2', 'ctf_lone'],
    steps: [['ctf_a1', 'ctf_a2'], ['ctf_a2', 'ctf_a3'], ['ctf_b1', 'ctf_b2']], apart: ['ctf_lone'], unreadable: ['ctf_broken'] });
  // Two groups of the same size: the one with the older map first. The rest is not compared among itself.
  const tower = put('ctf_tower', await versionOf((map) => { map.texture = 'snow.bmp'; for (const s of map.scenery) s.filename = 'snow-' + s.filename; },
    [[0, 0, 60, 5000], [60, 2400, 300, 2450]]), 8);
  assert.deepEqual(names(await compareSelection([tower, b1, b2, lone, a2, a1])), { members: ['ctf_a1', 'ctf_a2', 'ctf_b1', 'ctf_b2', 'ctf_lone', 'ctf_tower'],
    steps: [['ctf_a1', 'ctf_a2'], ['ctf_b1', 'ctf_b2']], apart: ['ctf_lone', 'ctf_tower'], unreadable: [] });
  // No copy is better than another here
  assert.ok(mixed.members.every((m) => !m.suggested && m.polygons > 0 && m.gameplay));
  // Nothing alike: the owner asked for these maps, so they are compared all the same
  assert.deepEqual(names(await compareSelection([lone, b1, a1])), { members: ['ctf_a1', 'ctf_lone', 'ctf_b1'], steps: [['ctf_a1', 'ctf_lone'], ['ctf_lone', 'ctf_b1']], apart: [], unreadable: [] });
  // Files of one moment, as from one archive, go by their names, 10 after 9
  const same = ['v10', 'v9', 'v1'].map((name) => ({ ...a1, id: 'id-' + name, name }));
  assert.deepEqual(names(await compareSelection(same)).members, ['v1', 'v9', 'v10']);
  // A map like two maps that are not like each other brings them together, all in the order of their files
  const left = put('left', await versionOf(() => {}, other), 1), right = put('right', await versionOf(() => {}, third), 2);
  const joined = await compareSelection([left, right, put('left2', await versionOf((map) => { map.medikits = 3; }, other), 3),
    put('both', await versionOf(() => {}, [...other, ...third]), 4)]);
  assert.deepEqual(names(joined), { members: ['left', 'right', 'left2', 'both'], steps: [['left', 'right'], ['right', 'left2'], ['left2', 'both']], apart: [], unreadable: [] });
  // A version belongs to the others when it is like any of them, not only like the first
  const chain = await compareSelection([left, put('both', await versionOf(() => {}, [...other, ...third]), 2), put('right', await versionOf(() => {}, third), 3)]);
  assert.deepEqual(names(chain), { members: ['left', 'both', 'right'], steps: [['left', 'both'], ['both', 'right']], apart: [], unreadable: [] });
  // A mirrored version with an upper floor and another texture: hardly the same picture, but each old polygon is there, turned over
  const { mirrorMapElements, prepareMapForSave } = await import('../src/shared/pmsCompiler');
  const { serializePms } = await import('../src/shared/pmsParser');
  const bare = (map: FullMap) => { map.props = []; map.scenery = []; };
  const plain = await readBack(bare, [[0, 0, 300, 1000], [300, 800, 2000, 1000], [600, 300, 900, 360], [1500, 500, 1700, 560]]);
  const { nextMap } = mirrorMapElements(plain, { mode: 'flip_in_place', axis: { kind: 'upright', x: 1000, y: 0 }, swapTeams: false });
  nextMap.polygons.push(...(await readBack(bare, [[0, -900, 2000, -100]])).polygons);
  const one = put('one', serializePms(plain), 1), two = put('two', serializePms(prepareMapForSave({ ...nextMap, texture: 'snow.bmp' }, { geometryDirty: true })), 2);
  const turned = compareMaps(fs.readFileSync(one.file), fs.readFileSync(two.file));
  assert.ok(turned.score < 0.6 && turned.mirrored && turned.alike, `scored ${turned.score}`);
  assert.deepEqual(names(await compareSelection([lone, two, one])), { members: ['one', 'two', 'ctf_lone'], steps: [['one', 'two']], apart: ['ctf_lone'], unreadable: [] });
  // One readable map is no pair
  assert.deepEqual(names(await compareSelection([a1, broken])), { members: ['ctf_a1'], steps: [], apart: [], unreadable: ['ctf_broken'] });
});
