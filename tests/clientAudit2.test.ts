import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareKeyAction } from '../src/shared/nearCopyTypes';
import { withoutRemovedMaps } from '../src/client/utils/mapManagement';
import { validSourceSelection } from '../src/client/utils/sourceSelection';
import {
  batchProgressAfter, distinctOutputNames, parseBatchProgress, resumeBatch,
} from '../src/client/utils/screenshotBatch';

test('near copies: a held arrow never keeps a map on the pair that replaced the one it was pressed on', () => {
  assert.equal(compareKeyAction('ArrowRight', false, true), 'right');
  assert.equal(compareKeyAction('ArrowLeft', false, true), 'left');
  // Key repeat after the first move, or a fresh press before the new pair has loaded, does nothing
  assert.equal(compareKeyAction('ArrowRight', true, true), undefined);
  assert.equal(compareKeyAction('ArrowLeft', false, false), undefined);
  // The way through the pairs decides nothing and may repeat
  assert.deepEqual([compareKeyAction('ArrowDown', true, false), compareKeyAction(' ', false, true), compareKeyAction('ArrowUp', true, false)], ['next', 'next', 'previous']);
  assert.deepEqual([compareKeyAction('B', false, true), compareKeyAction('b', true, true), compareKeyAction('b', false, false)], ['both', undefined, undefined]);
  // What was done can be taken back while the next pair loads
  assert.deepEqual([compareKeyAction('Backspace', false, false), compareKeyAction('Backspace', true, true)], ['undo', undefined]);
  assert.equal(compareKeyAction('Enter', false, true), undefined);
});

test('near copies and duplicates: removed maps leave the pack selection', () => {
  const pack = new Set(['a', 'b', 'c']);
  assert.equal(withoutRemovedMaps(pack, ['x']), pack, 'no change keeps the same selection object');
  const next = withoutRemovedMaps(pack, ['b', 'x']);
  assert.deepEqual([...next], ['a', 'c']);
  assert.deepEqual([...pack], ['a', 'b', 'c'], 'the previous selection is not mutated');
});

test('a removed source no longer hides every map, and a lone source leaves no hidden filter', () => {
  const both = [{ id: 'soldat' }, { id: 'extra' }];
  const selected = ['extra'];
  assert.equal(validSourceSelection(selected, both), selected, 'unchanged keeps the same array');
  assert.deepEqual(validSourceSelection(['extra', 'gone'], [...both, { id: 'third' }]), ['extra']);
  assert.deepEqual(validSourceSelection(['extra'], [{ id: 'soldat' }]), [], 'no buttons are shown for one source');
  assert.deepEqual(validSourceSelection(['soldat'], [{ id: 'soldat' }]), []);
  const empty: string[] = [];
  assert.equal(validSourceSelection(empty, both), empty);
});

test('Resume retries failed screenshots and counts every map of the batch once', () => {
  const ids = Array.from({ length: 12 }, (_, i) => 'm' + (i + 1));
  const maps = ids.map((id) => ({ id }));
  // The auditor's case: an unwritable folder, the loop stops on the tenth failure in a row
  let saved = parseBatchProgress('0');
  const failedNow: string[] = [];
  for (const [i, id] of ids.entries()) {
    failedNow.push(id);
    saved = batchProgressAfter(i + 1, 0, [], failedNow);
    if (failedNow.length >= 10) break;
  }
  saved = parseBatchProgress(JSON.stringify(saved));
  assert.deepEqual(saved, { processed: 10, skipped: 0, failedIds: ids.slice(0, 10) });
  const plan = resumeBatch(ids, saved, [...maps].reverse());
  assert.deepEqual(plan.todo.map((m) => m.id), ids, 'all ten failures are retried, then the two never tried');
  assert.equal(plan.doneBefore, 0);
  // Interrupted again after retrying three: the seven others stay listed with any new failure
  const retryLeft = new Set(plan.retry);
  for (const id of ['m1', 'm2', 'm3']) retryLeft.delete(id);
  const again = batchProgressAfter(10, 1, retryLeft, ['m2']);
  assert.deepEqual(again.failedIds, ['m4', 'm5', 'm6', 'm7', 'm8', 'm9', 'm10', 'm2']);
  const next = resumeBatch(ids, again, maps);
  assert.equal(next.doneBefore, 2, 'm1 and m3 worked and are counted once');
  assert.equal(next.skipped, 1);
  assert.deepEqual(next.todo.map((m) => m.id), ['m2', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9', 'm10', 'm11', 'm12']);
  // A position saved by the older version is read as before
  assert.deepEqual(parseBatchProgress('7'), { processed: 7, skipped: 0, failedIds: [] });
  assert.deepEqual(parseBatchProgress('not json'), { processed: 0, skipped: 0, failedIds: [] });
});

test('two maps of one batch with the same name get two files', () => {
  const key = (e: { folder: string }, name: string) => e.folder + '/' + name + '_100pct.png';
  const names = distinctOutputNames([
    { id: 'ctf_Ash', baseName: 'ctf_Ash', folder: '' },
    { id: 'extra:ctf_Ash', baseName: 'ctf_Ash', folder: '' },
    { id: 'extra:old/CTF_ash', baseName: 'CTF_ash', folder: '' },
    { id: 'extra:ctf_Ash2', baseName: 'ctf_Ash', folder: 'CTF' },
  ], key);
  assert.equal(names.get('ctf_Ash'), 'ctf_Ash', 'the first keeps its name');
  assert.match(names.get('extra:ctf_Ash')!, /^ctf_Ash-[0-9a-f]{6}$/);
  assert.match(names.get('extra:old/CTF_ash')!, /^CTF_ash-[0-9a-f]{6}$/, 'Windows file names ignore case');
  assert.equal(names.get('extra:ctf_Ash2'), 'ctf_Ash', 'another folder is no collision');
  assert.equal(new Set([...names.entries()].map(([id, n]) => (id === 'extra:ctf_Ash2' ? 'CTF/' : '/') + n.toLowerCase())).size, 4);
  // The same on every Resume
  const repeat = distinctOutputNames([{ id: 'ctf_Ash', baseName: 'ctf_Ash', folder: '' }, { id: 'extra:ctf_Ash', baseName: 'ctf_Ash', folder: '' }], key);
  assert.equal(repeat.get('extra:ctf_Ash'), names.get('extra:ctf_Ash'));
});
