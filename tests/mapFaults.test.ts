import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEmptyMap, makeQuadPolys } from '../src/shared/emptyMap';
import { FAULT_KINDS, groundFaults, mapFaults, repairedWith, repairFaults, type FaultKind } from '../src/shared/mapFaults';
import { validateMapDocument } from '../src/shared/mapValidator';
import { compileMapSectors, hasInwardNormals, prepareMapForSave } from '../src/shared/pmsCompiler';
import { parsePmsFull, serializePms, type PmsMapData } from '../src/shared/pmsParser';
import { cellAt, emptyCell, faultyMap as file, turnOutward } from './fixtures/faults';

const faultsOf = (bytes: Uint8Array) => mapFaults(parsePmsFull(bytes));
/** The numbers of the bytes that are not the same */
const changed = (a: Uint8Array, b: Uint8Array) => a.length === b.length ? [...a.keys()].filter((i) => a[i] !== b[i]) : undefined;
const POLYGONS = 92, RECORD = 121;

test('a map without a fault has none, and a repair leaves every byte of it', () => {
  const bytes = file();
  assert.equal(faultsOf(bytes), undefined);
  for (const kind of FAULT_KINDS) assert.deepEqual(Buffer.from(repairFaults(bytes, repairedWith(kind))), bytes);
});

test('a polygon with normals that point outward is found, and only its normals change', () => {
  const bytes = file((map) => turnOutward(map, 2));
  assert.deepEqual(faultsOf(bytes), { walls: 1 });
  const repaired = repairFaults(bytes, ['walls']);
  assert.equal(faultsOf(repaired), undefined);
  assert.ok(hasInwardNormals(parsePmsFull(repaired).polygons[2]));
  const from = POLYGONS + 2 * RECORD + 84;
  assert.ok(changed(bytes, repaired)!.every((at) => at >= from && at < from + 36));
  assert.deepEqual(faultsOf(repairFaults(bytes, repairedWith('gaps'))), { walls: 1 }, 'other repairs leave the wall as it is');
});

test('a one-way wall and polygons nobody collides with are no fault', () => {
  const oneWay = file((map) => { map.polygons[2] = { ...map.polygons[2], normals: [0, 1, 2].map(() => ({ x: 0, y: -1, z: 1 })) as PmsMapData['polygons'][number]['normals'] }; });
  assert.equal(faultsOf(oneWay), undefined);
  assert.equal(faultsOf(file((map) => { map.polygons[2] = { ...map.polygons[2], polyType: 3 }; turnOutward(map, 2); })), undefined);
});

test('a cell inside the ground that does not name it is a gap; only its list changes', () => {
  const inside = cellAt(-100, 200), bytes = file((map) => emptyCell(map, inside)), map = parsePmsFull(bytes);
  assert.deepEqual(mapFaults(map), { gaps: 1 });
  const full = parsePmsFull(repairFaults(bytes, ['gaps']));
  assert.equal(mapFaults(full), undefined);
  full.sectorsPolys!.forEach((list, cell) => (cell === inside ? assert.ok(list.length > 0) : assert.deepEqual(list, map.sectorsPolys![cell])));
  assert.deepEqual(serializePms({ ...full, sectorsPolys: map.sectorsPolys }), Uint8Array.from(bytes));
});

test('ground of two triangles in one cell counts, open air beside it does not', () => {
  const map = parsePmsFull(file());
  const gapsWithout = (cell: number) => groundFaults({ ...map, sectorsPolys: map.sectorsPolys!.map((list, at) => (at === cell ? new Uint16Array() : list)) }).gaps;
  const onDiagonal = map.sectorsPolys!.findIndex((_, cell) => gapsWithout(cell).length === 2);
  assert.deepEqual(gapsWithout(onDiagonal), [[onDiagonal, 0], [onDiagonal, 1]]);
  // The top of the ground runs through this cell: a soldier stands there, so nothing is said and nothing is changed
  const surface = file((broken) => emptyCell(broken, cellAt(-200, 0)));
  assert.equal(faultsOf(surface), undefined);
  assert.deepEqual(Buffer.from(repairFaults(surface, repairedWith('walls'))), surface);
});

test('a hole somebody can be in stays: one with a start or a waypoint, and one that is open to the outside', () => {
  const holes = (map: PmsMapData) => { for (const y of [80, 120, 160]) emptyCell(map, cellAt(-120, y)); emptyCell(map, cellAt(120, 200)); };
  assert.deepEqual(faultsOf(file(holes)), { gaps: 4 });
  const used: Array<[string, (map: PmsMapData) => void]> = [
    ['a start', (map) => { map.spawnpoints.push({ index: 0, active: true, x: -120, y: 80, team: 1 }); }],
    ['a waypoint', (map) => { map.waypoints[0] = { ...map.waypoints[0], x: -120, y: 160 }; }],
    ['a way in from the top', (map) => { for (const y of [0, 40]) emptyCell(map, cellAt(-120, y)); }],
  ];
  for (const [what, change] of used) {
    const bytes = file((map) => { holes(map); change(map); });
    assert.deepEqual(faultsOf(bytes), { gaps: 1 }, what);
    const { sectorsPolys } = parsePmsFull(repairFaults(bytes, repairedWith('walls')));
    assert.equal(sectorsPolys![cellAt(-120, 160)].length, 0, what);
  }
  const off = file((map) => { holes(map); map.spawnpoints.push({ index: 0, active: false, x: -120, y: 80, team: 1 }); });
  assert.deepEqual(faultsOf(off), { gaps: 4 }, 'a start that is switched off');
});

test('gaps are not looked for in cells of a size no real map has, which would take minutes', () => {
  const wide = (size: number) => {
    const step = size * 0.7, map = createEmptyMap({ title: 'wide' });
    map.polygons = Array.from({ length: 100 }, (_, i) => makeQuadPolys((i % 10 - 5) * step, Math.floor(i / 10) * step, (i % 10 - 4) * step, (Math.floor(i / 10) + 1) * step)).flat();
    Object.assign(map, compileMapSectors(map.polygons, { sectorsNum: 10, fixedDivision: size }));
    map.sectorsPolys = map.sectorsPolys!.map((list, cell) => (cell === 10 * 21 + 13 ? list.slice(1) : list));
    return parsePmsFull(serializePms(map));
  };
  assert.deepEqual(mapFaults(wide(1000)), { gaps: 1 });
  const before = performance.now();
  assert.equal(mapFaults(wide(20_000)), undefined);
  assert.ok(performance.now() - before < 1000);
});

test('a hole in ground that lets some soldiers in is none, because they can stand there', () => {
  // Only bullets, only Alpha, only without a flag, and everybody
  for (const [polyType, gaps] of [[1, 0], [11, 0], [22, 0], [21, 0], [0, 1], [5, 1]]) {
    const bytes = file((map) => { map.polygons = map.polygons.map((poly) => ({ ...poly, polyType })); emptyCell(map, cellAt(-100, 200)); });
    assert.equal(faultsOf(bytes)?.gaps ?? 0, gaps, 'type ' + polyType);
  }
});

test('the order in which a cell names its ground stays as it was', () => {
  const inside = cellAt(-100, 100), bytes = file((map) => {
    map.polygons.push(...makeQuadPolys(-300, 0, 300, 300));
    map.sectorsPolys = map.sectorsPolys!.map((list, cell) => (cell === inside ? Uint16Array.from([6, 5]) : Uint16Array.from([...list].reverse())));
  });
  const { sectorsPolys: before } = parsePmsFull(bytes), after = parsePmsFull(repairFaults(bytes, ['gaps'])).sectorsPolys!;
  after.forEach((list, cell) => assert.deepEqual([...list].slice(0, before![cell].length), [...before![cell]]));
});

test('ground no cell names is a wall players walk through, and a map without any ground in its grid is bottomless', () => {
  const unlisted = file((map) => { map.sectorsPolys = map.sectorsPolys!.map((list) => list.filter((row) => row < 3)); });
  assert.deepEqual(faultsOf(unlisted), { walls: 2 });
  assert.deepEqual(faultsOf(repairFaults(unlisted, repairedWith('gaps'))), { walls: 2 }, 'nothing becomes solid without being asked for');
  assert.equal(faultsOf(repairFaults(unlisted, repairedWith('walls'))), undefined);
  const bottomless = file((map) => { map.sectorsPolys = map.sectorsPolys!.map(() => new Uint16Array()); });
  assert.deepEqual(faultsOf(bottomless), { walls: 4, bottomless: true });
  const { sectorsPolys } = parsePmsFull(repairFaults(bottomless, repairedWith('walls')));
  assert.deepEqual(sectorsPolys, parsePmsFull(file()).sectorsPolys);
});

test('a polygon with both faults, turned outward and missing in the grid, is whole after one repair', () => {
  const bytes = file((map) => { map.sectorsPolys = map.sectorsPolys!.map((list) => list.filter((row) => row !== 3)); turnOutward(map, 2); });
  const repaired = repairFaults(bytes, repairedWith('walls'));
  assert.equal(faultsOf(repaired), undefined);
  assert.deepEqual(parsePmsFull(repaired).sectorsPolys, parsePmsFull(file()).sectorsPolys);
  assert.deepEqual(repairFaults(repaired, repairedWith('walls')), repaired, 'a second time changes nothing');
});

test('bot paths that lead nowhere lose only the dead links', () => {
  const bytes = file(), { waypoints } = parsePmsFull(bytes), records = waypoints.map(({ raw }) => raw!.byteOffset - waypoints[0].raw!.byteOffset);
  const start = bytes.indexOf(Buffer.from(waypoints[0].raw!)), at = (row: number, field: number) => start + records[row] + field;
  bytes.writeInt32LE(2, at(0, 28));
  bytes.writeInt32LE(99, at(0, 36));
  bytes.writeInt32LE(-5, at(1, 28));
  assert.deepEqual(faultsOf(bytes), { bots: 2 });
  const repaired = Buffer.from(repairFaults(bytes, repairedWith('bots')));
  assert.equal(faultsOf(repaired), undefined);
  assert.deepEqual([repaired.readInt32LE(at(0, 28)), repaired.readInt32LE(at(0, 32)), repaired.readInt32LE(at(0, 36)), repaired.readInt32LE(at(1, 28))], [2, 2, 0, 0]);
  assert.ok(changed(bytes, repaired)!.every((i) => (i >= at(0, 36) && i < at(0, 40)) || (i >= at(1, 28) && i < at(1, 32))));
});

test('an object at an impossible place is switched off, a large background is not', () => {
  const bytes = file((map) => {
    map.props.push({ ...map.props[0], index: 2, x: -9e18 }, { ...map.props[0], index: 3, scaleX: 50_000, scaleY: 50_000 });
  });
  assert.deepEqual(faultsOf(bytes), { scenery: 1 });
  const repaired = repairFaults(bytes, repairedWith('scenery'));
  assert.equal(changed(bytes, repaired)!.length, 1);
  assert.deepEqual(parsePmsFull(repaired).props.map(({ active }) => active), [true, true, false, true]);
  const broken = file(), at = broken.indexOf(Buffer.from(parsePmsFull(broken).props[1].raw!)) + 12;
  broken.writeFloatLE(NaN, at);
  assert.deepEqual(faultsOf(broken), { scenery: 1 });
  assert.equal(faultsOf(repairFaults(broken, repairedWith('scenery'))), undefined);
});

test('every kind but the walls goes along with each repair', () => {
  const together = (kind: FaultKind) => repairedWith(kind).join();
  assert.deepEqual(FAULT_KINDS.map(together), ['walls,gaps,bots,scenery', 'gaps,bots,scenery', 'gaps,bots,scenery', 'gaps,bots,scenery']);
});

test('the editor says that a map without its collision grid is bottomless and saves it with one, but a map just drawn is not', () => {
  const told = (map: PmsMapData) => validateMapDocument(map).some(({ id }) => id === 'bottomless');
  const opened = parsePmsFull(file((map) => { map.sectorsPolys = map.sectorsPolys!.map(() => new Uint16Array()); }));
  assert.ok(told(opened));
  const saved = parsePmsFull(serializePms(prepareMapForSave({ ...opened, mapName: 'Edited' })));
  assert.deepEqual([told(saved), mapFaults(saved)], [false, undefined]);
  assert.equal(told({ ...createEmptyMap(), polygons: makeQuadPolys(0, 0, 100, 100) }), false);
  assert.equal(told(parsePmsFull(file())), false);
});
