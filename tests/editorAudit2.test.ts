import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computePropAabb, computePropCorners, parsePmsFull, parsePmsSummary, serializePms, soldatCrc32, type PmsProp } from '../src/shared/pmsParser';
import { createPolygonFromPoints, prepareMapForSave, reindexWaypointsAfterDelete } from '../src/shared/pmsCompiler';
import { uprightAxis } from '../src/shared/mirrorAxis';
import { mirrorScenery, symmetrizeMap } from '../src/shared/symmetrizeMap';
import { alignSelection, computePropQuadCenter, EditorDocument, emptySelection, extractSelectionBundle, scaleSelection, translateSelection, withUpdatedBounds } from '../src/client/editor/EditorDocument';
import { createEmptyMap } from '../src/shared/emptyMap';
import { pmsWriteIssues, validateMapDocument } from '../src/shared/mapValidator';
import { collectChoices, countChoices, lessonStart } from '../src/client/editor/choiceHistory';
import { EditorSpatialIndex } from '../src/client/editor/spatialIndex';
import { brushTargets } from '../src/client/editor/vertexBrush';
import { DEFAULT_EDITOR_LOCKS, DEFAULT_EDITOR_SNAP } from '../src/client/editor/types';
import { DEFAULT_RENDER_LAYERS } from '../src/client/renderer/types';
import { sanitizeMapBaseName, SoldatMapEditorService } from '../src/server/editorService';
import { GeneratedOutputRegistry, WorkshopError } from '../src/server/safeFileWriter';
import { SoldatMapScanner } from '../src/server/soldatScanner';
import { overwriteDecision, saveTargetKey } from '../src/client/editor/components/EditorSaveModal';
import { buildSyntheticPms } from './helpers';

function scratchService(t: { after: (fn: () => void) => void }) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-audit2-'));
  t.after(() => {
    const dir = path.resolve(scratch);
    assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 40 });
  });
  // Saving to Exports and the draft store never touch the library scanner
  const scanner: SoldatMapScanner = Object.create(SoldatMapScanner.prototype);
  const service = new SoldatMapEditorService(scanner, path.join(scratch, 'exports'), path.join(scratch, 'data'),
    path.join(scratch, 'backups'), new GeneratedOutputRegistry(path.join(scratch, 'registry.json')));
  return { scratch, service };
}

const payload = (title: string) =>
  Buffer.from(serializePms({ ...parsePmsFull(buildSyntheticPms({ title: 'Base' })), mapName: title, rawHeader: undefined })).toString('base64');

test('E-01: Ctrl+S refuses to replace a file another tab saved over, instead of dropping that version', async t => {
  const { service } = scratchService(t);
  const save = (pms: string, documentId: string, extra: { confirmOverwrite?: boolean; expectedCrc32?: number } = {}) =>
    service.saveEditedMap({ baseName: 'x', destination: 'exports_editor', pmsBase64: pms, documentId, ...extra }, { skipRescan: true });
  const a1 = await save(payload('A first'), 'doc_a');
  // Tab B explicitly overwrites the same file (the dialog asked and kept a backup)
  const b = await save(payload('B version'), 'doc_b', { confirmOverwrite: true });
  assert.ok(b.backupDir, 'B replacing A is backed up');
  const bBytes = fs.readFileSync(b.outputPath);
  // Tab A presses Ctrl+S: it names the file it wrote last, which is no longer on disk
  await assert.rejects(save(payload('A second'), 'doc_a', { confirmOverwrite: true, expectedCrc32: a1.crc32 }),
    (err: unknown) => err instanceof WorkshopError && err.status === 409);
  assert.deepEqual(fs.readFileSync(b.outputPath), bBytes, 'B\'s saved map is still on disk, byte for byte');
  // B's own Ctrl+S still works and needs no backup
  const b2 = await save(payload('B again'), 'doc_b', { confirmOverwrite: true, expectedCrc32: soldatCrc32(bBytes) });
  assert.equal(b2.backupDir, null);
  assert.equal(parsePmsFull(fs.readFileSync(b2.outputPath)).mapName, 'B again');
});

test('E-01: a name with repeated .pms suffixes resolves to the same file when Ctrl+S sends it back', () => {
  assert.equal(sanitizeMapBaseName('x.pms.pms'), 'x');
  assert.equal(sanitizeMapBaseName('x.PMS .pms'), 'x');
  for (const raw of ['x.pms.pms', 'ctf_a.pms', 'ctf_b'])
    assert.equal(sanitizeMapBaseName(sanitizeMapBaseName(raw)), sanitizeMapBaseName(raw));
});

test('E-02: restoring a draft moves it to a new id, so a second tab cannot share, overwrite or delete it', t => {
  const { service } = scratchService(t);
  const pms = payload('Draft');
  service.saveDraft('draft_shared', { baseName: 'x', pmsBase64: pms });
  const claimed = service.claimDraft('draft_shared');
  assert.notEqual(claimed.draftId, 'draft_shared');
  assert.equal(claimed.pmsBase64, pms);
  assert.deepEqual(service.listDrafts().map(d => d.draftId), [claimed.draftId]);
  assert.equal(service.getDraft(claimed.draftId).draftId, claimed.draftId);
  // The second tab restoring the same draft is refused instead of sharing it
  assert.throws(() => service.claimDraft('draft_shared'), (err: unknown) => err instanceof WorkshopError && err.status === 404);
  // An older tab (or a stale banner) discarding the old id leaves the restored copy alone
  service.deleteDraft('draft_shared');
  assert.equal(service.getDraft(claimed.draftId).pmsBase64, pms);
  // Restoring it again gives yet another id rather than growing the name
  const again = service.claimDraft(claimed.draftId);
  assert.notEqual(again.draftId, claimed.draftId);
  assert.ok(again.draftId.length <= 64);
  assert.deepEqual(service.listDrafts().map(d => d.draftId), [again.draftId]);
});

test('a draft remembers the map the edit began with and the Map AI mode; an old draft and a new map have none', t => {
  const { service } = scratchService(t);
  const pms = payload('Draft');
  service.saveDraft('edit', { baseName: 'ctf_Ash_e', sourceBaseName: 'ctf_Ash', sourceMapId: 'main:ctf_Ash_e', openedMapId: 'main:ctf_Ash', mapAiMode: 'climb', drawing: 'request-1-0', pmsBase64: pms });
  const claimed = service.claimDraft('edit');
  assert.deepEqual([claimed.baseName, claimed.sourceBaseName, claimed.sourceMapId, claimed.openedMapId, claimed.mapAiMode, claimed.drawing], ['ctf_Ash_e', 'ctf_Ash', 'main:ctf_Ash_e', 'main:ctf_Ash', 'climb', 'request-1-0']);
  service.saveDraft('new', { baseName: 'ctf_new', mapAiMode: 'nonsense', pmsBase64: pms });
  const fresh = service.getDraft('new');
  assert.deepEqual([fresh.sourceBaseName, fresh.mapAiMode], [null, undefined]);
});

test('the editor follows the naming rules of the rename window, and only an existing file keeps other letters', async t => {
  const { scratch, service } = scratchService(t);
  const save = (baseName: string) => service.saveEditedMap({ baseName, destination: 'exports_editor', confirmOverwrite: true, pmsBase64: payload('x') }, { skipRescan: true });
  for (const bad of ['ctf_łódź', '.hidden', 'con.old', 'a/b', '', 'x'.repeat(65)]) {
    await assert.rejects(save(bad), (err: unknown) => err instanceof WorkshopError && err.status === 400, bad);
  }
  const folder = path.join(scratch, 'exports', 'edited_maps', 'maps');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'ctf_łódź.pms'), buildSyntheticPms({ title: 'Old' }));
  const check = service.checkSaveTarget({ baseName: 'ctf_łódź', destination: 'exports_editor' });
  assert.deepEqual([check.exists, check.existingMapTitle, check.isOwnSave], [true, 'Old', false]);
  assert.ok((await save('ctf_łódź')).backupDir);
});

test('E-03: an overwrite approval and an existence check only hold for the target they were made for', () => {
  const existing = (baseName: string) => ({ baseName, fileName: `${baseName}.pms`, outputPath: `/m/${baseName}.pms`, exists: true,
    isSameAsSource: false, existingMapTitle: null, isOwnSave: false });
  const keyA = saveTargetKey('a', 'exports_editor', ''), keyB = saveTargetKey(' b ', 'exports_editor', '');
  const checkA = { key: keyA, data: existing('a') };
  // Approved for A, then the name changes to B while B's check is pending: nothing is shown or approved
  assert.deepEqual(overwriteDecision(checkA, keyA, keyA), { current: checkA.data, needsConfirm: true, confirmOverwrite: true });
  assert.deepEqual(overwriteDecision(checkA, keyA, keyB), { current: null, needsConfirm: false, confirmOverwrite: false });
  // B's check arrives: B must be approved on its own
  const checkB = { key: keyB, data: existing('b') };
  assert.deepEqual(overwriteDecision(checkB, keyA, keyB), { current: checkB.data, needsConfirm: true, confirmOverwrite: false });
  assert.equal(overwriteDecision(checkB, keyB, keyB).confirmOverwrite, true);
  // The folder is part of the target; the custom path only counts for the custom destination
  assert.notEqual(saveTargetKey('a', 'custom', 'C:/x'), saveTargetKey('a', 'custom', 'C:/y'));
  assert.equal(saveTargetKey('a', 'soldat_maps', 'C:/x'), saveTargetKey('a', 'soldat_maps', ''));
  assert.notEqual(saveTargetKey('a', 'soldat_maps', ''), keyA);
});

const wpRow = (index: number, id: number, connections: number[] = []) => ({ index, id, active: true, x: 100 * index, y: 100,
  left: false, right: true, up: false, down: false, jetpack: false, pathNum: 1, action: 0, connections });
const propRow = (index: number, x: number, active = true) => ({ index, active, style: 1, width: 16, height: 16, x, y: 5,
  rotation: 0, scaleX: 1, scaleY: 1, alpha: 255, color: { r: 255, g: 255, b: 255, a: 255 }, level: 1 });

test('E-04: far coordinates cannot stall the spatial index, and spawns the game cannot use stop the save', () => {
  const base = createEmptyMap();
  const far = createPolygonFromPoints([{ x: 1e20, y: 0 }, { x: 1e20 + 1, y: 0 }, { x: 1e20, y: 10 }]);
  const near = createPolygonFromPoints([{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 0, y: 60 }]);
  const map = { ...base, polygons: [far, near] };
  const index = new EditorSpatialIndex(map); // used to loop forever: gx++ does not change 7.8e17
  assert.deepEqual(index.queryPolygonCandidates(1e20 - 5, -5, 1e20 + 5, 5), [0, 1], 'unsafe query ranges scan everything');
  assert.ok(index.queryPolygonCandidates(10, 10, 20, 20).includes(1));
  const spawn = { ...parsePmsFull(buildSyntheticPms({ spawns: 1 })).spawnpoints[0], x: 4294967397 };
  const issues = pmsWriteIssues({ ...base, spawnpoints: [spawn] });
  assert.deepEqual(issues.map(i => i.id), ['coord_spawns']);
  assert.deepEqual(issues[0].selection?.spawns, [0]);
  assert.deepEqual(pmsWriteIssues({ ...base, spawnpoints: [{ ...spawn, x: 1_999_999 }] }), []);
});

test('E-05: a damaged waypoint table of the opened file is reported before a save would drop it', () => {
  const base = createEmptyMap();
  const clipped = parsePmsFull(serializePms({ ...base, waypoints: [wpRow(1, 1, [2]), wpRow(2, 2)] }).slice(0, -1));
  assert.equal(clipped.waypoints.length, 0);
  const issues = pmsWriteIssues(clipped);
  assert.deepEqual(issues.map(i => i.id), ['damaged_source_section']);
  assert.equal(issues[0].severity, 'error');
  assert.ok(validateMapDocument(clipped).some(i => i.id === 'damaged_source_section'), 'the Checks panel shows it too');
  // A table that is simply missing (an older, shorter file) loses nothing and is not reported
  const short = parsePmsFull(serializePms(base).slice(0, -4));
  assert.ok(short.parseWarnings.some(w => w.startsWith('Missing section')));
  assert.deepEqual(pmsWriteIssues(short), []);
});

test('E-06: unusable untouched rows are reported in the editor and refused by the server; bad sectors are rebuilt', async t => {
  const base = createEmptyMap();
  const scene = { ...base, scenery: [{ index: 1, filename: 'box.png', date: 0, usedCount: 2 }], props: [propRow(0, 0, false), propRow(1, 100)] };
  const source = serializePms({ ...scene, waypoints: [wpRow(1, 1, [2]), wpRow(2, 2)] });
  const offsets = parsePmsSummary(source, { inspectSectorReferences: true }).gameplayOffsets!;
  const view = new DataView(source.buffer, source.byteOffset, source.byteLength);
  view.setFloat32(offsets.props + 44 + 12, NaN, true);
  view.setInt32(offsets.waypoints + 28, 21, true);
  const imported = parsePmsFull(source);
  const ids = pmsWriteIssues({ ...imported, mapName: 'Edited' }).map(i => i.id);
  assert.deepEqual(ids, ['raw_prop_transform', 'raw_waypoint_count']);
  const issues = pmsWriteIssues(imported);
  assert.deepEqual(issues[0].selection?.props, [1]);
  assert.deepEqual(issues[1].selection?.waypoints, [0]);
  // The server checks the bytes themselves, whatever sent them
  const { service } = scratchService(t);
  const send = (bytes: Uint8Array) => service.saveEditedMap({ baseName: 'raw', destination: 'exports_editor',
    pmsBase64: Buffer.from(bytes).toString('base64') }, { skipRescan: true });
  await assert.rejects(send(serializePms(prepareMapForSave({ ...imported, mapName: 'Edited' }))),
    (err: unknown) => err instanceof WorkshopError && err.status === 400 && /faulty place, turn or scale/.test(err.message) && /wrong number of links/.test(err.message));
  // A sector table naming a polygon that does not exist: reported, rebuilt on save, refused if sent as it is
  const triangle = createPolygonFromPoints([{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 0, y: 60 }]);
  const valid = parsePmsFull(serializePms(prepareMapForSave({ ...base, polygons: [triangle] }, { geometryDirty: true })));
  const sectors = valid.sectorsPolys!;
  const cell = sectors.findIndex(c => c.length > 0);
  const broken = { ...valid, sectorsPolys: sectors.map((c, i) => (i === cell ? Uint16Array.of(1, 7) : c)) };
  assert.ok(validateMapDocument(broken).some(i => i.id === 'sector_refs'));
  await assert.rejects(send(serializePms(broken)), /missing polygons/);
  const saved = await send(serializePms(prepareMapForSave(broken)));
  assert.equal(parsePmsSummary(fs.readFileSync(saved.outputPath), { inspectSectorReferences: true }).invalidSectorReferences, undefined);
  // An intact map still saves byte for byte
  assert.deepEqual(Buffer.from(serializePms(parsePmsFull(serializePms(valid)))), Buffer.from(serializePms(valid)));
});

test('a sector grid the game cannot use is announced, rebuilt on save and refused by the server; a good one stays byte for byte', async t => {
  const triangle = createPolygonFromPoints([{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 0, y: 60 }]);
  const base = { ...createEmptyMap(), polygons: [triangle] };
  const valid = parsePmsFull(serializePms(prepareMapForSave(base, { geometryDirty: true })));
  const { service } = scratchService(t);
  const send = (bytes: Uint8Array) => service.saveEditedMap({ baseName: 'grid', destination: 'exports_editor', confirmOverwrite: true,
    pmsBase64: Buffer.from(bytes).toString('base64') }, { skipRescan: true });
  const sideOf = (n: number) => Array.from({ length: (2 * n + 1) ** 2 }, () => new Uint16Array());
  for (const damage of [{ sectorsDivision: 0 }, { sectorsDivision: -5 }, { sectorsNum: 30, sectorsPolys: sideOf(30) }, { sectorsNum: 0, sectorsPolys: sideOf(0) }]) {
    const opened = parsePmsFull(serializePms({ ...valid, ...damage }));
    const what = JSON.stringify({ ...damage, sectorsPolys: undefined });
    assert.deepEqual(validateMapDocument(opened).filter(i => i.severity !== 'hint').map(i => [i.id, i.severity]).filter(([id]) => /sector/i.test(id)), [['sector_refs', 'warning']], what);
    await assert.rejects(send(serializePms(opened)), WorkshopError, what);
    const saved = parsePmsFull(fs.readFileSync((await send(serializePms(prepareMapForSave({ ...opened, mapName: 'Edited' })))).outputPath));
    assert.deepEqual([saved.mapName, saved.sectorsNum, saved.sectorsDivision, saved.sectorsPolys], ['Edited', 25, valid.sectorsDivision, valid.sectorsPolys], what);
  }
  assert.equal(prepareMapForSave({ ...valid, mapName: 'Edited' }).sectorsPolys, valid.sectorsPolys);
});

test('a polygon or an active collider with a number that is none is named in the editor and refused by the server until it is changed', async t => {
  const triangle = (x: number) => createPolygonFromPoints([{ x, y: 0 }, { x: x + 60, y: 0 }, { x, y: 60 }]);
  const collider = (x: number, active: boolean) => ({ index: 0, active, x, y: 0, radius: 30 });
  const source = serializePms(prepareMapForSave({ ...createEmptyMap(), polygons: [triangle(0), triangle(200), triangle(400)],
    colliders: [collider(0, false), collider(50, true)] }, { geometryDirty: true }));
  const { colliders } = parsePmsSummary(source, { inspectSectorReferences: true }).gameplayOffsets!;
  const view = new DataView(source.buffer, source.byteOffset, source.byteLength);
  view.setFloat32(92 + 121 + 28, NaN, true); // second corner of polygon 2
  view.setFloat32(92 + 2 * 121 + 84, Infinity, true); // a collision normal of polygon 3
  view.setFloat32(colliders + 12, NaN, true);
  view.setFloat32(colliders + 16 + 12, NaN, true);
  const opened = parsePmsFull(source);
  const issues = pmsWriteIssues({ ...opened, mapName: 'Edited' });
  assert.deepEqual(issues.map(i => [i.id, i.severity]), [['raw_polygon', 'error'], ['raw_collider', 'error']]);
  assert.deepEqual([issues[0].selection!.polygons, issues[1].selection!.colliders], [[1, 2], [1]], 'a switched off collider does not matter');
  const { service } = scratchService(t);
  const send = (bytes: Uint8Array) => service.saveEditedMap({ baseName: 'nan', destination: 'exports_editor',
    pmsBase64: Buffer.from(bytes).toString('base64') }, { skipRescan: true });
  await assert.rejects(send(serializePms(opened)), (err: unknown) => err instanceof WorkshopError &&
    /faulty corners or collisions \(2\): #2, #3/.test(err.message) && /Colliders with a faulty place or size \(1\): #2/.test(err.message));
  const moved = translateSelection(opened, { ...emptySelection(), polygons: [1, 2], colliders: [1] }, 5, 0);
  assert.deepEqual(pmsWriteIssues(moved), []);
  await send(serializePms(prepareMapForSave(moved, { geometryDirty: true })));
});

test('E-07: a title or asset name the format cannot store is an error before saving, never a silent "?"', () => {
  const header = createEmptyMap({ title: 'Blue \u2605', texture: 'rock_\u2605.png' });
  const ids = pmsWriteIssues(header).map(i => i.id);
  assert.deepEqual(ids, ['limit_title', 'limit_texture_len']);
  const long = { ...createEmptyMap(), mapName: 'x'.repeat(39) };
  assert.deepEqual(pmsWriteIssues(long).map(i => i.id), ['limit_title']);
  // Polish letters are part of cp1250 and fit
  assert.deepEqual(pmsWriteIssues({ ...createEmptyMap(), mapName: 'Zażółć gęślą jaźń' }), []);
  const scenery = { ...createEmptyMap(), scenery: [{ index: 1, filename: 'rock_\u2605.png', date: 0, usedCount: 0 }] };
  assert.deepEqual(pmsWriteIssues(scenery).map(i => i.id), ['limit_scenery_name_0']);
});

test('E-09: deleting, keeping a half and extracting waypoints keep every link on its own destination', () => {
  const base = createEmptyMap();
  // Slot 3 carries id 2: the old alias made a link to deleted slot 2 follow slot 3
  const wps = [wpRow(1, 1, [2]), wpRow(2, 3), wpRow(3, 2)];
  const afterDelete = reindexWaypointsAfterDelete(wps, [1]);
  assert.deepEqual(afterDelete.map(w => [w.x, w.connections]), [[100, []], [300, []]]);
  // Repeated links are weights and stay; links to other kept slots follow them
  const weighted = reindexWaypointsAfterDelete([wpRow(1, 1, [2, 2, 3]), wpRow(2, 2), wpRow(3, 3), wpRow(4, 4)], [3]);
  assert.deepEqual(weighted[0].connections, [2, 2, 3]);
  const shifted = reindexWaypointsAfterDelete([wpRow(1, 1, [3, 3, 4]), wpRow(2, 2), wpRow(3, 3), wpRow(4, 4)], [1]);
  assert.deepEqual(shifted[0].connections, [2, 2, 3]);

  // Make symmetric, keeping the left half: x = -100 links to x = -50, and its mirror links to the mirror of -50
  const left = createPolygonFromPoints([{ x: -100, y: 0 }, { x: -40, y: 0 }, { x: -100, y: 60 }]);
  const asymmetric = { ...base, polygons: [left],
    waypoints: [{ ...wpRow(1, 1, [3]), x: -100 }, { ...wpRow(2, 2), x: 90 }, { ...wpRow(3, 3), x: -50 }] };
  const made = symmetrizeMap(asymmetric, { axis: uprightAxis(0), side: 'left', swapTeams: true })!;
  const reopened = parsePmsFull(serializePms(made.map)).waypoints;
  const at = (slot: number) => reopened[slot - 1].x;
  assert.deepEqual(reopened.map(w => w.x), [-100, -50, 100, 50]);
  assert.deepEqual(reopened.map(w => w.id), [1, 2, 3, 4], 'ids follow the slots, so none repeats');
  assert.equal(at(reopened[0].connections[0]), -50);
  assert.equal(at(reopened[2].connections[0]), 50);

  // Extract to a clipboard bundle: only slot numbers count, an id that matches another slot is no alias
  const doc = { ...base, waypoints: [wpRow(1, 5, [2, 3]), wpRow(2, 3), wpRow(3, 2)] };
  const bundle = extractSelectionBundle(doc, { ...emptySelection(), waypoints: [0, 2] })!.bundle;
  assert.deepEqual(bundle.waypoints.map(w => w.connections), [[1], []]);
});

test('E-08: saving with edited scenery keeps the selection (and history selections) on the same props', () => {
  const base = createEmptyMap();
  const scene = parsePmsFull(serializePms({ ...base, scenery: [{ index: 1, filename: 'box.png', date: 0, usedCount: 2 }],
    props: [propRow(0, 0, false), propRow(1, 100), propRow(2, 200)] }));
  const doc = new EditorDocument({ map: scene });
  const tree = { ...emptySelection(), props: [1] };
  doc.setSelection(tree);
  const moved = { ...scene, props: scene.props.map((p, i) => (i === 1 ? { ...p, x: 101 } : p)) };
  doc.commit({ label: 'move_selection', nextMap: moved, nextSelection: tree });
  const st = doc.getSnapshot();
  const prepared = prepareMapForSave(st.map, { geometryDirty: doc.isGeometryDirty(), sceneryDirty: doc.isSceneryDirty() });
  assert.equal(prepared.props.length, 2, 'the inactive placement is dropped');
  const saved = doc.markSaved(prepared, 'x', null, st.map);
  const selectedX = (s: typeof saved) => s.map.props[s.selection.props[0]].x;
  assert.equal(selectedX(saved), 101, 'still the moved prop, not the next one');
  assert.equal(selectedX(doc.undo()), 100);
  assert.equal(selectedX(doc.redo()), 101, 'redo restores the selection on the same prop');
});

test('E-13: "selected only" painting touches only the selection, and never hidden or locked layers', () => {
  const map = parsePmsFull(buildSyntheticPms({ props: 2 }));
  const layers = { ...DEFAULT_RENDER_LAYERS, showPolygons: true, showSceneryBack: true, showSceneryMid: true, showSceneryFront: true, frontSceneryOpacity: 1 };
  const propOnly = { ...emptySelection(), props: [0] };
  const onlySelected = brushTargets(map, propOnly, true, layers, DEFAULT_EDITOR_LOCKS);
  assert.equal(onlySelected.polygon(0), false, 'a prop-only selection paints no terrain');
  assert.equal(onlySelected.prop(0), map.props[0].level <= 2);
  assert.equal(onlySelected.prop(1), false);
  const everything = brushTargets(map, emptySelection(), false, layers, DEFAULT_EDITOR_LOCKS);
  assert.equal(everything.polygon(0), true);
  const locked = brushTargets(map, emptySelection(), false, layers, { ...DEFAULT_EDITOR_LOCKS, polygons: true, sceneryBack: true, sceneryMid: true, sceneryFront: true });
  assert.equal(locked.polygon(0), false);
  assert.equal(locked.prop(0), false);
  assert.equal(brushTargets(map, emptySelection(), false, { ...layers, showPolygons: false }, DEFAULT_EDITOR_LOCKS).polygon(0), false);
});

function mirrorFixture() {
  const map = createEmptyMap();
  map.scenery = ['a.png', 'b.png'].map((filename, i) => ({ filename, index: i + 1, date: 0, usedCount: 1 }));
  map.polyBounds = { left: -500, right: 500, top: -250, bottom: 250, width: 1000, height: 500 };
  return map;
}
const mprop = (style: number, x: number, index = 0) => ({ active: true, index, style, x, y: 0, width: 20, height: 30,
  level: 0, rotation: 0, scaleX: 1, scaleY: 1, alpha: 255, color: { r: 255, g: 255, b: 255, a: 255 } });
const centreX = (p: PmsProp) => { const b = computePropAabb(p); return Math.round((b.left + b.right) / 2); };
const centres = (m: { props: PmsProp[]; scenery: { filename: string }[] }) =>
  m.props.map(p => m.scenery[p.style - 1].filename + '@' + centreX(p)).sort();

/** An editor of both halves on a map whose scenery is the same on both. */
function mirroredEditor() {
  const doc = new EditorDocument({ map: mirrorScenery({ ...mirrorFixture(), props: [mprop(1, -110)] }, uprightAxis(0), 'left') });
  doc.setMirror({ ...uprightAxis(0), swapTeams: true });
  return doc;
}

test('E-11: a stamp that barely moves keeps both halves, and a prop dragged across the axis leaves no extra pair', () => {
  const doc = mirroredEditor();
  const start = doc.getSnapshot().map; // a@-100, a@100
  const stamp = (x: number) => ({ ...start, props: [...start.props, mprop(2, x, start.props.length)] });
  const tx = 'prop_stamp_size_1797000000000';
  doc.commit({ label: 'place_scenery', nextMap: stamp(-210), nextSelection: { ...emptySelection(), props: [2] }, transactionId: tx, fromStart: true });
  // The pointer moved less than the resize threshold: the same frame comes again, rebuilt from the start
  let snap = doc.commit({ label: 'place_scenery', nextMap: stamp(-210), nextSelection: { ...emptySelection(), props: [2] }, transactionId: tx, fromStart: true });
  assert.deepEqual(centres(snap.map), ['a.png@-100', 'a.png@100', 'b.png@-200', 'b.png@200']);
  snap = doc.commit({ label: 'place_scenery', nextMap: stamp(-209), nextSelection: { ...emptySelection(), props: [2] }, transactionId: tx, fromStart: true });
  assert.deepEqual(centres(snap.map), ['a.png@-100', 'a.png@100', 'b.png@-199', 'b.png@199']);
  assert.equal(snap.undoStack.length, 1, 'one stamp');

  // Drag the left tree from -100 across the axis to +50: the pair moves, the old pair at ±100 does not stay
  const trees = mirroredEditor();
  const before = trees.getSnapshot().map;
  const left = before.props.findIndex(p => centreX(p) < 0);
  const sel = { ...emptySelection(), props: [left] };
  trees.setSelection(sel);
  const drag = (x: number) => ({ ...before, props: before.props.map((p, i) => (i === left ? { ...p, x: x - 10 } : p)) });
  const move = 'obj_move_1797000000001';
  let moved = trees.commit({ label: 'move_selection', nextMap: drag(-60), transactionId: move, fromStart: true });
  moved = trees.commit({ label: 'move_selection', nextMap: drag(50), transactionId: move, fromStart: true });
  assert.deepEqual(centres(moved.map), ['a.png@-50', 'a.png@50']);
  assert.equal(centreX(moved.map.props[moved.selection.props[0]]), 50, 'the dragged tree stays selected');
  assert.deepEqual(centres(trees.undo().map), ['a.png@-100', 'a.png@100']);
  assert.deepEqual(centres(trees.redo().map), ['a.png@-50', 'a.png@50']);
});

test('E-10: a mirrored stamp teaches two added props, a mirrored move two moves, never a replacement', () => {
  const doc = mirroredEditor();
  const start = lessonStart(doc.getSnapshot());
  const base = doc.getSnapshot().map;
  const tx = 'prop_stamp_size_1797000000002';
  const stamp = { ...base, props: [...base.props, mprop(2, -210, base.props.length)] };
  doc.commit({ label: 'place_scenery', nextMap: stamp, nextSelection: { ...emptySelection(), props: [2] }, transactionId: tx, fromStart: true });
  const snap = doc.commit({ label: 'place_scenery', nextMap: stamp, nextSelection: { ...emptySelection(), props: [2] }, transactionId: tx, fromStart: true });
  const read = () => collectChoices([...doc.getSnapshot().undoStack], start, 'ctf').examples;
  assert.deepEqual(countChoices(read()), { added: 2, removed: 0, replaced: 0, moved: 0 });
  assert.deepEqual(read().map(e => e.after?.file), ['b.png', 'b.png']);
  // Undo and redo keep the same reading
  doc.undo();
  assert.equal(read().length, 0);
  doc.redo();
  assert.deepEqual(countChoices(read()), { added: 2, removed: 0, replaced: 0, moved: 0 });
  // Moving the left a.png moves its mirror too: two moves
  const left = snap.map.props.findIndex(p => p.style === 1 && centreX(p) < 0);
  const moved = { ...doc.getSnapshot().map, props: doc.getSnapshot().map.props.map((p, i) => (i === left ? { ...p, y: p.y + 30 } : p)) };
  doc.commit({ label: 'move_selection', nextMap: moved, nextSelection: { ...emptySelection(), props: [left] } });
  assert.deepEqual(countChoices(read()), { added: 2, removed: 0, replaced: 0, moved: 2 });
});

test('E-12: terrain inserted far from the origin moves the stored bounds that Home, the mirror axis and playtest read', () => {
  const base = createEmptyMap();
  const route = [createPolygonFromPoints([{ x: 3000, y: 1500 }, { x: 3600, y: 1500 }, { x: 3000, y: 1566 }])];
  const inserted = withUpdatedBounds({ ...base, polygons: [...base.polygons, ...route] });
  assert.equal(inserted.polyBounds.left, 3000);
  assert.equal(inserted.polyBounds.right, 3600);
  assert.equal(inserted.polyBounds.bottom, 1566);
  assert.ok(inserted.fullBounds.right >= 3600);
});

test('E-17: snapping never moves the point further than the snap radius, whatever the vertex order', () => {
  const base = createEmptyMap();
  type P = { x: number; y: number };
  const snapAt = (pts: [P, P, P], edges: boolean) => {
    const poly = createPolygonFromPoints(pts);
    // Keep the given vertex order (the snap scan follows it)
    const map = { ...base, polygons: [{ ...poly, vertices: pts.map((p, i) => ({ ...poly.vertices[0], ...p, color: poly.vertices[i].color })) as typeof poly.vertices }] };
    return new EditorSpatialIndex(map).snapPoint(0, 0, 1, { ...DEFAULT_EDITOR_SNAP, snapToVertices: !edges, snapToEdges: edges, smartGuides: false, snapToGrid: false });
  };
  const orders: [P, P, P][] = [[{ x: 9, y: 0 }, { x: 17, y: 0 }, { x: 9, y: 80 }], [{ x: 17, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 80 }]];
  for (const order of orders) {
    const hit = snapAt(order, false);
    assert.deepEqual([hit.x, hit.y, hit.indicator?.kind], [9, 0, 'vertex']);
  }
  // Edges: the nearest point on any edge, measured from the pointer
  const edge = snapAt([{ x: 7, y: -50 }, { x: 7, y: 50 }, { x: 8.5, y: 60 }], true);
  assert.ok(Math.hypot(edge.x, edge.y) <= 10 && Math.abs(edge.x - 7) < 1e-9 && Math.abs(edge.y) < 1e-9);
});

test('E-18: flipping a tilted (and an already flipped) prop mirrors its corners exactly', () => {
  const base = { ...createEmptyMap(), scenery: [{ index: 1, filename: 'plank.png', date: 0, usedCount: 1 }] };
  const sel = { ...emptySelection(), props: [0] };
  const corners = (p: PmsProp) => {
    const c = computePropCorners(p.x, p.y, p.width, p.height, p.scaleX, p.scaleY, p.rotation);
    return [0, 2, 4, 6].map(i => [c[i], c[i + 1]] as const);
  };
  const sameSet = (a: (readonly [number, number])[], b: (readonly [number, number])[]) =>
    a.every(([x, y]) => b.some(([u, v]) => Math.abs(x - u) < 1e-6 && Math.abs(y - v) < 1e-6));
  for (const scaleX of [1, -1]) {
    const plank = { ...mprop(1, 40), width: 80, height: 20, rotation: Math.PI / 6, scaleX, y: 30 };
    const map = { ...base, props: [plank] };
    const centre = computePropQuadCenter(plank);
    const flippedX = scaleSelection(map, sel, -1, 1, centre.x, centre.y).props[0];
    assert.ok(sameSet(corners(flippedX), corners(plank).map(([x, y]) => [2 * centre.x - x, y] as const)), 'horizontal flip');
    const flippedY = scaleSelection(map, sel, 1, -1, centre.x, centre.y).props[0];
    assert.ok(sameSet(corners(flippedY), corners(plank).map(([x, y]) => [x, 2 * centre.y - y] as const)), 'vertical flip');
  }
});

test('E-19: aligning colliders twice leaves them where the first click put them, for every edge', () => {
  const base = parsePmsFull(buildSyntheticPms({}));
  const col = (x: number, y: number, radius: number, index: number) => ({ index, active: true, x, y, radius });
  const map = { ...base, colliders: [col(0, 0, 20, 0), col(100, 50, 60, 1)] };
  const sel = { ...emptySelection(), colliders: [0, 1] };
  for (const mode of ['left', 'right', 'top', 'bottom', 'center_x', 'center_y'] as const) {
    const once = alignSelection(map, sel, mode);
    const twice = alignSelection(once, sel, mode);
    assert.deepEqual(twice.colliders.map(c => [c.x, c.y]), once.colliders.map(c => [c.x, c.y]), mode);
  }
  assert.deepEqual(alignSelection(map, sel, 'left').colliders.map(c => c.x), [0, 0], 'the leftmost collider stays put');
});
