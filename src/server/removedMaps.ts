/** Deleted maps held against the library: which of them had something their copies that stayed do not have. */
import fs from 'node:fs';
import path from 'node:path';
import type { MapIndexEntry } from '../shared/apiTypes';
import { isCopy, playLabels, type NearCopyCandidate } from '../shared/nearCopyTypes';
import { CacheFile } from './cacheFile';
import { pauses } from './copySignature';
import { compareMaps, copiesInLibrary, otherPictures, type NearCopyStore } from './nearCopies';
import type { SoldatMapScanner } from './soldatScanner';

/** A deleted map as the search needs it: `file` is its file in the backups, `place` where it came from */
export interface DeletedCandidate extends NearCopyCandidate { key: string; ground?: string; place: string; bulk?: boolean }

/** What became of a deleted map in a map of the library. `newer` and `older` count the scenery files whose picture is the
 * newer or the older one in the deleted map. */
interface Difference { copy: boolean; score: number; play: string[]; newer: number; older: number }
export interface CopyLeft extends Difference { id: string }

/** Pairs that look alike this much have their polygons compared; pairs with the same ground in any case */
const LOOKS_ALIKE = 0.85;
/** Raise it when compareMaps or otherPictures judge differently: what is stored was judged by the version before. */
const VERSION = 1;

interface Search {
  of: string;
  done: number;
  total: number;
  /** By the id of the deleted map: its copies in the library, the nearest first. Not before all of them are found. */
  copies?: Map<string, CopyLeft[]>;
  /** Deleted together with others, and nowhere is a copy: neither in the library nor among those the owner deleted by himself */
  gone?: Set<string>;
  problem?: unknown;
  ended: Promise<void>;
  stop: AbortController;
}

export class RemovedReview {
  private readonly cache: CacheFile;
  private last?: Search;
  private found: Search['copies'];

  constructor(private readonly scanner: SoldatMapScanner, private readonly store: NearCopyStore, cacheDir: string) {
    this.cache = new CacheFile(path.join(cacheDir, 'deleted-maps.sqlite'), (db) => db.exec(`CREATE TABLE IF NOT EXISTS pair (
      pair TEXT PRIMARY KEY, version INTEGER NOT NULL, pictures TEXT NOT NULL, info TEXT NOT NULL) STRICT`));
  }

  public close(): void {
    this.last?.stop.abort();
    this.cache.close();
  }

  /** The search among the copies of these maps in the library as it is now. It begins when the last one was for something
   * else and goes on by itself; what it has found out about two files is never worked out again. */
  public search(deleted: readonly DeletedCandidate[]): Search {
    const of = JSON.stringify([this.scanner.getIndexStamp(), this.scanner.getResolver().pictures, ...deleted.map(({ id }) => id)]);
    if (this.last?.of === of && !this.last.problem) return this.last;
    this.last?.stop.abort();
    const search: Search = { of, done: 0, total: 0, ended: Promise.resolve(), stop: new AbortController() };
    search.ended = this.run(search, deleted).catch((err) => { search.problem = err; });
    return this.last = search;
  }

  /** The search that is not finished yet */
  public running(): Search | undefined {
    return this.last && !this.last.copies && !this.last.problem ? this.last : undefined;
  }

  /** The search once it is finished, or as it is after so many milliseconds */
  public async wait(search: Search, ms: number): Promise<Search> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([search.ended, new Promise((resolve) => { timer = setTimeout(resolve, ms); })]);
    clearTimeout(timer);
    return search;
  }

  /** The copies of a deleted map as the last finished search found them; the library may have changed since */
  public copiesOf(id: string): string[] {
    return this.found?.get(id)?.map((copy) => copy.id) ?? [];
  }

  private async run(search: Search, deleted: readonly DeletedCandidate[]): Promise<void> {
    const { scanner, store } = this, { signal } = search.stop;
    const library = scanner.getAllEntries(), pictures = scanner.getResolver().pictures;
    const alike = await copiesInLibrary(store, [...deleted], library.map((e) => ({ id: e.id, name: e.baseName, file: e.fullPath, size: e.fileSize, mtimeMs: e.mtimeMs })), LOOKS_ALIKE, signal);
    const byGround = new Map<string, string[]>();
    for (const { id, ground } of library) if (ground) byGround.set(ground, [...byGround.get(ground) ?? [], id]);
    const pairs = deleted.map((map) => ({ map, ids: [...new Set([...(alike.get(map.id) ?? []).map(({ id }) => id), ...(map.ground && byGround.get(map.ground) || [])])] })).filter(({ ids }) => ids.length);
    search.total = pairs.length;
    const copies = new Map<string, CopyLeft[]>(), pause = pauses(signal);
    let found: Array<[string, Difference]> = [];
    for (const { map, ids } of pairs) {
      let own: { bytes: Buffer; entry: MapIndexEntry } | undefined;
      const left: CopyLeft[] = [];
      for (const id of ids) {
        const entry = scanner.getMapEntry(id);
        if (!entry) continue;
        const pair = map.key + '|' + (entry.crc32 >>> 0).toString(16) + '/' + entry.fileSize, known = this.known(pair);
        let difference = known?.pictures === pictures ? known.info : undefined;
        if (!difference) try {
          own ??= { bytes: await fs.promises.readFile(map.file), entry: scanner.describeAt(map.place, map.file) };
          const comparison = known ? undefined : compareMaps(own.bytes, await fs.promises.readFile(entry.fullPath));
          const drawings = await otherPictures(own.entry.sceneryAssets, entry.sceneryAssets), count = (side: string) => drawings.filter(({ newer }) => newer === side).length;
          difference = { ...(comparison ? { copy: isCopy(comparison), score: comparison.score, play: playLabels(comparison) } : known!.info), newer: count('left'), older: count('right') };
          found.push([pair, difference]);
        } catch (err) {
          // A map that cannot be read has no copies. It stays in the list of all deleted maps.
          if (signal.aborted) throw err;
          continue;
        }
        if (difference.copy) left.push({ id, ...difference });
        if (pause.due()) await pause.rest();
      }
      if (left.length) copies.set(map.id, left.sort((a, b) => a.play.length - b.play.length || b.score - a.score));
      search.done++;
      if (found.length >= 100) found = this.remember(found, pictures);
    }
    this.remember(found, pictures);
    // The owner has deleted the copy that had stayed as well: then he does not want this map
    const alone = deleted.filter(({ id, bulk }) => bulk && !copies.has(id)), byHand = new Map(deleted.filter(({ bulk }) => !bulk).map((map) => [map.id, map]));
    const grounds = new Set([...byHand.values()].map(({ ground }) => ground)), deletedToo = await copiesInLibrary(store, alone, [...byHand.values()], LOOKS_ALIKE, signal);
    search.gone = new Set(alone.filter(({ id, file, ground }) => !(ground && grounds.has(ground)) && !deletedToo.get(id)?.some((copy) => {
      try { return isCopy(compareMaps(fs.readFileSync(file), fs.readFileSync(byHand.get(copy.id)!.file))); }
      catch { return false; }
    })).map(({ id }) => id));
    search.copies = this.found = copies;
  }

  private known(pair: string): { pictures: string; info: Difference } | undefined {
    const row = this.cache.use((db) => db.prepare('SELECT pictures, info FROM pair WHERE pair = ? AND version = ?').get(pair, VERSION)) as { pictures: string; info: string } | undefined;
    return row && { pictures: row.pictures, info: JSON.parse(row.info) as Difference };
  }

  private remember(found: Array<[string, Difference]>, pictures: string): [] {
    if (found.length) this.cache.use((db) => {
      db.exec('BEGIN');
      const write = db.prepare('INSERT OR REPLACE INTO pair (pair, version, pictures, info) VALUES (?, ?, ?, ?)');
      for (const [pair, info] of found) write.run(pair, VERSION, pictures, JSON.stringify(info));
      db.exec('COMMIT');
    });
    return [];
  }
}
