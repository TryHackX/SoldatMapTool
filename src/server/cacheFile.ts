import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** SQLITE_CORRUPT and SQLITE_NOTADB; the higher bits only say more about the place */
export const isDamaged = (err: unknown) => [11, 26].includes(((err as { errcode?: number })?.errcode ?? 0) & 255);

/**
 * A database that only holds what can be worked out again. A damaged file is put aside and an empty one takes its place,
 * so it never keeps the application from starting. Not for the owner's own data: that must never be replaced quietly.
 */
export class CacheFile {
  public db!: DatabaseSync;

  constructor(private readonly file: string, private readonly setUp: (db: DatabaseSync) => void) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      this.open();
    } catch (err) {
      this.renew(err);
    }
  }

  private open(): void {
    this.db = new DatabaseSync(this.file);
    this.setUp(this.db);
  }

  /** After an error of the database: starts an empty file when the old one is damaged. Any other error is thrown again. */
  public renew(err: unknown): void {
    if (!isDamaged(err)) throw err;
    this.db.close();
    const aside = `${this.file}.damaged-${Date.now()}`;
    for (const end of ['', '-wal', '-shm']) if (fs.existsSync(this.file + end)) fs.renameSync(this.file + end, aside + end);
    console.warn(`[Soldat Map Studio] ${this.file} is damaged and starts empty again. The old file is ${aside}.`, err);
    this.open();
  }

  /** Works on the database, and once more on an empty one when the file turns out to be damaged. */
  public use<T>(work: (db: DatabaseSync) => T): T {
    try {
      return work(this.db);
    } catch (err) {
      this.renew(err);
      return work(this.db);
    }
  }

  public close(): void {
    this.db.close();
  }
}
