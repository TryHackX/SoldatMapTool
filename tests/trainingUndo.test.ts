import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { clearAssignments, followInHistory, HISTORY_STEPS, lastAssignment, rememberAssignment, undoAssignment } from '../src/server/trainingUndo';

type Change = Parameters<typeof rememberAssignment>[2][number];
const label = (id: string, categoryId: number | null, rating: number | null = null) =>
  ({id, crc32: 3579458478, fileSize: 34567, categoryId, rating});
const present = () => true;
const done = (count: number, left = 0) => ({count, left});

function create(file = ':memory:') {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE training_category(id INTEGER PRIMARY KEY) STRICT;
    INSERT INTO training_category VALUES (2),(4),(6),(8);
    CREATE TABLE training_source(
      id TEXT PRIMARY KEY, crc32 INTEGER NOT NULL, fileSize INTEGER NOT NULL,
      categoryId INTEGER REFERENCES training_category(id), rating INTEGER CHECK(rating BETWEEN 1 AND 5),
      CHECK(categoryId IS NOT NULL OR rating IS NOT NULL)
    ) STRICT;`);
  return db;
}

function fixture(t: TestContext) {
  const db = create();
  t.after(() => db.close());
  return db;
}

function apply(db: DatabaseSync, revision: number, ...changes: Change[]) {
  db.exec('BEGIN IMMEDIATE');
  for (const {after: row} of changes) {
    if (row.categoryId || row.rating) {
      db.prepare('INSERT OR REPLACE INTO training_source VALUES(?,?,?,?,?)')
        .run(row.id, row.crc32, row.fileSize, row.categoryId, row.rating);
    } else db.prepare('DELETE FROM training_source WHERE id=?').run(row.id);
  }
  rememberAssignment(db, revision, changes);
  db.exec('COMMIT');
}

const read = (db: DatabaseSync, id: string) => {
  const row = db.prepare('SELECT * FROM training_source WHERE id=?').get(id);
  return row && {...row};
};

test('a bulk undo survives reopening, covers every page and preserves each original rating', () => {
  const directory = mkdtempSync(join(tmpdir(), 'smt-training-undo-'));
  const file = join(directory, 'undo.sqlite');
  const entries = Array.from({length: 54}, (_, i) => label('db_' + i, 8, i % 2 ? 4 : null));
  try {
    const db = create(file);
    try {
      assert.equal(lastAssignment(db, present), undefined);
      clearAssignments(db);
      apply(db, 1, ...entries.map(after => ({after})));
      apply(db, 2, ...entries.map(before => ({before, after: {...before, categoryId: 2}})));
    } finally { db.close(); }
    const other = new DatabaseSync(file);
    try {
      assert.deepEqual(lastAssignment(other, present), {revision: 2, count: 54, id: 'db_0', categoryId: 2});
      other.exec('BEGIN IMMEDIATE');
      assert.equal(undoAssignment(other, 1, present), undefined);
      assert.deepEqual(undoAssignment(other, 2, present), done(54));
      for (const row of entries) assert.deepEqual(read(other, row.id), row);
      assert.deepEqual(lastAssignment(other, present), {revision: 1, count: 54, id: 'db_0', categoryId: 8});
      assert.deepEqual(undoAssignment(other, 1, present), done(54));
      assert.equal(read(other, 'db_0'), undefined);
      assert.equal(lastAssignment(other, present), undefined);
      other.exec('COMMIT');
    } finally { other.close(); }
  } finally {
    rmSync(directory, {recursive: true, force: true});
  }
});

test('undo separates stars, exclusions and label removal and ignores no-op writes', t => {
  const db = fixture(t);
  const climb = label('jump', 4), rated = label('jump', 4, 5), excluded = label('jump', 6, 5);
  apply(db, 1, {after: climb});
  apply(db, 2, {before: climb, after: rated});
  apply(db, 3, {before: rated, after: rated}, {after: label('empty', null)});
  assert.deepEqual(lastAssignment(db, present), {revision: 2, count: 1, id: 'jump', rating: 5});
  apply(db, 4, {before: rated, after: excluded});
  assert.deepEqual(lastAssignment(db, present), {revision: 4, count: 1, id: 'jump', categoryId: 6});
  apply(db, 5, {before: excluded, after: label('jump', null)});
  assert.deepEqual(lastAssignment(db, present), {revision: 5, count: 1, id: 'jump', categoryId: null, rating: null});
  assert.deepEqual(undoAssignment(db, 5, present), done(1));
  assert.deepEqual(read(db, 'jump'), excluded);
  assert.deepEqual(undoAssignment(db, 4, present), done(1));
  assert.deepEqual(read(db, 'jump'), rated);
  assert.deepEqual(undoAssignment(db, 2, present), done(1));
  assert.deepEqual(read(db, 'jump'), climb);
  clearAssignments(db);
  assert.equal(lastAssignment(db, present), undefined);
  assert.equal(undoAssignment(db, 1, present), undefined);
  assert.deepEqual(read(db, 'jump'), climb);
});

test('an undo restores what is still as the step left it and says how many maps it leaves alone', t => {
  const db = fixture(t);
  const before = label('b', 8), other = label('c', 8, 2);
  apply(db, 1, {after: before}, {after: other});
  apply(db, 2, {after: label('a', 2)}, {before, after: label('b', 2)}, {before: other, after: label('c', 2, 2)});
  db.exec("UPDATE training_source SET rating=3 WHERE id='b'");
  assert.deepEqual(undoAssignment(db, 2, present), done(2, 1));
  assert.equal(read(db, 'a'), undefined);
  assert.deepEqual(read(db, 'b'), label('b', 2, 3), 'changed since: not touched');
  assert.deepEqual(read(db, 'c'), other);
  // A step nothing can be taken back from does not stand in the way of the one before.
  apply(db, 3, {before: label('b', 2, 3), after: label('b', 4, 3)});
  db.exec("UPDATE training_source SET rating=5 WHERE id='b'");
  assert.deepEqual(undoAssignment(db, 3, present), done(0, 1));
  assert.deepEqual(undoAssignment(db, 1, present), done(1, 1));
  assert.deepEqual([read(db, 'b')?.rating, read(db, 'c')], [5, undefined]);
  // A category that is gone is not given back.
  apply(db, 4, {after: before});
  apply(db, 5, {before, after: label('b', 2)});
  db.exec('DELETE FROM training_category WHERE id=8');
  assert.deepEqual(undoAssignment(db, 5, present), done(0, 1));
  assert.deepEqual(read(db, 'b'), label('b', 2));
});

test('steps of deleted maps are passed over and their exclusions stay until the map is back', t => {
  const db = fixture(t);
  const deleted = new Set<string>(), inLibrary = (id: string) => !deleted.has(id);
  const rated = label('a', 4, 1), junk = label('junk', 6);
  apply(db, 1, {after: rated});
  apply(db, 2, {after: label('b', 4)}, {after: label('c', 4)});
  apply(db, 3, {after: junk});
  deleted.add('junk').add('b');
  assert.deepEqual(lastAssignment(db, inLibrary), {revision: 2, count: 2, id: 'c', categoryId: 4});
  assert.equal(undoAssignment(db, 3, inLibrary), undefined);
  assert.deepEqual(undoAssignment(db, 2, inLibrary), done(1, 1));
  assert.deepEqual([read(db, 'b'), read(db, 'c')], [label('b', 4), undefined]);
  assert.deepEqual(undoAssignment(db, 1, inLibrary), done(1));
  assert.equal(lastAssignment(db, inLibrary), undefined);
  assert.deepEqual(read(db, 'junk'), junk);
  deleted.clear();
  assert.equal(lastAssignment(db, inLibrary)?.revision, 3);
  assert.deepEqual(undoAssignment(db, 3, inLibrary), done(1));
  assert.equal(read(db, 'junk'), undefined);
});

test('records that changed together with a map are taken back together with it', t => {
  const db = fixture(t);
  const copy = label('copy', 6, 2), free = {...copy, categoryId: null};
  apply(db, 1, {after: copy});
  db.exec("UPDATE training_source SET categoryId=NULL WHERE id='copy'; INSERT INTO training_source VALUES('kept',1,2,6,NULL)");
  apply(db, 2, {after: label('map', 4), also: [{before: copy, after: free}, {after: {...label('kept', 6), crc32: 1, fileSize: 2}}]});
  assert.equal(lastAssignment(db, present)?.count, 1);
  assert.deepEqual(undoAssignment(db, 2, present), done(1));
  assert.deepEqual([read(db, 'map'), read(db, 'copy'), read(db, 'kept')], [undefined, copy, undefined]);
});

test('the steps follow a map that got another name or other bytes', t => {
  const db = fixture(t);
  const old = {...label('old', 4), crc32: 5}, rated = {...old, rating: 3};
  apply(db, 1, {after: label('other', 4)});
  apply(db, 2, {after: old}, {after: label('older', 4)});
  apply(db, 3, {before: old, after: rated});
  assert.equal(followInHistory(db, 'nobody', record => record), false);
  assert.equal(followInHistory(db, 'old', record => ({...record, id: 'new', crc32: 6})), true);
  db.exec("UPDATE training_source SET id='new',crc32=6 WHERE id='old'");
  assert.equal(lastAssignment(db, present)?.id, 'new');
  assert.deepEqual(undoAssignment(db, 3, present), done(1));
  assert.deepEqual(read(db, 'new'), {...old, id: 'new', crc32: 6});
  assert.deepEqual(undoAssignment(db, 2, present), done(2));
  assert.deepEqual([read(db, 'new'), read(db, 'older'), read(db, 'other')], [undefined, undefined, label('other', 4)]);
});

test('undoing a reapplication restores the stale fingerprint and participates in the caller transaction', t => {
  const db = fixture(t);
  const after = label('replaced', 4, 3), before = {...after, crc32: 42, fileSize: 22};
  apply(db, 1, {after: before});
  apply(db, 2, {before, after});
  db.exec('BEGIN IMMEDIATE');
  assert.deepEqual(undoAssignment(db, 2, present), done(1));
  assert.deepEqual(read(db, 'replaced'), before);
  db.exec('ROLLBACK');
  assert.deepEqual(read(db, 'replaced'), after);
  assert.equal(lastAssignment(db, present)?.revision, 2);
});

test('a thousand assignments can be taken back one after another, and those before them are forgotten', t => {
  const db = fixture(t), last = HISTORY_STEPS + 8;
  for (let i=1; i<=last; i++) apply(db, i*10, {after: label('m'+i, 4)});
  for (let i=last; i>=9; i--) assert.deepEqual(undoAssignment(db, i*10, present), done(1));
  assert.equal(lastAssignment(db, present), undefined);
  assert.deepEqual(read(db, 'm8'), label('m8', 4));
});
