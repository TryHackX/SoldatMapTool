import path from 'path';
import type { DatabaseSync } from 'node:sqlite';
import { PmsSummaryData } from '../shared/pmsParser';
import { CacheFile } from './cacheFile';

// v3: summaries carry `parseWarnings` and the parser clamps over-long strings -> re-parse everything once
// v4: parse warnings are English source text (the UI translates them) -> re-parse once
// Prior Linux keys folded case, which could associate a cached summary with a different file.
// v6: summaries carry `ground` -> re-parse once
const SCHEMA_VERSION = 6;
export interface CachedSummary {
  mtimeMs: number;
  changeTimeMs: number;
  fileSize: number;
  summary: PmsSummaryData;
}

/**
 * Persistent SQLite WAL summary cache built on Node's native `node:sqlite`.
 * Rows are written one by one: a single JSON file of a large library would be rewritten whole after every change.
 */
export class MapSqliteCache {
  private readonly cache: CacheFile;

  constructor(cacheDir: string) {
    this.cache = new CacheFile(path.join(cacheDir, 'soldat-index-v2.sqlite'), (db) => {
      db.exec(`
        PRAGMA busy_timeout = 5000;
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA temp_store = MEMORY;
        PRAGMA cache_size = -32000;

        CREATE TABLE IF NOT EXISTS meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS pms_cache (
          path_key TEXT PRIMARY KEY,
          mtime_ms REAL NOT NULL,
          file_size INTEGER NOT NULL,
          summary_json TEXT NOT NULL
        );
      `);

      const verRow = db
        .prepare('SELECT value FROM meta WHERE key = ?')
        .get('schema_version') as { value?: string } | undefined;

      if (!verRow || Number(verRow.value) !== SCHEMA_VERSION) {
        db.exec('DELETE FROM pms_cache;');
        db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
          .run('schema_version', String(SCHEMA_VERSION));
      }
    });
  }

  public loadAllCachedSummaries(): Map<string, CachedSummary> {
    return this.cache.use((db) => this.readAll(db));
  }

  private readAll(db: DatabaseSync): Map<string, CachedSummary> {
    const out = new Map<string, CachedSummary>();
    // iterate() streams rows one by one instead of materializing every JSON string at once
    const rows = db
      .prepare('SELECT path_key, mtime_ms, file_size, summary_json FROM pms_cache')
      .iterate() as Iterable<{
      path_key: string;
      mtime_ms: number;
      file_size: number;
      summary_json: string;
    }>;

    for (const r of rows) {
      try {
        // A replaced PMS may retain both its size and its timestamp. Never
        // trust a pre-change-time cache row for a content-bound AI label.
        const { changeTimeMs, ...summary } = JSON.parse(r.summary_json);
        if (!Number.isFinite(changeTimeMs)) continue;
        out.set(r.path_key, {
          mtimeMs: r.mtime_ms,
          fileSize: r.file_size,
          changeTimeMs,
          summary: summary as PmsSummaryData,
        });
      } catch {
        // Skip corrupted row
      }
    }
    return out;
  }

  /**
   * Commits a batch of newly parsed PMS summaries inside a single fast WAL transaction.
   */
  public upsertBatch(
    items: Array<CachedSummary & { pathKey: string }>
  ): void {
    if (items.length === 0) return;
    this.write((db) => {
      const stmt = db.prepare(
        'INSERT OR REPLACE INTO pms_cache (path_key, mtime_ms, file_size, summary_json) VALUES (?, ?, ?, ?)'
      );
      for (const item of items) {
        stmt.run(
          item.pathKey,
          item.mtimeMs,
          item.fileSize,
          JSON.stringify({ ...item.summary, changeTimeMs:item.changeTimeMs })
        );
      }
    });
  }

  /**
   * Removes cached summaries of files that disappeared from disk (keeps the cache from growing forever).
   */
  public deleteKeys(pathKeys: string[]): void {
    if (pathKeys.length === 0) return;
    this.write((db) => {
      const stmt = db.prepare('DELETE FROM pms_cache WHERE path_key = ?');
      for (const key of pathKeys) stmt.run(key);
    });
  }

  private write(work: (db: DatabaseSync) => void): void {
    this.cache.use((db) => {
      db.exec('BEGIN IMMEDIATE;');
      try {
        work(db);
        db.exec('COMMIT;');
      } catch (err) {
        // SQLite may have rolled back by itself (for example after SQLITE_FULL): keep the original error
        try { db.exec('ROLLBACK;'); } catch { /* No open transaction */ }
        throw err;
      }
    });
  }

  public close(): void {
    this.cache.close();
  }
}
