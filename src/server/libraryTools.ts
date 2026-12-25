import { diskPathKey, portableSegment } from './diskPath';
import { confirmedDuplicateGroups } from './duplicateMapContent';
import { mapFileNameProblem, mapFileStem } from '../shared/mapFileName';
import fs from 'fs';
import path from 'path';
import {
  CaseMismatchFile,
  CaseMismatchReport,
  DuplicateGroup,
  DuplicateMapFile,
  DuplicatesResponse,
  LibraryMoveResult,
  MapIndexEntry,
  UnusedSceneryItem,
  UnusedSceneryReport,
} from '../shared/apiTypes';
import { errorText } from './apiErrors';
import { t } from './i18n';
import { copyToDisk, createStampedDir, writeBackupList, type BackedUpFile } from './backupFolder';
import { SoldatMapScanner } from './soldatScanner';

const MAX_UNUSED_ITEMS = 5000;
const IMAGE_EXT = /\.(png|bmp|jpe?g|gif|tga|webp)$/i;
const COPY_MARKERS = /(\(\d+\)|copy|kopia|_old\b|_bak\b|backup)/i;

/** Thrown for requests that would break the library (e.g. removing every copy of a map) */
export class LibraryError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
  }
}

let libraryOperationRunning = false;
/** Whether files of the library are being moved or written now */
export const libraryBusy = () => libraryOperationRunning;

/** Runs one tidy-up operation (move + rescan) at a time; a second request gets 409 instead of racing */
export async function runLibraryOperation<T>(operation: () => Promise<T>): Promise<T> {
  if (libraryOperationRunning) {
    throw new LibraryError(t('Another clean-up operation is running — wait until it finishes.'), 409);
  }
  libraryOperationRunning = true;
  try {
    return await operation();
  } finally {
    libraryOperationRunning = false;
  }
}

function samePhysicalFile(a: string, b: string): boolean {
  try {
    const x = fs.statSync(a, { bigint: true });
    const y = fs.statSync(b, { bigint: true });
    return x.ino !== 0n && x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
}

function sameBytes(a: string, b: string): boolean {
  try {
    if (fs.statSync(a).size !== fs.statSync(b).size) return false;
    return fs.readFileSync(a).equals(fs.readFileSync(b));
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------------
// Duplicate maps with matching bytes and artwork.
// ---------------------------------------------------------------------------------------------------

function toDuplicateFile(e: MapIndexEntry): DuplicateMapFile {
  return {
    id: e.id,
    baseName: e.baseName,
    fileName: e.fileName,
    fullPath: e.fullPath,
    sourceId: e.sourceId,
    sourceLabel: e.sourceLabel,
    fileSize: e.fileSize,
    mtimeMs: e.mtimeMs,
    title: e.title,
  };
}

/**
 * Which copy to keep by default: the game's own `maps/` folder first, since the game plays no other, then the copy the
 * owner rated, then names without copy markers ("(2)", "kopia", "_old"), then outside `downloads/`, then the shortest
 * name, then the oldest file.
 */
function suggestKeeper(files: DuplicateMapFile[]): string {
  const rank = (f: DuplicateMapFile) => [
    f.sourceId === 'soldat' ? 0 : 1,
    -(f.keep ?? 0),
    COPY_MARKERS.test(f.baseName) ? 1 : 0,
    /[\\/]downloads[\\/]/i.test(f.fullPath) ? 1 : 0,
    f.baseName.length,
    f.mtimeMs,
  ];
  const sorted = [...files].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] - rb[i];
    return a.fullPath.localeCompare(b.fullPath);
  });
  return sorted[0].id;
}

export function listDuplicateGroups(scanner: SoldatMapScanner,
  ownerWord?: (entry: MapIndexEntry) => Pick<DuplicateMapFile, 'record' | 'keep'>): DuplicatesResponse {
  const groups: DuplicateGroup[] = [];
  for (const entries of scanner.getDuplicateEntryGroups()) {
    const files = entries.map((e) => ({ ...toDuplicateFile(e), ...ownerWord?.(e) }));
    const firstName = files[0].baseName.toLowerCase();
    groups.push({
      crc32: entries[0].crc32 >>> 0,
      crcHex: (entries[0].crc32 >>> 0).toString(16).toUpperCase().padStart(8, '0'),
      files,
      sameName: files.every((f) => f.baseName.toLowerCase() === firstName),
      suggestedKeepId: suggestKeeper(files),
    });
  }
  // Exact copies (same name) first: those are the safe ones to tidy up
  groups.sort((a, b) => Number(b.sameName) - Number(a.sameName) || a.files[0].baseName.localeCompare(b.files[0].baseName));
  return {
    groups,
    totalGroups: groups.length,
    totalRemovable: groups.reduce((acc, g) => acc + g.files.length - 1, 0),
  };
}

/**
 * Moves the chosen duplicate files into `data/backups/duplicates-<time>/` (with a restore list).
 * Refuses the whole request when a group would lose its last copy or an id is not a duplicate at all.
 * `kept` names the identical map that stays for every one that was to go.
 */
export async function moveDuplicateMaps(
  scanner: SoldatMapScanner,
  mapIds: string[],
  backupsRoot: string
): Promise<LibraryMoveResult & { kept: Map<string, string> }> {
  const remove = new Set(mapIds);
  const groupOf = new Map<string, MapIndexEntry[]>();
  const previouslyDuplicate = new Map<string,string>();
  scanner.getResolver().reload();
  const digests = new Map<string,string>();
  for (const previous of scanner.getDuplicateEntryGroups()) {
    if (!previous.some(e => remove.has(e.id))) continue;
    for (const entry of previous) previouslyDuplicate.set(entry.id,entry.fileName);
    for (const entries of await confirmedDuplicateGroups(previous, scanner.getResolver(), digests)) {
      for (const e of entries) groupOf.set(e.id, entries);
    }
  }
  for (const id of remove) {
    const group = groupOf.get(id);
    if (!group && previouslyDuplicate.has(id)) {
      throw new LibraryError(t('{name} no longer has an identical copy that stays — nothing was moved. Refresh the list.',
        { name: previouslyDuplicate.get(id)! }), 409);
    }
    if (!group) throw new LibraryError(t('Map {id} has no duplicates — it cannot be moved with this tool.', { id }));
    if (group.every((e) => remove.has(e.id))) {
      throw new LibraryError(
        t('Group {name} would lose its last copy — keep at least one file.', { name: group[0].baseName })
      );
    }
  }

  const kept = new Map<string, string>();
  // The groups come from the last scan: right before moving, each file must be unchanged on disk and a
  // byte-identical copy that stays (a different physical file, not the same one seen through a link) must exist
  for (const id of remove) {
    const group = groupOf.get(id)!;
    const entry = group.find((e) => e.id === id)!;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(entry.fullPath);
    } catch {
      throw new LibraryError(t('File {path} no longer exists — refresh the list.', { path: entry.fullPath }), 409);
    }
    if (stat.size !== entry.fileSize || Math.abs(stat.mtimeMs - entry.mtimeMs) > 2) {
      throw new LibraryError(
        t('File {path} has changed since the last scan — refresh the list.', { path: entry.fullPath }),
        409
      );
    }
    const keeper = group.find(
      (e) =>
        !remove.has(e.id) &&
        fs.existsSync(e.fullPath) &&
        !samePhysicalFile(e.fullPath, entry.fullPath) &&
        sameBytes(e.fullPath, entry.fullPath)
    );
    if (!keeper) {
      throw new LibraryError(
        t('{name} no longer has an identical copy that stays — nothing was moved. Refresh the list.', {
          name: entry.fileName,
        }),
        409
      );
    }
    kept.set(id, keeper.id);
  }

  const session = new MoveToBackupSession(backupsRoot, 'duplicates');
  for (const id of remove) {
    const entry = scanner.getMapEntry(id);
    if (!entry) continue;
    session.add(entry.fullPath, path.join(portableSegment(entry.sourceLabel || entry.sourceId,'source'), entry.fileName));
  }
  return { ...(await session.run()), kept };
}

// ---------------------------------------------------------------------------------------------------
// Scenery files no indexed map references
// ---------------------------------------------------------------------------------------------------

function stemOf(name: string): string {
  return name.toLowerCase().replace(/\.[^.\\/]+$/, '');
}

/**
 * Files in the game's `scenery-gfx/` that no indexed map references (as .bmp or its .png variant, used by a
 * prop or only listed in the map header). Default game files (readonly.txt) are never reported.
 */
export function computeUnusedScenery(scanner: SoldatMapScanner): UnusedSceneryReport & { allUnusedNames: string[] } {
  const folder = path.join(scanner.getSoldatPath(), 'scenery-gfx');
  const usedStems = new Set<string>();
  for (const entry of scanner.getAllEntries()) {
    for (const sc of entry.sceneryAssets) {
      for (const n of [sc.referencedName, sc.diskName, sc.pngOverrideDiskName]) {
        if (n) usedStems.add(stemOf(n));
      }
    }
  }

  const resolver = scanner.getResolver();
  let totalFiles = 0;
  let usedFiles = 0;
  let vanillaSkipped = 0;
  const unused: UnusedSceneryItem[] = [];
  let names: string[] = [];
  try {
    names = fs.readdirSync(folder);
  } catch {
    throw new LibraryError(t('Cannot read the folder {folder}.', { folder }), 404);
  }
  for (const name of names) {
    if (!IMAGE_EXT.test(name)) continue;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(path.join(folder, name));
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    totalFiles++;
    if (usedStems.has(stemOf(name))) {
      usedFiles++;
      continue;
    }
    if (resolver.isVanillaAsset('scenery-gfx', name)) {
      vanillaSkipped++;
      continue;
    }
    unused.push({ name, size: stat.size, mtimeMs: stat.mtimeMs });
  }
  unused.sort((a, b) => b.size - a.size || a.name.localeCompare(b.name));
  return {
    folder,
    totalFiles,
    usedFiles,
    vanillaSkipped,
    unusedCount: unused.length,
    unusedBytes: unused.reduce((acc, i) => acc + i.size, 0),
    items: unused.slice(0, MAX_UNUSED_ITEMS),
    truncated: unused.length > MAX_UNUSED_ITEMS,
    unavailableSources: scanner.getScanStatus().unavailableSources,
    allUnusedNames: unused.map((i) => i.name),
  };
}

/** Moves the chosen unused sceneries into `data/backups/unused-scenery-<time>/`, re-checking each one first */
export async function moveUnusedScenery(
  scanner: SoldatMapScanner,
  names: string[],
  backupsRoot: string
): Promise<LibraryMoveResult> {
  // A map that could not be read is indexed without its scenery list: what it uses would look unused
  const unreadable = scanner.getScanStatus().failedFiles;
  if (unreadable > 0) {
    throw new LibraryError(
      t('The last scan could not read {count} map files, so the scenery they use is unknown. Nothing was moved. Repair or remove those maps, refresh the list and try again.', { count: unreadable }),
      409
    );
  }
  const report = computeUnusedScenery(scanner);
  if (report.unavailableSources.length > 0) {
    throw new LibraryError(
      t('These map folders cannot be read now: {folders}. Their maps may use the scenery listed here, so nothing was moved. Connect the drive or correct the folder in Settings, refresh the list and try again.',
        { folders: report.unavailableSources.map((source) => source.path).join(', ') }),
      409
    );
  }
  const stillUnused = new Set(report.allUnusedNames.map((n) => n.toLowerCase()));
  const session = new MoveToBackupSession(backupsRoot, 'unused-scenery');
  for (const raw of names) {
    const name = path.basename(String(raw));
    if (!stillUnused.has(name.toLowerCase())) {
      session.fail(name, t('the file is now used by a map or no longer exists'));
      continue;
    }
    session.add(path.join(report.folder, name), name);
  }
  return session.run();
}

// ---------------------------------------------------------------------------------------------------
// Letter case of scenery / texture names (Linux)
// ---------------------------------------------------------------------------------------------------

/**
 * Custom scenery and texture files whose name differs in letter case from what maps write. Windows and the
 * OpenSoldat client ignore the difference; a case-sensitive Linux server serving map downloads does not.
 */
export function computeCaseMismatches(scanner: SoldatMapScanner): CaseMismatchReport {
  const root = diskPathKey(scanner.getSoldatPath());
  const byFile = new Map<
    string,
    { category: CaseMismatchFile['category']; diskName: string; fullPath: string; spellings: Map<string, Map<string, string>> }
  >();
  let affectedMaps = 0;
  for (const entry of scanner.getAllEntries()) {
    if (entry.caseMismatchCount > 0) affectedMaps++;
    for (const a of [entry.textureInfo, ...entry.sceneryAssets]) {
      if (!a.diskName || !a.diskFullPath || !a.referencedName || a.isVanilla || a.usedCount === 0) continue;
      if (a.status !== 'case-mismatch' && a.status !== 'custom') continue;
      if (a.category !== 'textures' && a.category !== 'scenery-gfx') continue;
      const key = diskPathKey(a.diskFullPath);
      let file = byFile.get(key);
      if (!file) {
        file = { category: a.category, diskName: a.diskName, fullPath: a.diskFullPath, spellings: new Map() };
        byFile.set(key, file);
      }
      const maps = file.spellings.get(a.referencedName) ?? new Map<string, string>();
      maps.set(entry.id,entry.baseName);
      file.spellings.set(a.referencedName, maps);
    }
  }

  const files: CaseMismatchFile[] = [];
  for (const f of byFile.values()) {
    if (Array.from(f.spellings.keys()).every((name) => name === f.diskName)) continue;
    const spellings = Array.from(f.spellings.entries())
      .map(([name, maps]) => ({ name, mapCount: maps.size, sampleMaps: [...maps.values()].slice(0, 5) }))
      .sort((a, b) => b.mapCount - a.mapCount || a.name.localeCompare(b.name));
    const folder = path.dirname(f.fullPath);
    const inGameFolder = diskPathKey(folder) === path.join(root, f.category);
    const only = spellings.length === 1 ? spellings[0].name : null;
    const renameTo =
      only && inGameFolder && path.basename(only) === only && only.toLowerCase() === f.diskName.toLowerCase()
        ? only
        : null;
    files.push({ category: f.category, diskName: f.diskName, folder, spellings, renameTo });
  }
  const mapsUsing = (f: CaseMismatchFile) => f.spellings.reduce((acc, s) => acc + s.mapCount, 0);
  files.sort(
    (a, b) => Number(!a.renameTo) - Number(!b.renameTo) || mapsUsing(b) - mapsUsing(a) || a.diskName.localeCompare(b.diskName)
  );
  return {
    files,
    affectedMaps,
  };
}

/**
 * Renames the chosen files to the one spelling their maps use (letter case only, content untouched). Each file
 * is re-checked first; the old and new names go to a restore list in `data/backups/case-renames-<time>/`.
 */
export async function renameCaseMismatches(
  scanner: SoldatMapScanner,
  requested: Array<{ category: string; diskName: string }>,
  backupsRoot: string
): Promise<LibraryMoveResult> {
  const report = computeCaseMismatches(scanner);
  const byKey = new Map<string, CaseMismatchFile>();
  for (const file of report.files) {
    const key = `${file.category}/${file.diskName}`;
    if (file.renameTo || !byKey.has(key)) byKey.set(key,file);
  }
  const planned: BackedUpFile[] = [], renamed: BackedUpFile[] = [];
  const failed: Array<{ name: string; error: string }> = [];
  for (const req of requested) {
    const name = path.basename(req.diskName);
    const file = byKey.get(`${req.category}/${name}`);
    if (!file) {
      failed.push({ name, error: t('the name already matches the maps or the file is missing') });
      continue;
    }
    if (!file.renameTo) {
      failed.push({
        name,
        error:
          file.spellings.length > 1 ? t('maps spell this name in several ways') : t('the file is outside the game folder'),
      });
      continue;
    }
    planned.push({ from: path.join(file.folder, file.diskName), to: path.join(file.folder, file.renameTo) });
  }

  let backupDir: string | null = null;
  if (planned.length > 0) {
    const heading = [
      t('Names changed by Soldat Map Studio (letter case only, content unchanged).'),
      t('To undo, rename the file back to its previous name.'),
      t('previous_path<TAB>new_path'),
    ];
    const dir = listedDir(backupsRoot, 'case-renames', () => planned, heading);
    for (const file of planned) {
      try {
        // On a case-sensitive disk another file may already have the target name
        if ((await fs.promises.readdir(path.dirname(file.to))).includes(path.basename(file.to))) {
          throw new Error(t('a file with this name already exists in the folder'));
        }
        await renameOnDisk(file.from, file.to);
        renamed.push(file);
      } catch (err) {
        console.error(`[Soldat Map Studio] ${file.from} could not be renamed:`, err);
        failed.push({ name: path.basename(file.from), error: errorText(err) });
      }
    }
    backupDir = settledDir(dir, planned.length, renamed, heading);
  }
  return { moved: renamed.length, failed, backupDir };
}

// ---------------------------------------------------------------------------------------------------
// Map management: rename or delete single map files (only when it is turned on in Settings)
// ---------------------------------------------------------------------------------------------------

/** Checks a file name typed by the user and returns it without the .pms extension */
function cleanMapFileName(raw: unknown): string {
  const name = mapFileStem(typeof raw === 'string' ? raw : '');
  const problem = mapFileNameProblem(name);
  if (problem) throw new LibraryError(t(problem[0], problem[1]));
  return name;
}

function indexedMap(scanner: SoldatMapScanner, mapId: string): MapIndexEntry {
  const entry = scanner.getMapEntry(mapId);
  if (!entry) throw new LibraryError(t('Map {id} is not in the library — refresh the list.', { id: mapId }), 404);
  return entry;
}

/** Renames the .pms file in its own folder; the content and every other file stay untouched. `before` is called when nothing
 * is in the way of the new name, right before the file gets it. */
export async function renameMapFile(
  scanner: SoldatMapScanner,
  mapId: string,
  rawName: unknown,
  backupsRoot: string,
  before?: (paths: { from: string; to: string }) => void
): Promise<{ from: string; to: string }> {
  const entry = indexedMap(scanner, mapId);
  const stem = cleanMapFileName(rawName);
  const from = entry.fullPath;
  const folder = path.dirname(from);
  const fileName = stem + path.extname(from);
  const to = path.join(folder, fileName);
  if (to === from) throw new LibraryError(t('The map already has this name.'));
  if (!fs.existsSync(from)) throw new LibraryError(t('File {path} no longer exists — refresh the list.', { path: from }), 409);
  const caseOnly = fileName.toLowerCase() === path.basename(from).toLowerCase();
  // Compared without letter case: on Windows "A.pms" and "a.pms" are one file, and rename would replace it
  const taken = (await fs.promises.readdir(folder)).some(
    (name) => name.toLowerCase() === fileName.toLowerCase() && !(caseOnly && name === path.basename(from))
  );
  if (taken) throw new LibraryError(t('A file named {name} already exists in this folder.', { name: fileName }), 409);
  before?.({ from, to });
  await renameOnDisk(from, to);
  logMapRename(backupsRoot, from, to);
  return { from, to };
}

/** Puts a renamed map file back under its previous name, when what belongs to it could not follow */
export async function undoMapRename(renamed: { from: string; to: string }, backupsRoot: string): Promise<void> {
  await renameOnDisk(renamed.to, renamed.from);
  logMapRename(backupsRoot, renamed.to, renamed.from);
}

async function renameOnDisk(from: string, to: string): Promise<void> {
  if (path.dirname(from) === path.dirname(to) && path.basename(from).toLowerCase() === path.basename(to).toLowerCase()) {
    // A case-only rename through a temporary name works on every file system (NTFS, APFS, ext4)
    const tmp = `${from}.sms-rename-${process.pid}-${Date.now()}`;
    await fs.promises.rename(from, tmp);
    try {
      await fs.promises.rename(tmp, to);
    } catch (err) {
      await fs.promises.rename(tmp, from).catch(() => undefined);
      throw err;
    }
  } else {
    await fs.promises.rename(from, to);
  }
}

function logMapRename(backupsRoot: string, from: string, to: string): void {
  try {
    fs.mkdirSync(backupsRoot, { recursive: true });
    const log = path.join(backupsRoot, 'map-renames.log');
    const header = fs.existsSync(log) ? '' : '# Map files renamed by Soldat Map Studio: time<TAB>previous path<TAB>new path\r\n';
    fs.appendFileSync(log, `${header}${new Date().toISOString()}\t${from}\t${to}\r\n`, 'utf-8');
  } catch {
    /* The rename itself succeeded; the log is only a convenience. */
  }
}

/** "Deletes" maps by moving them into a timestamped backup folder with a RESTORE list */
export async function deleteMapFiles(
  scanner: SoldatMapScanner,
  mapIds: string[],
  backupsRoot: string
): Promise<LibraryMoveResult> {
  const entries = [...new Set(mapIds)].map((id) => indexedMap(scanner, id));
  // Never move a file that was replaced after the list the user looked at was built
  for (const entry of entries) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(entry.fullPath);
    } catch {
      throw new LibraryError(t('File {path} no longer exists — refresh the list.', { path: entry.fullPath }), 409);
    }
    if (stat.size !== entry.fileSize || Math.abs(stat.mtimeMs - entry.mtimeMs) > 2) {
      throw new LibraryError(
        t('File {path} has changed since the last scan — refresh the list.', { path: entry.fullPath }),
        409
      );
    }
  }
  const session = new MoveToBackupSession(backupsRoot, 'deleted-maps');
  for (const entry of entries) {
    session.add(entry.fullPath, path.join(portableSegment(entry.sourceLabel || entry.sourceId, 'source'), entry.fileName));
  }
  return session.run();
}

// ---------------------------------------------------------------------------------------------------

/**
 * The folder with the list of what is about to be moved or renamed. Nothing leaves its place before the list is on the
 * disk: after a power cut it still says where everything belongs.
 */
function listedDir(backupsRoot: string, label: string, files: (dir: string) => BackedUpFile[], heading?: string[]): string {
  let dir: string | undefined;
  try {
    dir = createStampedDir(backupsRoot, label);
    writeBackupList(dir, files(dir), heading);
    return dir;
  } catch (err) {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    throw new LibraryError(t('No file was touched, because the list of their original places could not be written: {reason}', { reason: errorText(err) }), 500);
  }
}

/** The list once it is known which files stayed in their place. The folder goes, and the answer is null, when that is true of all of them. */
function settledDir(dir: string, planned: number, done: BackedUpFile[], heading?: string[]): string | null {
  if (done.length === planned) return dir;
  try {
    if (done.length) writeBackupList(dir, done, heading);
    else fs.rmSync(dir, { recursive: true, force: true });
  } catch (err) {
    // The list then names files that never moved as well, which does no harm
    console.error(`[Soldat Map Studio] The list in ${dir} could not be shortened:`, err);
  }
  return done.length ? dir : null;
}

export async function moveFile(from: string, to: string): Promise<void> {
  await fs.promises.mkdir(path.dirname(to), { recursive: true });
  try {
    await fs.promises.rename(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    // Different drive (e.g. game on G:, project on C:). A power cut during the copy must not leave half a map under its name.
    const part = to + '.part';
    let written = part;
    try {
      await copyToDisk(from, part);
      fs.renameSync(part, to);
      written = to;
      await fs.promises.unlink(from);
    } catch (failure) {
      // The backups must not claim a file that is still in its place, and must keep the only copy of one that is gone
      if (fs.existsSync(from)) await fs.promises.rm(written, { force: true }).catch(() => undefined);
      else if (fs.existsSync(part)) fs.renameSync(part, to);
      throw failure;
    }
  }
}

/** Moves files (rename, or copy + delete across drives) into one timestamped backup folder */
class MoveToBackupSession {
  private readonly planned: Array<{ from: string; rel: string }> = [];
  private readonly targets = new Set<string>();
  private readonly failed: Array<{ name: string; error: string }> = [];

  constructor(private readonly backupsRoot: string, private readonly label: string) {}

  public fail(name: string, error: string): void {
    this.failed.push({ name, error });
  }

  public add(from: string, relTarget: string): void {
    const ext = path.extname(relTarget), stem = relTarget.slice(0, relTarget.length - ext.length);
    let rel = relTarget;
    for (let n = 2; this.targets.has(rel.toLowerCase()); n++) rel = `${stem}_${n}${ext}`;
    this.targets.add(rel.toLowerCase());
    this.planned.push({ from, rel });
  }

  public async run(): Promise<LibraryMoveResult> {
    /** Everything that lies in the folder in the end */
    const inBackup: BackedUpFile[] = [];
    let backupDir: string | null = null, moved = 0;
    if (this.planned.length) {
      const inside = (dir: string) => this.planned.map(({ from, rel }) => ({ from, to: path.join(dir, rel) }));
      const dir = listedDir(this.backupsRoot, this.label, inside);
      for (const file of inside(dir)) {
        try {
          await moveFile(file.from, file.to);
          inBackup.push(file);
          moved++;
        } catch (err) {
          console.error(`[Soldat Map Studio] ${file.from} could not be moved:`, err);
          this.fail(path.basename(file.from), errorText(err));
          // A copy whose original disappeared meanwhile is the only one left
          if (fs.existsSync(file.to)) inBackup.push(file);
        }
      }
      backupDir = settledDir(dir, this.planned.length, inBackup);
    }
    return { moved, failed: this.failed, backupDir };
  }
}
