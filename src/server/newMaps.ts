import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { IndexMetaResponse, MapIndexEntry } from '../shared/apiTypes';
import { fileNameFrom, mapFileNameProblem } from '../shared/mapFileName';
import { LONGEST_SERVER_NAME } from '../shared/mapNames';
import { SAME_MAP, type NearCopyCandidate } from '../shared/nearCopyTypes';
import { PACK_FILE, type AddedPack, type LeftOutMap, type NewMap, type NewMapsAdded, type NewMapsReading } from '../shared/newMaps';
import { checkSoldatMapLimits, parsePmsFull, parsePmsSummary, patchPmsPropsAndScenery, patchPmsTexture, soldatCrc32, type PmsSummaryData } from '../shared/pmsParser';
import { errorText } from './apiErrors';
import { AssetBindings, type CatalogFile } from './archiveBindings';
import { ScanLimit, scanArchiveInputs } from './archiveInputs';
import { copyToDisk, createStampedDir } from './backupFolder';
import { freePlace, numberedName } from './backedUpMaps';
import { followWrittenMap, type MapNotes } from './carriedRecords';
import { auditKey } from './climbCollections';
import { pauses } from './copySignature';
import { portableSegment } from './diskPath';
import { t } from './i18n';
import { keysOf, shapeOf, type MapKeys, type RemovedMaps } from './leftOutMaps';
import { LibraryError, runLibraryOperation } from './libraryTools';
import { comparePictures, copiesInLibrary, type NearCopyStore } from './nearCopies';
import { NewMapPictures } from './newMapPictures';
import { placeNew, writeFileAtomic } from './safeFileWriter';
import type { SoldatMapScanner } from './soldatScanner';
import { recordFile } from './trainingCheckpoint';
import { asideId, labelledLibrary, takeNames } from './trainingStore';

/** A pack is a download, not a whole collection: that is what the clean archive is for */
const MOST_FILES = 100_000, MOST_BYTES = 8 * 1024 ** 3;
/** So much stays free on the disk */
const SPARE_BYTES = 1024 ** 3;
/** From this similarity on a map of the library is named beside a new one: versions of one map with other scenery reach it */
const LIKE = 0.8;
/** So many maps of the library that are like a new one are remembered for the comparison */
const MOST_LIKE = 8;
/** So many parts of a pack that could not be read are listed */
const MOST_UNREAD = 200;
/** Reasons of the reader (archiveInputs.ts) that anybody understands */
const PLAIN_REASONS = new Set(['A part of the archive is missing or there twice', 'The file is too large to be checked', 'There are too many archives inside each other, or they are too large', 'A file of the archive has an unsafe path', 'This archive or old map format cannot be read']);
/** The folders in the backups with the list of what one adding has written, one file in a line, and what is known of the pack */
const ADDED = /^added-maps-[\w-]+$/, LIST = 'files.jsonl', ABOUT = 'pack.json';
/** So long a pack can be taken back, and so many are offered */
const KEPT_MS = 30 * 86_400_000, MOST_PACKS = 5;

export interface NewMapsOptions {
  scanner: SoldatMapScanner;
  store: NearCopyStore;
  generatorDir: string;
  cacheDir: string;
  backupsDir: string;
  removedMaps?: Pick<RemovedMaps, 'list'>;
  notes?: MapNotes;
  /** Gives maps that are in the library again what he said of them */
  returned?: () => Promise<void>;
}

/** A map file of the pack with its unpacked bytes. It can lie in several places, with other pictures beside it. */
interface PackedMap { file: string; size: number; mtimeMs: number; places: CatalogFile[] }
/** A map that is offered: its file as it would be written, with the pictures it brings along by their places in the game folder */
interface Offered { file: string; key: string; mtimeMs: number; pictures: string[]; like: string[] }
interface Reading {
  dir: string;
  state: NewMapsReading;
  offered: Map<string, Offered>;
  /** The planned pictures by their places in the game folder */
  pictures: Map<string, { file: string; mtimeMs: number }>;
  /** The maps of each adding, by its folder in the backups */
  addings: Map<string, NewMap[]>;
  ended: AbortController;
  work: Promise<unknown>;
}
/** What was written: a map or a picture, and its bytes */
interface Written { file: string; sha256: string; map?: true }
interface About { name: string; at: number; finished?: true; takingBack?: true }

const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const freeBytes = (dir: string) => fs.promises.statfs(dir).then((s) => s.bavail * s.bsize, () => Infinity);
/** A damaged time of an archive would make the map the newest of all */
const knownTime = (ms: number) => (Number.isFinite(ms) && ms > 0 && ms <= Date.now() + 86_400_000 ? ms : 0);
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'en', { numeric: true });

/**
 * Maps of a downloaded pack: read, held against the library and, on the word of the owner, written into the game folder with
 * their pictures. Until then everything lies in `cache/new-maps`, as it would be written, so that the maps can be looked at.
 * One pack at a time.
 */
export class NewMaps {
  private readonly root: string;
  private reading?: Reading;
  /** The folder of the adding that is going on */
  private writing?: string;

  constructor(private readonly options: NewMapsOptions) {
    this.root = path.join(options.cacheDir, 'new-maps');
  }

  /** What a program that was closed meanwhile has left behind */
  public removeLeftovers(): void {
    fs.rmSync(this.root, { recursive: true, force: true, maxRetries: 3 });
    for (const folder of this.folders()) {
      for (const { file } of this.listOf(folder) ?? []) fs.rmSync(file + '.part', { force: true });
      if (Date.now() - this.about(folder).at < KEPT_MS) continue;
      const dir = path.join(this.options.backupsDir, folder);
      for (const file of [LIST, ABOUT]) fs.rmSync(path.join(dir, file), { force: true });
      if (!fs.readdirSync(dir).length) fs.rmdirSync(dir);
    }
  }

  private folders(): string[] {
    const { backupsDir } = this.options;
    return fs.existsSync(backupsDir) ? fs.readdirSync(backupsDir).filter((name) => ADDED.test(name) && fs.existsSync(path.join(backupsDir, name, LIST))) : [];
  }

  private about(folder: string): Partial<About> & { at: number } {
    const dir = path.join(this.options.backupsDir, folder);
    try { return JSON.parse(fs.readFileSync(path.join(dir, ABOUT), 'utf8')) as About; }
    catch { return { at: fs.statSync(path.join(dir, LIST)).mtimeMs, finished: true }; }
  }

  /** The packs of the last weeks that can be taken back, the newest first. One whose maps are all gone is none any more. */
  public lately(): AddedPack[] {
    return this.folders().filter((folder) => folder !== this.writing).map((folder) => ({ folder, ...this.about(folder) }))
      .filter(({ at }) => Date.now() - at < KEPT_MS).sort((a, b) => b.at - a.at)
      .flatMap(({ folder, name, at, finished, takingBack }): AddedPack[] => {
        const files = this.listOf(folder)!, there = files.filter(({ file }) => fs.existsSync(file)), maps = there.filter(({ map }) => map).length;
        if (!maps && ((finished && !takingBack) || !there.length)) return [];
        return [{ folder, name: name ?? path.basename(files.find(({ map }) => map)?.file ?? '', '.pms'), at, maps, ...(!finished && { unfinished: true }), ...(takingBack && { takingBack }) }];
      }).slice(0, MOST_PACKS);
  }

  /** For the question before a restart */
  public atWork(): string | undefined {
    return ['reading', 'comparing'].includes(this.reading?.state.step ?? '') ? 'the reading of an archive, which has to be started again' : undefined;
  }

  /** Begins with a new pack; the one before is given up */
  public async start(): Promise<NewMapsReading> {
    if (this.reading) await this.end(this.reading.state.id);
    const id = randomUUID(), dir = path.join(this.root, id);
    fs.mkdirSync(path.join(dir, 'pack'), { recursive: true });
    this.reading = { dir, state: { id, step: 'waiting', files: 0, maps: [], leftOut: [], unread: [] }, offered: new Map(), pictures: new Map(), addings: new Map(), ended: new AbortController(), work: Promise.resolve() };
    return this.reading.state;
  }

  public state(id: string): NewMapsReading {
    return this.known(id).state;
  }

  private known(id: string): Reading {
    if (this.reading?.state.id !== id) throw new LibraryError(t('This pack is not open any more. Drop it here again.'), 404);
    return this.reading;
  }

  /** Takes a file of the pack. Volumes of one archive have to keep their names. */
  public async receive(id: string, name: string, data: Readable): Promise<void> {
    const { dir, ended } = this.known(id), file = path.join(dir, 'pack', portableSegment(path.basename(name.replaceAll('\\', '/')), 'pack'));
    if (!PACK_FILE.test(file)) throw new LibraryError(t('{name} is no pack of maps. A ZIP, RAR, 7z or map files can be added.', { name }));
    if (fs.existsSync(file)) throw new LibraryError(t('Two of these files are called {name}. Add them one after the other.', { name }));
    const most = await freeBytes(dir) - SPARE_BYTES;
    let size = 0;
    await pipeline(data, async function* (chunks: AsyncIterable<Buffer>) {
      for await (const chunk of chunks) {
        if ((size += chunk.length) > most) throw new LibraryError(t('There is no space left on the disk.'), 507);
        yield chunk;
      }
    }, fs.createWriteStream(file, { flags: 'wx' }), { signal: ended.signal });
  }

  /** Reads what was received. The state says how far that is. */
  public read(id: string): NewMapsReading {
    const reading = this.known(id), { state } = reading;
    if (state.step !== 'waiting') return state;
    state.step = 'reading';
    reading.work = this.look(reading).then(() => { state.step = 'ready'; }, (err) => {
      if (reading.ended.signal.aborted) return;
      if (!(err instanceof ScanLimit)) console.error('[Soldat Map Studio] A pack of maps could not be read:', err);
      state.error = err instanceof ScanLimit ? t('This is too large for a pack. For a whole collection use Clean-up → More → Clean archive.') : errorText(err);
      state.step = 'failed';
    });
    return state;
  }

  /** Gives a pack up, with everything that was unpacked of it */
  public async end(id: string): Promise<void> {
    const { reading } = this;
    if (reading?.state.id !== id) return;
    this.reading = undefined;
    reading.ended.abort();
    await reading.work.catch(() => undefined);
    const maps = path.join(reading.dir, 'maps');
    if (fs.existsSync(maps)) this.options.store.forget(fs.readdirSync(maps).map((name) => path.join(maps, name)));
    await fs.promises.rm(reading.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  /** A map of the pack that is open, by the id it has while it is in no library */
  public find(id: string): { entry: MapIndexEntry; file: string } | undefined {
    const map = this.reading?.offered.get(id);
    return map && { file: map.file, entry: this.options.scanner.describeAt(map.file, map.file, 'new-maps') };
  }

  /** The maps of the library most like one of the pack, the best first */
  public likeOf(id: string): string[] {
    return this.reading?.offered.get(id)?.like ?? [];
  }

  private async look({ dir, state, offered, pictures, ended: { signal } }: Reading): Promise<void> {
    const { scanner } = this.options, unpacked = path.join(dir, 'files'), files = new Map<string, string>();
    fs.mkdirSync(unpacked);
    const fileOf = (sha256: string) => files.get(sha256)!, maps = new Map<string, PackedMap>(), index = new AssetBindings();
    await scanArchiveInputs(path.join(dir, 'pack'), {
      signal, tempDir: path.join(dir, 'temp'), maxFiles: MOST_FILES, maxBytes: Math.min(MOST_BYTES, await freeBytes(dir) - SPARE_BYTES),
      onIssue: ({ path: where, reason }) => { if (state.unread.length < MOST_UNREAD) state.unread.push({ path: where, reason: this.unreadReason(reason) }); },
      onEntry: async (entry) => {
        if (entry.kind === 'overview' || entry.kind === 'waypoint') return;
        const bytes = await entry.read(), sha256 = hash(bytes), mtimeMs = knownTime(entry.mtimeMs);
        state.files++;
        if (!files.has(sha256)) {
          // The bytes go under a name of their own, never under one from the archive
          files.set(sha256, path.join(unpacked, sha256));
          await fs.promises.writeFile(fileOf(sha256), bytes);
        }
        const file: CatalogFile = { kind: entry.kind, name: entry.name, path: entry.path, scope: entry.scope, sha256, size: bytes.length, mtimeMs };
        if (entry.kind !== 'map') index.add(file);
        else if (maps.has(sha256)) maps.get(sha256)!.places.push(file);
        else maps.set(sha256, { file: fileOf(sha256), size: bytes.length, mtimeMs, places: [file] });
      },
    });
    state.step = 'comparing';
    // A picture or a map that was put there a moment ago counts too
    await scanner.scanAsync(true);
    const known = await this.knownMaps(), placing = new NewMapPictures(scanner.getResolver(), index, fileOf), pause = pauses(signal);
    const found: Array<{ row: NewMap; map: Offered; same?: MapIndexEntry; candidate: NearCopyCandidate }> = [];
    const taken = new Set([...known.names, ...fs.readdirSync(this.mapsDir()).map((name) => path.parse(name).name.toLowerCase())]);
    for (const map of [...maps.values()].map((one) => ({ ...one, name: nameOf(one.places[0]) })).sort(byName)) {
      if (pause.due()) await pause.rest();
      const bytes = await fs.promises.readFile(map.file), keys = keysOf(bytes), leave = (why: LeftOutMap['why'], more: Partial<LeftOutMap> = {}) => {
        state.leftOut.push({ name: map.name, why, ...(more.as && more.as !== map.name && { as: more.as }), ...(more.reason && { reason: more.reason }) });
      };
      let summary: PmsSummaryData;
      try {
        summary = parsePmsSummary(bytes);
        if (summary.version !== 11) throw new LibraryError(t('The game does not load maps of this old format (version {n}).', { n: summary.version }));
      } catch (err) {
        leave('broken', { reason: errorText(err) });
        continue;
      }
      const used = summary.scenery.flatMap((one, i) => (one.usedCount ? [{ i, name: one.filename }] : []));
      const copy = await known.find(keys);
      let same: MapIndexEntry | undefined;
      if (copy && 'map' in copy) {
        same = copy.map;
        // The very same map, but he may have it with the small old pictures only. A file he deleted himself is no news in any case.
        if (copy.thrownOut || auditKey(same) === keys.file || !await this.bringsNewPictures(same, used.map(({ name }) => name), map.places, placing)) {
          leave('library', { as: same.baseName });
          continue;
        }
      } else if (copy) {
        leave(copy.why, { as: copy.name });
        continue;
      }
      // Of several places in the pack the one with all its pictures counts
      let best: { missing: string[]; files: Set<string>; texture: string; scenery: Map<number, string>; renamed: number } | undefined;
      for (const { scope } of map.places) {
        const refs = { missing: [] as string[], files: new Set<string>(), texture: summary.texture, scenery: new Map<number, string>(), renamed: 0 };
        for (const { i, name } of [{ i: -1, name: summary.texture }, ...used]) {
          const { ref, files, missing } = await placing.place(i < 0 ? 'texture' : 'scenery', name, scope);
          if (missing) refs.missing.push(name);
          for (const file of files) refs.files.add(file);
          if (ref === name) continue;
          refs.renamed++;
          if (i < 0) refs.texture = ref;
          else refs.scenery.set(i, ref);
        }
        if (!best || refs.missing.length < best.missing.length) best = refs;
        if (!best.missing.length) break;
      }
      const { missing, renamed, texture, scenery, files } = best!, written = renamed ? withPictures(bytes, texture, scenery) : bytes;
      const name = freeName(usableName(map.name), taken), file = path.join(dir, 'maps', name + '.pms');
      taken.add(name.toLowerCase());
      fs.mkdirSync(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(file, written);
      if (map.mtimeMs) await fs.promises.utimes(file, new Date(map.mtimeMs), new Date(map.mtimeMs));
      const { mtimeMs } = fs.statSync(file), id = `new-maps/${state.id}/${name}.pms`, key = renamed ? keysOf(Buffer.from(written)).file : keys.file;
      const doubtful = summary.parseWarnings.length > 0 || !summary.polygonCount || checkSoldatMapLimits({ ...summary, sceneryCount: summary.scenery.length }).length > 0;
      found.push({
        row: { id, name, ...(name !== map.name && { inPack: map.name }), size: written.length, polygons: summary.polygonCount, missing, renamed, ...(doubtful && { doubtful }) },
        map: { file, key, mtimeMs, pictures: [...files], like: same ? [same.id] : [] }, same, candidate: { id, name, file, size: written.length, mtimeMs },
      });
    }
    // The pictures lie beside the maps as in a pack that is unpacked, so the maps are shown with them
    const wanted = new Set(found.flatMap(({ map }) => map.pictures));
    for (const [rel, { sha256, mtimeMs }] of placing.planned) {
      if (!wanted.has(rel)) continue;
      const file = path.join(dir, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      placeNew(fileOf(sha256), file);
      pictures.set(rel, { file, mtimeMs });
    }
    const copies = await copiesInLibrary(this.options.store, found.map(({ candidate }) => candidate), known.candidates, LIKE, signal);
    for (const { row, map, same } of found) {
      const like = (copies.get(row.id) ?? []).flatMap(({ id, score }) => { const entry = scanner.getMapEntry(id); return entry ? [{ entry, score }] : []; });
      const [best] = same ? [{ entry: same, score: 1 }] : like, own = like.filter(({ entry }) => !known.excluded(entry));
      // What looks like nothing but a map he excluded is one more copy of it
      if (!same && best && best.score >= SAME_MAP && known.excluded(best.entry) && !(own[0]?.score >= SAME_MAP)) {
        state.leftOut.push({ name: row.inPack ?? row.name, why: 'excluded', as: best.entry.baseName });
        continue;
      }
      map.like = [...new Set([...map.like, ...like.map(({ entry }) => entry.id)])].slice(0, MOST_LIKE);
      offered.set(row.id, map);
      state.maps.push(best ? { ...row, like: { id: best.entry.id, name: best.entry.baseName, score: best.score } } : row);
    }
    state.maps.sort((a, b) => Number((a.like?.score ?? 0) >= SAME_MAP) - Number((b.like?.score ?? 0) >= SAME_MAP) || byName(a, b));
    state.leftOut.sort(byName);
  }

  /** The library, the deleted and the excluded maps, by what a map is whatever its file is called */
  private async knownMaps() {
    const { scanner, generatorDir, removedMaps } = this.options, entries = scanner.getAllEntries(), removed = await removedMaps?.list() ?? [];
    const { keys, excluded } = labelledLibrary(generatorDir, entries);
    const barred = new Set(Object.values(keys).map(recordFile).filter(({ mode }) => mode === 'exclude').map(({ key }) => key));
    const byKey = new Map(entries.map((entry) => [auditKey(entry), entry])), byShape = new Map<string, MapIndexEntry[]>(), byGround = new Map<string, MapIndexEntry[]>();
    const add = (list: typeof byShape, key: string, entry: MapIndexEntry) => list.set(key, [...list.get(key) ?? [], entry]);
    for (const entry of entries) {
      add(byShape, shapeOf(entry), entry);
      if (entry.ground) add(byGround, entry.ground, entry);
    }
    const contents = new Map<string, string | undefined>();
    /** The content of a map of the library, read once */
    const contentOf = async (entry: MapIndexEntry) => {
      if (!contents.has(entry.id)) contents.set(entry.id, await fs.promises.readFile(entry.fullPath).then((bytes) => keysOf(bytes).content, () => undefined));
      return contents.get(entry.id);
    };
    const nameOfRemoved = ({ path: file }: typeof removed[number]) => path.basename(file, path.extname(file));
    return {
      names: entries.map(({ baseName }) => baseName.toLowerCase()), excluded,
      candidates: entries.map((e): NearCopyCandidate => ({ id: e.id, name: e.baseName, file: e.fullPath, size: e.fileSize, mtimeMs: e.mtimeMs })),
      /** The map of the library that is the same, or why this one was thrown out before */
      find: async ({ file, content, ground }: MapKeys): Promise<{ map: MapIndexEntry; thrownOut: boolean } | { why: 'deleted' | 'excluded'; name?: string } | undefined> => {
        const there = byKey.get(file), alike: MapIndexEntry[] = [], thrownOut = removed.some((map) => map.file === file);
        if (there) return { map: there, thrownOut };
        if (content) for (const entry of byShape.get(content.split(' ')[0]) ?? []) if (await contentOf(entry) === content) alike.push(entry);
        const own = alike.find((entry) => !excluded(entry));
        if (own) return { map: own, thrownOut };
        const gone = removed.filter((map) => map.file === file || (content && map.content === content)), grounds = ground ? byGround.get(ground) ?? [] : [];
        const out = alike[0]?.baseName ?? gone.filter((map) => barred.has(map.file)).map(nameOfRemoved)[0] ??
          (grounds.some((entry) => !excluded(entry)) ? undefined : grounds[0]?.baseName ?? removed.filter((map) => ground && map.ground === ground && barred.has(map.file)).map(nameOfRemoved)[0]);
        if (out !== undefined || barred.has(file)) return { why: 'excluded', name: out };
        return gone.length ? { why: 'deleted', name: nameOfRemoved(gone.at(-1)!) } : undefined;
      },
    };
  }

  /** Whether the pack has a larger, newer drawing of a scenery than the same map of the library */
  private async bringsNewPictures(map: MapIndexEntry, names: string[], places: CatalogFile[], pictures: NewMapPictures): Promise<boolean> {
    for (const { scope } of places) {
      const own = await Promise.all(names.map(async (name) => ({ category: 'scenery-gfx' as const, referencedName: name, diskName: name, diskFullPath: await pictures.drawing(name, scope) ?? null,
        isVanilla: false, status: 'custom' as const, usedCount: 1, fileSize: 0 })));
      if ((await comparePictures(map.sceneryAssets, own)).found.some(({ newer }) => newer === 'right')) return true;
    }
    return false;
  }

  /** What a person can do with the reason. The reader of the archives says most of them for programmers. */
  private unreadReason(reason: string): string {
    if (/^spawn .* ENOENT|Native reader stopped|system libarchive was not found/.test(reason)) {
      return t('RAR and 7z need Python 3 on this computer. Without it unpack the file yourself, for example with 7-Zip, and add the maps as a ZIP.');
    }
    if (/requires UnRAR/.test(reason)) return t('A RAR in several parts needs WinRAR on this computer. Unpack it there and add the maps as a ZIP.');
    if (/encrypt|password/i.test(reason)) return t('It is locked with a password. Unpack it yourself and add the maps as a ZIP.');
    return PLAIN_REASONS.has(reason) ? t(reason) : t('It is damaged or packed in an unusual way.');
  }

  private mapsDir(): string {
    const dir = path.join(this.options.scanner.getSoldatPath(), 'maps');
    if (!fs.existsSync(dir)) throw new LibraryError(t('Set the Soldat game folder in Settings first. The maps are added there.'));
    return dir;
  }

  /** Writes the chosen maps and the pictures they need into the game folder. No file there is written over. */
  public add(id: string, ids: readonly string[]): Promise<NewMapsAdded & { meta: IndexMetaResponse }> {
    const reading = this.known(id), adding = runLibraryOperation(() => this.write(reading, ids).finally(() => { this.writing = undefined; }));
    // Whoever gives the pack up waits for it, and for one that was still going on
    reading.work = Promise.allSettled([reading.work, adding]);
    return adding;
  }

  private async write(reading: Reading, ids: readonly string[]): Promise<NewMapsAdded & { meta: IndexMetaResponse }> {
    const { state, offered, pictures } = reading, { scanner, generatorDir, backupsDir, notes } = this.options, root = scanner.getSoldatPath(), mapsDir = this.mapsDir();
    const chosen = state.maps.filter((map) => ids.includes(map.id) && !map.added).map((row) => ({ row, map: offered.get(row.id)! }));
    if (state.step !== 'ready' || !chosen.length) throw new LibraryError(t('No maps selected.'));
    // The game folder may have changed since the pack was read
    await scanner.scanAsync(true);
    const sizes = [...new Set([...chosen.map(({ map }) => map.file), ...chosen.flatMap(({ map }) => map.pictures.map((rel) => pictures.get(rel)!.file))])].map((file) => fs.statSync(file).size);
    if (sizes.reduce((sum, size) => sum + size, 0) + SPARE_BYTES / 4 > await freeBytes(root)) throw new LibraryError(t('There is no space left on the disk.'), 507);
    const folder = createStampedDir(backupsDir, 'added-maps'), written: Written[] = [], failed: NewMapsAdded['failed'] = [], targets: Array<{ target: string; row: NewMap }> = [];
    const about: About = { name: packName(fs.readdirSync(path.join(reading.dir, 'pack'))), at: Date.now() }, tell = () => writeFileAtomic(path.join(folder, ABOUT), Buffer.from(JSON.stringify(about)));
    this.writing = path.basename(folder);
    tell();
    const list = path.join(folder, LIST), note = (file: Written) => { written.push(file); fs.appendFileSync(list, linesOf([file])); };
    /** Copies a file beside its place, so that a cut-off copy never has its name. It is noted before it gets there. */
    const bring = async (from: string, to: string, mtimeMs: number, map?: true) => {
      const part = to + '.part', bytes = await fs.promises.readFile(from);
      await fs.promises.mkdir(path.dirname(to), { recursive: true });
      note({ file: to, sha256: hash(bytes), ...(map && { map }) });
      const giveUp = () => {
        written.splice(written.findIndex((one) => one.file === to), 1);
        fs.rmSync(part, { force: true });
      };
      try {
        await fs.promises.rm(part, { force: true });
        await copyToDisk(from, part);
        if (mtimeMs) await fs.promises.utimes(part, new Date(mtimeMs), new Date(mtimeMs));
      } catch (err) {
        giveUp();
        throw err;
      }
      /** Whether the name was still free */
      const place = () => {
        let placed = false;
        try { placed = placeNew(part, to); }
        finally { if (placed) fs.rmSync(part, { force: true }); else giveUp(); }
        return placed;
      };
      return { bytes, place };
    };
    const stemOf = (rel: string) => rel.slice(0, rel.length - path.posix.extname(rel).length).toLowerCase(), inGame = new Map<string, Array<{ rel: string; file: string }>>();
    for (const folder of ['scenery-gfx', 'textures', 'textures/edges'] as const) for (const { diskName, fullPath: file, sourcePriority } of scanner.getResolver().listCategoryEntries(folder)) {
      const rel = folder + '/' + diskName, stem = stemOf(rel);
      if (sourcePriority < 2) inGame.set(stem, [...inGame.get(stem) ?? [], { rel, file }]);
    }
    const planned = (rel: string, file: string) => pictures.has(rel) && fs.readFileSync(file).equals(fs.readFileSync(pictures.get(rel)!.file));
    const otherPicture = (rel: string) => new LibraryError(t('The game has another picture named {name} by now. Read the pack again.', { name: path.posix.basename(rel) }));
    const bringPicture = async (rel: string) => {
      const target = path.join(root, rel), { file, mtimeMs } = pictures.get(rel)!, others = inGame.get(stemOf(rel)) ?? [], other = others.find((one) => !planned(one.rel, one.file));
      if (other) throw otherPicture(other.rel);
      if (others.some((one) => one.rel === rel)) return;
      const { place } = await bring(file, target, mtimeMs);
      if (!place()) throw otherPicture(rel);
    };
    const brought = new Map<string, Promise<void>>();
    for (const { row, map } of chosen) {
      try {
        for (const rel of map.pictures) {
          if (!brought.has(rel)) brought.set(rel, bringPicture(rel));
          await brought.get(rel);
        }
        const target = freePlace(path.join(mapsDir, row.name + '.pms'));
        const { bytes, place } = await bring(map.file, target, map.mtimeMs, true);
        // What a deleted map left under this name makes way and waits for that map
        const follow = followWrittenMap(scanner, generatorDir, null, target, notes);
        if (!place()) throw new LibraryError(t('A file named {name} already exists in this folder.', { name: path.basename(target) }));
        follow(bytes, false);
        targets.push({ target, row });
      } catch (err) {
        if (!(err instanceof LibraryError)) console.error(`[Soldat Map Studio] ${row.name} could not be added:`, err);
        failed.push({ name: row.name, error: errorText(err) });
      }
    }
    // A picture whose maps could not be added is of no use
    const needed = new Set(targets.flatMap(({ row }) => offered.get(row.id)!.pictures.map((rel) => path.join(root, rel))));
    for (const { file } of written.filter((one) => !one.map && !needed.has(one.file))) {
      await fs.promises.unlink(file).then(() => { written.splice(written.findIndex((one) => one.file === file), 1); }, () => undefined);
    }
    writeFileAtomic(list, linesOf(written));
    about.finished = true;
    tell();
    if (!written.length) fs.rmSync(folder, { recursive: true, force: true });
    const meta = await scanner.scanAsync(true);
    await this.options.returned?.().catch((err) => console.error('[Soldat Map Studio] What the owner said of maps that were added again waits until the ratings can be read:', err));
    for (const { row } of targets) row.added = true;
    reading.addings.set(path.basename(folder), targets.map(({ row }) => row));
    console.log(`[Soldat Map Studio] Added maps: ${targets.length}, with ${written.length - targets.length} pictures, failed: ${failed.length}`);
    return { added: targets.map(({ target, row }) => ({ id: scanner.mapIdOf(target)!, name: path.basename(target, '.pms'), from: row.id })), files: written.map(({ file }) => file), failed,
      ...(written.length && { undo: { added: path.basename(folder) } }), meta };
  }

  private listOf(folder: string): Written[] | undefined {
    const list = path.join(this.options.backupsDir, folder, LIST);
    if (!ADDED.test(folder) || !fs.existsSync(list)) return undefined;
    // The last line can have been cut off
    return fs.readFileSync(list, 'utf8').split('\n').flatMap((line) => { try { return [JSON.parse(line) as Written]; } catch { return []; } });
  }

  /** Whether there is an adding under this name that can be taken back */
  public canTakeBack(folder: string): boolean {
    return !!this.listOf(folder);
  }

  /** The maps in the backups that were deleted after this time: one that comes back needs its pictures */
  private async deletedSince(time: number): Promise<MapIndexEntry[]> {
    const found: MapIndexEntry[] = [], pause = pauses();
    for (const { path: file } of await this.options.removedMaps?.list() ?? []) {
      // Moving a file there changes this time, but not the one of its content
      const stat = await fs.promises.stat(file).catch(() => undefined);
      if (!stat || stat.ctimeMs < time) continue;
      try { found.push(this.options.scanner.describeAt(file, file)); }
      catch { /* Emptied meanwhile */ }
      if (pause.due()) await pause.rest();
    }
    return found;
  }

  /** Removes what one adding has written: only files that are still the same, and no picture another map draws by now, also one in the bin.
   * `left` are the ids of the maps that went, `changed` the names of those that stay because they are other files now. */
  public async takeBack(folder: string): Promise<{ left: string[]; changed: string[]; failed: Array<{ name: string; error: string }> }> {
    const { scanner, generatorDir, backupsDir, notes } = this.options, files = this.listOf(folder) ?? [], left: string[] = [], changed: string[] = [], stuck: Array<{ one: Written; error: string }> = [];
    const remove = async (one: Written, id?: string) => {
      try {
        const bytes = await fs.promises.readFile(one.file);
        if (hash(bytes) !== one.sha256) { if (one.map) changed.push(path.basename(one.file, '.pms')); return; }
        await fs.promises.unlink(one.file);
        if (id) {
          left.push(id);
          // What he said of the map waits for this very file, and no other one that takes the name gets it
          const crc32 = soldatCrc32(bytes), fileSize = bytes.length, aside = asideId(id, auditKey({ crc32, fileSize }));
          try {
            notes?.userData.move('', id, aside);
            takeNames(generatorDir, [{ id: aside, was: id, crc32, fileSize, back: true }]);
          } catch (err) { console.error(`[Soldat Map Studio] What the owner said of ${id} stays under its name:`, err); }
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') stuck.push({ one, error: errorText(err) });
      }
    };
    // Ended in the middle, its pictures lie there without a map: the pack is still offered then
    if (files.length) writeFileAtomic(path.join(backupsDir, folder, ABOUT), Buffer.from(JSON.stringify({ ...this.about(folder), takingBack: true })));
    for (const one of files) if (one.map) await remove(one, scanner.mapIdAt(one.file));
    if (left.length) await scanner.removeMaps(left);
    // The pictures of a map that stays are drawn by it, also of one that came into the folder a moment ago
    await scanner.scanAsync(false);
    const entries = scanner.getAllEntries();
    if (files.some((one) => !one.map)) entries.push(...await this.deletedSince(this.about(folder).at));
    const drawn = new Set(entries.flatMap(({ sceneryAssets, textureInfo }) => [...sceneryAssets, textureInfo]
      .flatMap(({ diskFullPath, pngOverrideFullPath, edgeFullPath }) => [diskFullPath, pngOverrideFullPath, edgeFullPath].flatMap((file) => file ? [file.toLowerCase()] : []))));
    for (const one of files) if (!one.map && !drawn.has(one.file.toLowerCase())) await remove(one);
    if (stuck.length) writeFileAtomic(path.join(backupsDir, folder, LIST), linesOf(files.filter((one) => stuck.some((other) => other.one === one) || (!one.map && fs.existsSync(one.file)))));
    else fs.rmSync(path.join(backupsDir, folder), { recursive: true, force: true });
    // While the pack is still open they can be added again
    if (!stuck.length) for (const row of this.reading?.addings.get(folder) ?? []) if (!changed.includes(row.name)) delete row.added;
    await scanner.scanAsync(true);
    console.log(`[Soldat Map Studio] Added maps taken back: ${left.length}, changed since: ${changed.length}, failed: ${stuck.length}`);
    return { left, changed, failed: stuck.map(({ one, error }) => ({ name: path.basename(one.file), error })) };
  }
}

const linesOf = (files: readonly Written[]) => Buffer.from(files.map((one) => JSON.stringify(one) + '\n').join(''));
/** What he knows the pack by: its archive, or the first of the loose files */
const packName = (files: readonly string[]) => (files.find((file) => /\.(?:zip|smap|rar|7z)(?:\.\d+)?$/i.test(file)) ?? files.find((file) => /\.pms$/i.test(file)) ?? files[0])
  .replace(/(?:\.part\d+)?\.[a-z\d]+(?:\.\d+)?$/i, '');
const nameOf = ({ name }: CatalogFile) => name.replace(/\.pms$/i, '');

/** The name in the pack, or one like it that every computer can store */
function usableName(name: string): string {
  if (!mapFileNameProblem(name)) return name;
  const plain = fileNameFrom(name).slice(0, LONGEST_SERVER_NAME);
  return mapFileNameProblem(plain) ? `map_${plain}`.slice(0, LONGEST_SERVER_NAME).replace(/_+$/, '') : plain;
}

/** The name, or the next free one with a number as a map gets it that comes back from the backups */
function freeName(name: string, taken: ReadonlySet<string>): string {
  let free = name;
  for (let n = 2; taken.has(free.toLowerCase()); n++) free = numberedName(name, n);
  return free;
}

/** The map with other names of its pictures; nothing else in it changes */
function withPictures(bytes: Buffer, texture: string, scenery: ReadonlyMap<number, string>): Uint8Array {
  const map = parsePmsFull(bytes), content = keysOf(bytes).content;
  let written: Uint8Array = scenery.size ? patchPmsPropsAndScenery(bytes, map.props, map.scenery.map((one, i) => (scenery.has(i) ? { ...one, filename: scenery.get(i)! } : one))) : bytes;
  if (texture !== map.texture) written = patchPmsTexture(written, texture);
  const now = parsePmsSummary(written);
  if (now.texture !== texture || now.scenery.some((one, i) => one.filename !== (scenery.get(i) ?? map.scenery[i].filename)) || keysOf(Buffer.from(written)).content !== content) {
    throw new Error('The names of the pictures could not be changed in the map');
  }
  return written;
}
