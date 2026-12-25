import { diskPathKey } from './diskPath';
import fs from 'fs';
import path from 'path';
import { soldatCrc32 } from '../shared/pmsParser';

/**
 * Error carrying an HTTP status (e.g. 409 when a target map already exists and overwrite was not confirmed).
 */
export class WorkshopError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
  }
}

type GeneratedOutputKind = '_f' | '_o' | '_a' | 'editor';

export interface GeneratedOutputRecord {
  crc32: number;
  kind: GeneratedOutputKind;
  sourceMapId: string;
  createdAt: number;
  documentId?: string; // editor saves: the document that wrote the file
  artworkSha256?: Record<string,string>; // exact output paths created by this optimization
}

/**
 * Writes via a temporary sibling file + rename so a crash or disk-full error never leaves a half-written map or PNG.
 * The data is on the disk before it replaces the old file, so a power cut leaves one of the two. Without `flush` the file
 * can be empty after a power cut: for the many files that are made again anyway.
 */
export function writeFileAtomic(targetPath: string, data: Uint8Array, flush = true): void {
  const tmp = `${targetPath}.${process.pid}.${Date.now()}.${Math.floor(Math.random() * 1e6)}.tmp`;
  try {
    fs.writeFileSync(tmp, data, { flush });
    fs.renameSync(tmp, targetPath);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }
}

/** Gives a finished file its name only when the name is free: a hard link is created atomically. From another drive the
 * file is first copied beside its place, and drives without links get an exclusive copy. The finished file stays. */
export function placeNew(file: string, target: string): boolean {
  /** False when this drive has no links or `from` lies on another one */
  const link = (from: string) => {
    try {
      fs.linkSync(from, target);
      return true;
    } catch (err) {
      if (['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS'].includes((err as NodeJS.ErrnoException).code ?? '')) return false;
      throw err;
    }
  };
  try {
    if (link(file)) return true;
    const part = `${target}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.copyFileSync(file, part, fs.constants.COPYFILE_EXCL);
      flushFile(part);
      if (!link(part)) fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL);
    } finally {
      fs.rmSync(part, { force: true });
    }
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  }
}

/** Puts a copied file on the disk for certain, before the original is replaced or removed. */
export function flushFile(file: string): void {
  const { mode } = fs.statSync(file);
  // Windows flushes only a file that is open for writing, and the copy of a read-only file is read-only too
  fs.chmodSync(file, mode | 0o200);
  const handle = fs.openSync(file, 'r+');
  try { fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
  fs.chmodSync(file, mode);
}

/**
 * Shared registry of files written by Studio (`_f`, `_o`, `_a`, and Map Editor saves).
 * Lets the UI distinguish an unchanged previous Studio output from an unrelated map file.
 */
export class GeneratedOutputRegistry {
  private cache: Record<string, GeneratedOutputRecord> | null = null;
  private flushTimer: NodeJS.Timeout | null = null;

  constructor(private readonly registryPath: string) {}

  private getMap(): Record<string, GeneratedOutputRecord> {
    if (this.cache) return this.cache;
    let parsed: Record<string, GeneratedOutputRecord> = {};
    try {
      const raw = JSON.parse(fs.readFileSync(this.registryPath, 'utf-8'));
      if (raw && typeof raw === 'object') parsed = raw;
    } catch {
      parsed = {};
    }
    for (const key of Object.keys(parsed)) {
      if (!fs.existsSync(key)) delete parsed[key];
    }
    this.cache = parsed;
    return parsed;
  }

  public flush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.cache) return;
    try {
      fs.mkdirSync(path.dirname(this.registryPath), { recursive: true });
      writeFileAtomic(this.registryPath, Buffer.from(JSON.stringify(this.cache, null, 1), 'utf-8'));
    } catch {
      // Registry is a convenience only
    }
  }

  public record(
    outputPath: string,
    bytes: Uint8Array,
    rec: Omit<GeneratedOutputRecord, 'crc32' | 'createdAt'>
  ): void {
    this.getMap()[diskPathKey(outputPath)] = {
      ...rec,
      crc32: soldatCrc32(bytes),
      createdAt: Date.now(),
    };
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => this.flush(), 1500);
      this.flushTimer.unref?.();
    }
  }

  public getRecord(outputPath: string): GeneratedOutputRecord | null {
    const rec = this.getMap()[diskPathKey(outputPath)];
    if (!rec) return null;
    try {
      return soldatCrc32(fs.readFileSync(outputPath)) === rec.crc32 ? rec : null;
    } catch {
      return null;
    }
  }
}
