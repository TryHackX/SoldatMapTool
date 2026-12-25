import { CacheFile } from './cacheFile';

/**
 * What was found out about two map files, kept by their content (auditKey), so it is never worked out again. `pictures` is the
 * state of the picture folders at that time (SoldatAssetResolver.pictures).
 */
export class PairCache<T> {
  private readonly cache: CacheFile;

  /** Raise the version when the same two files are judged differently from now on. */
  constructor(file: string, private readonly version: number) {
    this.cache = new CacheFile(file, (db) => db.exec(`CREATE TABLE IF NOT EXISTS pair (
      pair TEXT PRIMARY KEY, version INTEGER NOT NULL, pictures TEXT NOT NULL, info TEXT NOT NULL) STRICT`));
  }

  public close(): void {
    this.cache.close();
  }

  public known(pair: string): { pictures: string; info: T } | undefined {
    const row = this.cache.use((db) => db.prepare('SELECT pictures, info FROM pair WHERE pair = ? AND version = ?').get(pair, this.version)) as { pictures: string; info: string } | undefined;
    return row && { pictures: row.pictures, info: JSON.parse(row.info) as T };
  }

  public remember(found: ReadonlyArray<readonly [string, T]>, pictures: string): void {
    if (found.length) this.cache.use((db) => {
      db.exec('BEGIN');
      const write = db.prepare('INSERT OR REPLACE INTO pair (pair, version, pictures, info) VALUES (?, ?, ?, ?)');
      for (const [pair, info] of found) write.run(pair, this.version, pictures, JSON.stringify(info));
      db.exec('COMMIT');
    });
  }
}
