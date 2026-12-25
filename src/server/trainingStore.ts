/** The owner's categories and ratings, training-labels.sqlite: opening the file, reading it, and the one rule
 * that says whether a map may be used for learning. Everything that reads the library to learn from it asks
 * `trainingLibrary` (trainers) or `labelledLibrary` (tools of the editor and the lists). */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { CarriedRecords, OwnedMap } from '../shared/apiTypes';
import {
  EXTRA_MODES, EXTRA_NAMES, RSCS_CATEGORY, TRAINING_MODES, type MissingRatings, type RatingCount, type TrainingLabel, type TrainingMode, type TrainingRef,
} from '../shared/trainingLabels';
import { isDamaged } from './cacheFile';
import { auditKey, fileOfKey } from './climbCollections';
import { drawnGrounds } from './drawnGrounds';
import { t } from './i18n';
import { writeFileAtomic } from './safeFileWriter';
import type { UserDataStore } from './userDataStore';
import { countOf, lostExclusions, lostRecords, manyLost, readTrainingCheckpoint, recordFile, type TrainingKeys } from './trainingCheckpoint';
import { followInHistory, rememberAssignment, stepDropped, undoEarlierStep, type Change, type Stored } from './trainingUndo';

export type Fingerprint = Pick<TrainingRef, 'crc32' | 'fileSize'>;
type StoredRecord = TrainingRef & { rating: number | null; name: string | null; mode: TrainingMode | null };

export const storeFile = (dir: string) => join(dir, 'training-labels.sqlite');
export const sameMap = (a: TrainingRef, b: TrainingRef) => a.id === b.id && a.crc32 === b.crc32 && a.fileSize === b.fileSize;
/** The categories every store has from the start, in the order of their ids; the modes are the first of TRAINING_MODES. */
export const DEFAULT_CATEGORIES = ['CTF', 'DM', 'Trenchwars', 'Climb', 'Other', 'Exclude'];
// Half-star steps from 0.5 to 5; the table is STRICT, so the column must be REAL.
const RATING_CHECK = 'rating BETWEEN 0.5 AND 5 AND rating*2=CAST(rating*2 AS INTEGER)';
const hasTable = (db: DatabaseSync, name: string) => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);

// Stored suffixes distinguish the built-ins from user subcategories without depending on names or row IDs.
function missingModes(db: DatabaseSync) {
  const found = new Set(db.prepare('SELECT specialMode FROM training_category WHERE specialMode IS NOT NULL')
    .all().map(row => row.specialMode));
  return EXTRA_MODES.filter(mode => !found.has(mode + '-base'));
}

/** A consistent copy of an open store in a file that does not exist yet. */
export function copyStore(db: DatabaseSync, file: string) {
  db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
}

/** Opens the store for writing and creates a new one with the built-in categories. A store that was lost is never replaced by
 * an empty one: the owner first decides about the missing ratings (`decided` is that decision being carried out). */
export function openStore(dir: string, decided = false) {
  if (!decided) refuseLostStore(dir);
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(storeFile(dir));
  try {
    db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS training_state(id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS training_corrections(id TEXT PRIMARY KEY) STRICT;
      CREATE TABLE IF NOT EXISTS training_category(
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, folded TEXT NOT NULL UNIQUE,
        mode TEXT NOT NULL CHECK(mode IN ('ctf','symmetric','trenchwars','climb','other','exclude')),
        recognition TEXT CHECK(recognition IN ('rscs','rscs-base')), specialMode TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS training_source(
        id TEXT PRIMARY KEY, crc32 INTEGER NOT NULL, fileSize INTEGER NOT NULL,
        categoryId INTEGER REFERENCES training_category(id), rating REAL CHECK(${RATING_CHECK}),
        CHECK(categoryId IS NOT NULL OR rating IS NOT NULL)
      ) STRICT;`);
    const isNew = () => !db.prepare('SELECT 1 FROM training_state WHERE id=1').get();
    if (isNew() || missingModes(db).length) {
      db.exec('BEGIN IMMEDIATE');
      if (isNew()) {
        const insert = db.prepare('INSERT INTO training_category(id,name,folded,mode) VALUES(?,?,?,?)');
        DEFAULT_CATEGORIES.forEach((name, i) => insert.run(i + 1, name, name.toLowerCase(), TRAINING_MODES[i]));
        db.prepare("INSERT INTO training_category(name,folded,mode,recognition) VALUES(?,?,'other','rscs-base')").run(RSCS_CATEGORY, RSCS_CATEGORY.toLowerCase());
        db.exec('INSERT INTO training_state VALUES(1,0)');
      }
      const insert = db.prepare("INSERT INTO training_category(name,folded,mode,specialMode) VALUES(?,?,'other',?)");
      for (const mode of missingModes(db)) {
        const name = freeCategoryName(db, EXTRA_NAMES[mode]);
        insert.run(name, name.toLowerCase(), mode + '-base');
      }
      db.exec('COMMIT');
    }
    return db;
  } catch (e) { db.close(); throw e; }
}

/** The name, or the name with the first free number. */
export function freeCategoryName(db: DatabaseSync, base: string) {
  const taken = db.prepare('SELECT 1 FROM training_category WHERE folded=?');
  let name = base;
  for (let n = 2; taken.get(name.toLowerCase()); n++) name = base + ' ' + n;
  return name;
}

/** The id under which the record of a map waits whose name another map has taken: with the key of its file (auditKey), or
 * without when that is not known. No map can have it. */
export const asideId = (id: string, file = '') => `removed|${file}|${id}`;
const ASIDE = /^removed\|([^|]*)\|(.+)$/;

/** Whether a record stands under the id of a map, not under one of the ids above or below */
export const isMapId = (id: string) => !/^(?:removed|excluded)\|/.test(id);

/** The id under which the record of a deleted map is found: its own, or the one where it waits. `file` is the key of its file. */
export const idOfRemoved = (keys: TrainingKeys, id: string, file: string): string | undefined =>
  [id, asideId(id, file)].find(own => Object.hasOwn(keys, own) && recordFile(keys[own]).key === file);

/** A map file that got the name of `id`. `was` is the id it had before. */
export interface NamedMap extends TrainingRef {
  was: string;
  /** It comes back from the backups, where the record under its old id may be that of another map by now. */
  back?: boolean;
  /** The key of the file that had the new name before */
  left?: string;
}

/** Moves what is kept of a map under one id to another: its record, its correction mark and its places in the history. Says
 * whether there was anything. */
export function recordMover(db: DatabaseSync) {
  const tables = ['training_source', 'training_corrections'].map(table => db.prepare(`UPDATE OR REPLACE ${table} SET id=? WHERE id=?`));
  return (from: string, to: string): boolean => {
    const moved = tables.map(table => table.run(to, from).changes).some(Boolean);
    return followInHistory(db, from, record => ({ ...record, id: to })) || moved;
  };
}

/** The one rule for the records of a map file that takes a name, because it is renamed or comes back from the backups. Its
 * category, rating and correction mark go with it. Those another map left under that name are neither replaced nor taken for
 * this map: they are put aside, where an exclusion goes on holding for its file, and return by the same rule when their own
 * map takes a name again. `removed` holds the files of deleted maps: a record under the name of a map that comes back is an
 * older one of its own unless it is of one of those. While ratings are missing nothing changes (RatingsMissing). */
export function takeNames(dir: string, maps: readonly NamedMap[], removed: ReadonlySet<string> = new Set()): boolean {
  return !!maps.length && !!changeStore(dir, db => {
    const at = db.prepare('SELECT crc32,fileSize FROM training_source WHERE id=?'), marked = db.prepare('SELECT 1 FROM training_corrections WHERE id=?');
    const fileAt = (id: string) => { const row = at.get(id) as Fingerprint | undefined; return row && auditKey(row); };
    const known = (id: string) => !!at.get(id) || !!marked.get(id);
    const moveRecord = recordMover(db);
    let changed = false;
    const move = (from: string, to: string) => { changed = moveRecord(from, to) || changed; };
    for (const { id, was, back, left, ...map } of maps) {
      const file = auditKey(map), there = fileAt(id);
      const own = (back ? [asideId(was, file), asideId(was)].find(known) : undefined) ?? ((back ? fileAt(was) === file : known(was)) ? was : undefined);
      if (own === id) continue;
      if (known(id) && (own !== undefined || (there !== file && (!back || removed.has(there ?? ''))))) move(id, asideId(id, left ?? there));
      if (own !== undefined) move(own, id);
    }
    return changed || undefined;
  });
}

/** Of maps in the library whose record still waits: under the name it waits for, where they were put back by hand, or under
 * another one, when the record could not follow at once. A map with a record of its own is an identical file that took the
 * name; the other record goes on waiting. */
export function recordsAside(keys: TrainingKeys, library: Iterable<TrainingRef>): NamedMap[] {
  const waiting = Object.keys(keys).flatMap(aside => { const [, file, id] = ASIDE.exec(aside) ?? []; return file && id ? [{ file, id }] : []; });
  if (!waiting.length) return [];
  const files = new Map<string, TrainingRef[]>(), served = new Set<string>();
  for (const map of library) files.set(auditKey(map), [...files.get(auditKey(map)) ?? [], map]);
  return waiting.flatMap(({ file, id }) => {
    const maps = (files.get(file) ?? []).filter(map => !served.has(map.id) && (!Object.hasOwn(keys, map.id) || recordFile(keys[map.id]).key !== file));
    const map = maps.find(map => map.id === id) ?? maps.find(map => !Object.hasOwn(keys, map.id));
    if (!map) return [];
    served.add(map.id);
    return [{ id: map.id, crc32: map.crc32, fileSize: map.fileSize, was: id, back: true }];
  });
}

/** Whether the owner's word on a map is kept under this id, whichever file it is of. */
export function hasRecord(dir: string, id: string): boolean {
  try {
    return reading(dir, false, db => ['training_source', 'training_corrections'].some(table => hasTable(db, table) && db.prepare(`SELECT 1 FROM ${table} WHERE id=?`).get(id)));
  } catch (error) {
    if (!isDamaged(error)) throw error;
    return false;
  }
}

/** The id of a record that keeps a file excluded by itself. No map can have it. */
const keptId = (file: string) => 'excluded|' + file;

/** The exclusions of an open store by the bytes they hold for. When the record of an excluded map gets other bytes,
 * a record of its own keeps the old ones excluded. */
export function excludedBytes(db: DatabaseSync) {
  const categories = new Set(db.prepare("SELECT id FROM training_category WHERE mode='exclude'").all().map(row => row.id));
  const same = db.prepare('SELECT * FROM training_source WHERE crc32=? AND fileSize=?'), at = db.prepare('SELECT * FROM training_source WHERE id=?');
  const add = db.prepare('INSERT OR REPLACE INTO training_source(id,crc32,fileSize,categoryId,rating) VALUES(?,?,?,?,NULL)');
  const drop = db.prepare('DELETE FROM training_source WHERE id=?'), clear = db.prepare('UPDATE training_source SET categoryId=NULL WHERE id=?');
  const bytes = {
    excludes: (record?: Pick<Stored, 'categoryId'>) => !!record && categories.has(record.categoryId!),
    records: (map: Fingerprint) => (same.all(map.crc32, map.fileSize) as Stored[]).filter(bytes.excludes),
    /** Excludes the bytes also when no map has a record for them. */
    keep({ crc32, fileSize }: Fingerprint, categoryId: number | null): Change[] {
      if (bytes.records({ crc32, fileSize }).length) return [];
      const after: Stored = { id: keptId(auditKey({ crc32, fileSize })), crc32, fileSize, categoryId, rating: null };
      add.run(after.id, crc32, fileSize, categoryId);
      return [{ after }];
    },
    /** The opposite of keep. */
    release(map: Fingerprint): Change[] {
      const kept = at.get(keptId(auditKey(map))) as Stored | undefined;
      return kept ? [bytes.lift(kept)] : [];
    },
    /** Takes the exclusion off a record; its stars stay. */
    lift(before: Stored): Change {
      (before.rating === null ? drop : clear).run(before.id);
      return { before, after: { ...before, categoryId: null } };
    },
    /** After the record of a map was changed: the bytes it excluded before stay excluded, and those it excludes itself
     * need no record of their own. Returns what changed with it. */
    settle: (before: Stored | undefined, after: Stored): Change[] => [
      ...(before && bytes.excludes(before) && !sameMap(before, after) ? bytes.keep(before, before.categoryId) : []),
      ...(bytes.excludes(after) ? bytes.release(after) : []),
    ],
  };
  return bytes;
}

/** The owner's word goes along when the program writes a map file from another one. Under the same name (`replaced` is
 * the file that was there) stars, category and exclusion stay. A new name gets the category or the exclusion, never the
 * stars. What a removed map left under the new name is put aside and waits for that map as in takeNames; `left` is the key
 * of its file. A file outside the library has no id; from an excluded map it is excluded all the same. `gone`: nobody keeps
 * the replaced bytes, so they need not stay excluded. */
export function carryRecords(dir: string, from: Pick<TrainingRef, 'id'> & Partial<Fingerprint> | undefined, to: Fingerprint & { id?: string },
  replaced?: Fingerprint & { id?: string; gone?: boolean }, left?: string): CarriedRecords | undefined {
  return changeStore(dir, db => {
    const at = db.prepare('SELECT * FROM training_source WHERE id=?'), bytes = excludedBytes(db);
    const record = (map?: Partial<TrainingRef>) => {
      const found = map?.id === undefined ? undefined : at.get(map.id) as Stored | undefined;
      return found && (map!.crc32 === undefined || (found.crc32 === map!.crc32 && found.fileSize === map!.fileSize)) ? found : undefined;
    };
    const own = record(replaced), source = record(from);
    let taken = record({ id: to.id }), aside = false;
    if (!replaced && to.id !== undefined && ![left, taken && auditKey(taken)].includes(auditKey(to))) {
      aside = recordMover(db)(to.id, asideId(to.id, left ?? (taken && auditKey(taken))));
      taken = undefined;
    }
    const excluded = bytes.excludes(source) ? source : from?.crc32 === undefined ? undefined : bytes.records(from as Fingerprint)[0];
    if (replaced?.gone) bytes.release(replaced);
    let carried: CarriedRecords | undefined;
    if (to.id === undefined || (taken && taken.id !== own?.id)) {
      if (excluded) {
        bytes.keep(to, excluded.categoryId);
        carried = { sameName: false, excluded: true };
      }
    } else {
      const next: Stored = { id: to.id, crc32: to.crc32, fileSize: to.fileSize,
        categoryId: own?.categoryId ?? (excluded ?? source)?.categoryId ?? null, rating: own?.rating ?? null };
      if (next.categoryId !== null || next.rating !== null) {
        if (own) {
          // On Windows the file takes the letter case it was saved with, and the id follows the file.
          db.prepare('DELETE FROM training_source WHERE id=?').run(own.id);
          db.prepare('UPDATE training_corrections SET id=? WHERE id=?').run(next.id, own.id);
          followInHistory(db, own.id, old => ({ ...old, ...(sameMap(old, own) ? { crc32: next.crc32, fileSize: next.fileSize } : {}), id: next.id }));
        }
        db.prepare('INSERT INTO training_source(id,crc32,fileSize,categoryId,rating) VALUES(?,?,?,?,?)')
          .run(next.id, next.crc32, next.fileSize, next.categoryId, next.rating);
        bytes.settle(replaced?.gone ? undefined : own, next);
        // The record under this name keeps its category, but what comes from an excluded map stays out until he lifts it.
        if (excluded && !bytes.excludes(next)) bytes.keep(next, excluded.categoryId);
        const category = db.prepare('SELECT name FROM training_category WHERE id=?').get(next.categoryId);
        carried = { sameName: from?.id === next.id || (!!own && (!excluded || bytes.excludes(own))), ...(excluded || bytes.excludes(next) ? { excluded: true } : category ? { category: String(category.name) } : {}),
          ...(next.rating ? { rating: next.rating } : {}) };
      }
    }
    return carried || aside ? { carried } : undefined;
  })?.carried;
}

/** Copies of excluded maps get other bytes and stay excluded. Both are file keys (auditKey): the excluded map and its copy. */
export function excludeCopies(dir: string, copies: readonly (readonly [string, string])[]) {
  changeStore(dir, db => {
    const bytes = excludedBytes(db);
    let changed = 0;
    for (const [from, to] of copies) {
      const source = bytes.records(fileOfKey(from))[0];
      if (source) changed += bytes.keep(fileOfKey(to), source.categoryId).length;
    }
    return changed || undefined;
  });
}

const MODE_TAGS: Record<string, TrainingMode> = { 'mode:climb': 'climb', 'mode:tw': 'trenchwars', 'mode:ctf': 'ctf' };

/** A tag such as "mode:climb" was the owner's word on a map before there were categories. It becomes the category when
 * the map has none, and goes. The tags of a map that is not in the library now stay until it is. */
export function modeTagsToCategories(dir: string, userData: UserDataStore, mapOf: (id: string) => TrainingRef | null) {
  const tagged = userData.entriesList().flatMap(([id, { tags = [] }]) => {
    const own = tags.filter(tag => Object.hasOwn(MODE_TAGS, tag.toLowerCase())), map = mapOf(id);
    return own.length === 1 && map ? [{ map, tag: own[0] }] : [];
  });
  if (!tagged.length) return;
  const done: typeof tagged = [];
  changeStore(dir, db => {
    const at = db.prepare('SELECT * FROM training_source WHERE id=?'), bytes = excludedBytes(db);
    const builtIn = db.prepare('SELECT id FROM training_category WHERE mode=? ORDER BY id LIMIT 1');
    let changed: true | undefined;
    for (const one of tagged) {
      const { id, crc32, fileSize } = one.map, record = at.get(id) as Stored | undefined;
      if (record && !sameMap(record, one.map)) continue;
      done.push(one);
      if (record?.categoryId || bytes.records(one.map).length) continue;
      db.prepare('INSERT OR REPLACE INTO training_source(id,crc32,fileSize,categoryId,rating) VALUES(?,?,?,?,?)')
        .run(id, crc32, fileSize, builtIn.get(MODE_TAGS[one.tag.toLowerCase()])!.id, record?.rating ?? null);
      changed = true;
    }
    return changed;
  });
  for (const { map, tag } of done) userData.update(map.id, { removeTags: [tag] });
}

/** Of two copies of a map one stays, and it takes over the stars and the category it has none of its own for: from the
 * copy that is moved away, or from the one a restored map replaces. Several may give to one map; the most stars win. The
 * other record stays with its own map and applies again when that one comes back. A map with an exclusion or an old
 * record of another file takes nothing. An exclusion goes along only when `exclusions` says so: many a map was excluded
 * because it is the worse copy. The whole call is one step the owner can undo. Returns what each map took, and the step. */
export function handOver(dir: string, pairs: Array<{ from: Pick<TrainingRef, 'id'> & Partial<Fingerprint>; to: TrainingRef }>, exclusions = false): { taken: OwnedMap[]; step?: number } {
  return changeStore(dir, db => {
    const at = db.prepare('SELECT * FROM training_source WHERE id=?'), bytes = excludedBytes(db);
    const corrected = db.prepare('SELECT 1 FROM training_corrections WHERE id=?');
    const names = new Map(db.prepare('SELECT id,name FROM training_category').all().map(row => [row.id, String(row.name)]));
    const givers = new Map<string, { to: TrainingRef; from: Stored[] }>();
    for (const { from, to } of pairs) {
      const print = from.crc32 === undefined ? undefined : from as Fingerprint;
      const record = (print ? [from.id, asideId(from.id, auditKey(print))] : [from.id]).map(id => at.get(id) as Stored | undefined)
        .find(found => found && (!print || (print.crc32 === found.crc32 && print.fileSize === found.fileSize)));
      if (!record) continue;
      if (bytes.excludes(record) && !exclusions) continue;
      const known = givers.get(to.id);
      if (known) known.from.push(record);
      else givers.set(to.id, { to, from: [record] });
    }
    const changes: Change[] = [], taken: OwnedMap[] = [];
    for (const { to: { id, crc32, fileSize }, from } of givers.values()) {
      const before = at.get(id) as Stored | undefined;
      if (before && (bytes.excludes(before) || !sameMap(before, { id, crc32, fileSize }))) continue;
      from.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
      const category = before?.categoryId ? undefined : from.find(record => record.categoryId), rating = before?.rating ? null : from[0].rating;
      if (!category && !rating) continue;
      const after: Stored = { id, crc32, fileSize, categoryId: category?.categoryId ?? before?.categoryId ?? null, rating: rating ?? before?.rating ?? null };
      db.prepare('INSERT OR REPLACE INTO training_source(id,crc32,fileSize,categoryId,rating) VALUES(?,?,?,?,?)')
        .run(id, crc32, fileSize, after.categoryId, after.rating);
      const wasCorrected = !!corrected.get(id);
      changes.push({ before, after, wasCorrected, nowCorrected: wasCorrected || !!(category && corrected.get(category.id)), also: bytes.settle(before, after) });
      taken.push({ id, ...(rating ? { rating } : {}), ...(!category ? {} : bytes.excludes(category) ? { excluded: true } : { category: names.get(category.categoryId!) }) });
    }
    if (!changes.length) return;
    const step = revisionOf(db) + 1;
    rememberAssignment(db, step, changes);
    return { taken, step };
  }) ?? { taken: [] };
}

/** Takes back what the maps of one hand-over have from it, whatever came after it. Nothing when the step is no longer kept. */
export function takeBack(dir: string, step: number, inLibrary: (id: string) => boolean): { count: number; left: number } | undefined {
  let dropped = false, done: { count: number; left: number } | undefined;
  changeStore(dir, db => {
    dropped = stepDropped(db, step);
    return done = undoEarlierStep(db, step, inLibrary);
  });
  return dropped ? undefined : done ?? { count: 0, left: 0 };
}

/** The revision of the ratings, which every edit names it was made on */
export const storeRevision = (dir: string): number => reading(dir, 0, revisionOf);

/** The mode of a record's category, as SQL. */
export const MODE_COLUMN = "COALESCE(replace(c.specialMode,'-base',''),CASE WHEN c.recognition IS NOT NULL THEN 'rscs' ELSE c.mode END)";

/** Every record of an open store, all from one moment. */
export function storedRecords(db: DatabaseSync): StoredRecord[] {
  const rows = db.prepare(`SELECT s.id,s.crc32,s.fileSize,s.rating,c.name,${MODE_COLUMN} AS mode
    FROM training_source s LEFT JOIN training_category c ON c.id=s.categoryId`).all() as unknown as StoredRecord[];
  if (rows.some(row => row.mode && !TRAINING_MODES.includes(row.mode))) throw Error('Unknown map training mode');
  return rows;
}

function reading<T>(dir: string, absent: T, read: (db: DatabaseSync) => T): T {
  if (!existsSync(storeFile(dir))) return absent;
  const db = new DatabaseSync(storeFile(dir), { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=3000; BEGIN');
    return hasTable(db, 'training_source') ? read(db) : absent;
  } finally { db.close(); }
}
/** No record and not a single edit: the store was only just created. One the owner emptied himself has counted
 * his edits. */
const isUnused = (db: DatabaseSync) => !db.prepare('SELECT 1 FROM training_source LIMIT 1').get() && !!hasTable(db, 'training_state') &&
  !db.prepare('SELECT revision FROM training_state WHERE id=1').get()?.revision;

interface Snapshot { records: StoredRecord[]; unused: boolean; damaged?: true }
const snapshotOf = (db: DatabaseSync): Snapshot => ({ records: storedRecords(db), unused: isUnused(db) });
/** What is in the store. Of a file that is no database any more nothing is known, as if it were gone. */
function readStore(dir: string): Snapshot {
  try { return reading(dir, { records: [], unused: true }, snapshotOf); }
  catch (error) {
    if (!isDamaged(error)) throw error;
    return { records: [], unused: true, damaged: true };
  }
}

/** How many records a file with ratings holds, the store or a copy of it. */
export function countStore(file: string): RatingCount {
  if (!existsSync(file)) return { records: 0, excluded: 0 };
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=3000');
    if (!hasTable(db, 'training_source')) return { records: 0, excluded: 0 };
    return { ...db.prepare(`SELECT count(*) AS records, count(CASE WHEN c.mode='exclude' THEN 1 END) AS excluded
      FROM training_source s LEFT JOIN training_category c ON c.id=s.categoryId`).get() } as unknown as RatingCount;
  } finally { db.close(); }
}

export function keysOf(records: readonly StoredRecord[]): TrainingKeys {
  const keys: TrainingKeys = Object.create(null);
  for (const row of records) keys[row.id] = JSON.stringify([row.crc32, row.fileSize, row.rating, row.name, row.mode]);
  return keys;
}

/** The effective label per source, as a training remembers it. Repeated edits, bulk assignments and
 * renamed or remapped categories all resolve to one change per affected map. */
export function mapTrainingKeys(dir: string): TrainingKeys {
  const store = readStore(dir);
  if (store.damaged) refuse(missingFrom(dir, store));
  return keysOf(store.records);
}

/** Whether the owner keeps a map out of all learning. */
export type Excluded = (map: Fingerprint) => boolean;
/** The rule for exclusions. An excluded map stays excluded under every name and in every folder, also
 * after it was deleted, moved away or replaced at its path: the record keeps the fingerprint of the bytes
 * the owner excluded, and every map with those bytes is excluded with it. Other bytes never are. */
export function exclusionRule(records: Iterable<Fingerprint & { mode?: string | null }>): Excluded {
  const barred = new Set<string>();
  for (const row of records) if (row.mode === 'exclude') barred.add(auditKey(row));
  return map => barred.has(auditKey(map));
}

export interface LabelledLibrary {
  /** Category and rating per map id. With `entries` only of maps whose file is the one the owner judged. */
  labels: Map<string, TrainingLabel>;
  /** Every record as a training remembers it, those of absent and replaced files included. */
  keys: TrainingKeys;
  /** Ids with a record that does not apply: the map is gone, or another file took its place. */
  stale: Set<string>;
  excluded: Excluded;
}

function libraryOf(records: StoredRecord[], entries?: Iterable<TrainingRef>): LabelledLibrary {
  const current = entries && new Map(Array.from(entries, e => [e.id, e]));
  const labels = new Map<string, TrainingLabel>(), stale = new Set<string>();
  for (const row of records) {
    const entry = current?.get(row.id);
    if (current && (!entry || !sameMap(entry, row))) { stale.add(row.id); continue; }
    const label: TrainingLabel = {};
    if (row.mode && row.name) { label.mode = row.mode; label.category = row.name; }
    if (row.rating) label.rating = row.rating;
    labels.set(row.id, label);
  }
  return { labels, keys: keysOf(records), stale, excluded: exclusionRule(records) };
}

/** The library with the owner's word on it, for tools and lists. Refuses when the store itself was lost. */
export function labelledLibrary(dir: string, entries?: Iterable<TrainingRef>): LabelledLibrary {
  const store = readStore(dir);
  if (store.unused) refuse(missingFrom(dir, store));
  return libraryOf(store.records, entries);
}

/** The same for a trainer. Refuses also when many of the ratings the last training knew are gone: it would learn
 * from maps the owner excluded, and then replace the last file that still remembers them. Saved drawings of the Map AI
 * count as excluded, whatever stars they have. */
export function trainingLibrary(dir: string, entries: Iterable<TrainingRef & { ground?: string }>): LabelledLibrary & { drawn: Excluded } {
  const store = readStore(dir);
  refuse(missingFrom(dir, store));
  const library = libraryOf(store.records, entries), grounds = drawnGrounds(dir), keys = new Set<string>();
  for (const entry of entries) if (entry.ground && grounds.has(entry.ground)) keys.add(auditKey(entry));
  const drawn: Excluded = map => keys.has(auditKey(map));
  return { ...library, drawn, excluded: map => library.excluded(map) || drawn(map) };
}

/** The ratings and categories of the last training are not in the store any more. */
export class RatingsMissing extends Error {
  readonly status = 503;
  constructor(public readonly missing: MissingRatings) {
    super(missing.damaged ? t('The file with your ratings and categories is damaged. Open “Rate and sort” above the map list to put them back.') :
      !missing.now.records || manyLost(missing.lost, missing.total) ? t('Your ratings and categories are missing: {n} of the {total} known from the last training. Open “Rate and sort” above the map list to add them again.',
        { n: missing.lost, total: missing.total }) :
      t('Maps you had excluded would be learned from again: {n}. Open “Rate and sort” above the map list to decide about them.', { n: missing.freed }));
  }
}

function refuse(missing: MissingRatings | undefined) {
  if (missing) throw new RatingsMissing(missing);
}
function refuseLostStore(dir: string) {
  let damaged: true | undefined;
  try { if (!reading(dir, true, isUnused)) return; }
  catch (error) { if (!isDamaged(error)) throw error; damaged = true; }
  refuse(missingFrom(dir, { records: [], unused: true, damaged }));
}

/** Gives the file with the ratings another name, with what belongs to it, so that a new one can take its place. */
export function putStoreAside(dir: string, now = new Date()): string {
  const name = `training-labels.damaged-${now.toISOString().replace(/\D/g, '')}.sqlite`;
  for (const end of ['-journal', '-wal', '-shm', ''])
    if (existsSync(storeFile(dir) + end)) renameSync(storeFile(dir) + end, join(dir, name + end));
  return name;
}

/** What the newest training of either kind saw. A snapshot that cannot be read remembers nothing. */
export function lastTraining(dir: string): { trainedAt: number; keys: TrainingKeys } {
  const read = (kind: 'maps' | 'mapai') => {
    try { return readTrainingCheckpoint(dir, kind); }
    catch { return { trainedAt: 0, keys: {} }; }
  };
  const maps = read('maps'), mapAi = read('mapai');
  return mapAi.trainedAt > maps.trainedAt ? mapAi : maps;
}

const acceptedFile = (dir: string) => join(dir, 'accepted-loss.json');
/** How many records and exclusions of that training the owner has said are meant to be gone. */
function acceptedLoss(dir: string, trainedAt: number): { lost: number; freed: number } {
  try {
    const data = JSON.parse(readFileSync(acceptedFile(dir), 'utf8'));
    if (data?.trainedAt === trainedAt && Number.isSafeInteger(data.lost) && Number.isSafeInteger(data.freed)) return data;
  } catch { /* Nothing was accepted. */ }
  return { lost: 0, freed: 0 };
}

/** Exclusions that are gone although their maps have records: so many that the owner did not lift them one by one. */
export function manyFreed(now: TrainingKeys, then: TrainingKeys): string[] {
  const freed = lostExclusions(now, then);
  return manyLost(freed.length, countOf(then).excluded) ? freed : [];
}

function missingFrom(dir: string, { records, unused, damaged }: Snapshot): MissingRatings | undefined {
  const last = lastTraining(dir), now = keysOf(records), known = countOf(last.keys), accepted = acceptedLoss(dir, last.trainedAt);
  const lost = lostRecords(now, last.keys).length, freed = lostExclusions(now, last.keys).length;
  if (!damaged && !(unused ? lost > accepted.lost : manyLost(lost - accepted.lost, known.records)) &&
      !manyLost(freed - accepted.freed, known.excluded)) return;
  const changed = changedRecords(now, last.keys);
  const added = { ...last.keys, ...now };
  for (const id of manyFreed(added, last.keys)) added[keptId(recordFile(last.keys[id]).key)] = last.keys[id];
  return { trainedAt: last.trainedAt, total: known.records, lost, freed, damaged, changed: changed.length,
    now: countOf(now), added: countOf(added), full: countOf({ ...now, ...last.keys }) };
}

/** Whether many ratings the last training knew are gone, and what adding them would give. Nothing when all is
 * well or the owner has said that they are meant to be gone. */
export function missingRatings(dir: string): MissingRatings | undefined {
  return missingFrom(dir, readStore(dir));
}

/** The ids whose record says something else than that training knew. One that is of another file is not among them while the
 * file of then has its record under another id: the map was renamed, and another one has its name. */
export function changedRecords(now: TrainingKeys, then: TrainingKeys): string[] {
  const files = new Set(Object.values(now).map(value => recordFile(value).key));
  return Object.keys(now).filter(id => Object.hasOwn(then, id) && then[id] !== now[id] &&
    (recordFile(then[id]).key === recordFile(now[id]).key || !files.has(recordFile(then[id]).key)));
}

const revisionOf = (db: DatabaseSync) => Number(db.prepare('SELECT revision FROM training_state WHERE id=1').get()!.revision);
/** The store and what a training knew of it, so far as anybody can change them. */
const stateOf = (dir: string, revision: number) => JSON.stringify([dir, revision, statSync(storeFile(dir)).ino,
  ...['trained-maps.json', 'trained-mapai.json', 'accepted-loss.json'].map(name => statSync(join(dir, name), { throwIfNoEntry: false })?.mtimeMs)]);
/** The state in which nothing was missing. The comparison with the last training takes a tenth of a second, and a
 * batch writes a thousand maps: after its own writes the store is not compared again. */
let complete: string | undefined;

/** One change of the ratings that goes with the files of the library. Refuses while ratings are missing; `work` returns
 * nothing when it changed nothing. An installation without ratings stays without the file. */
function changeStore<T>(dir: string, work: (db: DatabaseSync) => T | undefined): T | undefined {
  if (!existsSync(storeFile(dir))) { refuse(missingRatings(dir)); return; }
  const db = openStore(dir);
  try {
    db.exec('BEGIN IMMEDIATE');
    if (stateOf(dir, revisionOf(db)) !== complete) refuse(missingFrom(dir, snapshotOf(db)));
    const result = work(db);
    if (result !== undefined) db.exec('UPDATE training_state SET revision=revision+1 WHERE id=1');
    const state = stateOf(dir, revisionOf(db));
    db.exec('COMMIT');
    complete = state;
    return result;
  } finally { db.close(); }
}

/** The owner's word that the missing records are meant to be gone: trainings go on without them. */
export function acceptMissing(dir: string) {
  const missing = missingRatings(dir);
  if (missing) writeFileAtomic(acceptedFile(dir), Buffer.from(JSON.stringify({ trainedAt: missing.trainedAt, lost: missing.lost, freed: missing.freed })));
}
