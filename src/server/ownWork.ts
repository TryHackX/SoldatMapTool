/** Copies of what only the owner can make: ratings, categories, exclusions, corrections, tags, settings and drafts. They are
 * made before the first change of a day, every two hours while he works, when the program ends and before every training,
 * here and in a folder of another disk he names. */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { OwnWorkCopy, OwnWorkNotice, OwnWorkStatus } from '../shared/apiTypes';
import type { RatingCount } from '../shared/trainingLabels';
import { copyToDisk, createStampedDir } from './backupFolder';
import { isDamaged } from './cacheFile';
import { correctedFiles } from './correctedDrawings';
import { diskPathKey, isInside } from './diskPath';
import { t } from './i18n';
import { flushFile, WorkshopError, writeFileAtomic } from './safeFileWriter';
import { acquireTrainingLock, trainingLocked } from './trainingCheckpoint';
import { countStore } from './trainingStore';

const RATINGS = 'generator/training-labels.sqlite';
/** The owner's own word, below the data folder. Putting a copy back replaces these. */
const DECISIONS = [
  RATINGS, 'generator/scenery-labels.sqlite', 'generator/saved-rating-lists.sqlite', 'generator/editor-choices.sqlite', 'generator/settings.json',
  'generator/drawing-ratings.json',
  'config.json', 'user-data.json', 'pack-presets.json', 'editor-prefabs.json', 'copy-decisions.json',
];
/** What the program noted by itself. These may know more than a copy does, so they come back only when they are gone,
 * like drafts and corrections. */
const NOTES = [
  'removed-maps.json', 'first-names.json', 'cache/generated-outputs.json', 'generator/trained-maps.json', 'generator/trained-maps.previous.json',
  'generator/trained-mapai.json', 'generator/trained-scenery.json', 'generator/accepted-loss.json', 'generator/drawn-grounds.txt',
];
/** 32 MB that hardly ever change: every state of them is copied once, beside the folders with a date. */
const MOVEMENTS = 'generator/movements.sqlite';
const MOVEMENTS_COPY = /^movements-(\d+)\.sqlite$/;
const DAYS = 14, MONTHS = 6, DAY = 86_400_000;
/** So old the newest copy gets while he works. */
const OLD = 7_200_000;
/** So long after a copy that failed or found nothing new the next change tries again. */
const AGAIN = 600_000;
const COPY_NAME = /^\d{4}-\d\d-\d\d-\d\d-\d\d-\d\d(?:_\d+)?$/;
/** The lists of the backup folders that say where every removed file came from, all in one file */
const LISTS = 'backups/restore-lists.json';
/** Copies the restore button makes of the ratings (missingRatings.ts); so many of the newest stay beside the file. */
const RESTORE_COPIES = 10;

interface CopiedFile { size: number; sha256: string; /** Size and time of the original */ source: string }
interface Manifest { version: 1; from: string; at: number; count: RatingCount; files: Record<string, CopiedFile>; failed?: Record<string, string> }
type Copy = { dir: string; id: string; manifest: Manifest };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const hashOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
/** So many ratings do not go by themselves. */
const farFewer = (now: RatingCount, then: RatingCount) =>
  (['records', 'excluded'] as const).some(key => then[key] - now[key] > 20 && now[key] < then[key] * .9);

/** Whether the newest copy has far fewer ratings than one of the last month */
const shrunk = (newestFirst: ReadonlyArray<{ at: number; count: RatingCount }>) =>
  newestFirst.some(copy => newestFirst[0].at - copy.at < 30 * DAY && farFewer(newestFirst[0].count, copy.count));

/** The copies that may go. Of each of the last 14 days with copies the first and the last stay, of each of the last 6 months
 * the last, and always the one with the most ratings. When there are suddenly far fewer ratings, nothing goes for a month. */
export function outdatedCopies<T extends { id: string; at: number; count: RatingCount }>(copies: readonly T[]): T[] {
  const sorted = [...copies].sort((a, b) => b.at - a.at), newest = sorted[0];
  if (!newest || shrunk(sorted)) return [];
  const most = (key: keyof RatingCount) => sorted.reduce((best, copy) => (copy.count[key] > best.count[key] ? copy : best));
  const kept = new Set([most('records'), most('excluded')]), days = new Set<string>(), months = new Set<string>();
  const today = newest.id.slice(0, 10), firstOf = new Map(sorted.map(copy => [copy.id.slice(0, 10), copy]));
  for (const copy of sorted) {
    const day = copy.id.slice(0, 10), month = copy.id.slice(0, 7);
    if (day === today || (!months.has(month) && months.size < MONTHS)) kept.add(copy);
    if (!days.has(day) && days.size < DAYS) kept.add(copy).add(firstOf.get(day)!);
    days.add(day);
    months.add(month);
  }
  return sorted.filter(copy => !kept.has(copy));
}

export class OwnWork {
  private nextLook = 0;
  private sending: Promise<void> = Promise.resolve();
  private readonly here: string;

  constructor(private readonly dataDir: string) {
    this.here = path.join(dataDir, 'backups', 'own-work');
  }

  /** The folder for the second copies, from the settings; empty when he named none */
  private folder(): string {
    try {
      const { copyFolder } = JSON.parse(fs.readFileSync(path.join(this.dataDir, 'config.json'), 'utf8'));
      return typeof copyFolder === 'string' ? copyFolder : '';
    } catch { return ''; }
  }
  private get second(): string | undefined {
    const folder = this.folder();
    return folder ? path.join(folder, 'own-work') : undefined;
  }

  /** Call before a change. Makes a copy when there is none of today or the newest is two hours old. A failure never holds up
   * the change. */
  beforeChange(now = Date.now()): void {
    if (now < this.nextLook) return;
    const midnight = new Date(now).setHours(24, 0, 0, 0), today = new Date(now).setHours(0, 0, 0, 0);
    const fresh = (copy: Copy | undefined) => copy && copy.manifest.at >= today && copy.manifest.at + OLD > now;
    this.nextLook = Math.min(midnight, now + AGAIN);
    try {
      const newest = this.copies(this.here)[0], copy = fresh(newest) ? newest : this.save();
      if (fresh(copy)) this.nextLook = Math.min(midnight, copy.manifest.at + OLD);
    } catch { /* Noted by save() */ }
    void this.send();
  }

  /** From now on the end of the program makes a copy too: a restart, Ctrl+C or closing its window. The next start sends it
   * to the second folder. */
  saveAtExit(): void {
    process.once('exit', () => { try { this.save(); } catch { /* Noted by save() */ } });
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => process.exit());
  }

  /** Before a training: the copy has everything he said until now, and lies on both disks when the training starts. */
  async beforeTraining(): Promise<void> {
    try { this.save(); } catch { /* Noted by save(). The training changes none of the files. */ }
    await this.send();
  }

  /** Copies the work as it is, unless nothing changed since the newest copy. Returns the copy that has it. */
  save(): Copy {
    let dir: string | undefined;
    try {
      const sources = this.sources(), copies = this.copies(this.here), known = copies[0]?.manifest;
      if (known && !known.failed && Object.keys(known.files).length === sources.size &&
          [...sources].every(([name, source]) => known.files[name]?.source === source)) return copies[0];
      dir = createStampedDir(this.here);
      const manifest: Manifest = { version: 1, from: diskPathKey(this.dataDir), at: Date.now(), count: { records: 0, excluded: 0 }, files: {} };
      for (const [name, source] of sources) {
        const to = path.join(dir, name);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        try {
          if (name === LISTS) fs.writeFileSync(to, JSON.stringify(Object.fromEntries(this.restoreLists().map(list => [list, fs.readFileSync(path.join(this.dataDir, list), 'utf8')]))));
          else if (name.endsWith('.sqlite')) copyDatabase(path.join(this.dataDir, name), to);
          else fs.copyFileSync(path.join(this.dataDir, name), to);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; // a draft that was removed meanwhile
          if (!isDamaged(error)) throw error;
          // One damaged file must not keep the others without a copy.
          fs.rmSync(to, { force: true });
          (manifest.failed ??= {})[name] = messageOf(error);
          continue;
        }
        flushFile(to);
        const bytes = fs.readFileSync(to);
        manifest.files[name] = { size: bytes.length, sha256: hashOf(bytes), source };
      }
      if (manifest.files[RATINGS]) manifest.count = countStore(path.join(dir, RATINGS));
      // Written last: a folder without it is no copy.
      writeFileAtomic(path.join(dir, 'manifest.json'), Buffer.from(JSON.stringify(manifest)));
      const copy = { dir, id: path.basename(dir), manifest };
      remove(oldRestoreCopies(this.dataDir).filter(name => manifest.files[name]).map(name => path.join(this.dataDir, name)));
      if (manifest.failed) this.note('here', Object.entries(manifest.failed).map(([name, reason]) => `${name}: ${reason}`).join('\n'));
      else {
        this.note('here');
        this.tidy(this.here);
      }
      return copy;
    } catch (error) {
      if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      this.note('here', messageOf(error));
      throw error;
    }
  }

  /** Brings the copies the second folder has not. */
  private send(): Promise<void> {
    return this.sending = this.sending.then(async () => {
      const second = this.second;
      try { await this.keepMovements(this.here); }
      catch (error) { console.error('[Soldat Map Studio] The recorded movements could not be copied:', error); }
      if (!second) return this.note('second');
      try {
        // A drive that is not there must not be replaced by a new folder of that name.
        await fs.promises.access(path.dirname(second));
        const there = new Set(this.copies(second).map(copy => copy.id));
        for (const { dir, id, manifest } of this.copies(this.here).reverse()) {
          if (there.has(id)) continue;
          const to = path.join(second, id);
          for (const name of [...Object.keys(manifest.files), 'manifest.json']) {
            await fs.promises.mkdir(path.dirname(path.join(to, name)), { recursive: true });
            await copyToDisk(path.join(dir, name), path.join(to, name));
          }
        }
        await this.keepMovements(second);
        this.tidy(second);
        this.note('second');
      } catch (error) {
        this.note('second', messageOf(error));
        this.nextLook = Math.min(this.nextLook, Date.now() + AGAIN);
      }
    });
  }

  private async keepMovements(root: string): Promise<void> {
    const from = path.join(this.dataDir, MOVEMENTS), stat = fs.statSync(from, { throwIfNoEntry: false });
    if (!stat?.size) return;
    const to = path.join(root, `movements-${Math.round(stat.mtimeMs)}.sqlite`);
    if (fs.existsSync(to)) return;
    await fs.promises.mkdir(root, { recursive: true });
    await copyToDisk(from, to + '.part');
    await fs.promises.rename(to + '.part', to);
  }
  /** Brings the recordings back when they are gone. */
  private restoreMovements(): void {
    const target = path.join(this.dataDir, MOVEMENTS);
    if (fs.existsSync(target)) return;
    const found = [this.here, ...(this.second ? [this.second] : [])].flatMap(root => (fs.existsSync(root) ? fs.readdirSync(root) : [])
      .flatMap(name => { const time = Number(MOVEMENTS_COPY.exec(name)?.[1]); return time ? [{ time, file: path.join(root, name) }] : []; }));
    const newest = found.sort((a, b) => b.time - a.time)[0];
    if (!newest) return;
    fs.copyFileSync(newest.file, target);
    fs.utimesSync(target, new Date(newest.time), new Date(newest.time));
  }

  /** Files to copy, relative to the data folder, with size and time */
  private sources(): Map<string, string> {
    const names = [...DECISIONS, ...NOTES, ...oldRestoreCopies(this.dataDir)];
    for (const folder of ['languages', 'editor-drafts']) names.push(...this.filesIn(folder).filter(name => name.endsWith('.json')));
    // A generated map belongs to the owner once he corrected it.
    for (const name of this.filesIn('generator/corrections')) if (name.endsWith('.corrected.pms'))
      names.push(name, name.replace(/corrected\.pms$/, 'generated.pms'), name.replace(/corrected\.pms$/, 'json'));
    names.push(...correctedFiles(path.join(this.dataDir, 'generator')).map(name => 'generator/' + name));
    const found = new Map<string, string>();
    for (const name of names) {
      const stamp = this.stampOf(name);
      if (stamp) found.set(name, stamp);
    }
    const lists = this.restoreLists();
    if (lists.length) found.set(LISTS, hashOf(Buffer.from(JSON.stringify(lists.map(list => [list, this.stampOf(list)])))));
    return found;
  }
  private stampOf(name: string): string | undefined {
    const stat = fs.statSync(path.join(this.dataDir, name), { throwIfNoEntry: false });
    return stat?.isFile() && stat.size ? stat.size + ':' + stat.mtimeMs : undefined;
  }
  private restoreLists(): string[] {
    return this.filesIn('backups', true).filter(folder => folder !== 'backups/own-work')
      .flatMap(folder => this.filesIn(folder).filter(name => name.endsWith('.txt')));
  }
  private filesIn(folder: string, folders = false): string[] {
    try {
      return fs.readdirSync(path.join(this.dataDir, folder), { withFileTypes: true })
        .filter(entry => entry.isDirectory() === folders).map(entry => folder + '/' + entry.name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }

  /** The finished copies in a folder, the newest first */
  private copies(root: string): Copy[] {
    let names: string[];
    try { names = fs.readdirSync(root); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const found: Copy[] = [];
    for (const id of names) {
      if (!COPY_NAME.test(id)) continue;
      try {
        const manifest: Manifest = JSON.parse(fs.readFileSync(path.join(root, id, 'manifest.json'), 'utf8'));
        if (manifest.version === 1 && Number.isFinite(manifest.at) && manifest.files) found.push({ dir: path.join(root, id), id, manifest });
      } catch { /* Not finished */ }
    }
    return found.sort((a, b) => b.manifest.at - a.manifest.at);
  }

  /** Removes copies that are not needed any more and those that were never finished. Another installation can use the same
   * second folder: its copies stay there. */
  private tidy(root: string): void {
    const copies = this.copies(root), from = diskPathKey(this.dataDir), finished = new Set(copies.map(copy => copy.id));
    const own = copies.filter(copy => root === this.here || copy.manifest.from === from).map(({ dir, id, manifest: { at, count } }) => ({ dir, id, at, count }));
    const gone = outdatedCopies(own).map(copy => copy.dir);
    for (const id of fs.existsSync(root) ? fs.readdirSync(root) : []) {
      const dir = path.join(root, id);
      if (COPY_NAME.test(id) && !finished.has(id) && fs.statSync(dir).mtimeMs < Date.now() - DAY) gone.push(dir);
    }
    remove(gone);
  }

  /** Remembers why the last copy did not work, or that it did. In a file, because a training makes copies too. */
  private note(place: 'here' | 'second', message?: string): void {
    const file = path.join(this.here, `problem-${place}.json`);
    try {
      if (message === undefined) return fs.rmSync(file, { force: true });
      console.error(`[Soldat Map Studio] The copy of the owner's work (${place === 'here' ? this.here : this.second}) failed: ${message}`);
      const since = this.problem(place)?.since ?? Date.now();
      fs.mkdirSync(this.here, { recursive: true });
      writeFileAtomic(file, Buffer.from(JSON.stringify({ message, since })));
    } catch { /* The log has it. */ }
  }
  private problem(place: 'here' | 'second'): { message: string; since: number } | undefined {
    try { return JSON.parse(fs.readFileSync(path.join(this.here, `problem-${place}.json`), 'utf8')); }
    catch { return undefined; }
  }

  /** What goes wrong and needs him: a copy that fails here, or none on the other disk for three days */
  notice(): OwnWorkNotice['copy'] {
    const here = this.problem('here'), second = this.problem('second');
    if (here) return { place: 'here', message: here.message };
    if (second && Date.now() - second.since > 3 * DAY) return { place: 'second', message: second.message };
  }

  /** There are ratings and no folder on another disk for them */
  needsSecond(): boolean { return !this.folder() && !!this.count()?.records; }

  status(): OwnWorkStatus {
    const folder = this.folder(), here = this.copies(this.here), from = diskPathKey(this.dataDir);
    let there: Copy[] = [], problem = this.problem('here')?.message ?? this.problem('second')?.message, sameDisk: true | undefined;
    if (this.second) try {
      if (fs.statSync(folder).dev === fs.statSync(this.dataDir).dev) sameDisk = true;
      there = this.copies(this.second);
    } catch (error) { problem ??= messageOf(error); }
    const copies = new Map<string, OwnWorkCopy>();
    for (const [place, list] of [['here', here], ['second', there]] as const) for (const { id, manifest } of list) {
      const known = copies.get(id);
      if (known) known.second = true;
      // A copy that was made while the file with the ratings was damaged has none to put back.
      else if (!manifest.failed?.[RATINGS]) copies.set(id, { id, at: manifest.at, count: manifest.count, here: place === 'here', second: place === 'second',
        ...(place === 'here' || manifest.from === from ? {} : { from: manifest.from }) });
    }
    return { now: this.count(), copies: [...copies.values()].sort((a, b) => b.at - a.at), folder, sameDisk, problem,
      fewer: shrunk(here.map(copy => copy.manifest)) || undefined };
  }
  private count(): RatingCount | undefined {
    try { return countStore(path.join(this.dataDir, RATINGS)); }
    catch { return undefined; }
  }

  /** Whether copies can go to a folder; makes the first ones there. */
  async useFolder(folder: string, save: (folder: string) => void): Promise<void> {
    if (folder) {
      const stat = path.isAbsolute(folder) ? fs.statSync(folder, { throwIfNoEntry: false }) : undefined;
      if (!stat?.isDirectory()) throw new WorkshopError(t('folder_does_not_exist_path', { path: folder }), 400);
      if (isInside(diskPathKey(this.dataDir), diskPathKey(folder))) throw new WorkshopError(t('choose_a_folder_outside_the_folder'), 400);
    }
    save(folder);
    try { this.save(); } catch { /* Noted */ }
    await this.send();
  }

  /** Puts a copy back. The work as it is now is copied first, so this can be taken back the same way. */
  restore(id: string): { before?: RatingCount; after: RatingCount } {
    const copies = [this.here, ...(this.second ? [this.second] : [])].flatMap(root => this.copies(root).filter(copy => copy.id === id));
    if (!copies.length) throw new WorkshopError(t('this_copy_is_not_there_any_more'), 404);
    let files: Map<string, Buffer> | undefined;
    for (const copy of copies) files ??= readCopy(copy);
    if (!files) throw new WorkshopError(t('this_copy_is_damaged_nothing_was_changed'), 409);
    const generator = path.join(this.dataDir, 'generator');
    fs.mkdirSync(generator, { recursive: true });
    if (trainingLocked(generator)) throw new WorkshopError(t('a_training_or_a_drawing_is_running_put'), 409);
    const lock = acquireTrainingLock(generator);
    try {
      const before = this.count(), present = this.save().manifest;
      for (const name of Object.keys(present.failed ?? {})) putAside(path.join(this.dataDir, name));
      const lists = files.get(LISTS);
      files.delete(LISTS);
      for (const [name, text] of Object.entries<string>(lists ? JSON.parse(lists.toString()) : {}))
        if (fs.existsSync(path.join(this.dataDir, path.dirname(name)))) files.set(name, Buffer.from(text));
      for (const [name, bytes] of files) {
        const target = path.join(this.dataDir, name);
        if (!DECISIONS.includes(name) && !name.startsWith('languages/') && fs.existsSync(target)) continue;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        if (name.endsWith('.sqlite')) putDatabase(target, bytes);
        else writeFileAtomic(target, name === 'config.json' ? this.withFolder(bytes) : bytes);
      }
      this.restoreMovements();
      this.note('here');
      return { before, after: countStore(path.join(this.dataDir, RATINGS)) };
    } finally { lock.close(); }
  }
  /** The settings of a copy, with the folder for copies he uses now. Without one, the settings may have been lost, and the
   * folder of the copy comes back with them. */
  private withFolder(bytes: Buffer): Buffer {
    const settings = JSON.parse(bytes.toString());
    return Buffer.from(JSON.stringify({ ...settings, copyFolder: this.folder() || settings.copyFolder }, null, 2));
  }
}

/** What cannot go now, because another program has it open, goes the next time. */
function remove(files: string[]): void {
  for (const file of files) {
    try { fs.rmSync(file, { recursive: true, force: true, maxRetries: 3 }); }
    catch (error) { console.warn(`[Soldat Map Studio] ${file} could not be removed:`, error); }
  }
}

function oldRestoreCopies(dataDir: string): string[] {
  const dir = path.join(dataDir, 'generator');
  return (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter(name => /^training-labels\.before-restore-\d+\.sqlite$/.test(name))
    .sort().reverse().slice(RESTORE_COPIES).map(name => 'generator/' + name);
}

/** A plain copy can catch half a change of another process; this one is of one moment. */
function copyDatabase(from: string, to: string): void {
  const db = new DatabaseSync(from);
  try {
    db.exec(`PRAGMA busy_timeout=3000; VACUUM INTO '${to.replaceAll("'", "''")}'`);
  } finally { db.close(); }
  const copy = new DatabaseSync(to, { readOnly: true });
  try {
    const { integrity_check: found } = copy.prepare('PRAGMA integrity_check').get()!;
    if (found !== 'ok') throw Object.assign(new Error(String(found)), { errcode: 11 });
  } finally { copy.close(); }
}

/** All files of a copy as they were written, or nothing when one of them is missing or changed */
function readCopy({ dir, manifest }: Copy): Map<string, Buffer> | undefined {
  const files = new Map<string, Buffer>();
  try {
    for (const [name, { size, sha256 }] of Object.entries(manifest.files)) {
      if (path.isAbsolute(name) || name.split(/[\\/]/).includes('..')) return;
      const bytes = fs.readFileSync(path.join(dir, name));
      if (bytes.length !== size || hashOf(bytes) !== sha256) return;
      if (name.endsWith('.json') && !isJson(bytes)) continue; // already damaged when it was copied
      files.set(name, bytes);
    }
    return files;
  } catch { return; }
}

function isJson(bytes: Buffer): boolean {
  try { JSON.parse(bytes.toString()); return true; } catch { return false; }
}

function putAside(file: string): void {
  const aside = file.replace(/\.sqlite$/, `.damaged-${Date.now()}.sqlite`);
  for (const end of ['-journal', '-wal', '-shm', '']) if (fs.existsSync(file + end)) fs.renameSync(file + end, aside + end);
}

/** Windows of the program compare the revision of the ratings to notice a change, so it must not go back. */
function putDatabase(target: string, bytes: Buffer): void {
  const staged = target + '.restored';
  const read = (db: DatabaseSync, table: string) => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table) &&
    Number(db.prepare(`SELECT revision FROM ${table} WHERE id=1`).get()?.revision);
  try {
    // SQLite would write the rest of a restore that was cut off into the new file.
    fs.rmSync(staged + '-journal', { force: true });
    fs.writeFileSync(staged, bytes, { flush: true });
    if (fs.existsSync(target)) try {
      const now = new DatabaseSync(target), next = new DatabaseSync(staged);
      try {
        for (const table of ['training_state', 'state']) {
          const current = read(now, table);
          if (current && read(next, table) !== undefined) next.prepare(`UPDATE ${table} SET revision=max(revision,?)+1 WHERE id=1`).run(current);
        }
      } finally { now.close(); next.close(); }
    } catch (error) {
      if (!isDamaged(error)) throw error;
      // A bad place on the disk changes neither size nor time, so the copy of the present state did not notice it.
      putAside(target);
    }
    fs.renameSync(staged, target);
  } finally { fs.rmSync(staged, { force: true }); }
}
