/** Map files that take another name, because they are renamed or come back from the backups, and all that belongs to a map by
 * its name: rating, category and exclusion, correction, favourite mark, tags and its lines in the saved lists. */
import fs from 'node:fs';
import path from 'node:path';
import type { FoundMap, MapIndexEntry, RenamedMap } from '../shared/apiTypes';
import { mapFileStem } from '../shared/mapFileName';
import { soldatCrc32 } from '../shared/pmsParser';
import type { BackedUpMaps } from './backedUpMaps';
import { auditKey } from './climbCollections';
import { t } from './i18n';
import { readJsonStoreFile } from './jsonStoreFile';
import type { RemovedMap } from './leftOutMaps';
import { LibraryError, renameMapFile, undoMapRename } from './libraryTools';
import { writeFileAtomic } from './safeFileWriter';
import { renameInLists, type ListRename } from './savedRatingLists';
import type { SoldatMapScanner } from './soldatScanner';
import { recordFile } from './trainingCheckpoint';
import { asideId, hasRecord, isMapId, mapTrainingKeys, missingRatings, recordsAside, takeNames, type NamedMap } from './trainingStore';
import type { UserDataStore } from './userDataStore';

export interface MapNamesOptions {
  scanner: SoldatMapScanner;
  userData: Pick<UserDataStore, 'get' | 'move' | 'update' | 'entriesList'>;
  generatorDir: string;
  backupsDir: string;
  backedUp: BackedUpMaps;
  /** Every map deleted so far, with its file in the backups */
  removedMaps?: () => Promise<RemovedMap[]>;
  /** Called when a file has its new name, for what is kept by the path */
  onRenamed?: (from: string, to: string) => void;
}

/** The map that is being renamed. When the computer stops between the file and its records, the next start finds it here.
 * `record` and `marks` say what there was under the old name: what is gone from there has already followed. `lists`: the
 * saved lists follow as well. */
interface Intent { file: string; map: NamedMap; from: string; name: string; record: boolean; marks: boolean; lists: boolean }

export class MapNames {
  private readonly intentFile: string;
  /** Maps renamed outside the program that found their ratings again, until he has read of them */
  public found: FoundMap[] = [];

  constructor(private readonly options: MapNamesOptions) {
    this.intentFile = path.join(options.generatorDir, 'renamed-map.json');
  }

  /** Renames the file of a map with all that belongs to it, or leaves everything as it was. The index knows of it after the
   * next scan. `left` are the maps the caller has just moved away: one of them may have had the new name. With `lists` false
   * the saved lists stay as they are. */
  public async rename(mapId: string, rawName: unknown, left: readonly MapIndexEntry[] = [], lists = true): Promise<RenamedMap & { old: string; crc32: number; lists: ListRename[] }> {
    const { scanner, userData, generatorDir, backupsDir } = this.options, entry = scanner.getMapEntry(mapId);
    if (!entry) throw new LibraryError(t('This map is no longer in the library. Search again.'), 409);
    // The note of an earlier one that could not be finished would be written over
    this.finish();
    const { crc32, fileSize, baseName } = entry, ext = path.extname(entry.fullPath);
    const id = scanner.mapIdAt(path.join(path.dirname(entry.fullPath), mapFileStem(String(rawName ?? '')) + ext)) ?? mapId;
    // The lists hold plain names: while another map still has the old one, it may be the one that is meant
    const alone = !scanner.getAllEntries().some((e) => e.id !== mapId && e.baseName.toLowerCase() === baseName.toLowerCase());
    const map: NamedMap = { id, was: mapId, crc32, fileSize, left: await this.lastUnder(id, left) };
    let paths: { from: string; to: string }, intent: Intent;
    try {
      paths = await renameMapFile(scanner, mapId, rawName, backupsDir, ({ to }) => {
        intent = { file: to, map, from: baseName, name: path.basename(to, ext), record: hasRecord(generatorDir, mapId), marks: !!userData.get(mapId), lists: lists && alone };
        fs.mkdirSync(generatorDir, { recursive: true });
        writeFileAtomic(this.intentFile, Buffer.from(JSON.stringify(intent)));
      });
    } catch (err) {
      this.forget();
      throw err;
    }
    let changed: ListRename[];
    try {
      changed = this.follow(intent!);
    } catch (err) {
      try {
        await undoMapRename(paths, backupsDir);
      } catch (undoErr) {
        console.error(`[Soldat Map Studio] ${paths.to} was renamed, its records were not moved and the old name could not be restored:`, err, undoErr);
        await scanner.scanAsync(false);
        throw new LibraryError(t('The map is now named {name}, but its category and rating stayed with the old name and the old name could not be restored. Rename it back to {old} yourself.',
          { name: path.basename(paths.to), old: path.basename(paths.from) }), 500);
      }
      this.forget();
      throw new LibraryError(t('The map was not renamed, because its category and rating could not be moved with it: {reason}', { reason: err instanceof Error ? err.message : String(err) }), 409);
    }
    this.forget();
    this.options.onRenamed?.(paths.from, paths.to);
    console.log(`[Soldat Map Studio] Renamed map ${paths.from} -> ${paths.to}`);
    return { from: mapId, id, name: intent!.name, file: paths.to, old: baseName, crc32, lists: changed };
  }

  /** Finishes a renaming that was cut off before the records could follow. It throws while the ratings cannot be read. */
  public finish(): void {
    const intent = readJsonStoreFile(this.intentFile) as Intent | null;
    if (!intent) return;
    const { file, map } = intent, { scanner } = this.options;
    let done = false;
    if (fs.existsSync(file) && scanner.mapIdOf(file) === map.id) {
      const bytes = fs.readFileSync(file);
      if (soldatCrc32(bytes) === map.crc32 && bytes.length === map.fileSize) {
        this.follow(intent);
        done = true;
      }
    }
    this.forget();
    if (done) this.options.onRenamed?.(path.join(path.dirname(file), intent.from + path.extname(file)), file);
  }

  /** What the owner said of maps that are in the library again applies to them again: of `restored`, which have just come
   * back, and of those he put back by hand or whose records could not follow then. Call it after the scan that found them. */
  public async returned(restored: ReadonlyArray<{ id: string; was: string }> = []): Promise<void> {
    const { scanner, userData, generatorDir, removedMaps } = this.options, find = (id: string) => scanner.getMapEntry(id);
    const maps = restored.flatMap(({ id, was }): NamedMap[] => {
      const map = find(id);
      return map ? [{ id, was, crc32: map.crc32, fileSize: map.fileSize, back: true }] : [];
    });
    const deleted = async () => await removedMaps?.() ?? [];
    for (const map of maps) this.marksReturn(map, [asideId(map.was, auditKey(map)), asideId(map.was)].find((id) => userData.get(id)), userData.get(map.id) ? await deleted() : []);
    // Marks say nothing of their file: those a map has under its own id never pass for the ones that wait
    const marked = Object.fromEntries(userData.entriesList().map(([id]) => [id, '[0,0]']));
    for (const map of recordsAside(marked, scanner.getAllEntries())) this.marksReturn(map, asideId(map.was, auditKey(map)), userData.get(map.id) ? await deleted() : []);
    const keys = mapTrainingKeys(generatorDir), listed = new Set(maps.map(({ id }) => id));
    const all = [...maps, ...recordsAside(keys, scanner.getAllEntries()).filter(({ id }) => !listed.has(id))];
    const doubtful = all.some((map) => Object.hasOwn(keys, map.id) && recordFile(keys[map.id]).key !== auditKey(map));
    takeNames(generatorDir, all, new Set((doubtful ? await deleted() : []).map(({ file }) => file)));
  }

  /** Maps that got another name outside the program: what he said of a map that is gone goes to the one map of the library that is
   * the same file and of which he said nothing. A map deleted in the program is none of these, and with two such files nobody
   * knows which one it is. Call it after a scan; when that could not read every folder, a map that is not there need not be gone. */
  public async renamedOutside(): Promise<void> {
    const { scanner, userData, generatorDir, removedMaps, onRenamed } = this.options;
    if (!scanner.isIndexReady() || scanner.getScanStatus().unavailableSources.length || missingRatings(generatorDir)) return;
    const keys = mapTrainingKeys(generatorDir), gone = new Map<string, string[]>(), free = new Map<string, MapIndexEntry[]>();
    const add = <T>(to: Map<string, T[]>, key: string, value: T) => to.set(key, [...to.get(key) ?? [], value]);
    const library = scanner.getAllEntries();
    for (const map of library) if (!Object.hasOwn(keys, map.id)) add(free, auditKey(map), map);
    for (const id of Object.keys(keys)) {
      const { key } = recordFile(keys[id]);
      const place = free.has(key) && isMapId(id) && !scanner.getMapEntry(id) && scanner.placeOf(id);
      // On Windows a name with other letter case still leads to the file
      if (place && (!fs.existsSync(place) || scanner.mapIdOf(place) !== id)) add(gone, key, id);
    }
    const pairs = [...free].flatMap(([key, maps]) => maps.length === 1 && gone.get(key)?.length === 1 ? [{ key, was: gone.get(key)![0], map: maps[0] }] : []);
    if (!pairs.length) return;
    const removed = await removedMaps?.() ?? [], taken = new Set(library.map(({ baseName }) => baseName.toLowerCase()));
    // While the deleted maps were read he may have rated the map, or renamed or deleted it
    const now = mapTrainingKeys(generatorDir);
    const found = pairs.filter(({ key, was, map }) => !Object.hasOwn(now, map.id) && Object.hasOwn(now, was) && scanner.getMapEntry(map.id) && !this.wasRemoved(was, key, removed));
    for (const { was, map } of found) {
      const marks = userData.get(was);
      if (!marks) continue;
      userData.update(map.id, { ...(marks.favorite && { favorite: true }), addTags: marks.tags });
      userData.update(was, { favorite: false, tags: [] });
    }
    // Last, because a map without its record is not looked for again
    takeNames(generatorDir, found.map(({ was, map: { id, crc32, fileSize } }) => ({ id, was, crc32, fileSize })));
    for (const { was, map } of found) {
      const old = was.split(/[/:]/).at(-1)!;
      this.found.push({ old, name: map.baseName });
      // The lists hold plain names: another map that has the old one may be meant
      if (!taken.has(old.toLowerCase())) {
        try { renameInLists(generatorDir, { id: was, name: old }, { id: map.id, name: map.baseName }); }
        catch (err) { console.error('[Soldat Map Studio] The saved lists still name a renamed map as before:', err); }
      }
      onRenamed?.(scanner.placeOf(was)!, map.fullPath);
    }
    if (found.length) console.log(`[Soldat Map Studio] Renamed outside the program, ratings found again: ${found.map(({ was, map }) => `${was} -> ${map.id}`).join(', ')}`);
  }

  /** Whether the program itself moved this file of the map with this id to the backups, and has not put it back since */
  private wasRemoved(id: string, key: string, removed: readonly RemovedMap[]): boolean {
    const { scanner, backupsDir, backedUp } = this.options, idAt = (place?: string) => place && scanner.mapIdAt(place);
    return removed.some((map) => map.file === key && !map.back && idAt(backedUp.placeOf(path.relative(backupsDir, map.path).replaceAll('\\', '/'))) === id) ||
      backedUp.duplicatesMoved().some((place) => idAt(place) === id);
  }

  /** The favourite mark and the tags that wait under `from` go to their map. Those under its id are put aside when a map that
   * was deleted after it left them there; otherwise the map keeps them as well. `removed` are all deleted maps. */
  private marksReturn(map: NamedMap, from: string | undefined, removed: readonly RemovedMap[]): void {
    const { userData } = this.options, key = auditKey(map), last = this.lastDeleted(map.id, removed);
    if (last && last !== key && removed.some(({ file }) => file === key)) userData.move(from ?? '', map.id, asideId(map.id, last));
    else if (from) {
      const { favorite, tags } = userData.get(from)!;
      userData.update(map.id, { ...(favorite && { favorite }), addTags: tags });
      userData.update(from, { favorite: false, tags: [] });
    }
  }

  /** The opposite: of `maps`, which lie in the backups again (`id` is the one each had in the library last, `was` the one from
   * before it came back), the words of the owner wait there under `was`, or beside it when another map has that name. */
  public wentBack(maps: ReadonlyArray<Pick<MapIndexEntry, 'id' | 'crc32' | 'fileSize'> & { was: string }>): void {
    const { scanner, userData, generatorDir } = this.options;
    const moving = maps.flatMap(({ id, was, crc32, fileSize }): NamedMap[] => {
      const free = !scanner.getMapEntry(was) && !userData.get(was) && !hasRecord(generatorDir, was);
      return id === was ? [] : [{ id: free ? was : asideId(was, auditKey({ crc32, fileSize })), was: id, crc32, fileSize, back: true }];
    });
    for (const { id, was } of moving) if (userData.get(was) && !scanner.getMapEntry(was)) userData.move(was, id, asideId(id));
    takeNames(generatorDir, moving);
  }

  /** The records follow the file. Marks and tags go first: they can be taken back when the ratings cannot follow. */
  private follow({ map, from, name, record, marks, lists }: Intent): ListRename[] {
    const { userData, generatorDir } = this.options;
    const undo = marks && !userData.get(map.was) ? undefined : userData.move(map.was, map.id, asideId(map.id, map.left));
    try {
      if (!record || hasRecord(generatorDir, map.was)) takeNames(generatorDir, [map]);
    } catch (err) {
      undo?.();
      throw err;
    }
    if (!lists) return [];
    try {
      return renameInLists(generatorDir, { id: map.was, name: from }, { id: map.id, name });
    } catch (err) {
      console.error('[Soldat Map Studio] The saved lists still name the renamed map as before:', err);
      return [];
    }
  }

  /** The key of the file that had this place last, asked for only when the owner said something of a map with this id */
  private async lastUnder(id: string, left: readonly MapIndexEntry[]): Promise<string | undefined> {
    const { userData, generatorDir, removedMaps } = this.options;
    const gone = left.find((map) => map.id === id);
    if (gone) return auditKey(gone);
    if (!userData.get(id) && !hasRecord(generatorDir, id)) return undefined;
    return this.lastDeleted(id, await removedMaps?.() ?? []);
  }

  /** The key of the map that was deleted last under this id */
  public lastDeleted(id: string, removed: readonly RemovedMap[]): string | undefined {
    const { scanner, backupsDir, backedUp } = this.options, name = id.split(/[/:]/).at(-1)!.toLowerCase();
    return removed.findLast((map) => path.basename(map.path, path.extname(map.path)).toLowerCase() === name &&
      scanner.mapIdAt(backedUp.placeOf(path.relative(backupsDir, map.path).replaceAll('\\', '/')) ?? '') === id)?.file;
  }

  private forget(): void {
    fs.rmSync(this.intentFile, { force: true });
  }
}
