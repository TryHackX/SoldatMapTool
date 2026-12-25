import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Router, type Request, type RequestHandler } from 'express';
import type { LibraryUndo } from '../shared/apiTypes';
import type { ListPosition, SavedListInfo, SavedRatingList } from '../shared/savedRatingLists';

const columns = 'id, name, version, updatedAt, lines, position';
const maxSkipped = 50_000;
type StoredInfo = Omit<SavedListInfo, 'position'> & { position: string };

class ListError extends Error {
  constructor(public status: number, code: string) { super(code); }
}

function check(condition: unknown, code = 'invalid', status = 400): asserts condition {
  if (!condition) throw new ListError(status, code);
}

function validId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
}

// Reject strings which would not round-trip as SQLite TEXT.
function validText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max && !/[\u0000\p{Surrogate}]/u.test(value);
}

function readPosition(value: unknown): ListPosition {
  check(value && typeof value === 'object' && !Array.isArray(value));
  const {offset, state, search, skipped, resumeId, view} = value as ListPosition;
  check(Number.isSafeInteger(offset) && offset >= 0);
  check(['all', 'rated', 'unrated'].includes(state) && ['rows', 'preview', 'queue'].includes(view));
  check(validText(search, 160));
  check(resumeId === undefined || (validText(resumeId, 4096) && resumeId.trim()));
  check(Array.isArray(skipped) && skipped.length <= maxSkipped &&
    skipped.every(key => typeof key === 'string' && /^r\/[a-f0-9]{24}$/.test(key)));
  return {offset, state, search, skipped, resumeId, view};
}

function info(row: StoredInfo): SavedListInfo {
  const {id, name, version, updatedAt, lines, position} = row;
  return {id, name, version, updatedAt, lines, position: JSON.parse(position)};
}

function getList(db: DatabaseSync, id: unknown): SavedRatingList {
  check(validId(id));
  const row = db.prepare('SELECT ' + columns + ', list FROM lists WHERE id=?').get(id) as (StoredInfo & {list:string}) | undefined;
  check(row, 'missing', 404);
  return {...info(row), list: row.list};
}

// The overview returns every position, so bound the total payload across lists.
// A strictly increasing clock also gives deterministic ordering for rapid saves.
function updateTime(db: DatabaseSync, id: string, position: ListPosition) {
  const {last, others} = db.prepare('SELECT max(updatedAt) AS last, sum(CASE WHEN id<>? THEN skipCount ELSE 0 END) AS others FROM lists')
    .get(id) as {last: number|null; others: number|null};
  check((others ?? 0) + position.skipped.length <= maxSkipped);
  return Math.max(Date.now(), (last ?? 0) + 1);
}

function checkVersion(id: unknown, version: unknown) {
  check(validId(id) && typeof version === 'number' && Number.isSafeInteger(version) && version > 0);
  return {id, version};
}

function save(db: DatabaseSync, body: Record<string, unknown>): SavedRatingList {
  const {list} = body;
  check(typeof body.name === 'string');
  const name = body.name.trim();
  check(validText(name, 120) && name && !/\p{Cc}/u.test(name));
  check(validText(list, 2_000_000) && list.trim());
  const supplied = body.position === undefined ? undefined : readPosition(body.position);
  const folded = name.toLowerCase().normalize('NFC');
  const creating = body.id === undefined;
  if (creating) check(body.version === undefined);
  const {id, version} = creating ? {id: randomUUID(), version: 0} : checkVersion(body.id, body.version);
  const prior = creating ? undefined : db.prepare('SELECT position, list=? AS unchanged FROM lists WHERE id=? AND version=?')
    .get(list, id, version);
  check(creating || prior, 'conflict', 409);
  check(!db.prepare('SELECT 1 FROM lists WHERE folded=? AND id<>?').get(folded, id), 'duplicate', 409);
  const position: ListPosition = supplied ?? (prior?.unchanged ? JSON.parse(String(prior.position)) :
    {offset:0, state:'all', search:'', skipped:[], view:'rows'});
  const updatedAt = updateTime(db, id, position);
  let lines = 0;
  for (const [line] of list.matchAll(/[^\r\n]+/g)) if (line.trim()) lines++;
  const values = [name, folded, version + 1, updatedAt, lines, JSON.stringify(position), position.skipped.length, list, id];
  if (creating) {
    db.prepare('INSERT INTO lists(name,folded,version,updatedAt,lines,position,skipCount,list,id) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(...values);
  } else {
    db.prepare('UPDATE lists SET name=?,folded=?,version=?,updatedAt=?,lines=?,position=?,skipCount=?,list=? WHERE id=?')
      .run(...values);
  }
  return {id, name, version: version + 1, updatedAt, lines, position, list};
}

function savePosition(db: DatabaseSync, body: Record<string, unknown>): SavedListInfo {
  const {id, version} = checkVersion(body.id, body.version);
  const position = readPosition(body.position);
  const row = db.prepare('SELECT ' + columns + ' FROM lists WHERE id=? AND version=?').get(id, version) as StoredInfo | undefined;
  check(row, 'conflict', 409);
  const updatedAt = updateTime(db, id, position);
  db.prepare('UPDATE lists SET position=?,skipCount=?,updatedAt=? WHERE id=?')
    .run(JSON.stringify(position), position.skipped.length, updatedAt, id);
  return {...info(row), updatedAt, position};
}

function remove(db: DatabaseSync, body: Record<string, unknown>) {
  const {id, version} = checkVersion(body.id, body.version);
  check(db.prepare('DELETE FROM lists WHERE id=? AND version=?').run(id, version).changes, 'conflict', 409);
  return {id};
}

const listFile = (dir: string) => join(dir, 'saved-rating-lists.sqlite');

/** A list that names a renamed map now: the new name, and every place where it stands with the name that stood there before */
export type ListRename = NonNullable<LibraryUndo['lists']>[number];

/** A map got another name: the saved lists that name it, also as a path, go on with the new one. Answers what changed. */
export function renameInLists(dir: string, from: {id: string; name: string}, to: {id: string; name: string}): ListRename[] {
  if (!existsSync(listFile(dir))) return [];
  // A name ends at a separator of the list (ratingList.ts), never at a space, which can be a part of it
  const name = from.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(^|[\\r\\n;,\\t])([ \\uFEFF]*["']?(?:[^\\r\\n;,\\t]*[\\\\/])?)${name}(?=(?:\\.pms)?["']? *(?:$|[\\r\\n;,\\t]))`, 'giu');
  const db = new DatabaseSync(listFile(dir));
  try {
    db.exec('PRAGMA busy_timeout=3000; BEGIN IMMEDIATE');
    const changed: ListRename[] = [];
    for (const row of db.prepare('SELECT id, version, list, position FROM lists').all() as {id: string; version: number; list: string; position: string}[]) {
      const names: ListRename['names'] = [];
      let longer = 0;
      const list = row.list.replace(pattern, (found: string, separator: string, before: string, at: number) => {
        const old = found.slice(separator.length + before.length);
        names.push([at + separator.length + before.length + longer, old]);
        longer += to.name.length - old.length;
        return separator + before + to.name;
      });
      const position = JSON.parse(row.position) as ListPosition;
      if (!names.length) continue;
      const resumeId = position.resumeId;
      if (resumeId === from.id) position.resumeId = to.id;
      db.prepare('UPDATE lists SET list=?,position=?,version=version+1 WHERE id=?').run(list, JSON.stringify(position), row.id);
      changed.push({id: row.id, version: row.version + 1, name: to.name, names, ...(resumeId === from.id && {resumeId})});
    }
    db.exec('COMMIT');
    return changed;
  } finally {
    db.close(); // Rolls back a failed write.
  }
}

/** Takes a renaming back in the lists that were not saved again since. The name may stand for another map in them as well. */
export function undoInLists(dir: string, changes: readonly ListRename[]): void {
  if (!changes.length || !existsSync(listFile(dir))) return;
  const db = new DatabaseSync(listFile(dir));
  try {
    db.exec('PRAGMA busy_timeout=3000; BEGIN IMMEDIATE');
    for (const listId of new Set(changes.map(({id}) => id))) {
      const row = db.prepare('SELECT version, list, position FROM lists WHERE id=?').get(listId) as {version: number; list: string; position: string} | undefined;
      if (!row) continue;
      const position = JSON.parse(row.position) as ListPosition;
      let {version, list} = row;
      for (const {name, names, resumeId, ...change} of changes.filter(({id}) => id === listId).reverse()) {
        if (change.version !== version) break;
        for (const [at, old] of [...names].reverse()) if (list.startsWith(name, at)) list = list.slice(0, at) + old + list.slice(at + name.length);
        if (resumeId !== undefined) position.resumeId = resumeId;
        version--;
      }
      if (version < row.version) db.prepare('UPDATE lists SET list=?,position=?,version=version+1 WHERE id=?').run(list, JSON.stringify(position), listId);
    }
    db.exec('COMMIT');
  } finally {
    db.close(); // Rolls back a failed write.
  }
}

export function savedRatingListsRouter(dir: string) {
  const router = Router();
  const route = (handler: (db: DatabaseSync, req: Request) => unknown): RequestHandler => (req, res) => {
    res.set('Cache-Control', 'no-store');
    let db: DatabaseSync | undefined;
    try {
      const writing = req.method === 'POST';
      if (writing) check(req.body && typeof req.body === 'object' && !Array.isArray(req.body));
      mkdirSync(dir, {recursive:true});
      db = new DatabaseSync(listFile(dir));
      db.exec('PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS lists(' +
        'id TEXT PRIMARY KEY, name TEXT NOT NULL, folded TEXT NOT NULL UNIQUE, version INTEGER NOT NULL,' +
        'updatedAt INTEGER NOT NULL, lines INTEGER NOT NULL, position TEXT NOT NULL, skipCount INTEGER NOT NULL,' +
        'list TEXT NOT NULL) STRICT;');
      // Serialize version checks and writes, including across server processes.
      if (writing) db.exec('BEGIN IMMEDIATE');
      const result = handler(db, req);
      if (writing) db.exec('COMMIT');
      res.json(result);
    } catch (error) {
      if (error instanceof ListError) res.status(error.status).json({error:error.message});
      else { console.error('[Soldat Map Studio] Saved lists:', error); res.status(500).json({error:'storage'}); }
    } finally {
      db?.close(); // Rolls back a failed write.
    }
  };
  router.get('/', route(db => ({
    items: (db.prepare('SELECT ' + columns + ' FROM lists ORDER BY updatedAt DESC').all() as StoredInfo[]).map(info)
  })));
  router.get('/:id', route((db, req) => getList(db, req.params.id)));
  router.post('/save', route((db, req) => save(db, req.body)));
  router.post('/delete', route((db, req) => remove(db, req.body)));
  router.post('/position', route((db, req) => savePosition(db, req.body)));
  return router;
}
