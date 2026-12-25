import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { SoldatMapEditorService } from '../src/server/editorService';
import { EditorVersions } from '../src/server/editorVersions';
import { GeneratedOutputRegistry } from '../src/server/safeFileWriter';
import { parsePmsFull, soldatCrc32 } from '../src/shared/pmsParser';
import type { EditorSaveRequest } from '../src/shared/apiTypes';
import { buildSyntheticPms } from './helpers';
import { openScanner, soldatFolder, tempDir } from './scratch';

const bytesOf = (title: string) => Buffer.from(buildSyntheticPms({ props: 2, title }));
const titles = (kept: Array<{ path: string }>) => kept.map((version) => parsePmsFull(fs.readFileSync(version.path)).mapName);

/** A game folder with the map `ctf_ash` in the index, and an editor service that can be started again on the same data. */
async function studio() {
  const { base, root, cache, thumbs } = soldatFolder('sms-versions-', { ctf_ash: bytesOf('as it was') });
  const scanner = openScanner(root, [], [], cache, thumbs), file = path.join(root, 'maps', 'ctf_ash.pms');
  await scanner.scanAsync(true);
  const data = path.join(base, 'data');
  const start = () => new SoldatMapEditorService(scanner, path.join(base, 'exports'), data, path.join(data, 'backups'), new GeneratedOutputRegistry(path.join(cache, 'outputs.json')));
  const service = start();
  const save = (baseName: string, title: string, more: Partial<EditorSaveRequest> = {}) => service.saveEditedMap({ baseName, destination: 'soldat_maps', sourceMapId: 'ctf_ash',
    confirmOverwrite: true, documentId: 'doc', pmsBase64: bytesOf(title).toString('base64'), ...more });
  /** Ctrl+S over what was saved last */
  const again = (baseName: string, title: string) => save(baseName, title, { expectedCrc32: soldatCrc32(fs.readFileSync(path.join(root, 'maps', baseName + '.pms'))) });
  return { root, data, file, scanner, service, start, save, again, titleOf: (at = file) => parsePmsFull(fs.readFileSync(at)).mapName };
}

test('every save keeps the state before it, ten at most, also after a restart', async () => {
  const { service, start, save, again, file } = await studio();
  await save('ctf_ash', 'save 1');
  for (let n = 2; n <= 12; n++) await again('ctf_ash', `save ${n}`);
  const kept = titles(service.versions.of(file));
  assert.deepEqual(kept, [11, 10, 9, 8, 7, 6, 5, 4, 3, 2].map((n) => `save ${n}`));
  const { versions } = start().listVersions({ mapIds: ['ctf_ash'] });
  assert.equal(versions.length, 10);
  assert.ok(versions.every((version) => version.own && version.name === 'ctf_ash' && !version.present && version.polygonCount > 0 && version.savedAt > 0));
});

test('the same content is kept once, and a save that changes nothing keeps nothing', async () => {
  const { service, save, again, file } = await studio();
  await save('ctf_ash', 'one');
  await again('ctf_ash', 'one');
  assert.deepEqual(titles(service.versions.of(file)), ['as it was']);
  await again('ctf_ash', 'two');
  await again('ctf_ash', 'one');
  await again('ctf_ash', 'three');
  assert.deepEqual(titles(service.versions.of(file)), ['one', 'two', 'as it was']);
});

test('an earlier save goes back into its file, and the file as it was can come back too', async () => {
  const { service, scanner, save, file, titleOf } = await studio();
  const original = fs.readFileSync(file);
  await save('ctf_ash', 'spoiled');
  const [first] = service.listVersions({ mapIds: ['ctf_ash'] }).versions;
  const back = await service.putBackVersion(first.id, 'doc');
  assert.deepEqual(fs.readFileSync(file), original, 'byte for byte');
  assert.equal(back.newMapId, 'ctf_ash');
  assert.equal(scanner.getMapEntry('ctf_ash')!.crc32 >>> 0, soldatCrc32(original) >>> 0, 'the library knows it');
  const now = service.listVersions({ mapIds: ['ctf_ash'] }).versions;
  assert.deepEqual(now.map((version) => version.present), [false, true]);
  await service.putBackVersion(now[0].id);
  assert.equal(titleOf(), 'spoiled');
  await assert.rejects(service.putBackVersion('0'.repeat(20) + '-1'), { status: 404 });
  await assert.rejects(service.putBackVersion('../../config'), { status: 404 });
});

test('the oldest save is still kept when it could not be put back', async t => {
  const { service, save, again, file, titleOf } = await studio();
  await save('ctf_ash', 'save 1');
  for (let n = 2; n <= 10; n++) await again('ctf_ash', `save ${n}`);
  const oldest = service.versions.of(file).at(-1)!, rename = fs.renameSync;
  const locked = t.mock.method(fs, 'renameSync', (from: string, to: string) => {
    if (to === file) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    rename(from, to);
  });
  await assert.rejects(service.putBackVersion(oldest.id), /busy/);
  locked.mock.restore();
  assert.equal(titleOf(), 'save 10');
  await service.putBackVersion(oldest.id);
  assert.equal(titleOf(), 'as it was');
  assert.equal(service.versions.of(file).length, 10);
});

test('after "Save as" the list has the new file and the map that was opened, and a renamed map keeps its earlier saves', async () => {
  const { service, save, again, root, file } = await studio();
  await save('ctf_ash', 'over the map');
  await save('ctf_ember', 'a');
  await again('ctf_ember', 'b');
  const asked = { save: { baseName: 'ctf_ember', destination: 'soldat_maps' as const }, mapIds: ['ctf_ember', 'ctf_ash'] };
  assert.deepEqual(service.listVersions(asked).versions.map(({ name, own }) => [name, own]), [['ctf_ember', true], ['ctf_ash', false]]);
  const to = path.join(root, 'maps', 'ctf_cinder.pms');
  service.versions.renamed(file, to);
  assert.deepEqual(titles(service.versions.of(to)), ['as it was']);
  assert.deepEqual(service.versions.of(file), []);
  assert.equal(service.versions.open(service.versions.of(to)[0].id).file, to);
});

test('a map that gets the name of a deleted one does not get its earlier saves, and an undo gives both back theirs', () => {
  const versions = new EditorVersions(tempDir('sms-versions-')), a = '/maps/a.pms', b = '/maps/b.pms';
  versions.keep(a, bytesOf('a1'), 1);
  for (let n = 1; n <= 10; n++) versions.keep(b, bytesOf(`b${n}`), 1);
  const before = [titles(versions.of(a)), titles(versions.of(b))];
  versions.renamed(b, a);
  assert.deepEqual(titles(versions.of(a)), before[1]);
  assert.equal(versions.open(versions.of(a)[0].id).file, a);
  versions.renamed(a, b);
  assert.deepEqual([titles(versions.of(a)), titles(versions.of(b))], before);
  // The one that takes the name may have no earlier saves itself
  versions.renamed('/maps/c.pms', a);
  assert.deepEqual(versions.of(a), []);
});

test('over the limit for all maps the oldest go first, never the one just kept', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const size = bytesOf('m0').length, versions = new EditorVersions(tempDir('sms-versions-'), { perMap: 10, bytes: size * 3 });
  for (const n of [0, 1, 2, 3]) {
    t.mock.timers.tick(1);
    versions.keep(`/maps/m${n}.pms`, bytesOf(`m${n}`), 1);
  }
  assert.deepEqual([0, 1, 2, 3].map((n) => versions.of(`/maps/m${n}.pms`).length), [0, 1, 1, 1]);
  const small = new EditorVersions(tempDir('sms-versions-'), { perMap: 10, bytes: 1 });
  small.keep('/maps/big.pms', bytesOf('big'), 1);
  assert.equal(small.of('/maps/big.pms').length, 1);
});

test('a save goes through when the state before it cannot be kept', async t => {
  const { service, save, titleOf } = await studio();
  t.mock.method(service.versions, 'keep', () => { throw new Error('no space'); });
  t.mock.method(console, 'error', () => {});
  await save('ctf_ash', 'saved all the same');
  assert.equal(titleOf(), 'saved all the same');
});

test('a discarded draft waits a week in the list and opens again as a draft', async t => {
  const { service, start, data } = await studio();
  const draft = (id: string, title: string) => service.saveDraft(id, { baseName: 'ctf_ash_e', sourceMapId: 'ctf_ash', pmsBase64: bytesOf(title).toString('base64') });
  draft('draft_a', 'an hour of work');
  service.discardDraft('draft_a');
  assert.deepEqual(service.listDrafts(), [], 'it is not offered as unsaved work any more');
  const [thrown] = start().listVersions({ mapIds: [] }).discarded;
  assert.equal(thrown.draftId, 'draft_a');
  assert.ok(Date.now() - thrown.discardedAt! < 60_000);
  const claimed = service.claimDraft('draft_a');
  assert.equal(parsePmsFull(Buffer.from(claimed.pmsBase64, 'base64')).mapName, 'an hour of work');
  assert.deepEqual(service.listVersions({ mapIds: [] }).discarded, []);
  const [open] = service.listDrafts();
  assert.deepEqual([open.draftId, open.discardedAt], [claimed.draftId, undefined]);

  service.discardDraft(claimed.draftId);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 8 * 86_400_000 });
  assert.deepEqual(service.listVersions({ mapIds: [] }).discarded, []);
  assert.deepEqual(fs.readdirSync(path.join(data, 'editor-drafts', 'discarded')), []);
});
