import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Router, json, type ErrorRequestHandler } from 'express';
import { trainEditorChoices, type ChoicePoint, type EditorChoice, type EditorChoiceModel } from '../shared/editorChoices';
import { fitsPascalShortString } from '../shared/pmsParser';
import { visualFilename } from '../shared/visualModel';

const file = (dir: string) => join(dir, 'editor-choices.sqlite');
const modes = new Set(['ctf', 'symmetric', 'climb', 'trenchwars', 'other', 'rscs']);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const inRange = (x: number, min: number, max: number) => Number.isFinite(x) && min <= x && x <= max;
const validTexture = (s: string) => typeof s === 'string' && s === s.trim() &&
  fitsPascalShortString(s, 24) && !/[\\/:*?"<>|\x00-\x1f]/.test(s);

function fields(value: unknown, keys: string[]) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => keys.includes(key));
}

function point(p: ChoicePoint): ChoicePoint | undefined {
  if (!fields(p, ['file', 'x', 'y', 'width', 'height', 'angle', 'flip', 'level', 'rgba'])) return;
  const { file, x, y, width, height, angle, flip, level, rgba } = p;
  if (rgba !== undefined && (!Array.isArray(rgba) || rgba.length !== 4 ||
    !rgba.every(n=>Number.isInteger(n) && inRange(n,0,255)))) return;
  if (!visualFilename(file, 50) ||
      !inRange(x, -10, 10) || !inRange(y, -10, 10) ||
      !inRange(width, .01, 100000) || !inRange(height, .01, 100000) ||
      !inRange(angle, -Math.PI, Math.PI) || typeof flip !== 'boolean' ||
      !Number.isInteger(level) || !inRange(level, 0, 2)) return;
  return { file, x, y, width, height, angle, flip, level, rgba };
}

// Keep a canonical field order so retrying the same sequence with reordered
// JSON object keys still identifies the same snapshot.
function parseExamples(value: unknown): EditorChoice[] | undefined {
  if (!Array.isArray(value) || value.length > 1000) return;
  const examples: EditorChoice[] = [];
  for (const row of value) {
    if (!fields(row, ['terrain', 'mode', 'texture', 'before', 'after'])) return;
    const { terrain, mode, texture } = row;
    if (typeof terrain !== 'string' || !/^terrain:\d{1,8}:[a-f0-9]{1,8}$/i.test(terrain) ||
        !modes.has(mode) || !validTexture(texture)) return;
    const before = row.before === undefined ? undefined : point(row.before);
    const after = row.after === undefined ? undefined : point(row.after);
    if ((!before && !after) || (row.before !== undefined && !before) || (row.after !== undefined && !after)) return;
    examples.push({ terrain, mode, texture, before, after });
  }
  return examples;
}

function connect(dir: string, write: boolean) {
  if (write) mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(file(dir), { readOnly: !write });
  try {
    db.exec('PRAGMA busy_timeout=3000');
    if (write) db.exec(`CREATE TABLE IF NOT EXISTS sessions(
      id TEXT PRIMARY KEY, seq INTEGER NOT NULL, payload TEXT NOT NULL, terrains TEXT NOT NULL,
      added INTEGER NOT NULL, removed INTEGER NOT NULL, replaced INTEGER NOT NULL, moved INTEGER NOT NULL
    ) STRICT`);
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}

function totals(db?: DatabaseSync) {
  // Reading counters in a running editing session needn't decode every prop
  // or refit the model. Only distinct terrain keys appear in the small index.
  return db?.prepare(`
    SELECT count(*) sessions, total(added + removed + replaced + moved) examples,
      total(added) added, total(removed) removed, total(replaced) replaced, total(moved) moved,
      (SELECT count(DISTINCT value) FROM sessions, json_each(terrains)) terrains
    FROM sessions WHERE added + removed + replaced + moved > 0
  `).get() ?? { sessions: 0, examples: 0, added: 0, removed: 0, replaced: 0, moved: 0, terrains: 0 };
}

function save(dir: string, session: string, seq: number, examples: EditorChoice[]) {
  const payload = JSON.stringify(examples);
  const db = connect(dir, true);
  try {
    db.exec('BEGIN IMMEDIATE');
    const old = db.prepare('SELECT seq,payload FROM sessions WHERE id=?').get(session);
    if (old && (seq < Number(old.seq) || (seq === old.seq && old.payload !== payload))) {
      db.exec('ROLLBACK');
      return;
    }
    if (!old || old.seq !== seq) {
      // An empty snapshot must keep its sequence. An older request still in
      // flight when the user undoes an edit cannot restore the removed lesson.
      const terrains = new Set<string>();
      let added = 0, removed = 0, replaced = 0, moved = 0;
      for (const { terrain, before, after } of examples) {
        terrains.add(terrain);
        if (!before) added++;
        else if (!after) removed++;
        else if (before.file.toLowerCase() !== after.file.toLowerCase()) replaced++;
        else moved++;
      }
      db.prepare(`INSERT INTO sessions(id,seq,payload,terrains,added,removed,replaced,moved) VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET seq=excluded.seq,payload=excluded.payload,terrains=excluded.terrains,
        added=excluded.added,removed=excluded.removed,replaced=excluded.replaced,moved=excluded.moved`)
        .run(session, seq, payload, JSON.stringify([...terrains]), added, removed, replaced, moved);
    }
    const result = totals(db);
    db.exec('COMMIT');
    return result;
  } finally { db.close(); }
}

export function currentEditorChoices(dir: string): EditorChoiceModel | undefined {
  if (!existsSync(file(dir))) return;
  const db = connect(dir, false);
  const examples: EditorChoice[] = [];
  try {
    for (const row of db.prepare("SELECT payload FROM sessions WHERE payload != '[]' ORDER BY rowid").iterate()) {
      const parsed = parseExamples(JSON.parse(String(row.payload)));
      if (!parsed) throw Error('Damaged scenery lessons');
      examples.push(...parsed);
    }
  } finally { db.close(); }
  if (examples.length) return trainEditorChoices(examples);
}

export function editorChoicesRouter(dir: string) {
  const router = Router();
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.get('/', (_req, res) => {
    let db: DatabaseSync | undefined;
    try {
      if (existsSync(file(dir))) db = connect(dir, false);
      res.json(totals(db));
    } catch { res.sendStatus(503); }
    finally { db?.close(); }
  });
  router.post('/', json({ limit: '1mb' }), (req, res) => {
    const { session, seq, examples } = req.body ?? {};
    if (!fields(req.body, ['session', 'seq', 'examples']) || typeof session !== 'string' ||
        !uuid.test(session) || !Number.isSafeInteger(seq) || seq < 1) {
      res.sendStatus(400);
      return;
    }
    const rows = parseExamples(examples);
    if (!rows) { res.sendStatus(400); return; }
    try {
      const result = save(dir, session.toLowerCase(), seq, rows);
      if (!result) { res.sendStatus(409); return; }
      res.json(result);
    } catch { res.sendStatus(503); }
  });
  const bad: ErrorRequestHandler = (e, _req, res, _next) => { res.sendStatus(e.status === 413 ? 413 : 400); };
  router.use(bad);
  return router;
}
