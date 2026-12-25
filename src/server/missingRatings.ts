/** What the owner does when ratings are missing (trainingStore.ts: missingRatings): add them again from the last
 * training, or say that they are meant to be gone. */
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { Router, json } from 'express';
import { extraMode, generatorMode, TRAINING_MODES, type TrainingMode } from '../shared/trainingLabels';
import {
  acceptMissing, changedRecords, copyStore, excludedBytes, freeCategoryName, keysOf, lastTraining, manyFreed, missingRatings, MODE_COLUMN, openStore, putStoreAside,
  storedRecords,
} from './trainingStore';
import { logOnce } from './apiErrors';
import { clearAssignments } from './trainingUndo';

/** The category a remembered record belongs to. One of that name with another mode is another category: an
 * exclusion must never come back as an ordinary label. */
function categoryOf(db: DatabaseSync, name: string, mode: TrainingMode): number {
  if (!TRAINING_MODES.includes(mode)) throw Error('Unknown map training mode');
  const found = db.prepare(`SELECT c.id,${MODE_COLUMN} AS mode FROM training_category c WHERE c.folded=?`).get(name.toLowerCase());
  if (found?.mode === mode) return Number(found.id);
  const free = freeCategoryName(db, name);
  return Number(db.prepare('INSERT INTO training_category(name,folded,mode,recognition,specialMode) VALUES(?,?,?,?,?)')
    .run(free, free.toLowerCase(), generatorMode(mode), mode === 'rscs' ? 'rscs' : null, extraMode(mode) ? mode : null).lastInsertRowid);
}

/** Adds the records the last training knew and the store has not. That a file is still known under another id does
 * not count here: the map may have been renamed since the older copy, or be an excluded copy of a rated one. When many
 * maps that were excluded have another record now, they are excluded again beside it, and the record stays.
 * `changed`: records that are there but say something else become what the training knew as well. The store as it was is
 * copied first (a damaged one gets another name), and all of it is one write. */
export function restoreRatings(dir: string, changed: boolean, now = new Date()): { count: number; copy?: string } {
  const damaged = missingRatings(dir)?.damaged && putStoreAside(dir, now);
  const db = openStore(dir, true);
  try {
    const copy = damaged || (storedRecords(db).length ? `training-labels.before-restore-${now.toISOString().replace(/\D/g, '')}.sqlite` : undefined);
    if (copy && !damaged) copyStore(db, join(dir, copy));
    db.exec('BEGIN IMMEDIATE');
    const { keys } = lastTraining(dir), current = keysOf(storedRecords(db));
    const others = new Set(changed ? changedRecords(current, keys) : []);
    const ids = Object.keys(keys).filter(id => !Object.hasOwn(current, id) || others.has(id));
    const categories = new Map<string, number>();
    const put = db.prepare(`INSERT INTO training_source(id,crc32,fileSize,categoryId,rating) VALUES(?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET crc32=excluded.crc32,fileSize=excluded.fileSize,categoryId=excluded.categoryId,rating=excluded.rating`);
    for (const id of ids) {
      const [crc32, fileSize, rating, name, mode] = JSON.parse(keys[id]);
      const category = JSON.stringify([name, mode]);
      if (name && !categories.has(category)) categories.set(category, categoryOf(db, name, mode));
      put.run(id, crc32, fileSize, categories.get(category) ?? null, rating);
    }
    const freed = manyFreed(keysOf(storedRecords(db)), keys), bytes = excludedBytes(db);
    for (const id of freed) {
      const [crc32, fileSize, , name, mode] = JSON.parse(keys[id]);
      bytes.keep({ crc32, fileSize }, categoryOf(db, name, mode));
    }
    // The steps that could be undone were made on the labels of before.
    clearAssignments(db);
    db.exec('UPDATE training_state SET revision=revision+1 WHERE id=1');
    db.exec('COMMIT');
    return { count: ids.length + freed.length, copy };
  } finally { db.close(); }
}

/** GET what is missing, or null; POST {action: 'add' | 'replace' | 'accept'}. */
export function missingRatingsRouter(dir: string) {
  const router = Router();
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.get('/', (_req, res) => {
    try { res.json(missingRatings(dir) ?? null); }
    catch (error) { logOnce('The ratings cannot be read', error); res.status(503).json({ error: 'storage' }); }
  });
  router.post('/', json({ limit: '1kb' }), (req, res) => {
    const action = req.body?.action;
    if (!['add', 'replace', 'accept'].includes(action)) { res.status(400).json({ error: 'invalid' }); return; }
    try {
      if (!missingRatings(dir)) { res.status(409).json({ error: 'changed' }); return; }
      if (action === 'accept') {
        if (missingRatings(dir)?.damaged) {
          console.log(`[Soldat Map Studio] The damaged file with the ratings is kept as ${putStoreAside(dir)}`);
          openStore(dir, true).close();
        }
        acceptMissing(dir); res.json({ count: 0 }); return;
      }
      const result = restoreRatings(dir, action === 'replace');
      console.log(`[Soldat Map Studio] Ratings of the last training put back: ${result.count}.${result.copy ? ' The file as it was: ' + result.copy : ''}`);
      res.json(result);
    } catch (error) {
      console.error('[Soldat Map Studio] Missing ratings', error);
      res.status(500).json({ error: 'storage' });
    }
  });
  return router;
}
