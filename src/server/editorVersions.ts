/** The states a map file had before the editor saved over it, in `data/editor-versions`: ten for each file, 200 MB in all.
 *
 * Every map file has a folder of its own, named after the digest of its path, with `map.json` (the path) and one file for
 * each state: `KEPT-SAVED-CRC.pms`, when it was replaced, when it had been saved, and the checksum of its bytes. */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { soldatCrc32 } from '../shared/pmsParser';
import { diskPathKey } from './diskPath';
import { t } from './i18n';
import { WorkshopError, writeFileAtomic } from './safeFileWriter';

const NAME = /^(\d+)-(\d+)-([0-9a-f]+)\.pms$/;
const ID = /^([0-9a-f]{20})-(\d+)$/;
const MAP = 'map.json';

export interface KeptVersion {
  id: string;
  /** Where its bytes lie */
  path: string;
  keptAt: number;
  savedAt: number;
  crc32: number;
}

export class EditorVersions {
  constructor(private readonly folder: string, private readonly limit = { perMap: 10, bytes: 200 * 1024 * 1024 }) {}

  private dirOf(file: string): string {
    return path.join(this.folder, createHash('sha256').update(diskPathKey(file)).digest('hex').slice(0, 20));
  }

  /** The newest first */
  private in(dir: string): KeptVersion[] {
    let names: string[] = [];
    try { names = fs.readdirSync(dir); } catch { /* Nothing kept yet */ }
    return names.flatMap((name) => {
      const [, kept, saved, crc] = NAME.exec(name) ?? [];
      return crc ? [{ id: `${path.basename(dir)}-${kept}`, path: path.join(dir, name), keptAt: Number(kept), savedAt: Number(saved), crc32: parseInt(crc, 16) }] : [];
    }).sort((a, b) => b.keptAt - a.keptAt);
  }

  public of(file: string): KeptVersion[] {
    return this.in(this.dirOf(file));
  }

  /** Keeps the bytes `file` has at the moment. A state that is kept already moves to the front instead. */
  public keep(file: string, bytes: Uint8Array, savedAt: number): void {
    const dir = this.dirOf(file), known = this.in(dir), crc32 = soldatCrc32(bytes);
    const keptAt = Math.max(Date.now(), (known[0]?.keptAt ?? 0) + 1);
    const target = path.join(dir, `${keptAt}-${Math.round(savedAt)}-${(crc32 >>> 0).toString(16)}.pms`);
    const same = known.find((version) => version.crc32 === crc32 >>> 0 && Buffer.compare(fs.readFileSync(version.path), bytes) === 0);
    if (same) fs.renameSync(same.path, target);
    else {
      fs.mkdirSync(dir, { recursive: true });
      writeFileAtomic(path.join(dir, MAP), Buffer.from(JSON.stringify({ file })));
      writeFileAtomic(target, bytes);
    }
    for (const old of this.in(dir).slice(this.limit.perMap)) fs.rmSync(old.path, { force: true });
    this.tidy(target);
  }

  /** Over the limit for all maps the state that was replaced first goes first, never the one kept just now. */
  private tidy(newest: string): void {
    const dirs = fs.readdirSync(this.folder).map((name) => path.join(this.folder, name));
    const all = dirs.flatMap((dir) => this.in(dir)).map((version) => ({ ...version, size: fs.statSync(version.path).size }));
    let room = this.limit.bytes - all.reduce((sum, { size }) => sum + size, 0);
    for (const old of all.sort((a, b) => a.keptAt - b.keptAt)) {
      if (room >= 0) break;
      if (old.path === newest) continue;
      fs.rmSync(old.path, { force: true });
      room += old.size;
    }
    for (const dir of dirs) if (!this.in(dir).length) fs.rmSync(dir, { recursive: true, force: true });
  }

  /** One kept state with its bytes and the map file it belongs to */
  public open(id: string): KeptVersion & { file: string; bytes: Buffer } {
    const dir = path.join(this.folder, ID.exec(id)?.[1] ?? 'none'), version = this.in(dir).find((kept) => kept.id === id);
    try {
      return { ...version!, file: JSON.parse(fs.readFileSync(path.join(dir, MAP), 'utf-8')).file, bytes: fs.readFileSync(version!.path) };
    } catch {
      throw new WorkshopError(t('This earlier save is not kept any more.'), 404);
    }
  }

  /** A map file has another name: its earlier states go with it. */
  public renamed(from: string, to: string): void {
    const old = this.dirOf(from), dir = this.dirOf(to), versions = this.in(old);
    if (!versions.length) return;
    fs.mkdirSync(dir, { recursive: true });
    writeFileAtomic(path.join(dir, MAP), Buffer.from(JSON.stringify({ file: to })));
    if (dir === old) return;
    for (const version of versions) fs.renameSync(version.path, path.join(dir, path.basename(version.path)));
    fs.rmSync(old, { recursive: true, force: true });
    for (const extra of this.in(dir).slice(this.limit.perMap)) fs.rmSync(extra.path, { force: true });
  }
}
