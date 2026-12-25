/** Looks through the library for faults its pictures do not show, and writes repaired copies beside the maps. */
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FaultyMap, LibraryFaults, MapIndexEntry, RepairedMaps, OwnerRecord } from '../shared/apiTypes';
import { FAULT_KINDS, mapFaults, repairFaults, repairedWith, type FaultKind, type MapFaults } from '../shared/mapFaults';
import { LONGEST_SERVER_NAME } from '../shared/mapNames';
import { makeDerivedMapName, parsePmsFull, soldatCrc32 } from '../shared/pmsParser';
import { errorText } from './apiErrors';
import { CacheFile } from './cacheFile';
import { followWrittenMap, type MapNotes } from './carriedRecords';
import { auditKey } from './climbCollections';
import { t } from './i18n';
import { LibraryError } from './libraryTools';
import { endChild, TSX_ARGS } from './platform';
import { readFaults, type FaultsRead } from './readFaults';
import { placeNew, writeFileAtomic } from './safeFileWriter';
import type { SoldatMapScanner } from './soldatScanner';

/** Raise it when `mapFaults` judges differently: what is stored was judged by the version before. */
const VERSION = 1;
/** So many maps go to a helper at once */
const PORTION = 40;
/** So few new maps are read right away, without helpers and without a question */
const AT_ONCE = 20;

interface Search { done: number; total: number; stopped: boolean; problem?: true; helpers: Set<ChildProcess>; ended: Promise<void> }

export interface LibraryHealthOptions {
  scanner: SoldatMapScanner;
  generatorDir: string;
  cacheDir: string;
  notes?: MapNotes;
}

export class LibraryHealth {
  private readonly cache: CacheFile;
  private last?: Search;

  constructor(private readonly options: LibraryHealthOptions) {
    this.cache = new CacheFile(path.join(options.cacheDir, 'map-faults.sqlite'), (db) => db.exec(`
      CREATE TABLE IF NOT EXISTS map (key TEXT PRIMARY KEY, version INTEGER NOT NULL, faults TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS copy (key TEXT NOT NULL, copy TEXT NOT NULL, kinds TEXT NOT NULL, PRIMARY KEY (key, copy)) STRICT`));
  }

  close(): void {
    this.stop();
    this.cache.close();
  }

  /** Ends the search. What was read is kept, and the next search goes on from there. */
  stop(): void {
    if (!this.last) return;
    this.last.stopped = true;
    for (const helper of this.last.helpers) endChild(helper);
  }

  private running(): Search | undefined {
    return this.last && !this.last.stopped && !this.last.problem && this.last.done < this.last.total ? this.last : undefined;
  }

  private known(): Map<string, FaultsRead> {
    const rows = this.cache.use((db) => db.prepare('SELECT key, faults FROM map WHERE version = ?').all(VERSION)) as Array<{ key: string; faults: string }>;
    return new Map(rows.map(({ key, faults }) => [key, JSON.parse(faults) as FaultsRead]));
  }

  private remember(found: ReadonlyArray<readonly [string, FaultsRead]>): void {
    this.cache.use((db) => {
      db.exec('BEGIN');
      const write = db.prepare('INSERT OR REPLACE INTO map (key, version, faults) VALUES (?, ?, ?)');
      for (const [key, faults] of found) if (faults !== 'gone') write.run(key, VERSION, JSON.stringify(faults));
      db.exec('COMMIT');
    });
  }

  private unread(known: ReadonlyMap<string, FaultsRead>): Array<[string, string]> {
    const files = new Map(this.options.scanner.getAllEntries().map((entry) => [auditKey(entry), entry.fullPath]));
    return [...files].filter(([key]) => !known.has(key));
  }

  /** Begins to read the maps that were never read, or goes on with it */
  start(): void {
    if (this.running()) return;
    const files = this.unread(this.known());
    const search: Search = { done: 0, total: files.length, stopped: false, helpers: new Set(), ended: Promise.resolve() };
    this.last = search;
    // The owner goes on working meanwhile: most of the processor stays free
    const helpers = Math.min(3, Math.ceil(files.length / PORTION), Math.max(1, Math.floor(os.availableParallelism() / 3)));
    search.ended = Promise.all(Array.from({ length: helpers }, () => this.help(search, files))).then(() => undefined, (err) => {
      if (search.stopped) return;
      search.problem = true;
      for (const helper of search.helpers) endChild(helper);
      console.error('[Soldat Map Studio] The search for faults in maps ended early:', err);
    });
  }

  /** One helper program, which takes portions of the list until it is empty */
  private async help(search: Search, files: Array<[string, string]>): Promise<void> {
    const helper = fork(fileURLToPath(new URL('./mapFaultsWorker.ts', import.meta.url)), [], { execArgv: TSX_ARGS, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    search.helpers.add(helper);
    helper.on('error', () => { /* Told by the waiting for an answer or for its end */ });
    const ended = once(helper, 'exit').then(([code]) => { throw new Error(`The program that reads the maps ended (${code})`); });
    ended.catch(() => undefined);
    try {
      for (let portion = files.splice(0, PORTION); portion.length && !search.stopped; portion = files.splice(0, PORTION)) {
        const answer = once(helper, 'message');
        helper.send(portion.map(([, file]) => file));
        const [found] = await Promise.race([answer, ended]) as [FaultsRead[]];
        if (search.stopped) return;
        this.remember(portion.map(([key], i) => [key, found[i]]));
        search.done += portion.length;
      }
    } finally {
      search.helpers.delete(helper);
      endChild(helper);
    }
  }

  /** The maps with faults, his best ones first, or how far the search is. `wait`: so many milliseconds it may take to say more. */
  async list(recordOf: (entry: MapIndexEntry) => OwnerRecord | undefined, wait = 0): Promise<LibraryFaults> {
    const running = this.running();
    if (running) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([running.ended, new Promise((resolve) => { timer = setTimeout(resolve, wait); })]);
      clearTimeout(timer);
      if (this.running() === running) return { done: running.done, total: running.total };
    }
    if (this.last?.problem) {
      this.last = undefined;
      throw new LibraryError(t('The search for faults ended early. Start it again: what was read is kept.'), 500);
    }
    const known = this.known(), unread = this.unread(known);
    if (unread.length <= AT_ONCE && unread.length) {
      const found = unread.map(([key, file]) => [key, readFaults(file)] as const);
      this.remember(found);
      for (const [key, faults] of found) known.set(key, faults);
      unread.length = 0;
    }
    const entries = this.options.scanner.getAllEntries(), byKey = new Map(entries.map((entry) => [auditKey(entry), entry]));
    const copies = new Map<string, FaultyMap['copies']>();
    for (const { key, copy, kinds } of this.cache.use((db) => db.prepare('SELECT key, copy, kinds FROM copy').all()) as Array<{ key: string; copy: string; kinds: string }>) {
      const there = byKey.get(copy);
      if (there) copies.set(key, [...copies.get(key) ?? [], { id: there.id, name: there.baseName, kinds: JSON.parse(kinds) as FaultKind[] }]);
    }
    const maps = entries.flatMap((entry): FaultyMap[] => {
      const key = auditKey(entry), faults = known.get(key);
      if (!faults || typeof faults === 'string') return [];
      const record = recordOf(entry), repaired = copies.get(key), { id, baseName: name, crc32, hasThumbnail } = entry;
      return [{ id, key, name, crc32, hasThumbnail, faults, ...(record && { record }), ...(repaired && { copies: repaired }) }];
    });
    const stars = ({ record }: FaultyMap) => record?.excluded ? -1 : record?.rating ?? 0;
    return { maps: maps.sort((a, b) => stars(b) - stars(a) || a.name.localeCompare(b.name, 'en')), unread: unread.length, unreadable: [...byKey.keys()].filter((key) => known.get(key) === 'damaged').length };
  }

  /** Writes a repaired copy beside each of these maps. The maps themselves are only read. */
  async repair(asked: ReadonlyArray<{ id: string; key: string }>, kind: FaultKind, stopped: () => boolean): Promise<Omit<RepairedMaps, 'meta'>> {
    const { scanner } = this.options, result: Omit<RepairedMaps, 'meta'> = { copies: [], failed: [] };
    // Another program may have put a file there since the last scan
    await scanner.scanAsync(false);
    const written: Array<{ name: string; file: string; copy: Omit<RepairedMaps['copies'][number], 'copy'> }> = [];
    for (const { id, key } of asked) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (stopped()) break;
      const entry = scanner.getMapEntry(id);
      try {
        if (!entry || auditKey(entry) !== key) throw new LibraryError(t('This map is no longer in the library. Search again.'), 409);
        const { file, bytes, repaired, already, error } = this.writeCopy(entry, repairedWith(kind));
        const copyKey = auditKey({ crc32: soldatCrc32(bytes), fileSize: bytes.length });
        this.cache.use((db) => db.prepare('INSERT OR REPLACE INTO copy (key, copy, kinds) VALUES (?, ?, ?)').run(key, copyKey, JSON.stringify(FAULT_KINDS.filter((one) => repaired[one]))));
        written.push({ name: path.basename(file, path.extname(file)), file, copy: { id, name: entry.baseName, repaired, already } });
        if (error) result.failed.push({ name: path.basename(file), error: t('The map is saved, but its rating and category could not follow: {reason}', { reason: error }) });
      } catch (err) {
        if (!(err instanceof LibraryError)) console.error(`[Soldat Map Studio] ${id} could not be repaired:`, err);
        result.failed.push({ name: entry?.baseName ?? id, error: errorText(err) });
      }
    }
    if (written.length) await scanner.scanAsync(false);
    for (const { name, file, copy } of written) result.copies.push({ ...copy, copy: { id: scanner.mapIdOf(file) ?? name, name } });
    return result;
  }

  private writeCopy(entry: MapIndexEntry, kinds: readonly FaultKind[]): { file: string; bytes: Uint8Array; repaired: MapFaults; already?: true; error?: string } {
    const { scanner, generatorDir, cacheDir, notes } = this.options, source = fs.readFileSync(entry.fullPath);
    const map = parsePmsFull(source);
    if (map.parseWarnings.length) throw new LibraryError(t('The file is damaged: {reason}', { reason: map.parseWarnings.map((warning) => t(warning)).join(' ') }));
    const before = mapFaults(map) ?? {}, bytes = repairFaults(source, kinds), after = mapFaults(parsePmsFull(bytes)) ?? {};
    const repaired: MapFaults = Object.fromEntries(kinds.flatMap((kind) => (before[kind] ? [[kind, before[kind]]] : [])));
    if (before.bottomless && repaired.walls) repaired.bottomless = true;
    if (!Object.keys(repaired).length) throw new LibraryError(t('There is nothing to repair on this map any more.'), 409);
    if (kinds.some((kind) => after[kind])) throw new LibraryError(t('This map could not be repaired here. Open it in the editor and look at the checks.'));
    // The same repair may lie there already
    const same = scanner.getAllEntries().find(({ crc32, fileSize }) => fileSize === bytes.length && crc32 >>> 0 === soldatCrc32(bytes));
    if (same) return { file: same.fullPath, bytes, repaired, already: true };
    const draft = path.join(cacheDir, 'repaired-map.pms');
    writeFileAtomic(draft, bytes);
    try {
      for (let n = 1; ; n++) {
        const file = path.join(path.dirname(entry.fullPath), copyName(entry.baseName, n) + '.pms'), name = path.basename(file, '.pms').toLowerCase();
        if (fs.existsSync(file) || scanner.getAllEntries().some(({ baseName }) => baseName.toLowerCase() === name)) continue;
        const follow = followWrittenMap(scanner, generatorDir, entry.id, file, notes);
        if (!placeNew(draft, file)) continue;
        return { file, bytes, repaired, error: follow(bytes, true)?.error };
      }
    } finally {
      fs.rmSync(draft, { force: true });
    }
  }
}

/** The name of the copy, short enough for the servers: ctf_ash_f, then ctf_ash_2_f */
function copyName(name: string, n: number): string {
  const stem = name.replace(/_f$/i, '') || name, number = n > 1 ? `_${n}` : '';
  return makeDerivedMapName(number ? stem.slice(0, LONGEST_SERVER_NAME - 2 - number.length) + number : stem, '_f', LONGEST_SERVER_NAME);
}
