import fs from 'node:fs';
import path from 'node:path';
import type { LibraryRestoreResult, MapIndexEntry } from '../shared/apiTypes';
import { LONGEST_SERVER_NAME } from '../shared/mapNames';
import { errorText } from './apiErrors';
import { listInBackup } from './backupFolder';
import { t } from './i18n';
import { LibraryError, moveFile } from './libraryTools';
import type { SoldatMapScanner } from './soldatScanner';

/** Folders of the backups that hold map files moved out of the library */
const FOLDER = /^(deleted-maps|duplicates)-[^/\\]+$/;

/** A name with a number behind it, short enough for the servers */
export function numberedName(name: string, n: number): string {
  const end = '_' + n;
  return name.slice(0, LONGEST_SERVER_NAME - end.length) + end;
}

/** The place itself, or while another file is there the next one with a number */
export function freePlace(place: string): string {
  const ext = path.extname(place), stem = path.basename(place, ext);
  let free = place;
  for (let n = 2; fs.existsSync(free); n++) free = path.join(path.dirname(place), numberedName(stem, n) + ext);
  return free;
}

export interface RestoredMap { id: string; name: string; was: string; file: string }

/**
 * Maps that were moved to data/backups. Each is called by its path there with forward slashes, such as
 * `deleted-maps-2026-12-20-12-06-39/Soldat (main)/ctf_x.pms`. No map of the library has such an id: in the game folder
 * an id has no slash, and in any other folder it starts with the id of the source and a colon.
 */
export class BackedUpMaps {
  /** The lists of the folders as they were read last: hundreds of them, which hardly ever change */
  private readonly lists = new Map<string, { stamp: string; files: string[]; places: Map<string, string> }>();

  constructor(private readonly scanner: SoldatMapScanner, private readonly backupsDir: string) {}

  /** The file behind such a name, whether it is still there or not; nothing for any other text */
  public fileOf(id: string): string | undefined {
    const parts = id.split('/');
    if (parts.length < 2 || !FOLDER.test(parts[0]) || !/\.pms$/i.test(id) || parts.some((part) => /^\.*$|[\\:]/.test(part))) return undefined;
    return path.join(this.backupsDir, ...parts);
  }

  /** Where the file came from; nothing when neither the list in its folder nor its place in there says so */
  public placeOf(id: string): string | undefined {
    const [folder] = id.split('/');
    return this.placesIn(folder).get(id) ?? this.placeByFolder(id);
  }

  /** The maps in a folder of the backups */
  public inFolder(folder: string): string[] {
    if (!FOLDER.test(folder)) return [];
    try {
      return fs.readdirSync(path.join(this.backupsDir, folder), { recursive: true })
        .map((name) => `${folder}/${String(name).replaceAll('\\', '/')}`).filter((id) => /\.pms$/i.test(id));
    } catch {
      return [];
    }
  }

  /** The original places as the list in the folder gives them. Every language names that file its own way, and the
   * program may have been moved since, so of the copy only the path within the folder counts. */
  public placesIn(folder: string): ReadonlyMap<string, string> {
    const places = new Map<string, string>(), dir = path.join(this.backupsDir, folder), known = this.lists.get(folder);
    const stampOf = (files: string[]) => [dir, ...files].map((file) => { const { size, mtimeMs } = fs.statSync(path.resolve(dir, file)); return size + '/' + mtimeMs; }).join();
    let files: string[], stamp: string;
    try {
      if (known && stampOf(known.files) === known.stamp) return known.places;
      files = fs.readdirSync(dir).filter((name) => /\.txt$/i.test(name));
      stamp = stampOf(files);
    } catch {
      return places;
    }
    for (const list of files) {
      for (const line of fs.readFileSync(path.join(dir, list), 'utf-8').split(/\r?\n/)) {
        const [from, copy] = line.split('\t'), parts = copy?.split(/[\\/]/) ?? [], at = parts.lastIndexOf(folder);
        if (at >= 0 && path.isAbsolute(from) && /\.pms$/i.test(from)) places.set(parts.slice(at).join('/'), from);
      }
    }
    this.lists.set(folder, { stamp, files, places });
    return places;
  }

  /** Where the maps came from that lie in the backups as exact copies of others */
  public duplicatesMoved(): string[] {
    const folders = fs.existsSync(this.backupsDir) ? fs.readdirSync(this.backupsDir).filter((name) => name.startsWith('duplicates-')) : [];
    return folders.flatMap((folder) => [...this.placesIn(folder)].flatMap(([id, place]) => fs.existsSync(this.fileOf(id) ?? '') ? [place] : []));
  }

  /** A file without a line in the list lies in a folder named after its map source */
  private placeByFolder(id: string): string | undefined {
    const [, label, ...rest] = id.split('/');
    const dir = rest.length ? this.scanner.mapFolderNamed(label) : undefined;
    return dir && path.join(dir, ...rest);
  }

  /** A map of the library by its id, or one of the backups by its path, which then stands as it would in its old place */
  public find(id: string): { entry: MapIndexEntry; file: string } | undefined {
    const known = this.scanner.getMapEntry(id);
    if (known) return { entry: known, file: known.fullPath };
    const file = this.fileOf(id);
    if (!file || !fs.existsSync(file)) return undefined;
    return { file, entry: this.scanner.describeAt(this.placeOf(id) ?? path.basename(file), file) };
  }

  /** The name of the small picture of a map in the backups: the one it had in the library, while its artwork is the same */
  public thumbnailKey(id: string, hexCrc: string): string | null {
    const file = this.fileOf(id);
    return file && fs.existsSync(file) ? this.scanner.thumbnailKeyAt(hexCrc, this.placeOf(id) ?? path.basename(file), file) : null;
  }

  /** Puts maps back where they came from; their ids in the library are known after the next scan. Whatever has taken the
   * place of one stays: that map then stays in the backups, or with `freeName` gets the name with the next free number.
   * `was` is the id a map had when it was deleted, `file` its place in the backups. */
  public async restore(ids: string[], freeName = false): Promise<{ restored: RestoredMap[]; failed: LibraryRestoreResult['failed'] }> {
    const restored: RestoredMap[] = [], failed: LibraryRestoreResult['failed'] = [], emptied = new Set<string>();
    const places = new Map([...new Set(ids.map((id) => id.split('/')[0]))].flatMap((folder) => [...this.placesIn(folder)]));
    for (const id of new Set(ids)) {
      const file = this.fileOf(id), name = path.posix.basename(id);
      try {
        if (!file || !fs.existsSync(file)) throw new LibraryError(t('The file is no longer in the backups.'));
        const first = places.get(id) ?? this.placeByFolder(id), place = first && freeName ? freePlace(first) : first;
        if (!place) throw new LibraryError(t('Nothing says where this map came from. Copy it from {folder} yourself.', { folder: path.dirname(file) }));
        const mapId = this.scanner.mapIdAt(place), was = this.scanner.mapIdAt(first!);
        if (!mapId || !was) throw new LibraryError(t('It came from {folder}, which is not one of your map folders any more.', { folder: path.dirname(place) }));
        if (fs.existsSync(place)) throw new LibraryError(t('A file named {name} already exists in this folder.', { name: path.basename(place) }));
        await moveFile(file, place);
        // A folder on the way may have other letter case by now than in the list
        restored.push({ id: this.scanner.mapIdOf(place) ?? mapId, name: path.basename(place, path.extname(place)), was, file: id });
        emptied.add(id.split('/')[0]);
      } catch (err) {
        if (!(err instanceof LibraryError)) console.error(`[Soldat Map Studio] ${id} could not be put back:`, err);
        failed.push({ name, error: errorText(err) });
      }
    }
    for (const folder of emptied) await this.dropEmpty(path.join(this.backupsDir, folder));
    return { restored, failed };
  }

  /** The opposite: a map file goes back to its place `id` in the backups, from where it had come back as the map `was` */
  public async putAway(file: string, id: string, was: string): Promise<void> {
    const copy = this.fileOf(id), from = this.scanner.placeOf(was, path.extname(id)), [folder] = id.split('/');
    if (!copy || !from) throw new LibraryError(t('The file is no longer in the backups.'));
    if (fs.existsSync(copy)) throw new LibraryError(t('A file named {name} already exists in this folder.', { name: path.basename(copy) }));
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    if (!this.placesIn(folder).has(id)) listInBackup(path.join(this.backupsDir, folder), from, copy);
    await moveFile(file, copy);
  }

  /** Deletes the files of deleted maps for good, nothing else and nowhere else */
  public async purge(ids: readonly string[]): Promise<{ purged: string[]; failed: LibraryRestoreResult['failed'] }> {
    const purged: string[] = [], failed: LibraryRestoreResult['failed'] = [], emptied = new Set<string>();
    for (const id of ids) {
      const [folder] = id.split('/'), file = folder.startsWith('deleted-maps-') ? this.fileOf(id) : undefined;
      try {
        // A folder on the way that is a link would lead elsewhere
        if (!file || path.relative(fs.realpathSync.native(this.backupsDir), fs.realpathSync.native(file)).split(path.sep)[0].toLowerCase() !== folder.toLowerCase()) {
          throw new LibraryError(t('The file is no longer in the backups.'));
        }
        await fs.promises.unlink(file);
        purged.push(id);
        emptied.add(folder);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') purged.push(id);
        else failed.push({ name: path.posix.basename(id), error: errorText(err) });
      }
    }
    for (const folder of emptied) await this.dropEmpty(path.join(this.backupsDir, folder));
    return { purged, failed };
  }

  /** The folder of a deletion goes with its last map: only the list of places that are filled again is left in it */
  private async dropEmpty(dir: string): Promise<void> {
    try {
      const left = await fs.promises.readdir(dir, { recursive: true, withFileTypes: true });
      if (left.every((entry) => entry.isDirectory() || /\.txt$/i.test(entry.name))) await fs.promises.rm(dir, { recursive: true, force: true });
    } catch (err) {
      console.warn(`[Soldat Map Studio] The empty folder ${dir} could not be removed:`, err);
    }
  }
}
