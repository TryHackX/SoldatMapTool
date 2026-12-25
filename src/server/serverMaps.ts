import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { MapIndexEntry, ResolvedAssetInfo } from '../shared/apiTypes';
import { withMissingGrid } from '../shared/mapFaults';
import {
  checkSoldatMapLimits, isBottomless, isPropRenderable, makeDerivedMapName, mapLimitCounts, parsePmsFull, parsePmsSummary, patchPmsPropsAndScenery,
  soldatCrc32, type DerivedMapSuffix, type PmsMapData, type PmsProp, type PmsSceneryDef,
} from '../shared/pmsParser';
import { patchPropFields, propsWithScenery, pruneUnusedScenery, removeSceneryStyles } from '../shared/sceneryDependencies';
import type { ServerMap, ServerMapsAdded, ServerMapsRequest, ServerPack } from '../shared/serverMaps';
import { errorText } from './apiErrors';
import { followWrittenMap, type MapNotes } from './carriedRecords';
import { portableSegment } from './diskPath';
import { t, tp } from './i18n';
import type { SoldatMapWorkshop } from './mapFixerOptimizer';
import { packPreparedMaps } from './packBuilder';
import { flushFile, placeNew, WorkshopError, writeFileAtomic, type GeneratedOutputRegistry } from './safeFileWriter';
import type { SoldatMapScanner } from './soldatScanner';

/** A page that was closed cannot end its run. The pack is there, only the copies wait here for "Add to the library". */
const LEFT_ALONE_MS = 12 * 3600 * 1000;
/** Merging the layers of one map in the page can take minutes, in which nothing is asked here */
const AT_WORK_MS = 5 * 60 * 1000;
const NAME_LENGTH = 24;

/** A map with its own merged layers; both lie in the folder of the run */
interface ReadyMap {
  line: ServerMap;
  /** The copy as the pack builder sees it, with the pictures of the original */
  entry?: MapIndexEntry;
  layers: Array<{ name: string; file: string }>;
}

interface Run {
  dir: string;
  lastUsed: number;
  ready: Map<string, ReadyMap>;
  /** Names of files in the pack and of the layers in it, in small letters */
  taken: Set<string>;
  /** The maps of the library by their name in small letters, as they were at the start */
  library: Map<string, MapIndexEntry[]>;
  ended: AbortController;
  /** The step that runs; the folder is removed after it */
  work: Promise<unknown>;
  packed: boolean;
}

export interface ServerMapsOptions {
  scanner: SoldatMapScanner;
  workshop: SoldatMapWorkshop;
  packsDir: string;
  generatorDir: string;
  registry: GeneratedOutputRegistry;
  notes?: MapNotes;
}

/** Makes maps ready for a server. Everything happens on copies in a folder of the run; the library is only read until
 * the owner asks for the repaired maps. */
export class ServerMaps {
  private readonly runs = new Map<string, Run>();

  constructor(private readonly options: ServerMapsOptions) {}

  private get root() { return this.options.workshop.serverMapsRoot; }

  /** What a program that was closed in the middle of a run has left behind */
  removeLeftovers(): void {
    fs.rmSync(this.root, { recursive: true, force: true, maxRetries: 3 });
  }

  /** For the question before a restart */
  atWork(): string | undefined {
    return [...this.runs.values()].some(run => !run.packed && Date.now() - run.lastUsed < AT_WORK_MS)
      ? 'the pack of maps for a server, which has to be started again' : undefined;
  }

  /** The folders are read again first, so that a picture just put there counts as found */
  async start(): Promise<{ id: string; folder: string }> {
    for (const [id, run] of this.runs) if (Date.now() - run.lastUsed > LEFT_ALONE_MS) await this.end(id);
    await this.options.scanner.scanAsync(true);
    const id = randomUUID(), dir = path.join(this.root, id);
    const library = new Map<string, MapIndexEntry[]>();
    for (const map of this.options.scanner.getAllEntries()) {
      const key = map.baseName.toLowerCase();
      library.set(key, [...library.get(key) ?? [], map]);
    }
    fs.mkdirSync(dir, { recursive: true });
    this.runs.set(id, { dir, lastUsed: Date.now(), ready: new Map(), taken: new Set(), library, ended: new AbortController(), work: Promise.resolve(), packed: false });
    return { id, folder: dir };
  }

  async end(id: string): Promise<void> {
    const run = this.runs.get(id);
    if (!run) return;
    this.runs.delete(id);
    run.ended.abort();
    await run.work.catch(() => undefined);
    await fs.promises.rm(run.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  /** One step after the other, so that ending a run never removes the folder under one */
  private async step<T>(id: string, work: (run: Run) => Promise<T>): Promise<T> {
    const run = this.runs.get(id);
    if (!run) throw new WorkshopError(t('These copies are gone. Make the maps ready again.'), 404);
    const done = run.work.catch(() => undefined).then(() => {
      run.ended.signal.throwIfAborted();
      // A pack of thousands of maps takes longer than any waiting time
      run.lastUsed = Infinity;
      return work(run);
    });
    run.work = done;
    try { return await done; } finally { run.lastUsed = Date.now(); }
  }

  prepare(id: string, { maps }: ServerMapsRequest, stopped: () => boolean = () => false): Promise<ServerMap[]> {
    return this.step(id, async run => {
      const lines: ServerMap[] = [];
      for (const wanted of maps) {
        await new Promise<void>(resolve => setImmediate(resolve));
        if (stopped() || run.ended.signal.aborted) break;
        if (run.ready.has(wanted.id)) continue;
        const name = this.options.scanner.getMapEntry(wanted.id)?.baseName ?? wanted.id;
        let ready: ReadyMap;
        try {
          ready = await this.makeReady(run, wanted);
        } catch (err) {
          if (!(err instanceof WorkshopError)) console.error(`[Soldat Map Studio] ${wanted.id} could not be made ready for a server:`, err);
          ready = { line: { id: wanted.id, name, state: 'left-out', done: [], notes: [errorText(err)] }, layers: [] };
        }
        run.ready.set(wanted.id, ready);
        lines.push(ready.line);
      }
      return lines;
    });
  }

  private async makeReady(run: Run, { id, merged, notMerged }: ServerMapsRequest['maps'][number]): Promise<ReadyMap> {
    const { scanner, workshop } = this.options, resolver = scanner.getResolver(), entry = scanner.getMapEntry(id);
    if (!entry) throw new WorkshopError(t('The map is no longer in the library.'), 404);
    const line: ServerMap = { id, name: entry.baseName, state: 'fine', done: [], notes: [] };
    if (notMerged) line.notes.push(t('The layers were not merged: {reason}', { reason: notMerged.slice(0, 400) }));

    const original = readMap(entry.fullPath), mergedMap = merged === undefined ? undefined : this.mergedMap(run, merged);
    let bytes: Uint8Array = mergedMap ? readMap(mergedMap.file) : original, source = parseMap(bytes);
    if (source.version !== 11) line.notes.push(t('The file says format {version} instead of 11. Try the map on your server first.', { version: source.version }));
    if (source.parseWarnings.length) throw damaged(source.parseWarnings.map(warning => t(warning)).join(' '));
    const summary = parsePmsSummary(bytes, { inspectSectorReferences: true });
    const grid = summary.invalidSectorReferences ? undefined : withMissingGrid(bytes);
    if (summary.invalidSectorReferences || (!grid && isBottomless(source))) {
      throw new WorkshopError(t('The collision grid is damaged. Open the map in the editor and save it under another name, that repairs the grid.'), 400);
    }
    // The merged layers were made from the right sizes already, and merging gives a map its missing grid
    const unmerged = mergedMap ? parseMap(original) : source;
    if (isBottomless(unmerged)) line.done.push(t('Nothing was solid: players fell through the whole map. The copy has solid ground.'));
    if (grid) source = parseMap(bytes = grid);

    let { props, scenery }: { props: PmsProp[]; scenery: PmsSceneryDef[] } = source, changed = Boolean(mergedMap || grid);
    if (mergedMap) {
      const before = unmerged.props.filter(prop => isPropRenderable(prop, unmerged.scenery.length)).length;
      line.done.push(t('Layers merged: {before} objects became {after}', { before, after: props.length }));
    }
    const sizes = await workshop.recommendedSizes(id, entry.baseName, unmerged);
    if (sizes.length) {
      line.done.push(tp(sizes.length, '{n} object has the size meant for it again', '{n} objects have the size meant for them again'));
      if (!mergedMap) {
        const fixes = new Map(sizes.map(fix => [fix.propIndex, fix]));
        props = props.map((prop, i) => {
          const fix = fixes.get(i);
          return fix ? patchPropFields(prop, { width: fix.width, height: fix.height }) : prop;
        });
        changed = true;
      }
    }

    const packageRoot = resolver.packageRootForMap(entry.fullPath, entry.sourceId), layers = mergedMap?.layers ?? new Map<string, string>();
    const found: string[] = [], gone = new Map<string, number>(), removed = new Set<number>();
    scenery = scenery.map((def, i) => {
      if (layers.has(def.filename.toLowerCase())) return def;
      const { status, referencedName } = resolver.resolveMapAsset('scenery-gfx', def.filename, def.usedCount, packageRoot);
      if (status !== 'missing') return def;
      // The game looks for a .png in place of a .bmp, never the other way round
      const other = resolver.findBestRenderFile('scenery-gfx', def.filename, false, packageRoot);
      if (other) {
        const filename = path.posix.parse(referencedName).name + path.posix.extname(other.diskName);
        found.push(`${referencedName} → ${filename}`);
        return { ...def, filename };
      }
      removed.add(i + 1);
      gone.set(referencedName, (gone.get(referencedName) ?? 0) + def.usedCount);
      return def;
    });
    if (found.length || removed.size) {
      changed = true;
      const drawn = propsWithScenery({ props, scenery });
      if (drawn.lostCount) line.done.push(lostText(drawn.lostCount));
      ({ props, scenery } = removeSceneryStyles({ props: drawn.props, scenery }, removed));
    }
    if (found.length) line.done.push(tp(found.length, '{n} missing picture found under another ending: {files}', '{n} missing pictures found under another ending: {files}', { files: found.join(', ') }));
    if (gone.size) {
      line.done.push(tp(gone.size, '{n} missing picture taken out with its objects: {files}', '{n} missing pictures taken out with their objects: {files}',
        { files: [...gone].map(([file, count]) => `${file} × ${count}`).join(', ') }));
      const unread = scanner.getScanStatus().unavailableSources;
      if (unread.length) {
        line.notes.push(t('These map folders cannot be read now: {folders}. If the missing pictures lie there, connect the drive and make the pack again.',
          { folders: unread.map(source => source.path).join(', ') }));
      }
      if (!props.some(prop => isPropRenderable(prop, scenery.length))) line.notes.push(t('No scenery is left to see on the map.'));
    }

    // The game counts every record. A map that is too full may fit without what nobody ever sees.
    const violations = () => checkSoldatMapLimits(mapLimitCounts({ ...source, props, scenery }));
    if (changed || violations().length) {
      const lost = propsWithScenery({ props, scenery });
      let next = lost.props, hidden = 0;
      if (violations().some(({ key }) => key === 'maxProps')) {
        next = next.filter(prop => isPropRenderable(prop, scenery.length)).map((prop, index) => ({ ...prop, index }));
        hidden = lost.props.length - next.length;
      }
      const pruned = pruneUnusedScenery({ props: next, scenery });
      if (lost.lostCount) line.done.push(lostText(lost.lostCount));
      if (hidden) line.done.push(tp(hidden, '{n} switched-off object taken out, so that the map fits the limits of the game', '{n} switched-off objects taken out, so that the map fits the limits of the game'));
      if (pruned.removedCount) line.done.push(tp(pruned.removedCount, '{n} scenery that no object uses taken off the list', '{n} sceneries that no object uses taken off the list'));
      if (lost.lostCount || hidden || pruned.removedCount) {
        changed = true;
        ({ props, scenery } = pruned);
      }
    }
    const over = violations();
    if (over.length) {
      throw new WorkshopError(t('The game does not load the map, it has too much of: {limits}.', { limits: over.map(v => `${t(v.label)} ${v.value} > ${v.limit}`).join(', ') }) +
        (over.some(({ key }) => key === 'maxProps') && !mergedMap ? ' ' + t('Merging the layers would help.') : ''), 400);
    }

    const texture = resolver.resolveMapAsset('textures', source.texture, source.polygons.length, packageRoot);
    if (texture.status === 'missing') line.notes.push(t('The texture {file} is missing. Players see the default texture of the game instead.', { file: texture.referencedName }));

    const named = this.nameFor(run, entry, bytes, changed ? { map: source, props, scenery, layers, suffix: mergedMap?.suffix ?? '_f' } : undefined);
    if (changed) check(named.bytes, props, scenery);
    if (!changed && named.name !== entry.baseName) line.notes.push(t('Another map in the pack has the same name, so this one gets a number.'));
    line.state = changed ? 'repaired' : 'fine';
    line.fileName = named.name + '.pms';

    const mapsDir = path.join(run.dir, 'maps'), copy = path.join(mapsDir, line.fileName), { atime, mtime } = fs.statSync(entry.fullPath);
    fs.mkdirSync(mapsDir, { recursive: true });
    fs.writeFileSync(copy, named.bytes, { flag: 'wx' });
    fs.utimesSync(copy, atime, mtime);
    const described = scanner.describeAt(path.join(path.dirname(entry.fullPath), line.fileName), copy);
    const own = new Map(named.layers.map(layer => [layer.name.toLowerCase(), layer]));
    const pictures = described.sceneryAssets.map(asset => {
      const layer = own.get(asset.referencedName.toLowerCase());
      return layer ? layerAsset(layer, asset.usedCount) : asset;
    });
    const misspelt = [described.textureInfo, ...pictures].filter(asset => asset.status === 'case-mismatch').length;
    if (misspelt) line.done.push(tp(misspelt, '{n} file gets the letter case this map uses, for servers on Linux', '{n} files get the letter case this map uses, for servers on Linux'));
    run.taken.add(line.fileName.toLowerCase());
    for (const layer of named.layers) run.taken.add(layer.name.toLowerCase());
    // The id leads the pack builder to the notes of the original about its missing files
    return { line, entry: { ...described, id, fullPath: copy, sceneryAssets: pictures }, layers: named.layers };
  }

  /** The map whose layers the page has merged into a folder of this run */
  private mergedMap(run: Run, folder: string) {
    const base = path.join(run.dir, 'merged', portableSegment(path.basename(folder), 'map'));
    const names = fs.existsSync(path.join(base, 'maps')) ? fs.readdirSync(path.join(base, 'maps')).filter(name => name.endsWith('.pms')) : [];
    if (names.length !== 1) throw new WorkshopError(t('The merged map is not there.'), 400);
    const name = names[0].slice(0, -4), pictures = path.join(base, 'scenery-gfx');
    return {
      file: path.join(base, 'maps', names[0]),
      suffix: (/_f_o$/i.test(name) ? '_f_o' : '_o') as DerivedMapSuffix,
      layers: new Map((fs.existsSync(pictures) ? fs.readdirSync(pictures) : []).map(file => [file.toLowerCase(), path.join(pictures, file)])),
    };
  }

  /** A map that stays as it is keeps its name, because players may have it already. A repaired one gets a name no other
   * map has, or the name of the same repair in the library. */
  private nameFor(run: Run, entry: MapIndexEntry, bytes: Uint8Array,
    repaired?: { map: PmsMapData; props: PmsProp[]; scenery: PmsSceneryDef[]; layers: ReadonlyMap<string, string>; suffix: DerivedMapSuffix }) {
    const resolver = this.options.scanner.getResolver();
    const stem = portableSegment(repaired ? entry.baseName.replace(/_f$/i, '') || entry.baseName : entry.baseName, 'map');
    for (let n = 1; ; n++) {
      const numbered = n === 1 ? stem : `${stem.slice(0, NAME_LENGTH - (repaired?.suffix.length ?? 0) - `_${n}`.length)}_${n}`;
      const name = repaired ? makeDerivedMapName(numbered, repaired.suffix, NAME_LENGTH) : numbered, key = name.toLowerCase();
      let copy = bytes, layers: ReadyMap['layers'] = [];
      if (repaired) {
        const names = new Map([...repaired.layers].map(([layer, file]) => [layer, name + '_' + /[^_]+(?:_\d+)?\.png$/i.exec(path.basename(file))![0]]));
        layers = [...repaired.layers].map(([layer, file]) => ({ name: names.get(layer)!, file }));
        copy = patchPmsPropsAndScenery(bytes, repaired.props, repaired.scenery.map(def => ({ ...def, filename: names.get(def.filename.toLowerCase()) ?? def.filename })));
      }
      const isCopy = (map: MapIndexEntry) => map.crc32 >>> 0 === soldatCrc32(copy) && map.fileSize === copy.byteLength;
      if (run.taken.has(key + '.pms')) {
        const other = [...run.ready.values()].find(({ line }) => line.fileName?.toLowerCase() === key + '.pms')!.entry!;
        if (isCopy(other)) throw new WorkshopError(t('The same map is in the pack already.'), 409);
        continue;
      }
      // Only the first name of an unchanged map is its own
      if ((repaired || n > 1) && !(run.library.get(key) ?? []).every(isCopy)) continue;
      const foreign = ({ name: layer, file }: ReadyMap['layers'][number]) => {
        const there = resolver.getExactDiskEntry('scenery-gfx', layer);
        return there && !(there.size === fs.statSync(file).size && fs.readFileSync(there.fullPath).equals(fs.readFileSync(file)));
      };
      if (layers.some(layer => run.taken.has(layer.name.toLowerCase()) || foreign(layer))) continue;
      return { name, bytes: copy, layers };
    }
  }

  pack(id: string, packName: string, signal: AbortSignal, downloadLink: (file: string) => string): Promise<ServerPack> {
    return this.step(id, async run => {
      const maps = [...run.ready.values()].flatMap(({ entry }) => entry ?? []);
      if (!maps.length) throw new WorkshopError(t('No map is left for the pack.'), 400);
      const stop = AbortSignal.any([signal, run.ended.signal]);
      const { outputPath, fileName, sizeBytes, fileCount, warnings } = await packPreparedMaps({
        packName, mapIds: [], outputFormat: 'zip', excludeVanillaAssets: true, excludeUnusedScenery: false, includePngOverrides: true,
        includeEdgeTextures: true, fixLinuxCase: true, generateMapsListTxt: true, generateReadmeManifest: true, generateCrcManifest: true,
      }, this.options.scanner, this.options.packsDir, maps, stop);
      const reportPath = outputPath.replace(/\.zip$/i, '') + '_report.txt';
      try {
        stop.throwIfAborted();
        writeFileAtomic(reportPath, Buffer.from(reportText(fileName, [...run.ready.values()].map(({ line }) => line), warnings), 'utf8'));
        run.packed = true;
        return { outputPath, fileName, sizeBytes, fileCount, warnings, reportPath, downloadUrl: downloadLink(outputPath) };
      } catch (err) {
        fs.rmSync(outputPath, { force: true });
        throw err;
      }
    });
  }

  /** Puts the repaired copies beside their originals. Nothing is replaced; category and exclusion go along as with every copy. */
  addToLibrary(id: string): Promise<ServerMapsAdded> {
    return this.step(id, async run => {
      const { scanner, generatorDir, registry, notes } = this.options, result: ServerMapsAdded = { added: [], failed: [] };
      for (const { line, entry, layers } of run.ready.values()) {
        if (line.state !== 'repaired' || !entry) continue;
        const written: string[] = [], original = scanner.getMapEntry(line.id);
        await new Promise<void>(resolve => setImmediate(resolve));
        try {
          if (!original) throw new WorkshopError(t('The map is no longer in the library.'), 404);
          const target = path.join(path.dirname(original.fullPath), line.fileName!), bytes = fs.readFileSync(entry.fullPath);
          if (fs.existsSync(target)) {
            if (!fs.readFileSync(target).equals(bytes)) throw new WorkshopError(t('Another map has the name {file} meanwhile.', { file: line.fileName! }), 409);
          } else {
            flushFile(entry.fullPath);
            const pictures = path.join(scanner.getResolver().packageRootForMap(original.fullPath, original.sourceId) ?? scanner.getSoldatPath(), 'scenery-gfx');
            for (const layer of layers) {
              fs.mkdirSync(pictures, { recursive: true });
              const picture = path.join(pictures, layer.name);
              flushFile(layer.file);
              if (placeNew(layer.file, picture)) written.push(picture);
              else if (!fs.readFileSync(picture).equals(fs.readFileSync(layer.file))) {
                throw new WorkshopError(t('Another picture has the name {file} meanwhile.', { file: layer.name }), 409);
              }
            }
            const follow = followWrittenMap(scanner, generatorDir, line.id, target, notes);
            if (!placeNew(entry.fullPath, target)) throw new WorkshopError(t('Another map has the name {file} meanwhile.', { file: line.fileName! }), 409);
            written.length = 0;
            const records = follow(bytes, true);
            registry.record(target, bytes, { kind: layers.length ? '_o' : '_f', sourceMapId: line.id });
            if (records?.error) result.failed.push({ name: line.fileName!, error: t('The map is saved, but its rating and category could not follow: {reason}', { reason: records.error }) });
          }
          result.added.push(line.fileName!);
        } catch (err) {
          for (const file of written) fs.rmSync(file, { force: true });
          if (!(err instanceof WorkshopError)) console.error(`[Soldat Map Studio] ${line.fileName} could not be added to the library:`, err);
          result.failed.push({ name: line.fileName!, error: errorText(err) });
        }
      }
      if (result.added.length) await scanner.scanAsync(true);
      return result;
    });
  }
}

function readMap(file: string): Buffer {
  try { return fs.readFileSync(file); }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new WorkshopError(t('The file of the map is gone.'), 404);
    throw err;
  }
}

const damaged = (reason: string) => new WorkshopError(t('The file is damaged: {reason}', { reason }), 400);

function parseMap(bytes: Uint8Array): PmsMapData {
  try { return parsePmsFull(bytes); } catch (err) { throw damaged(t(err instanceof Error ? err.message : String(err))); }
}

const lostText = (count: number) => tp(count, '{n} object without a picture was left out. The game never drew it.', '{n} objects without a picture were left out. The game never drew them.');

/** A repaired copy is read again before anybody gets it */
function check(bytes: Uint8Array, props: PmsProp[], scenery: PmsSceneryDef[]) {
  const written = parsePmsSummary(bytes, { inspectSectorReferences: true });
  if (written.parseWarnings.length || written.invalidActivePropStyles || written.invalidSectorReferences ||
    written.propCount !== props.length || written.scenery.length !== scenery.length) {
    throw new WorkshopError(t('The repaired copy did not pass the check, so the map stays out.'), 500);
  }
}

const layerAsset = ({ name, file }: { name: string; file: string }, usedCount: number): ResolvedAssetInfo => ({
  category: 'scenery-gfx', referencedName: name, diskName: name, diskFullPath: file, pngOverrideDiskName: null, pngOverrideFullPath: null,
  isVanilla: false, status: 'custom', usedCount, fileSize: fs.statSync(file).size,
});

function reportText(packName: string, lines: readonly ServerMap[], warnings: readonly string[]): string {
  const text = [packName, ''];
  for (const [state, title] of [['repaired', t('Repaired')], ['left-out', t('Left out')], ['fine', t('Fine as they were')]] as const) {
    const group = lines.filter(line => line.state === state);
    if (!group.length) continue;
    text.push(`${title} (${group.length})`);
    for (const line of group) {
      text.push(`  ${line.name}${line.fileName && line.fileName !== line.name + '.pms' ? ' → ' + line.fileName : ''}`);
      for (const sentence of [...line.done, ...line.notes]) text.push('    ' + sentence);
    }
    text.push('');
  }
  if (warnings.length) text.push(t('Files of the pack'), ...warnings.map(warning => '  ' + warning), '');
  return text.join('\r\n');
}
