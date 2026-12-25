import type { DatabaseSync } from 'node:sqlite';
import type { TrainingRef } from '../shared/trainingLabels';

export type Stored = TrainingRef & { categoryId: number | null; rating: number | null };
export type Change = { before?: Stored; after: Stored; wasCorrected?: boolean; nowCorrected?: boolean;
  /** Records of other names that changed with this one (exclusions of the same bytes) */
  also?: Change[] };
type Summary = {
  revision: number;
  count: number;
  id: string;
  categoryId?: number | null;
  rating?: number | null;
};

/** So many steps are kept. Every map deleted with the junk key is one, and he may take back all of them one after another. */
export const HISTORY_STEPS = 1000;
const hasHistory = (db: DatabaseSync) =>
  db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='training_undo'").get();
const empty = (s?: Stored) => !s || (s.categoryId === null && s.rating === null);
const sameFile = (a: TrainingRef, b: TrainingRef) =>
  a.id === b.id && a.crc32 === b.crc32 && a.fileSize === b.fileSize;
const sameLabel = (a: Stored | undefined, b: Stored) =>
  empty(b) ? !a : !!a && sameFile(a, b) && a.categoryId === b.categoryId && a.rating === b.rating;

// Keep only the label and file fingerprint, even when a caller passes a full map entry.
function snapshot({id, crc32, fileSize, categoryId, rating}: Stored): Stored {
  return {id, crc32, fileSize, categoryId, rating};
}

function updateCorrections(db:DatabaseSync,changes:Change[],undo=false){
  const affected=changes.filter(c=>!!c.wasCorrected!==!!c.nowCorrected);
  if(!affected.length)return;
  const add=db.prepare('INSERT OR IGNORE INTO training_corrections(id) VALUES (?)');
  const remove=db.prepare('DELETE FROM training_corrections WHERE id=?');
  for(const row of affected){
    const mark=undo?row.wasCorrected:row.nowCorrected;
    (mark?add:remove).run(row.after.id);
  }
}

/** Call inside the same write transaction as the assignment. One entry covers
 * the entire operation, including assignments spanning more than one page. */
export function rememberAssignment(db: DatabaseSync, revision: number, changes: Change[]): void {
  const stored = ({before,after,wasCorrected,nowCorrected,also}:Change):Change => ({before:before&&snapshot(before),
    after:snapshot(after),wasCorrected,nowCorrected,also:also?.length?also.map(stored):undefined});
  const rows = changes.filter(({before, after, also}) => also?.length || !sameLabel(before, after)).map(stored);
  if (!rows.length) return;
  updateCorrections(db,rows);
  const first = rows[0].after;
  const summary: Summary = {revision, count: rows.length, id: first.id};
  for (const key of ['categoryId', 'rating'] as const) {
    if (rows.every(({after}) => after[key] === first[key]) &&
        rows.some(({before, after}) => (before?.[key] ?? null) !== after[key])) {
      summary[key] = first[key];
    }
  }
  // Keep the summary separate so page refreshes never parse a large batch.
  db.exec(`CREATE TABLE IF NOT EXISTS training_undo(
    revision INTEGER PRIMARY KEY, summary TEXT NOT NULL, entries TEXT NOT NULL
  ) STRICT`);
  db.prepare('INSERT INTO training_undo(revision,summary,entries) VALUES(?,?,?)')
    .run(revision, JSON.stringify(summary), JSON.stringify(rows));
  db.prepare(`DELETE FROM training_undo WHERE revision <= (
    SELECT revision FROM training_undo ORDER BY revision DESC LIMIT 1 OFFSET ?
  )`).run(HISTORY_STEPS);
}

/** The newest step with a map that is still in the library. A step of deleted maps only is passed over: it is
 * offered again when one of them comes back. */
export function lastAssignment(db: DatabaseSync, inLibrary: (id: string) => boolean): Summary | undefined {
  if (!hasHistory(db)) return;
  const entries = db.prepare('SELECT entries FROM training_undo WHERE revision=?');
  for (const row of db.prepare('SELECT revision,summary FROM training_undo ORDER BY revision DESC').all()) {
    const summary: Summary = JSON.parse(String(row.summary));
    if (inLibrary(summary.id)) return summary;
    const left = (JSON.parse(String(entries.get(row.revision)!.entries)) as Change[]).find(({after}) => inLibrary(after.id));
    if (left) return {...summary, id: left.after.id};
  }
}

/** The caller validates and increments training_state.revision under BEGIN IMMEDIATE. Here revision identifies
 * the step lastAssignment offers. A record that is no longer what the step left, and that of a deleted map, stays
 * as it is: an exclusion goes on keeping copies of a deleted map out of training. */
export function undoAssignment(db: DatabaseSync, revision: number,
  inLibrary: (id: string) => boolean): { count: number; left: number } | undefined {
  return lastAssignment(db, inLibrary)?.revision === revision ? undoStep(db, revision, inLibrary) : undefined;
}

/** Takes back a step others may have come after. A map one of them changed keeps what it has. */
export function undoEarlierStep(db: DatabaseSync, revision: number, inLibrary: (id: string) => boolean): { count: number; left: number } | undefined {
  if (!hasHistory(db)) return;
  const later = db.prepare('SELECT 1 FROM training_undo WHERE revision>? AND instr(entries,?)>0');
  return undoStep(db, revision, id => inLibrary(id) && !later.get(revision, JSON.stringify(id)));
}

/** Whether a step that is not there any more was dropped because of what came after it, and not taken back by the owner */
export function stepDropped(db: DatabaseSync, revision: number): boolean {
  return !hasHistory(db) || !db.prepare('SELECT 1 FROM training_undo WHERE revision<=?').get(revision);
}

function undoStep(db: DatabaseSync, revision: number, inLibrary: (id: string) => boolean): { count: number; left: number } | undefined {
  const step = db.prepare('SELECT entries FROM training_undo WHERE revision=?').get(revision);
  if (!step) return;
  const changes: Change[] = JSON.parse(String(step.entries));
  const label = db.prepare('SELECT * FROM training_source WHERE id=?');
  const categories = new Set(db.prepare('SELECT id FROM training_category').all().map(row => row.id));
  const restore = db.prepare(`INSERT INTO training_source(id,crc32,fileSize,categoryId,rating) VALUES(?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET crc32=excluded.crc32,fileSize=excluded.fileSize,
    categoryId=excluded.categoryId,rating=excluded.rating`);
  const remove = db.prepare('DELETE FROM training_source WHERE id=?');
  function takeBack({before, after}: Change) {
    if (!sameLabel(label.get(after.id) as Stored | undefined, after) ||
        (before && before.categoryId !== null && !categories.has(before.categoryId))) return false;
    // Restoring an old fingerprint keeps a replaced file marked for review.
    if (before) restore.run(before.id, before.crc32, before.fileSize, before.categoryId, before.rating);
    else remove.run(after.id);
    return true;
  }
  const undone = changes.filter(change => inLibrary(change.after.id) && takeBack(change));
  for (const {also} of undone) also?.forEach(takeBack);
  updateCorrections(db,undone,true);
  db.prepare('DELETE FROM training_undo WHERE revision=?').run(revision);
  return {count: undone.length, left: changes.length - undone.length};
}

/** The steps that can be undone follow a map that got another name or other bytes. Says whether there were any. */
export function followInHistory(db: DatabaseSync, id: string, follow: (record: Stored) => Stored): boolean {
  if (!hasHistory(db)) return false;
  const steps = db.prepare('SELECT revision,summary,entries FROM training_undo WHERE instr(entries,?)>0').all(JSON.stringify(id));
  const save = db.prepare('UPDATE training_undo SET summary=?,entries=? WHERE revision=?');
  const moved = (record: Stored) => record.id === id ? follow(record) : record;
  const change = (c: Change): Change => ({...c, before: c.before && moved(c.before), after: moved(c.after), also: c.also?.map(change)});
  for (const step of steps) {
    const changes = (JSON.parse(String(step.entries)) as Change[]).map(change);
    save.run(JSON.stringify({...JSON.parse(String(step.summary)), id: changes[0].after.id}), JSON.stringify(changes), step.revision);
  }
  return steps.length > 0;
}

export function clearAssignments(db: DatabaseSync): void {
  if (hasHistory(db)) db.exec('DELETE FROM training_undo');
}
