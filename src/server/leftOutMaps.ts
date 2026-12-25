import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { MapIndexEntry } from '../shared/apiTypes';
import type { LeftOutReason } from '../shared/archiveCleanerTypes';
import type { TrainingLabel } from '../shared/trainingLabels';
import { parsePmsSummary, soldatCrc32, type PmsSummaryData } from '../shared/pmsParser';
import { auditKey, fileOfKey } from './climbCollections';
import { readJsonStoreFile } from './jsonStoreFile';
import { writeFileAtomic } from './safeFileWriter';
import type { Excluded } from './trainingStore';

type Counts = Pick<PmsSummaryData, 'polygonCount' | 'activePropCount' | 'activeColliderCount' | 'activeSpawnCount'>;
const shapeOf = (map: Counts) => [map.polygonCount, map.activePropCount, map.activeColliderCount, map.activeSpawnCount].join('/');

/**
 * What a map is apart from its file names: terrain, placed scenery, colliders, starts and kits. Clean archive
 * changes none of it, so a map is recognised in an old package as well as after the cleaning. The counts stand in
 * front, so most maps can be told apart without reading their files. `map` has to be parsed with
 * inspectSectorReferences, which gives the offsets.
 */
export function mapContentKey(bytes: Uint8Array, map: PmsSummaryData): string {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), hash = createHash('sha256');
  hash.update(data.subarray(92, 92 + map.polygonCount * 121));
  let at = map.gameplayOffsets!.props;
  for (let i = 0; i < map.propCount; i++, at += 44) {
    const style = data.readUInt16LE(at + 2);
    // Style and size of a placement are left out: they change when unused definitions go or a size is repaired.
    if (data[at] && data[at + 40] <= 2 && style > 0 && style <= map.scenery.length)
      hash.update(data.subarray(at + 12, at + 33)).update(data.subarray(at + 36, at + 41));
  }
  at += 4 + map.scenery.length * 55;
  for (const count of [map.colliderCount, map.spawnCount]) {
    at += 4;
    for (let i = 0; i < count; i++, at += 16) if (data[at]) hash.update(data.subarray(at + 4, at + 16));
  }
  return shapeOf(map) + ' ' + hash.digest('hex');
}

/** The keys of a map file: `file` is the key exclusions use (size and checksum), `content` survives a cleaning, `ground`
 * is PmsSummaryData.ground, empty without polygons */
export interface MapKeys { file: string; content?: string; ground?: string }
/** A deleted map with its place in the backups; the file may have been emptied from there since */
export interface RemovedMap extends MapKeys { path: string }

function keysOf(bytes: Buffer): MapKeys {
  const file = auditKey({ crc32: soldatCrc32(bytes), fileSize: bytes.length });
  try {
    const map = parsePmsSummary(bytes, { inspectSectorReferences: true });
    return { file, content: mapContentKey(bytes, map), ground: map.ground ?? '' };
  } catch {
    return { file }; // damaged
  }
}

/**
 * Every map deleted in the program, read from the backups of the deletions and kept in a list of its own, so that
 * the maps are still known when the backups have been emptied. A map that came back is recognised by the library.
 */
export class RemovedMaps {
  private last: Promise<unknown> = Promise.resolve();

  constructor(private readonly file: string, private readonly backupsRoot: string) {}

  /** Adds the deletions made since the last call and returns all of them */
  public list(): Promise<RemovedMap[]> {
    const next = this.last.then(() => this.update());
    this.last = next.catch(() => undefined);
    return next;
  }

  private async update(): Promise<RemovedMap[]> {
    const stored = readJsonStoreFile(this.file) as { maps?: Record<string, MapKeys> } | null;
    const maps = stored?.maps ?? {};
    let added = false;
    const folders = await fs.promises.readdir(this.backupsRoot).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return [];
      throw err;
    });
    for (const folder of folders) {
      if (!folder.startsWith('deleted-maps-')) continue;
      for (const name of await fs.promises.readdir(path.join(this.backupsRoot, folder), { recursive: true })) {
        const id = folder + '/' + name.replaceAll('\\', '/');
        // A file without these keys can have been read while it was still being copied from another drive.
        if (!/\.pms$/i.test(name) || maps[id]?.ground !== undefined) continue;
        let bytes: Buffer;
        try {
          bytes = await fs.promises.readFile(path.join(this.backupsRoot, folder, name));
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue; // restored meanwhile
          throw err;
        }
        const keys = keysOf(bytes);
        if (maps[id]?.file === keys.file && keys.ground === undefined) continue;
        maps[id] = keys;
        added = true;
      }
    }
    if (added) writeFileAtomic(this.file, Buffer.from(JSON.stringify({ version: 1, maps })));
    return Object.entries(maps).map(([id, keys]) => ({ ...keys, path: path.join(this.backupsRoot, id) }));
  }
}

/** Maps with the ground of an excluded map that the owner has neither excluded nor rated nor put into a category: most
 * likely he does not know that they are still there. A file he judged under another name is not among them, because an
 * exclusion holds for the file. `removed`: most excluded maps were deleted afterwards. */
export function copiesOfExcluded<T extends MapIndexEntry>(entries: readonly T[], labels: ReadonlyMap<string, TrainingLabel>, excluded: Excluded, removed: readonly MapKeys[]): T[] {
  const grounds = new Set(entries.filter(excluded).map((entry) => entry.ground));
  for (const map of removed) if (excluded(fileOfKey(map.file))) grounds.add(map.ground);
  const judged = new Set(entries.filter((entry) => labels.has(entry.id)).map(auditKey));
  return entries.filter((entry) => entry.ground && grounds.has(entry.ground) && !excluded(entry) && !judged.has(auditKey(entry)));
}

/** What a worker needs to tell which maps of an archive the user removed or excluded; plain data for a message */
export interface LeftOutRequest {
  excluded: string[];
  removed: MapKeys[];
  /** Maps of the library that can have the content of a removed or an excluded one */
  library: { path: string; excluded: boolean }[];
}

/** `excluded`: file keys of the excluded maps, those that left the library included */
export function leftOutRequest(entries: readonly MapIndexEntry[], excluded: ReadonlySet<string>, removed: readonly MapKeys[]): LeftOutRequest {
  const present = new Set(entries.map(auditKey));
  const shapes = new Set(removed.flatMap((map) => map.content?.split(' ', 1) ?? []));
  for (const entry of entries) if (excluded.has(auditKey(entry))) shapes.add(shapeOf(entry));
  return {
    excluded: [...excluded],
    // A file that is back in the library was restored.
    removed: removed.map((map) => (present.has(map.file) ? { ...map, file: '' } : map)),
    library: entries.filter((entry) => shapes.has(shapeOf(entry)))
      .map((entry) => ({ path: entry.fullPath, excluded: excluded.has(auditKey(entry)) })),
  };
}

/** Written by an analysis on request of excluded maps: pairs of file keys, the excluded map and the new file it becomes */
export const EXCLUDED_COPIES = 'excluded-copies.json';

/** Reasons by file key and by content key; `excluded` gives for both kinds of keys the file key of the excluded map */
export interface LeftOutMaps { files: Map<string, LeftOutReason>; contents: Map<string, LeftOutReason>; excluded: Map<string, string> }

/**
 * A map is left out when it is the very file the user removed or excluded, or has the content of one and no map
 * with this content stays in the library: many deletions are copies of a map that was kept on purpose.
 */
export async function resolveLeftOut(request: LeftOutRequest): Promise<LeftOutMaps> {
  const files = new Map<string, LeftOutReason>(), contents = new Map<string, LeftOutReason>(), kept = new Set<string>();
  const excluded = new Map(request.excluded.map((file) => [file, file]));
  for (const map of request.removed) {
    if (map.file) files.set(map.file, 'removed');
    if (map.content) contents.set(map.content, 'removed');
  }
  for (const key of request.excluded) files.set(key, 'excluded');
  for (const map of request.library) {
    let keys: MapKeys | undefined;
    try {
      keys = keysOf(await fs.promises.readFile(map.path));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    if (!keys?.content) continue;
    if (map.excluded) {
      contents.set(keys.content, 'excluded');
      excluded.set(keys.content, keys.file);
    } else kept.add(keys.content);
  }
  for (const content of kept) {
    contents.delete(content);
    excluded.delete(content);
  }
  return { files, contents, excluded };
}
