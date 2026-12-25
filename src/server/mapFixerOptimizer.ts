import { diskPathKey, isInside } from './diskPath';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import {
  BakedSceneryTileUpload,
  BatchScanFixItem,
  BatchScanFixResponse,
  DerivedTargetCheck,
  FixBatchResponse,
  FixMapRequest,
  FixMapResponse,
  MapFixAnalysisResponse,
  MapOptimizePlanResponse,
  OptimizeLayerGroupPlan,
  OptimizeMapOptions,
  OptimizePropFix,
  OptimizePreservedPropInfo,
  OptimizeSaveResponse,
  OverwritePolicy,
  SceneryFixIssueGroup,
  SceneryFixReason,
} from '../shared/apiTypes';
import {
  checkSoldatMapLimits,
  computePropAabb,
  currentDosTimestamp,
  fitsPascalShortString,
  isPropAabbOnMap,
  isPropRenderable,
  makeDerivedMapName,
  makeOptimizeOutputName,
  mapLimitCounts,
  parsePmsFull,
  patchPmsPropsAndScenery,
  patchPmsTexture,
  PmsBounds,
  PmsMapData,
  PmsProp,
  PmsSceneryDef,
  soldatCrc32,
  worsenedMapLimits,
} from '../shared/pmsParser';
import { bakeTilesFor, estimateTileCrop, MAX_BAKE_TILES } from '../shared/bakeTiling';
import { withMissingGrid } from '../shared/mapFaults';
import { derivedNamesOf, stripDerivedSuffix } from '../shared/mapFamily';
import { decodeBmpToRgba, isBufferBmpMagic } from './bmpDecoder';
import { patchPropFields, propsWithScenery, pruneUnusedScenery } from '../shared/sceneryDependencies';
import { errorText } from './apiErrors';
import { t } from './i18n';
import { BackupSession } from './backupFolder';
import {
  GeneratedOutputRecord,
  GeneratedOutputRegistry,
  WorkshopError,
  writeFileAtomic,
} from './safeFileWriter';
import { SoldatMapScanner } from './soldatScanner';
import { followWrittenMap, type MapNotes } from './carriedRecords';

export { WorkshopError };

// Explicit canonical Soldat 1.6 dimensions (overrides unreferenced or 1.7.1-remastered official map entries)
const FALLBACK_CANONICAL_16_DIMS: Record<string, { w: number; h: number }> = {
  'amb_fog_ground-sk': { w: 160, h: 52 },
  deagle5_crate: { w: 37, h: 37 },
  blankfade2: { w: 92, h: 92 },
  'jungletree2.1': { w: 34, h: 88 },
  fx_p_cloud1: { w: 640, h: 480 },
  fx_p_cloud2: { w: 640, h: 420 },
  fx_p_cloud4: { w: 640, h: 480 },
};

const MAX_CONSECUTIVE_FAILURES = 5;

// Unfinished optimize upload sessions are discarded after this long
const OPTIMIZE_SESSION_TTL_MS = 30 * 60 * 1000;

function isPowerOfTwo(n: number): boolean {
  return n >= 16 && (n & (n - 1)) === 0;
}

interface OptimizeSession {
  id: string;
  mapId: string;
  options: OptimizeMapOptions;
  tempDir: string;
  tiles: Array<BakedSceneryTileUpload & { tempPath: string }>;
  lastActivity: number;
  committing: boolean;
  pendingUploads: number;
}

export type { OverwritePolicy };

export class SoldatMapWorkshop {
  private scanner: SoldatMapScanner;
  private exportsRoot: string;
  /** Maps being made ready for a server. What is written here is thrown away again, so nothing is noted about it. */
  public readonly serverMapsRoot: string;
  private sessionsRoot: string;
  private registry: GeneratedOutputRegistry;
  private backupsRoot: string;

  private cachedSoldatRoot = '';
  private canonicalVanillaDims = new Map<string, { w: number; h: number }>();
  private imgDimsCache = new Map<string, { w: number; h: number } | null>();
  private optimizeSessions = new Map<string, OptimizeSession>();

  constructor(
    scanner: SoldatMapScanner,
    exportsRoot: string,
    cacheRoot: string,
    backupsRoot: string,
    /** The folder with the owner's ratings and categories */
    private readonly generatorDir: string,
    registry?: GeneratedOutputRegistry,
    private readonly notes?: MapNotes
  ) {
    this.scanner = scanner;
    this.exportsRoot = exportsRoot;
    this.backupsRoot = backupsRoot;
    this.sessionsRoot = path.join(cacheRoot, 'optimize-sessions');
    this.serverMapsRoot = path.join(cacheRoot, 'server-maps');
    this.registry = registry ?? new GeneratedOutputRegistry(path.join(cacheRoot, 'generated-outputs.json'));
  }

  /**
   * Called once the server owns its port: leftovers of a previous run can never be committed anymore.
   * (Doing this in the constructor would let a second, failing launch wipe the running instance's uploads.)
   */
  public cleanupLeftoverSessions(): void {
    try {
      fs.rmSync(this.sessionsRoot, { recursive: true, force: true });
    } catch {
      // Ignore
    }
    const timer = setInterval(() => this.pruneStaleSessions(), 5 * 60 * 1000);
    timer.unref?.();
  }

  public invalidateCaches(): void {
    this.cachedSoldatRoot = '';
    this.canonicalVanillaDims.clear();
    this.imgDimsCache.clear();
  }

  private ensureCanonicalVanillaTable(): void {
    const soldatRoot = this.scanner.getResolver().getRoot();
    if (this.cachedSoldatRoot === soldatRoot && this.canonicalVanillaDims.size > 0) {
      return;
    }

    this.cachedSoldatRoot = soldatRoot;
    this.canonicalVanillaDims.clear();

    for (const [k, v] of Object.entries(FALLBACK_CANONICAL_16_DIMS)) {
      this.canonicalVanillaDims.set(k.toLowerCase(), v);
    }

    const roPath = path.join(soldatRoot, 'readonly.txt');
    const mapsDir = path.join(soldatRoot, 'maps');
    if (!fs.existsSync(roPath) || !fs.existsSync(mapsDir)) return;

    const officialMapNames = new Set<string>();
    try {
      const lines = fs.readFileSync(roPath, 'utf-8').split(/\r?\n/);
      for (const raw of lines) {
        const clean = raw.trim().replace(/\\/g, '/').toLowerCase();
        if (clean.startsWith('maps/') && clean.endsWith('.pms')) {
          officialMapNames.add(path.posix.basename(clean));
        }
      }

      const freqByStem = new Map<string, Map<string, { w: number; h: number; count: number }>>();
      for (const file of fs.readdirSync(mapsDir)) {
        if (!officialMapNames.has(file.toLowerCase())) continue;
        try {
          const buf = fs.readFileSync(path.join(mapsDir, file));
          const pms = parsePmsFull(buf);
          for (const p of pms.props) {
            if (!isPropRenderable(p, pms.scenery.length)) continue;
            if (p.width <= 0 || p.height <= 0) continue;
            const scName = pms.scenery[p.style - 1].filename;
            const stem = scName.toLowerCase().replace(/\.[^.]+$/, '');
            let m = freqByStem.get(stem);
            if (!m) {
              m = new Map();
              freqByStem.set(stem, m);
            }
            const key = `${p.width}x${p.height}`;
            const prev = m.get(key);
            if (prev) prev.count++;
            else m.set(key, { w: p.width, h: p.height, count: 1 });
          }
        } catch {
          // Ignore single unreadable map
        }
      }

      for (const [stem, freq] of freqByStem.entries()) {
        let best: { w: number; h: number; count: number } | null = null;
        for (const item of freq.values()) {
          if (!best || item.count > best.count) best = item;
        }
        if (best) {
          this.canonicalVanillaDims.set(stem, { w: best.w, h: best.h });
        }
      }
    } catch {
      // Ignore readonly scan error
    }

    // Re-apply explicit overrides last so remastered 1.7.1 official maps (e.g. fx_p_cloud1 at 2048x1536) cannot clobber 1.6 dims
    for (const [k, v] of Object.entries(FALLBACK_CANONICAL_16_DIMS)) {
      this.canonicalVanillaDims.set(k.toLowerCase(), v);
    }
  }

  private async getImageDimensionsSafe(fullPath: string): Promise<{ w: number; h: number } | null> {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(fullPath);
    } catch {
      return null;
    }
    // Keyed by mtime + size so regenerated files (e.g. re-baked `_o` tiles) are never served stale dims
    const cacheKey = `${diskPathKey(fullPath)}|${stat.mtimeMs}|${stat.size}`;
    if (this.imgDimsCache.has(cacheKey)) {
      return this.imgDimsCache.get(cacheKey) ?? null;
    }

    let res: { w: number; h: number } | null = null;
    try {
      const buf = fs.readFileSync(fullPath);
      if (isBufferBmpMagic(buf)) {
        const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
        const dibHeaderSize = view.getUint32(14, true);
        if (dibHeaderSize === 12) {
          const w = view.getUint16(18, true);
          const h = view.getUint16(20, true);
          if (w > 0 && h > 0) res = { w, h };
        } else if (dibHeaderSize >= 40) {
          const w = Math.abs(view.getInt32(18, true));
          const h = Math.abs(view.getInt32(22, true));
          if (w > 0 && h > 0 && w <= 32768 && h <= 32768) res = { w, h };
        }
        if (!res) {
          const decoded = decodeBmpToRgba(buf);
          res = { w: decoded.width, h: decoded.height };
        }
      } else {
        const meta = await sharp(buf).metadata();
        if (meta.width && meta.height) res = { w: meta.width, h: meta.height };
      }
    } catch {
      res = null;
    }

    if (this.imgDimsCache.size > 20000) this.imgDimsCache.clear();
    this.imgDimsCache.set(cacheKey, res);
    return res;
  }

  /**
   * Analyzes a map for Soldat 1.7.1 stretched / enlarged scenery bugs (_f.pms).
   */
  public async analyzeMapFor171Fix(
    mapId: string,
    maxBaseLength = 24
  ): Promise<MapFixAnalysisResponse> {
    const entry = this.scanner.getMapEntry(mapId);
    const fullPath = this.scanner.getMapFilePath(mapId);
    if (!entry || !fullPath || !fs.existsSync(fullPath)) {
      throw new WorkshopError(t('Map file not found: {id}', { id: mapId }), 404);
    }

    const rawBytes = fs.readFileSync(fullPath);
    const pms = parsePmsFull(rawBytes);
    return this.analyzeParsedMap(mapId, entry.baseName, pms, maxBaseLength);
  }

  /** Size of a scenery of the game by its name, from the 1.6 table or the .bmp the game brings; null for any other name */
  private async classicSizeOf(
    name: string,
    dimsOf: (fullPath: string) => Promise<{ w: number; h: number } | null>
  ): Promise<{ w: number; h: number } | null> {
    const known = this.canonicalVanillaDims.get(name);
    if (known) return known;
    const resolver = this.scanner.getResolver();
    if (!resolver.isVanillaAsset('scenery-gfx', `${name}.bmp`)) return null;
    const file = resolver.findBestRenderFile('scenery-gfx', `${name}.bmp`, true);
    return file?.diskName.toLowerCase().endsWith('.bmp') ? dimsOf(file.fullPath) : null;
  }

  private async analyzeParsedMap(
    mapId: string,
    baseName: string,
    pms: PmsMapData,
    maxBaseLength: number,
    dimsMemo: Map<string, { w: number; h: number } | null> = new Map()
  ): Promise<MapFixAnalysisResponse> {
    this.ensureCanonicalVanillaTable();
    const resolver = this.scanner.getResolver();
    const entry = this.scanner.getMapEntry(mapId);
    const packageRoot = entry ? resolver.packageRootForMap(entry.fullPath, entry.sourceId) : undefined;
    // Image sizes are looked up once per file (per map, or per whole batch when a memo is shared)
    const dimsOf = async (fullPath: string) => {
      const key = diskPathKey(fullPath);
      if (dimsMemo.has(key)) return dimsMemo.get(key) ?? null;
      const dims = await this.getImageDimensionsSafe(fullPath);
      dimsMemo.set(key, dims);
      return dims;
    };

    const groupsMap = new Map<string, SceneryFixIssueGroup>();
    let totalActiveProps = 0;

    for (let idx = 0; idx < pms.props.length; idx++) {
      const p = pms.props[idx];
      if (!isPropRenderable(p, pms.scenery.length)) continue;
      totalActiveProps++;

      const scDef = pms.scenery[p.style - 1];
      const scName = scDef.filename;
      if (!scName) continue;

      const stem = scName.toLowerCase().replace(/\.[^.]+$/, '');
      const scLower = scName.toLowerCase();
      const refsBmp = scLower.endsWith('.bmp');
      const hdRenderEntry = resolver.findBestRenderFile('scenery-gfx', scName, false, packageRoot);
      const fromPack = hdRenderEntry && hdRenderEntry.sourcePriority >= 2;
      const isVanilla = !fromPack && resolver.isVanillaAsset('scenery-gfx', scName);
      const canonical = fromPack ? null : this.canonicalVanillaDims.get(stem) ?? null;
      // A cleaned library names its files s_<name>_<13 characters>, and many of them are HD pictures of the game's own art
      const cleanedFrom = /^s_(.+)_[0-9a-z]{13}$/.exec(stem)?.[1];
      const classic = cleanedFrom ? await this.classicSizeOf(cleanedFrom, dimsOf) : null;
      if (classic?.w === p.width && classic.h === p.height) continue;
      const classicRenderEntry = refsBmp
        ? resolver.findBestRenderFile('scenery-gfx', scName, true, packageRoot)
        : hdRenderEntry;

      const diskDims = hdRenderEntry
        ? await dimsOf(hdRenderEntry.fullPath)
        : null;
      const classicDims =
        refsBmp && classicRenderEntry && classicRenderEntry.fullPath !== hdRenderEntry?.fullPath
          ? await dimsOf(classicRenderEntry.fullPath)
          : classicDimsFallback(classicRenderEntry?.diskName, diskDims);

      // An HD picture of the game's own art has the classic size at 1x. A map that stores the size of the picture itself
      // was laid out with it, or saved wrongly by the old PolyWorks: the cleaned name does not tell which, so it stays
      const hdOfClassic =
        classic && diskDims && diskDims.w >= classic.w * 1.9 && diskDims.h >= classic.h * 1.9 &&
        Math.abs(diskDims.w / classic.w / (diskDims.h / classic.h) - 1) < 0.04 &&
        (p.width !== diskDims.w || p.height !== diskDims.h);

      // Determine true 1x classic dimensions
      let true1x: { w: number; h: number } | null = canonical ?? (hdOfClassic ? classic : null);
      if (!true1x && !isVanilla) {
        if (refsBmp && classicDims) {
          true1x = classicDims;
        } else if (diskDims) {
          true1x = diskDims;
        }
      }

      if (!true1x && diskDims && isVanilla) {
        // Unreferenced vanilla HD texture -> infer 1x by 4.5x factor
        true1x = {
          w: Math.max(1, Math.round(diskDims.w / 4.5)),
          h: Math.max(1, Math.round(diskDims.h / 4.5)),
        };
      }

      if (!true1x) continue;

      let detectedReason: SceneryFixReason | null = null;
      let reasonLabel = '';
      const expectedW = true1x.w;
      const expectedH = true1x.h;
      let recommended = false;

      if (p.width <= 0 || p.height <= 0) {
        detectedReason = 'invalid_zero_dims';
        reasonLabel = t('Zero / negative size in the PMS (the scenery is invisible or mirrored in game)');
        recommended = true;
      } else if (p.width !== true1x.w || p.height !== true1x.h) {
        // Check if this is an HD-upscaled vanilla/pack texture stored at HD dimensions in PMS
        const isHdStoredInPms =
          diskDims !== null &&
          diskDims.w >= true1x.w * 1.9 &&
          diskDims.h >= true1x.h * 1.9 &&
          Math.abs(p.width - diskDims.w) <= 1 &&
          Math.abs(p.height - diskDims.h) <= 1;

        if (isHdStoredInPms) {
          const maxAbsScale = Math.max(Math.abs(p.scaleX), Math.abs(p.scaleY));
          // If scale was NOT compensated down (~0.22 for 4.5x, ~0.125 for 8x), it's 4.5x-8x enlarged!
          if (maxAbsScale >= 0.55) {
            detectedReason = 'hd_upscale_enlarged';
            const factor = (diskDims!.w / true1x.w).toFixed(1).replace(/\.0$/, '');
            reasonLabel = t('HD scenery enlarged {factor}× after saving in the old PolyWorks', { factor });
            recommended = true;
          }
          // Otherwise maxAbsScale < 0.55 -> mapper intentionally scaled down HD asset in 1.7.1 PolyWorks; leave intact!
        } else {
          // Check if custom disk file is a uniform HD upscale of an already-correct 1x PMS dimension!
          const isUniformCustomHdPack =
            !canonical &&
            !isPowerOfTwo(p.width) &&
            !isPowerOfTwo(p.height) &&
            true1x.w >= p.width * 2 &&
            true1x.h >= p.height * 2 &&
            Math.abs(true1x.w / p.width - true1x.h / p.height) < 0.04;

          if (!isUniformCustomHdPack) {
            const pmsAspect = p.width / p.height;
            const trueAspect = true1x.w / true1x.h;
            const aspectDiffRatio = Math.abs(pmsAspect - trueAspect) / Math.max(pmsAspect, trueAspect);
            const isPotBug = isPowerOfTwo(p.width) && isPowerOfTwo(p.height);

            detectedReason = 'pot_or_stale';
            const sizeChange = { from: `${p.width}×${p.height}`, to: `${true1x.w}×${true1x.h}` };
            // A 1x1 file is a placeholder for a missing image, never the size the author meant. A picture about twice as
            // large or more in both directions is an HD version of the one the map was made with
            const otherPicture = (true1x.w <= 1 && true1x.h <= 1) ||
              (true1x.w >= p.width * 1.9 && true1x.h >= p.height * 1.9);
            if (isPotBug && aspectDiffRatio > 0.03) {
              reasonLabel = t('Picture stretched to a power of two ({from} → {to})', sizeChange);
              recommended = !otherPicture;
            } else if (isPotBug) {
              reasonLabel = t('Wrong size from MapMaker, a power of two ({from} → {to})', sizeChange);
              // The same proportions, but larger and scaled down: laid out with a larger picture and already right on the screen
              const laidOutLarger = p.width >= true1x.w * 1.9 && p.height >= true1x.h * 1.9 &&
                Math.max(Math.abs(p.scaleX), Math.abs(p.scaleY)) < 0.55;
              recommended = !otherPicture && !laidOutLarger;
            } else {
              // Sizes that are not powers of two were recorded from the image the author really used, and the game
              // draws props at the size saved in the map. A different file with the same name (another pack, an HD
              // remake, the default .bmp behind a custom .png) does not make the map wrong: resizing to that file
              // breaks the layout — e.g. water strips laid edge to edge shrink into islands. Offered, not ticked.
              reasonLabel = `${
                aspectDiffRatio > 0.03
                  ? t('Distorted scenery proportions ({from} → {to})', sizeChange)
                  : t('Size differs from the file ({from} → {to})', sizeChange)
              } — ${t('probably not the file the map was made with; the game uses the size saved in the map')}`;
              recommended = false;
            }
          }
        }
      }

      if (!detectedReason) continue;

      const groupKey = `${scName.toLowerCase()}::${p.width}x${p.height}->${expectedW}x${expectedH}::${detectedReason}`;
      let grp = groupsMap.get(groupKey);
      if (!grp) {
        grp = {
          key: groupKey,
          sceneryName: scName,
          isVanilla,
          reason: detectedReason,
          reasonLabel,
          pmsWidth: p.width,
          pmsHeight: p.height,
          expectedWidth: expectedW,
          expectedHeight: expectedH,
          sampleScaleX: p.scaleX,
          sampleScaleY: p.scaleY,
          propIndices: [],
          recommended,
        };
        groupsMap.set(groupKey, grp);
      }
      grp.recommended &&= recommended;
      grp.propIndices.push(idx);
    }

    const issues = Array.from(groupsMap.values()).sort((a, b) => {
      if (a.recommended !== b.recommended) return a.recommended ? -1 : 1;
      return b.propIndices.length - a.propIndices.length;
    });

    const affectedPropCount = issues
      .filter((i) => i.recommended)
      .reduce((acc, i) => acc + i.propIndices.length, 0);

    const unusedSceneryCount = pms.scenery.filter((s) => s.usedCount === 0).length;

    return {
      mapId,
      baseName,
      derivedBaseName: makeDerivedMapName(baseName, '_f', maxBaseLength),
      maxBaseLength,
      totalActiveProps,
      affectedPropCount,
      unusedSceneryCount,
      issues,
    };
  }

  // ---------------------------------------------------------------------------------------------
  // Generated-output registry (lets the UI tell "my previous _f/_o output" from an unrelated map)
  // ---------------------------------------------------------------------------------------------

  /** The record of an unchanged file the workshop wrote; a map saved in the editor is the owner's own work */
  private getResultRecord(outputPath: string): GeneratedOutputRecord | null {
    const rec = this.registry.getRecord(outputPath);
    return rec?.kind === 'editor' ? null : rec;
  }

  /** The library map a name with one of our suffixes was made from, or null */
  private originalOf(baseName: string): string | null {
    const derived = baseName.toLowerCase(), original = stripDerivedSuffix(derived);
    if (original === derived) return null;
    const names = this.scanner.getAllEntries().map((e) => e.baseName);
    // A long name was shortened before it got the suffix
    return names.find((name) => name.toLowerCase() === original) ??
      names.find((name) => name.toLowerCase().startsWith(original) && derivedNamesOf(name).has(derived)) ?? null;
  }

  /** The pictures other maps of the library draw, by name without extension: the game takes a .png for a .bmp too */
  private drawnByOthers(outputMapPath: string, destination: OptimizeMapOptions['destination']): Record<'scenery' | 'textures', Set<string>> {
    const target = diskPathKey(outputMapPath), name = path.basename(outputMapPath, '.pms').toLowerCase();
    const scenery = new Set<string>(), textures = new Set<string>();
    for (const e of this.scanner.getAllEntries()) {
      // Written into another folder, the result stands for the library map of the same name
      if (diskPathKey(e.fullPath) === target || (destination !== 'soldat_maps' && e.baseName.toLowerCase() === name)) continue;
      for (const a of e.sceneryAssets) scenery.add(graphicStem(a.referencedName));
      textures.add(graphicStem(e.textureInfo.referencedName));
    }
    return { scenery, textures };
  }

  private describeTarget(
    outputMapPath: string,
    derivedBaseName: string,
    layers: { sceneryDir: string; destination: OptimizeMapOptions['destination'] } | null
  ): DerivedTargetCheck {
    const mapExists = fs.existsSync(outputMapPath);
    let existingMapTitle: string | null = null;
    let existingPngFiles: string[] = [];
    if (mapExists) {
      try {
        const old = parsePmsFull(fs.readFileSync(outputMapPath));
        existingMapTitle = old.mapName || null;
        if (layers) {
          const { scenery } = this.drawnByOthers(outputMapPath, layers.destination);
          existingPngFiles = listOwnTileFiles(old, derivedBaseName).filter((f) =>
            !scenery.has(graphicStem(f)) && fs.existsSync(path.join(layers.sceneryDir, f))
          );
        }
      } catch {
        existingMapTitle = null;
      }
    }
    return {
      derivedBaseName,
      outputMapPath,
      mapExists,
      existingMapTitle,
      existingWasGeneratedByStudio: mapExists && this.getResultRecord(outputMapPath) !== null,
      existingPngFiles,
    };
  }

  /**
   * `overwrite`: 'never' (409 if the file exists), 'own' (only replace an unchanged previous output of this
   * tool made from the same source map — used by batch runs), 'always' (explicit user confirmation).
   */
  private assertWritableTarget(
    sourcePath: string,
    outputPath: string,
    overwrite: OverwritePolicy,
    sourceMapId: string
  ): void {
    if (path.resolve(sourcePath).toLowerCase() === path.resolve(outputPath).toLowerCase()) {
      throw new WorkshopError(
        t('The new map would have the same name and folder as the original. It was not saved, so that the original is not replaced.'),
        400
      );
    }
    if (!fs.existsSync(outputPath) || overwrite === 'always') return;
    if (overwrite === 'own') {
      if (this.getResultRecord(outputPath)?.sourceMapId === sourceMapId) return;
      throw new WorkshopError(
        t('File {file} is already there. This program did not make it, or it was changed since, so it was left out.', {
          file: path.basename(outputPath),
        }),
        409
      );
    }
    throw new WorkshopError(
      t('File {file} is already in that folder. Confirm that it may be replaced.', {
        file: path.basename(outputPath),
      }),
      409
    );
  }

  public checkFixTarget(
    mapId: string,
    maxBaseLength: number,
    destination: FixMapRequest['destination'],
    customOutputFolder?: string
  ): DerivedTargetCheck {
    const entry = this.scanner.getMapEntry(mapId);
    if (!entry) throw new WorkshopError(t('Map not found: {id}', { id: mapId }), 404);
    const derivedBaseName = makeDerivedMapName(entry.baseName, '_f', maxBaseLength || 24);
    const targetDir = this.resolveTargetMapsDir(destination, customOutputFolder, 'fixed_maps');
    return this.describeTarget(path.join(targetDir, `${derivedBaseName}.pms`), derivedBaseName, null);
  }

  /**
   * Repairs a single map's 1.7.1 stretched/enlarged sceneries and writes `<derived_f>.pms`.
   */
  public async fixMap171(
    req: FixMapRequest,
    skipRescan = false,
    overwritePolicy: OverwritePolicy = req.overwriteExisting ? 'always' : 'never'
  ): Promise<FixMapResponse> {
    const entry = this.scanner.getMapEntry(req.mapId);
    const srcPath = this.scanner.getMapFilePath(req.mapId);
    if (!entry || !srcPath || !fs.existsSync(srcPath)) {
      throw new WorkshopError(t('Source map not found: {id}', { id: req.mapId }), 404);
    }

    const origBytes = fs.readFileSync(srcPath);
    const pms = parsePmsFull(origBytes);
    const analysis = await this.analyzeParsedMap(
      req.mapId,
      entry.baseName,
      pms,
      req.maxBaseLength || 24
    );

    const derivedBaseName = makeDerivedMapName(entry.baseName, '_f', req.maxBaseLength || 24);
    const outputFileName = `${derivedBaseName}.pms`;
    const targetDir = this.resolveTargetMapsDir(req.destination, req.customOutputFolder, 'fixed_maps');
    const outputPath = path.join(targetDir, outputFileName);
    this.assertWritableTarget(srcPath, outputPath, overwritePolicy, req.mapId);

    const selectedSet = req.selectedIssueKeys
      ? new Set(req.selectedIssueKeys)
      : new Set(analysis.issues.filter((i) => i.recommended).map((i) => i.key));

    const propFixes = new Map<number, { w: number; h: number }>();
    for (const issue of analysis.issues) {
      if (!selectedSet.has(issue.key)) continue;
      for (const pIdx of issue.propIndices) {
        propFixes.set(pIdx, { w: issue.expectedWidth, h: issue.expectedHeight });
      }
    }

    let nextProps: PmsProp[] = pms.props.map((p, idx) => {
      const fix = propFixes.get(idx);
      if (!fix) return { ...p };
      return patchPropFields(p, {width: fix.w, height: fix.h});
    });

    let nextScenery: PmsSceneryDef[] = pms.scenery.map((s) => ({ ...s }));
    let removedUnusedSceneryCount = 0, removedLostPropCount = 0;

    if (req.removeUnusedScenery) {
      const { props, lostCount } = propsWithScenery({ props: nextProps, scenery: nextScenery });
      removedLostPropCount = lostCount;
      const cleaned = pruneUnusedScenery({ props, scenery: nextScenery });
      nextProps = cleaned.props;
      nextScenery = cleaned.scenery;
      removedUnusedSceneryCount = cleaned.removedCount;
    }

    const scenerySaved = patchPmsPropsAndScenery(origBytes, nextProps, nextScenery), withGrid = withMissingGrid(scenerySaved);
    const patchedBytes = withGrid ?? scenerySaved;
    // Validate binary integrity before writing
    parsePmsFull(patchedBytes);

    fs.mkdirSync(targetDir, { recursive: true });
    const backup = new BackupSession(this.backupsRoot);
    backup.preserve(outputPath);
    const follow = followWrittenMap(this.scanner, this.generatorDir, req.mapId, outputPath, this.notes);
    writeFileAtomic(outputPath, patchedBytes);
    const records = follow(patchedBytes, true);
    this.registry.record(outputPath, patchedBytes, { kind: '_f', sourceMapId: req.mapId });

    let newMapId: string | null = null;
    if (!skipRescan && req.destination === 'soldat_maps') {
      await this.scanner.scanAsync(true);
      newMapId = this.scanner.getMapEntry(derivedBaseName) ? derivedBaseName : null;
    }

    return {
      mapId: req.mapId,
      derivedBaseName,
      outputFileName,
      outputPath,
      fixedPropCount: propFixes.size,
      removedUnusedSceneryCount,
      removedLostPropCount,
      madeSolid: Boolean(withGrid),
      newMapId,
      backupDir: backup.directory,
      records,
    };
  }

  /** Repairs one portion of a batch; `stopped` tells that nobody waits for the answer any more */
  public async fixBatch(
    mapIds: string[],
    req: Omit<FixMapRequest, 'mapId'>,
    stopped: () => boolean = () => false
  ): Promise<FixBatchResponse> {
    const result: FixBatchResponse = {
      fixedMapIds: [], totalFixedProps: 0, madeSolid: 0, skippedExistingCount: 0, failed: [], stoppedEarly: false, outputDir: null,
    };
    let failuresInARow = 0;
    for (let n = 0; n < mapIds.length; n++) {
      const mapId = mapIds[n];
      if (n % 10 === 9) await new Promise<void>((r) => setImmediate(r));
      if (stopped()) break;
      try {
        // Batch runs only ever replace their own unchanged previous outputs, never someone else's map
        const out = await this.fixMap171({ ...req, mapId }, true, req.overwriteExisting ? 'own' : 'never');
        failuresInARow = 0;
        result.fixedMapIds.push(mapId);
        result.totalFixedProps += out.fixedPropCount;
        result.madeSolid += Number(out.madeSolid);
        result.outputDir = path.dirname(out.outputPath);
        if (out.records?.error) {
          result.failed.push({ mapId, error: t('The map is saved, but its rating and category could not follow: {reason}', { reason: out.records.error }) });
        }
      } catch (e) {
        if (e instanceof WorkshopError && e.status === 409) {
          failuresInARow = 0;
          result.skippedExistingCount++;
          continue;
        }
        if (!(e instanceof WorkshopError)) console.error(`[Soldat Map Studio] ${mapId} could not be repaired:`, e);
        result.failed.push({ mapId, error: errorText(e) });
        if (++failuresInARow >= MAX_CONSECUTIVE_FAILURES) {
          result.stoppedEarly = true;
          break;
        }
      }
    }
    this.registry.flush();
    return result;
  }

  /**
   * Scans maps for 1.7.1 scenery stretch/enlargement issues. `skipResults` leaves out earlier repairs.
   */
  public async scanBatchFor171Issues(
    mapIds: string[],
    maxBaseLength = 24,
    destination: FixMapRequest['destination'] = 'soldat_maps',
    customOutputFolder?: string,
    skipResults = mapIds.length > 1
  ): Promise<BatchScanFixResponse> {
    const results: BatchScanFixItem[] = [];
    let skippedResults = 0, unreadable = 0;
    const targetDir = this.resolveTargetMapsDir(destination, customOutputFolder, 'fixed_maps');

    const dimsMemo = new Map<string, { w: number; h: number } | null>();
    for (let n = 0; n < mapIds.length; n++) {
      const id = mapIds[n];
      // Cached lookups resolve synchronously, so yield regularly to keep the server responsive
      if (n % 10 === 9) await new Promise<void>((r) => setImmediate(r));
      const entry = this.scanner.getMapEntry(id);
      const fullPath = this.scanner.getMapFilePath(id);
      if (!entry || !fullPath || !fs.existsSync(fullPath)) {
        unreadable++;
        continue;
      }
      // The name alone does not make a map an earlier repair
      if (skipResults && /_f$/i.test(entry.baseName) &&
        (this.getResultRecord(fullPath)?.kind === '_f' || this.originalOf(entry.baseName))) {
        skippedResults++;
        continue;
      }

      try {
        const pms = parsePmsFull(fs.readFileSync(fullPath));
        const analysis = await this.analyzeParsedMap(id, entry.baseName, pms, maxBaseLength, dimsMemo);
        const recIssues = analysis.issues.filter((i) => i.recommended);
        if (recIssues.length === 0) continue;

        const siblingPath = path.join(targetDir, `${analysis.derivedBaseName}.pms`);
        results.push({
          mapId: id,
          baseName: entry.baseName,
          modeGroupName: entry.modeGroupName,
          derivedBaseName: analysis.derivedBaseName,
          affectedPropCount: analysis.affectedPropCount,
          issueSummary: recIssues
            .slice(0, 5)
            .map((i) => `${i.sceneryName} (${i.pmsWidth}×${i.pmsHeight}→${i.expectedWidth}×${i.expectedHeight})`),
          alreadyHasFixedSibling: fs.existsSync(siblingPath),
        });
      } catch {
        unreadable++;
      }
    }

    return { items: results, skippedResults, unreadable };
  }

  /**
   * Plans Z-order safe Scenery Layer Optimization (`Optimize Sceneries` -> `_o.pms`).
   * Preserves animated `.gif` props and optional giant skybox/fog props in exact draw order!
   */
  public async planSceneryOptimization(
    mapId: string,
    options: OptimizeMapOptions
  ): Promise<MapOptimizePlanResponse> {
    const entry = this.scanner.getMapEntry(mapId);
    const fullPath = this.scanner.getMapFilePath(mapId);
    if (!entry || !fullPath || !fs.existsSync(fullPath)) {
      throw new WorkshopError(t('Map file not found: {id}', { id: mapId }), 404);
    }

    const pms = parsePmsFull(fs.readFileSync(fullPath));
    const { fixedPms, fixes } = await this.applyFixFirst(mapId, entry.baseName, pms, options);
    return this.buildOptimizationPlanFromPms(mapId, entry.baseName, fixedPms, options, fixes).planResponse;
  }

  /**
   * `fixFirst`: applies the recommended 1.7.1 size fixes (exactly what a default `_f` repair changes) to a
   * copy of the map, so the merged layers are baked from corrected sceneries.
   */
  private async applyFixFirst(
    mapId: string,
    baseName: string,
    pms: PmsMapData,
    options: OptimizeMapOptions
  ): Promise<{ fixedPms: PmsMapData; fixes: OptimizePropFix[] }> {
    const fixes = options.fixFirst ? await this.recommendedSizes(mapId, baseName, pms) : [];
    if (!fixes.length) return { fixedPms: pms, fixes };
    const byIndex = new Map(fixes.map((fix) => [fix.propIndex, fix]));
    const props = pms.props.map((p, idx) => {
      const fix = byIndex.get(idx);
      return fix ? { ...p, width: fix.width, height: fix.height } : p;
    });
    return { fixedPms: { ...pms, props }, fixes };
  }

  /** The sizes a repair for 1.7.1 changes by itself, in the order of the objects */
  public async recommendedSizes(mapId: string, baseName: string, pms: PmsMapData): Promise<OptimizePropFix[]> {
    const analysis = await this.analyzeParsedMap(mapId, baseName, pms, 24);
    const byIndex = new Map<number, OptimizePropFix>();
    for (const issue of analysis.issues) {
      if (!issue.recommended) continue;
      for (const propIndex of issue.propIndices) {
        byIndex.set(propIndex, { propIndex, width: issue.expectedWidth, height: issue.expectedHeight });
      }
    }
    return Array.from(byIndex.values()).sort((a, b) => a.propIndex - b.propIndex);
  }

  private buildOptimizationPlanFromPms(
    mapId: string,
    baseName: string,
    pms: PmsMapData,
    options: OptimizeMapOptions,
    appliedPropFixes: OptimizePropFix[] = []
  ): {
    planResponse: MapOptimizePlanResponse;
    preservedOrdered: Array<{ level: 0 | 1 | 2; orderKey: number; prop: PmsProp }>;
    graphicsUnchanged: () => boolean;
  } {
    const derivedBaseName = makeOptimizeOutputName(
      baseName,
      appliedPropFixes.length > 0,
      options.maxBaseLength || 24,
      Boolean(options.archive)
    );

    const mergeEnabled: [boolean, boolean, boolean] = [
      Boolean(options.mergeBack),
      Boolean(options.mergeMid),
      Boolean(options.mergeFront),
    ];

    const supersample = clampSupersample(options.supersample);
    const maxTilePx = options.maxTilePx === 4096 ? 4096 : 2048;
    const giantLimit = Math.max(400, options.giantPropThresholdPx || 1600);

    const resolver = this.scanner.getResolver();
    const entry = this.scanner.getMapEntry(mapId);
    const root = entry ? resolver.packageRootForMap(entry.fullPath,entry.sourceId) : undefined;
    const revisions = new Map<string, string | null>();
    function currentImageRevision(name: string) {
      const image = resolver.findBestRenderFile('scenery-gfx',name,options.preferClassicBmp,root);
      const stat = image && fs.statSync(image.fullPath,{bigint:true,throwIfNoEntry:false});
      return image && stat?.isFile() ? [image.fullPath,stat.size,stat.mtimeNs,stat.ctimeNs].join('|') : null;
    }
    function imageRevision(name: string) {
      if (!revisions.has(name)) revisions.set(name,currentImageRevision(name));
      return revisions.get(name);
    }
    const groups: OptimizeLayerGroupPlan[] = [];
    const preserved: OptimizePreservedPropInfo[] = [];
    const preservedOrdered: Array<{ level: 0 | 1 | 2; orderKey: number; prop: PmsProp }> = [];
    const estimatedMegapixelsBySupersample: [number, number, number, number] = [0, 0, 0, 0];

    let totalActivePropsBefore = 0;
    let estimatedBakedTiles = 0;
    let orderCounter = 10;

    for (let level = 0 as 0 | 1 | 2; level <= 2; level = (level + 1) as 0 | 1 | 2) {
      let currentRun: Array<{ propIdx: number; bounds: PmsBounds; scName: string }> = [];
      let runIdxForLevel = 0;

      const flushRun = () => {
        if (currentRun.length === 0) return;
        if (currentRun.length === 1 && options.skipIsolatedSingleProps) {
          const only = currentRun[0];
          preserved.push({
            propIndex: only.propIdx,
            level,
            sceneryName: only.scName,
            reason: 'single_isolated',
          });
          preservedOrdered.push({
            level,
            orderKey: orderCounter,
            prop: { ...pms.props[only.propIdx] },
          });
          orderCounter += 10;
          currentRun = [];
          return;
        }

        let left = Infinity;
        let right = -Infinity;
        let top = Infinity;
        let bottom = -Infinity;
        const propIndices: number[] = [];

        for (const item of currentRun) {
          propIndices.push(item.propIdx);
          if (item.bounds.left < left) left = item.bounds.left;
          if (item.bounds.right > right) right = item.bounds.right;
          if (item.bounds.top < top) top = item.bounds.top;
          if (item.bounds.bottom > bottom) bottom = item.bounds.bottom;
        }

        // Pad by 2 world units so bilinear edge pixels never clip
        left = Math.floor(left) - 2;
        top = Math.floor(top) - 2;
        right = Math.ceil(right) + 2;
        bottom = Math.ceil(bottom) + 2;

        const width = Math.max(4, right - left);
        const height = Math.max(4, bottom - top);
        const worldBounds = { left, right, top, bottom, width, height };
        // Same tiles and cropping as the baker: a run spread over the map costs only the tiles it touches
        const propBounds = currentRun.map((item) => item.bounds);
        let tileCount = 0;
        for (let s = 1; s <= 4; s++) {
          const tiles = bakeTilesFor(worldBounds, s, maxTilePx, propBounds);
          if (!tiles) {
            // Too many tiles to bake at this quality (the baker refuses): plain upper bound
            estimatedMegapixelsBySupersample[s - 1] += (width * s * height * s) / 1e6;
            if (s === supersample) tileCount = MAX_BAKE_TILES + 1;
            continue;
          }
          for (const tile of tiles) {
            const crop = estimateTileCrop(tile, propBounds);
            if (!crop) continue;
            estimatedMegapixelsBySupersample[s - 1] += (crop.width * s * crop.height * s) / 1e6;
            if (s === supersample) tileCount++;
          }
        }

        runIdxForLevel++;
        const levelTag = level === 0 ? 'b' : level === 1 ? 'm' : 'f';
        groups.push({
          groupId: `${levelTag}${runIdxForLevel}`,
          level,
          runIndex: runIdxForLevel,
          insertOrderKey: orderCounter,
          propIndices,
          worldBounds,
          tileCount,
        });

        estimatedBakedTiles += tileCount;
        orderCounter += 10;
        currentRun = [];
      };

      for (let idx = 0; idx < pms.props.length; idx++) {
        const p = pms.props[idx];
        if (!isPropRenderable(p, pms.scenery.length) || p.level !== level) {
          continue;
        }
        totalActivePropsBefore++;

        const scName = pms.scenery[p.style - 1].filename || '';
        if (!mergeEnabled[level]) {
          preserved.push({
            propIndex: idx,
            level,
            sceneryName: scName,
            reason: 'layer_disabled',
          });
          preservedOrdered.push({
            level,
            orderKey: orderCounter,
            prop: { ...p },
          });
          orderCounter += 10;
          continue;
        }

        const animated = scName.toLowerCase().endsWith('.gif');
        if (animated || !imageRevision(scName)) {
          flushRun();
          preserved.push({
            propIndex: idx,
            level,
            sceneryName: scName,
            reason: animated ? 'animated_gif' : 'missing_image',
          });
          preservedOrdered.push({
            level,
            orderKey: orderCounter,
            prop: { ...p },
          });
          orderCounter += 10;
          continue;
        }

        // Zero-size props are invisible in-game: keep them untouched (lossless) instead of baking a placeholder.
        // Their position in the draw order is irrelevant, so the current run is not split.
        if (p.width === 0 || p.height === 0) {
          preserved.push({ propIndex: idx, level, sceneryName: scName, reason: 'zero_size' });
          preservedOrdered.push({ level, orderKey: orderCounter, prop: { ...p } });
          orderCounter += 10;
          continue;
        }

        const pBounds = computePropAabb(p);
        // Garbage coordinates are never on screen either: kept untouched, without splitting the run
        if (!isPropAabbOnMap(pBounds)) {
          preserved.push({ propIndex: idx, level, sceneryName: scName, reason: 'off_map' });
          preservedOrdered.push({ level, orderKey: orderCounter, prop: { ...p } });
          orderCounter += 10;
          continue;
        }

        if (
          options.preserveGiantProps &&
          (pBounds.width > giantLimit || pBounds.height > giantLimit)
        ) {
          flushRun();
          preserved.push({
            propIndex: idx,
            level,
            sceneryName: scName,
            reason: 'giant_skybox',
          });
          preservedOrdered.push({
            level,
            orderKey: orderCounter,
            prop: { ...p },
          });
          orderCounter += 10;
          continue;
        }

        currentRun.push({ propIdx: idx, bounds: pBounds, scName });
      }

      flushRun();
    }

    // Same ordering rule as commitOptimizeSession (level, then shared order counter)
    const layout = [
      ...preservedOrdered.map((po) => ({ level: po.level, orderKey: po.orderKey, propIndex: po.prop.index })),
      ...groups.map((g) => ({ level: g.level, orderKey: g.insertOrderKey, groupId: g.groupId })),
    ]
      .sort((a, b) => a.level - b.level || a.orderKey - b.orderKey)
      .map(({ orderKey: _orderKey, ...rest }) => rest);

    return {
      planResponse: {
        mapId,
        sourceCrc32: pms.crc32,
        sourceGraphicsKey: crypto.createHash('sha256').update(JSON.stringify([...revisions])).digest('hex'),
        baseName,
        derivedBaseName,
        totalActivePropsBefore,
        preservedPropsCount: preserved.length,
        estimatedTotalPropsAfter: preserved.length + estimatedBakedTiles,
        groups,
        preservedSample: preserved.slice(0, 60),
        estimatedMegapixelsBySupersample: estimatedMegapixelsBySupersample.map(
          (v) => Math.round(v * 100) / 100
        ) as [number, number, number, number],
        layout,
        appliedPropFixes,
        mergedFrom: usesMergedLayers(pms, baseName) ? { original: this.originalOf(baseName) } : undefined,
      },
      preservedOrdered,
      graphicsUnchanged: () => [...revisions].every(([name,revision]) => currentImageRevision(name) === revision),
    };
  }

  public async checkOptimizeTarget(mapId: string, options: OptimizeMapOptions): Promise<DerivedTargetCheck> {
    const entry = this.scanner.getMapEntry(mapId);
    if (!entry) throw new WorkshopError(t('Map not found: {id}', { id: mapId }), 404);
    let fixesApplied = false;
    if (options.fixFirst) {
      const srcPath = this.scanner.getMapFilePath(mapId);
      if (srcPath && fs.existsSync(srcPath)) {
        const pms = parsePmsFull(fs.readFileSync(srcPath));
        fixesApplied = (await this.applyFixFirst(mapId, entry.baseName, pms, options)).fixes.length > 0;
      }
    }
    const derivedBaseName = makeOptimizeOutputName(
      entry.baseName,
      fixesApplied,
      options.maxBaseLength || 24,
      Boolean(options.archive)
    );
    const { mapsDir, sceneryDir } = this.resolveTargetOptimizeDirs(
      options.destination,
      options.customOutputFolder,
      Boolean(options.archive)
    );
    return this.describeTarget(path.join(mapsDir, `${derivedBaseName}.pms`), derivedBaseName, { sceneryDir, destination: options.destination });
  }

  // ---------------------------------------------------------------------------------------------
  // Optimize upload sessions: tiles arrive one binary request at a time, then commit writes everything
  // ---------------------------------------------------------------------------------------------

  private pruneStaleSessions(): void {
    const now = Date.now();
    for (const s of this.optimizeSessions.values()) {
      if (!s.committing && now - s.lastActivity > OPTIMIZE_SESSION_TTL_MS) this.cancelOptimizeSession(s.id);
    }
  }

  public startOptimizeSession(mapId: string, options: OptimizeMapOptions): string {
    this.pruneStaleSessions();
    if (!this.scanner.getMapEntry(mapId)) {
      throw new WorkshopError(t('Source map not found: {id}', { id: mapId }), 404);
    }
    const id = crypto.randomUUID();
    const tempDir = path.join(this.sessionsRoot, id);
    fs.mkdirSync(tempDir, { recursive: true });
    const now = Date.now();
    this.optimizeSessions.set(id, { id, mapId, options, tempDir, tiles: [], lastActivity: now, committing: false, pendingUploads: 0 });
    return id;
  }

  public async addOptimizeTile(sessionId: string, rawMeta: unknown, png: Buffer): Promise<void> {
    const session = this.optimizeSessions.get(sessionId);
    if (!session || session.committing) {
      throw new WorkshopError(t('This merging has expired. Start it again.'), 404);
    }
    session.lastActivity = Date.now();
    if (!Buffer.isBuffer(png) || png.length < 8) throw new WorkshopError(t('The picture of a tile is empty.'), 400);

    const meta = rawMeta as Partial<BakedSceneryTileUpload>;
    const level = Number(meta.level);
    const nums = [meta.worldX, meta.worldY, meta.scaleX, meta.scaleY, meta.insertOrderKey].map(Number);
    if (![0, 1, 2].includes(level) || nums.some((n) => !Number.isFinite(n)) || Number(meta.scaleX) <= 0 || Number(meta.scaleY) <= 0) {
      throw new WorkshopError(t('The data of a layer tile are not valid.'), 400);
    }

    // Width/height must match the real PNG, otherwise Soldat would stretch the tile
    session.pendingUploads++;
    let pngMeta: {format?: string; width?: number; height?: number};
    try {
      pngMeta = await sharp(png).metadata();
    } catch {
      throw new WorkshopError(t('The tile is not a valid PNG file.'), 400);
    } finally {
      session.pendingUploads--;
    }
    if (!this.optimizeSessions.has(sessionId)) {
      throw new WorkshopError(t('This merging has expired. Start it again.'), 404);
    }
    if (pngMeta.format !== 'png' || !pngMeta.width || !pngMeta.height) {
      throw new WorkshopError(t('The tile is not a valid PNG file.'), 400);
    }

    let fileName = sanitizeSceneryPngName(String(meta.tileFileName || 'layer.png'));
    const taken = new Set(session.tiles.map((t) => t.tileFileName.toLowerCase()));
    for (let n = 2; taken.has(fileName.toLowerCase()); n++) {
      fileName = sanitizeSceneryPngName(`${fileName.replace(/\.png$/i, '').slice(0, 40)}_${n}.png`);
    }

    const tempPath = path.join(session.tempDir, `${session.tiles.length}.png`);
    fs.writeFileSync(tempPath, png);
    session.tiles.push({
      tileFileName: fileName,
      level: level as 0 | 1 | 2,
      insertOrderKey: Number(meta.insertOrderKey),
      worldX: Number(meta.worldX),
      worldY: Number(meta.worldY),
      pngWidth: pngMeta.width,
      pngHeight: pngMeta.height,
      scaleX: Number(meta.scaleX),
      scaleY: Number(meta.scaleY),
      floatPrecision: Boolean(meta.floatPrecision),
      tempPath,
    });
  }

  public cancelOptimizeSession(sessionId: string): void {
    const session = this.optimizeSessions.get(sessionId);
    if (!session || session.committing) return;
    this.optimizeSessions.delete(sessionId);
    try {
      fs.rmSync(session.tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup error
    }
  }

  /**
   * Writes the baked composite scenery PNGs + rewritten `<derived_o>.pms` map.
   */
  public async commitOptimizeSession(
    sessionId: string,
    overwrite: OverwritePolicy,
    skipRescan = false,
    expected?: { derivedBaseName: string; propFixes: OptimizePropFix[]; sourceCrc32?: number; sourceGraphicsKey?: string; tileCount?: number }
  ): Promise<OptimizeSaveResponse> {
    const session = this.optimizeSessions.get(sessionId);
    if (!session || session.committing) {
      throw new WorkshopError(t('This merging has expired. Start it again.'), 404);
    }
    if (session.pendingUploads) throw new WorkshopError(t('Wait until the other tiles are saved.'), 409);
    session.committing = true;

    try {
      const { mapId, options } = session;
      const entry = this.scanner.getMapEntry(mapId);
      const srcPath = this.scanner.getMapFilePath(mapId);
      if (!entry || !srcPath || !fs.existsSync(srcPath)) {
        throw new WorkshopError(t('Source map not found: {id}', { id: mapId }), 404);
      }

      const origBytes = fs.readFileSync(srcPath);
      const sourcePms = parsePmsFull(origBytes);
      // Same fixes as the plan the client baked from (props keep their corrected sizes in the result)
      const { fixedPms: pms, fixes } = await this.applyFixFirst(mapId, entry.baseName, sourcePms, options);
      const { planResponse: plan, preservedOrdered, graphicsUnchanged } = this.buildOptimizationPlanFromPms(
        mapId,
        entry.baseName,
        pms,
        options,
        fixes
      );
      // The tiles were baked (and the overwrite confirmed) for the client's plan: a map or scenery image
      // changed since then would give a different name or different fixes — refuse instead of guessing
      if (
        expected &&
        ((expected.sourceCrc32 !== undefined && expected.sourceCrc32 !== sourcePms.crc32) ||
          (expected.sourceGraphicsKey !== undefined && expected.sourceGraphicsKey !== plan.sourceGraphicsKey) ||
          expected.derivedBaseName !== plan.derivedBaseName ||
          JSON.stringify(expected.propFixes.map((f) => [f.propIndex, f.width, f.height])) !==
            JSON.stringify(fixes.map((f) => [f.propIndex, f.width, f.height])))
      ) {
        throw new WorkshopError(
          t('The map or its sceneries changed since the plan was prepared — prepare the preview or plan again.'),
          409
        );
      }
      if (expected?.tileCount !== undefined && expected.tileCount !== session.tiles.length) {
        throw new WorkshopError(t('There are not as many tiles as in the preview.'),409);
      }
      const groupKeys = new Set(plan.groups.map(g => g.level + '/' + g.insertOrderKey));
      if (session.tiles.some(tile => !groupKeys.has(tile.level + '/' + tile.insertOrderKey))) {
        throw new WorkshopError(t('The data of a layer tile are not valid.'),400);
      }

      const { mapsDir, sceneryDir, texturesDir } = this.resolveTargetOptimizeDirs(
        options.destination,
        options.customOutputFolder,
        Boolean(options.archive)
      );
      const outputMapPath = path.join(mapsDir, `${plan.derivedBaseName}.pms`);
      this.assertWritableTarget(srcPath, outputMapPath, overwrite, mapId);

      // A tile name colliding with a scenery file the source map itself uses would corrupt the source map
      const sourceSceneryLower = new Set(pms.scenery.map((s) => s.filename.toLowerCase()));
      for (const tile of session.tiles) {
        if (sourceSceneryLower.has(tile.tileFileName.toLowerCase())) {
          throw new WorkshopError(
            t('A scenery of the map already has the name of the tile {name}.', { name: tile.tileFileName }),
            400
          );
        }
      }

      // What the map to be replaced uses under its own name; tiles this run does not make again become orphans
      let previousOwnTiles: string[] = [];
      let previousTexture = '';
      if (fs.existsSync(outputMapPath)) {
        try {
          const previous = parsePmsFull(fs.readFileSync(outputMapPath));
          previousOwnTiles = listOwnTileFiles(previous, plan.derivedBaseName);
          previousTexture = previous.texture.toLowerCase();
        } catch {
          // An unreadable map claims no graphics
        }
      }

      const drawn = this.drawnByOthers(outputMapPath, options.destination);
      const taken = new Set(session.tiles.map((tile) => tile.tileFileName.toLowerCase()));
      const ours = new Set([...previousOwnTiles.map((f) => f.toLowerCase()), previousTexture]);
      /** The wanted name, or the next free one when another map draws a different picture under it */
      const freeName: FreeGraphicName = (kind, wanted, numbered, filesOf) => {
        const same = (name: string) =>
          filesOf(name).every((f) => fs.existsSync(f.path) && fs.readFileSync(f.path).equals(f.bytes));
        let name = wanted;
        for (let n = 2; ; n++) {
          const first = name === wanted;
          const usable = drawn[kind].has(graphicStem(name))
            ? same(name)
            : first || ours.has(name.toLowerCase()) || !filesOf(name).some((f) => fs.existsSync(f.path)) || same(name);
          if (usable && !taken.has(name.toLowerCase())) break;
          name = numbered(n);
        }
        taken.add(name.toLowerCase());
        return name;
      };

      // Phase 1 — prepare everything in memory (nothing on disk changes if any of this fails)
      let nextScenery: PmsSceneryDef[] = pms.scenery.map((s) => ({ ...s }));
      const dosNow = currentDosTimestamp();
      const generatedPngFiles: string[] = [];
      const preparedPngs: Buffer[] = [];
      let totalPngBytes = 0;

      const combinedItems: Array<{ level: number; orderKey: number; subIdx: number; prop: PmsProp }> =
        preservedOrdered.map((po, i) => ({
          level: po.level,
          orderKey: po.orderKey,
          subIdx: i,
          prop: po.prop,
        }));

      for (let tIdx = 0; tIdx < session.tiles.length; tIdx++) {
        const tile = session.tiles[tIdx];
        const optimizedPng = await sharp(fs.readFileSync(tile.tempPath))
          .png({ compressionLevel: 9, adaptiveFiltering: true })
          .toBuffer();
        const tileStem = tile.tileFileName.replace(/(\d+(_\d+)?)?\.png$/i, '');
        taken.delete(tile.tileFileName.toLowerCase());
        const tileFileName = freeName('scenery', tile.tileFileName, (n) => `${tileStem}${n}.png`, (name) => [
          { path: path.join(sceneryDir, name), bytes: optimizedPng },
        ]);
        preparedPngs.push(optimizedPng);
        generatedPngFiles.push(tileFileName);
        totalPngBytes += optimizedPng.byteLength;

        const styleIndex = nextScenery.length + 1;
        nextScenery.push({
          index: styleIndex,
          filename: tileFileName,
          date: dosNow,
          usedCount: 1,
        });

        combinedItems.push({
          level: tile.level,
          orderKey: tile.insertOrderKey,
          subIdx: 10000 + tIdx,
          prop: {
            index: 0,
            active: true,
            style: styleIndex,
            width: tile.pngWidth,
            height: tile.pngHeight,
            x: tile.worldX,
            y: tile.worldY,
            rotation: 0,
            scaleX: tile.scaleX,
            scaleY: tile.scaleY,
            alpha: 255,
            color: { r: 255, g: 255, b: 255, a: 255 },
            level: tile.level,
          },
        });
      }

      combinedItems.sort((a, b) => {
        if (a.level !== b.level) return a.level - b.level;
        if (a.orderKey !== b.orderKey) return a.orderKey - b.orderKey;
        return a.subIdx - b.subIdx;
      });

      let nextProps: PmsProp[] = combinedItems.map((item, i) => ({
        ...item.prop,
        index: i,
      }));

      // The game loads every listed scenery, so an archive must not keep entries it no longer uses
      if (options.removeUnusedScenery || options.archive) {
        // Props the game does not draw (inactive, on no layer, without a scenery) would point at removed entries
        const shown = nextProps.filter((p) => isPropRenderable(p, nextScenery.length)).map((p, index) => ({ ...p, index }));
        ({ props: nextProps, scenery: nextScenery } = pruneUnusedScenery({ props: shown, scenery: nextScenery }));
      }

      const archive = options.archive
        ? await this.prepareArchiveCopies(
            pms,
            nextScenery,
            generatedPngFiles,
            plan.derivedBaseName,
            Boolean(options.preferClassicBmp),
            { sceneryDir, texturesDir, freeName },
            this.scanner.getResolver().packageRootForMap(srcPath, entry.sourceId)
          )
        : null;
      if (archive) {
        for (const copy of archive.sceneryCopies) {
          if (sourceSceneryLower.has(copy.fileName.toLowerCase())) {
            throw new WorkshopError(
              t('A scenery of the map already has the name of the tile {name}.', { name: copy.fileName }),
              400
            );
          }
        }
        nextScenery = archive.scenery;
      }

      // The PMS stores these names in Windows-1250: any other character would turn into "?" inside the map while
      // the file on disk keeps it, and the map would miss its own graphics
      const unstorable = [
        ...generatedPngFiles.map((name) => ({ name, size: 50 })),
        ...(archive?.sceneryCopies ?? []).map((copy) => ({ name: copy.fileName, size: 50 })),
        ...(archive?.texture ? [{ name: archive.texture.name, size: 24 }] : []),
      ].find((file) => !fitsPascalShortString(file.name, file.size));
      if (unstorable) {
        throw new WorkshopError(
          t('The file name {name} has characters a Soldat map cannot store. Rename the map using Latin letters, digits and underscores, then try again.',
            { name: unstorable.name }),
          400
        );
      }

      let patchedBytes = patchPmsPropsAndScenery(origBytes, nextProps, nextScenery);
      if (archive?.texture) patchedBytes = patchPmsTexture(patchedBytes, archive.texture.name);
      const withGrid = withMissingGrid(patchedBytes);
      if (withGrid) patchedBytes = withGrid;
      parsePmsFull(patchedBytes);

      // Refuse a result the game would reject when the source map itself was loadable for that limit
      const resultCounts = mapLimitCounts({ ...pms, props: nextProps, scenery: nextScenery });
      const introduced = worsenedMapLimits(mapLimitCounts(pms), resultCounts);
      if (introduced.length > 0) {
        throw new WorkshopError(
          t(
            'The result would be over the limits of the game ({limits}), and the game would not load it. Switch on the removal of unused sceneries, or make fewer tiles (larger tiles or a lower quality).',
            { limits: introduced.map((v) => `${t(v.label)}: ${v.value} > ${v.limit}`).join(', ') }
          ),
          400
        );
      }

      // Every file written next to the map: the baked tiles, then the archive's own copies
      const outputFiles: Array<{ dir: string; fileName: string; bytes: Uint8Array }> = generatedPngFiles.map(
        (fileName, i) => ({ dir: sceneryDir, fileName, bytes: preparedPngs[i] })
      );
      if (archive) {
        for (const copy of archive.sceneryCopies) outputFiles.push({ dir: sceneryDir, ...copy });
        if (archive.texture) {
          outputFiles.push({ dir: texturesDir, fileName: archive.texture.name, bytes: archive.texture.bytes });
          if (archive.texture.edge) outputFiles.push({ dir: path.join(texturesDir, 'edges'), ...archive.texture.edge });
        }
      }

      // Encoding tiles yields to other jobs. Recheck ownership immediately before the synchronous publication.
      if (!graphicsUnchanged() || soldatCrc32(fs.readFileSync(srcPath)) !== sourcePms.crc32) {
        throw new WorkshopError(t('The map or its sceneries changed since the plan was prepared — prepare the preview or plan again.'),409);
      }
      this.assertWritableTarget(srcPath, outputMapPath, overwrite, mapId);
      const prior = this.getResultRecord(outputMapPath);
      const ownedHashes = prior?.sourceMapId === mapId ? prior.artworkSha256 : undefined;
      // Whoever agreed to replace the map agreed to replace its own graphics too; the backup keeps them
      const agreed = (file: { dir: string; fileName: string }) =>
        overwrite === 'always' &&
        (file.dir === sceneryDir
          ? previousOwnTiles.some((f) => f.toLowerCase() === file.fileName.toLowerCase())
          : previousTexture === archive?.texture?.name.toLowerCase());
      const artworkSha256: Record<string, string> = {};
      const hash = (bytes: Uint8Array) => crypto.createHash('sha256').update(bytes).digest('hex');
      const writes: Array<{path: string; bytes: Uint8Array}> = [];
      const destinations = new Set<string>();
      for (const file of outputFiles) {
        const target = path.join(file.dir,file.fileName);
        const key = diskPathKey(target);
        if (destinations.has(key)) {
          throw new WorkshopError(t('Two new pictures have the same name: {file}', {file: file.fileName}), 409);
        }
        destinations.add(key);
        const wanted = hash(file.bytes);
        if (fs.existsSync(target)) {
          const current = hash(fs.readFileSync(target));
          if (current === wanted) {
            if (ownedHashes?.[key] === current) artworkSha256[key] = current;
            continue;
          }
          if (current !== ownedHashes?.[key] && !agreed(file)) {
            throw new WorkshopError(t('Picture {file} belongs to another map or was changed. Choose another output folder.',{file:target}),409);
          }
        }
        artworkSha256[key] = wanted;
        writes.push({path:target,bytes:file.bytes});
      }
      writes.push({path:outputMapPath,bytes:patchedBytes});
      const backup = new BackupSession(this.backupsRoot);
      const kept = !isInside(this.serverMapsRoot, outputMapPath);
      const follow = kept ? followWrittenMap(this.scanner, this.generatorDir, mapId, outputMapPath, this.notes) : undefined;
      const stagedPaths: string[] = [];
      const backups: Array<string | undefined> = [];
      let published = 0;
      try {
        for (const file of writes) {
          fs.mkdirSync(path.dirname(file.path), { recursive: true });
          const staged = file.path + '.' + session.id + '.staged';
          const handle = fs.openSync(staged, 'wx');
          stagedPaths.push(staged);
          try { fs.writeFileSync(handle,file.bytes,{flush:true}); }
          finally { fs.closeSync(handle); }
          backups.push(backup.preserve(file.path));
        }
        for (const staged of stagedPaths) {
          fs.renameSync(staged,writes[published].path);
          published++;
        }
      } catch (cause) {
        const restoreErrors: unknown[] = [];
        while (published > 0) {
          const i = --published;
          try {
            if (backups[i]) fs.copyFileSync(backups[i]!,writes[i].path);
            else fs.unlinkSync(writes[i].path);
          } catch (error) { restoreErrors.push(error); }
        }
        if (restoreErrors.length) throw new AggregateError([cause,...restoreErrors],t('Could not restore all files. Backups: {path}',{path:backup.directory ?? mapsDir}));
        throw cause;
      } finally {
        for (const staged of stagedPaths) {
          try { fs.rmSync(staged,{force:true}); } catch { /* Keep the original error when a temp file is locked. */ }
        }
      }
      const records = follow?.(patchedBytes, true);
      if (kept) this.registry.record(outputMapPath, patchedBytes, {
        kind: options.archive ? '_a' : '_o',
        sourceMapId: mapId,
        artworkSha256,
      });

      const regenerated = new Set(
        outputFiles.filter((f) => f.dir === sceneryDir).map((f) => f.fileName.toLowerCase())
      );
      let removedOrphanPngs = 0;
      for (const oldTile of previousOwnTiles) {
        if (regenerated.has(oldTile.toLowerCase())) continue;
        const oldTilePath = path.join(sceneryDir, oldTile);
        if (!fs.existsSync(oldTilePath)) continue;
        // A copy of the merged map saved under another name still draws its layers
        if (drawn.scenery.has(graphicStem(oldTile))) continue;
        try {
          if (overwrite !== 'always' && hash(fs.readFileSync(oldTilePath)) !== ownedHashes?.[diskPathKey(oldTilePath)]) continue;
          backup.preserve(oldTilePath);
          fs.rmSync(oldTilePath, { force: true });
          removedOrphanPngs++;
        } catch {
          // Ignore
        }
      }

      let newMapId: string | null = null;
      if (!skipRescan && options.destination === 'soldat_maps') {
        await this.scanner.scanAsync(true);
        newMapId = this.scanner.getMapEntry(plan.derivedBaseName) ? plan.derivedBaseName : null;
      }

      return {
        derivedBaseName: plan.derivedBaseName,
        outputMapPath,
        generatedPngFiles,
        propsBefore: plan.totalActivePropsBefore,
        propsAfter: nextProps.length,
        madeSolid: Boolean(withGrid),
        totalPngBytes,
        newMapId,
        removedOrphanPngs,
        floatPrecision: session.tiles.length > 0 && session.tiles.every((t) => t.floatPrecision),
        limitWarnings: checkSoldatMapLimits(resultCounts).map((v) => `${t(v.label)}: ${v.value} > ${v.limit}`),
        backupDir: backup.directory,
        records,
        archive: archive
          ? {
              copiedFiles: archive.sceneryCopies.length,
              copiedBytes: archive.sceneryCopies.reduce((acc, c) => acc + c.bytes.byteLength, 0),
              texture: archive.texture?.name ?? null,
              textureEdge: Boolean(archive.texture?.edge),
              missing: archive.missing,
            }
          : null,
      };
    } finally {
      session.committing = false;
      this.cancelOptimizeSession(sessionId);
    }
  }

  /**
   * Archive mode: every scenery the result still references (all but the baked tiles) and the polygon texture get
   * a copy named after the derived map, so another pack or a game update replacing a shared file can never change
   * this map. The file the game would load is copied byte for byte (same format, so the colour key and the HD /
   * classic choice of the bake stay the same).
   */
  private async prepareArchiveCopies(
    pms: PmsMapData,
    scenery: PmsSceneryDef[],
    tileFiles: string[],
    derivedBaseName: string,
    preferClassicBmp: boolean,
    target: { sceneryDir: string; texturesDir: string; freeName: FreeGraphicName },
    packageRoot?: string
  ): Promise<{
    scenery: PmsSceneryDef[];
    sceneryCopies: Array<{ fileName: string; bytes: Buffer }>;
    texture: { name: string; bytes: Buffer; edge: { fileName: string; bytes: Buffer } | null } | null;
    missing: string[];
  }> {
    const resolver = this.scanner.getResolver();
    const tiles = new Set(tileFiles.map((f) => f.toLowerCase()));
    const stem = derivedBaseName.slice(0, 38).replace(/[<>:"/\\|?*\x00-\x1F]/g, '_');
    const sceneryCopies: Array<{ fileName: string; bytes: Buffer }> = [];
    const copyBySource = new Map<string, string>();
    const missing: string[] = [];

    const nextScenery = scenery.map((entry) => {
      const key = entry.filename.trim().toLowerCase();
      if (tiles.has(key)) return entry;
      const src = key ? resolver.findBestRenderFile('scenery-gfx', entry.filename, preferClassicBmp, packageRoot) : null;
      if (!src) {
        missing.push(entry.filename);
        return entry;
      }
      const sourceKey = diskPathKey(src.fullPath);
      let fileName = copyBySource.get(sourceKey);
      if (!fileName) {
        // "<stem>_s12.png" stays inside the PMS ShortString[50] (stem <= 38 characters)
        const bytes = fs.readFileSync(src.fullPath), ext = (path.extname(src.diskName) || '.png').toLowerCase();
        const numbered = (n: number) => `${stem}_s${n}${ext}`;
        fileName = target.freeName('scenery', numbered(sceneryCopies.length + 1), numbered, (name) => [
          { path: path.join(target.sceneryDir, name), bytes },
        ]);
        sceneryCopies.push({ fileName, bytes });
        copyBySource.set(sourceKey, fileName);
      }
      return { ...entry, filename: fileName };
    });

    let texture: { name: string; bytes: Buffer; edge: { fileName: string; bytes: Buffer } | null } | null = null;
    const texRef = pms.texture.trim();
    const texInfo = texRef ? resolver.resolveMapAsset('textures', texRef, 1, packageRoot) : null;
    // The file must exist under the map's own name: findBestRenderFile alone would fall back to default.bmp
    const texSrc = texInfo?.diskFullPath ? resolver.findBestRenderFile('textures', texRef, preferClassicBmp, packageRoot) : null;
    if (texInfo && texSrc) {
      const ext = (path.extname(texSrc.diskName) || '.png').toLowerCase();
      const bytes = fs.readFileSync(texSrc.fullPath);
      let edge: { ext: string; bytes: Buffer } | null = null;
      if (texInfo.edgeFullPath && texInfo.edgeDiskName) {
        // The game looks for textures/edges/<texture> or its .png variant: a .bmp edge of a .png texture is converted
        const edgeExt = (path.extname(texInfo.edgeDiskName) || ext).toLowerCase();
        const edgeBytes = fs.readFileSync(texInfo.edgeFullPath);
        if (edgeExt === '.bmp' && ext !== '.bmp') {
          const decoded = decodeBmpToRgba(edgeBytes);
          edge = {
            ext: '.png',
            bytes: await sharp(decoded.rgba, { raw: { width: decoded.width, height: decoded.height, channels: 4 } })
              .png({ compressionLevel: 9 })
              .toBuffer(),
          };
        } else {
          edge = { ext: edgeExt, bytes: edgeBytes };
        }
      }
      const edgeOf = (name: string) => (edge ? { fileName: path.basename(name, ext) + edge.ext, bytes: edge.bytes } : null);
      const numbered = (n: number) => `${archiveTextureStem(stem, 24 - ext.length - `_${n}`.length)}_${n}${ext}`;
      const name = target.freeName('textures', archiveTextureStem(stem, 24 - ext.length) + ext, numbered, (candidate) => {
        const edgeFile = edgeOf(candidate);
        return [
          { path: path.join(target.texturesDir, candidate), bytes },
          ...(edgeFile ? [{ path: path.join(target.texturesDir, 'edges', edgeFile.fileName), bytes: edgeFile.bytes }] : []),
        ];
      });
      texture = { name, bytes, edge: edgeOf(name) };
    } else if (texRef) {
      missing.push(`textures/${texRef}`);
    }

    return { scenery: nextScenery, sceneryCopies, texture, missing };
  }

  private resolveTargetMapsDir(
    destination: 'soldat_maps' | 'exports_fixed' | 'custom',
    customFolder: string | undefined,
    defaultExportSub: string
  ): string {
    if (destination === 'soldat_maps') {
      return path.join(this.scanner.getResolver().getRoot(), 'maps');
    }
    if (destination === 'custom') {
      if (!customFolder?.trim()) {
        throw new WorkshopError(t('Choose a custom target folder or change the save location.'), 400);
      }
      return path.resolve(customFolder.trim());
    }
    return path.join(this.exportsRoot, defaultExportSub, 'maps');
  }

  private resolveTargetOptimizeDirs(
    destination: 'soldat_maps' | 'exports_optimized' | 'custom',
    customFolder: string | undefined,
    archive = false
  ): { mapsDir: string; sceneryDir: string; texturesDir: string } {
    if (destination === 'soldat_maps') {
      const root = this.scanner.getResolver().getRoot();
      return {
        mapsDir: path.join(root, 'maps'),
        sceneryDir: path.join(root, 'scenery-gfx'),
        texturesDir: path.join(root, 'textures'),
      };
    }
    if (destination === 'custom' && !customFolder?.trim()) {
      throw new WorkshopError(t('Choose a custom target folder or change the save location.'), 400);
    }
    const base =
      destination === 'custom'
        ? path.resolve(customFolder!.trim())
        : path.join(this.exportsRoot, archive ? 'archived_maps' : 'optimized_maps');
    return {
      mapsDir: path.join(base, 'maps'),
      sceneryDir: path.join(base, 'scenery-gfx'),
      texturesDir: path.join(base, 'textures'),
    };
  }
}

type FreeGraphicName = (
  kind: 'scenery' | 'textures',
  wanted: string,
  numbered: (n: number) => string,
  filesOf: (name: string) => Array<{ path: string; bytes: Buffer }>
) => string;

function graphicStem(name: string): string {
  return name.trim().toLowerCase().replace(/\.[^.]*$/, '');
}

/** Stem of an archive's own texture copy: the map's name, shortened with a hash to fit the PMS texture field */
function archiveTextureStem(stem: string, maxLen: number): string {
  if (stem.length <= maxLen) return stem;
  const hash = (soldatCrc32(Buffer.from(stem.toLowerCase(), 'utf-8')) >>> 0).toString(36).slice(0, 5);
  return `${stem.slice(0, maxLen - hash.length - 1).replace(/_+$/, '')}_${hash}`;
}

function clampSupersample(raw: unknown): number {
  const n = Math.round(Number(raw) || 2);
  return Math.max(1, Math.min(4, n));
}

function classicDimsFallback(
  diskName: string | undefined,
  diskDims: { w: number; h: number } | null
): { w: number; h: number } | null {
  if (diskName && diskName.toLowerCase().endsWith('.bmp')) {
    return diskDims;
  }
  return null;
}

/** True when the map draws layers this tool merged for it: <map>_b1.png, or s_<map>_b1_<13 characters>.png in a cleaned library */
function usesMergedLayers(map: PmsMapData, baseName: string): boolean {
  const stem = baseName.slice(0, 38).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^(s_)?${stem}_[bmf]\\d+(_\\d+)?(_[0-9a-z]{13})?\\.png$`, 'i');
  return map.scenery.some((s) => pattern.test(s.filename));
}

/**
 * Scenery entries of a previously generated `_o` / `_a` map that follow this tool's naming (`<derived>_b1.png`,
 * `<derived>_m3.png`, archive copies `<derived>_s2.bmp`, ...). Only those files are ever considered for cleanup.
 */
function listOwnTileFiles(map: PmsMapData, derivedBaseName: string): string[] {
  const stem = derivedBaseName.slice(0, 38).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^${stem}_([bmf]\\d+(_\\d+)?\\.png|s\\d+\\.[a-z0-9]{2,4})$`, 'i');
  return map.scenery.map((s) => s.filename).filter((f) => pattern.test(f));
}

function sanitizeSceneryPngName(raw: string): string {
  const base = path
    .basename(raw || 'layer.png')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_');
  const withoutExt = base.replace(/\.png$/i, '');
  const clamped = withoutExt.slice(0, 45) || 'layer';
  return `${clamped}.png`;
}
