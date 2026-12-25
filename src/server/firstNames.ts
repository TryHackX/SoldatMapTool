/** The names maps had before a clean archive cut them and put a piece of a checksum behind them, in `data/first-names.json`.
 * A map is known by its content (auditKey), so its first name is found again whatever the file is called now. */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileNameFrom, mapFileNameProblem } from '../shared/mapFileName';
import { hasRandomEnding } from '../shared/mapNames';
import { soldatCrc32 } from '../shared/pmsParser';
import type { ArchiveCleanMap, ArchiveCleanPlan } from './archiveCleaner';
import { auditKey } from './climbCollections';
import { readJsonStoreFile } from './jsonStoreFile';
import { writeFileAtomic } from './safeFileWriter';

/** The first names a clean archive knows, beside its plan: by the keys of the files it writes */
export const FIRST_NAMES = 'first-names.json';

/** The names the maps of a clean archive had in its sources, by the SHA-256 of the file that is written. Of several files
 * that become the same one the row that is `ready` decides. */
export function namesInSources(maps: readonly ArchiveCleanMap[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const { source, status, output, outputSha256 } of maps) {
    const name = path.posix.basename(source).replace(/\.pms$/i, '');
    if (output && outputSha256 && !hasRandomEnding(name) && (status === 'ready' || !names.has(outputSha256))) names.set(outputSha256, name);
  }
  return names;
}

function isFinished(job: string): boolean {
  try { return JSON.parse(fs.readFileSync(job, 'utf8')).status === 'complete'; }
  catch { return false; }
}

/** Nothing or only a prefix is left of a name like `ctf_~~~!` */
const SAYS_NOTHING = /^(?:[a-z]+_)?_*$/i;

export class FirstNames {
  constructor(private readonly file: string) {}

  /** The first names as a file can have them, by the content of the map */
  public all(): Map<string, string> {
    return new Map(Object.entries(this.read()).map(([key, name]): [string, string] => [key, fileNameFrom(name)]).filter(([, name]) => !SAYS_NOTHING.test(name) && !mapFileNameProblem(name)));
  }

  public add(names: Record<string, string>): void {
    const known = this.read();
    if (Object.entries(names).every(([key, name]) => known[key] === name)) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileAtomic(this.file, Buffer.from(JSON.stringify({ version: 1, names: { ...known, ...names } })));
  }

  /** Takes over what the finished clean archives in the folder `cache` know. A plan without a list of first names has only the
   * SHA-256 of its files: the maps `files` are read for it, and the list is put beside the plan, so that this happens once.
   * While not all maps are there (`complete`) or one cannot be read, there is no list, and the next start looks again. */
  public async learn(cache: string, files: () => Promise<string[]>, complete = true): Promise<void> {
    let unread: unknown;
    const ids = await fs.promises.readdir(cache).catch((err: NodeJS.ErrnoException) => { if (err.code === 'ENOENT') return []; throw err; });
    for (const id of ids) {
      const work = path.join(cache, id, 'work'), list = path.join(work, FIRST_NAMES), plan = path.join(work, 'plan.json');
      if (!fs.existsSync(plan) || !isFinished(path.join(cache, id, 'job.json'))) continue;
      if (fs.existsSync(list)) {
        this.add(JSON.parse(fs.readFileSync(list, 'utf8')));
        continue;
      }
      const names = namesInSources((JSON.parse(await fs.promises.readFile(plan, 'utf8')) as ArchiveCleanPlan).maps), found: Record<string, string> = {};
      for (const file of await files()) {
        const bytes = await fs.promises.readFile(file).catch((err: NodeJS.ErrnoException) => { if (err.code !== 'ENOENT') unread = err; return undefined; });
        const name = bytes && names.get(createHash('sha256').update(bytes).digest('hex'));
        if (name) found[auditKey({ crc32: soldatCrc32(bytes), fileSize: bytes.length })] = name;
      }
      this.add(found);
      if (complete && !unread) writeFileAtomic(list, Buffer.from(JSON.stringify(found)));
      console.log(`[Soldat Map Studio] First names of maps from the clean archive ${id}: ${Object.keys(found).length}`);
    }
    if (unread) throw unread;
  }

  private read(): Record<string, string> {
    const names = (readJsonStoreFile(this.file) as { names?: unknown } | null)?.names;
    return names && typeof names === 'object' ? Object.fromEntries(Object.entries(names).filter(([, name]) => typeof name === 'string')) : {};
  }
}
