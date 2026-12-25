import { diskPathKey, isInside, portableSegment } from './diskPath';
import type { News, WatchedFolder } from './folderWatch';
import { confirmedDuplicateGroups } from './duplicateMapContent';
import { isDraftName } from '../shared/librarySimilarity';
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import {
  ResolvedAssetInfo,
  ExtraMapSource,
  IndexMetaResponse,
  MapCompactEntry,
  MapIndexEntry,
  MapQueryRequest,
  MapQueryResponse,
  ModeGroupCountItem,
  PrefixCountItem,
  ScanProgressStatus,
  SourceCountItem,
  SubprefixCountItem,
  UserTagCount,
} from '../shared/apiTypes';
import { cleanMapWorks, worksOf, type MapWork } from '../shared/mapWork';
import { checkSoldatMapLimits, parsePmsSummary, PmsSummaryData, soldatCrc32 } from '../shared/pmsParser';
import {
  BUILTIN_MODE_GROUPS,
  BuiltinPrefixOverrides,
  createMapClassifier,
  CustomPrefixRule,
} from '../shared/prefixUtils';
import { compareNumber, parseSearchQuery, SearchNumericField, SearchTerm } from '../shared/searchQuery';
import { lookAhead, SoldatAssetResolver } from './assetResolver';
import { MapSqliteCache, type CachedSummary } from './mapDatabase';
import { UserDataStore } from './userDataStore';
import { inEnglish } from '../shared/i18n';
import { currentLanguage } from './i18n';

interface InternalIndexedMap {
  compact: MapCompactEntry;
  full: MapIndexEntry;
  searchHaystack: string; // Pre-lowercased baseName + title + texture + active sceneries for ~3ms search on 50k maps
  // Pre-lowercased fields for the `key:value` search syntax
  nameLower: string;
  titleLower: string;
  textureLower: string;
  sceneryLower: string; // active scenery names joined with newlines
  /** What the program did with the map, worked out when it is asked for */
  works?: MapWork[];
  /** Digest of the pictures the map resolves to, part of its thumbnail key: those of its package, or its own ones in the game folder */
  renderKey?: string;
  /** What the record was built from: the same object as long as the file has not changed */
  summary: PmsSummaryData;
}

type Word = Extract<SearchTerm, { kind: 'text' }>;
/** A plain word that has to be there */
const isWord = (term: SearchTerm): term is Word => term.kind === 'text' && !term.negate;

interface DiscoveredPmsFile {
  sourceId: string;
  sourceLabel: string;
  rootDir: string;
  fullPath: string;
  relNoExt: string;
  fileName: string;
  baseName: string;
}

/** A thumbnail that fits no map any more may fit again soon: an exchanged picture put back, a map restored */
const THUMBNAIL_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

// One shared collator: localeCompare(…, options) per comparison is ~25x slower on 50k names
const NAME_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/**
 * Placeholder summary for a .pms file that cannot be parsed, so it still shows up in the index
 * (category "Won't load in game") instead of silently disappearing.
 */
function unreadableSummary(message: string, crc32: number): PmsSummaryData {
  const bounds = { left: -320, right: 320, top: -240, bottom: 240, width: 640, height: 480 };
  const black = { r: 0, g: 0, b: 0, a: 255 };
  return {
    version: 0,
    mapName: '',
    texture: '',
    bgColorTop: black,
    bgColorBtm: black,
    startJet: 0,
    startJetGame: 0,
    grenadePacks: 0,
    medikits: 0,
    weather: 0,
    steps: 0,
    randomId: 0,
    sectorsDivision: 0,
    sectorsNum: 0,
    polygonCount: 0,
    polyTypeCounts: {},
    propCount: 0,
    activePropCount: 0,
    propLevelCounts: [0, 0, 0],
    scenery: [],
    colliderCount: 0,
    activeColliderCount: 0,
    spawnCount: 0,
    activeSpawnCount: 0,
    spawnTeamCounts: {},
    waypointCount: 0,
    activeWaypointCount: 0,
    polyBounds: bounds,
    fullBounds: bounds,
    crc32,
    parseWarnings: [inEnglish('cannot_read_the_pms_file_message', { message })],
  };
}

/** Fast shortlist for byte and artwork comparison. CRC 0 is also returned for unreadable files. */
export function duplicateIdentityKey(crc32: number, fileSize: number): string | null {
  const crc = crc32 >>> 0;
  return crc === 0 ? null : `${crc}:${fileSize}`;
}

/** Notes which other maps are the same one. Their ids are only listed when the details of a map ask for them. */
function setCopies(item: InternalIndexedMap, group: MapIndexEntry[] = []): void {
  const count = Math.max(1, group.length);
  if (count === 1 && item.full.duplicateCount === 1) return;
  item.full.duplicateCount = item.compact.duplicateCount = count;
  Object.defineProperty(item.full, 'duplicateMapIds', { enumerable: true, configurable: true,
    get: () => group.filter((other) => other.id !== item.full.id).map((other) => other.id) });
}

const sameGroups = (a: MapIndexEntry[][], b: MapIndexEntry[][]) =>
  a.length === b.length && a.every((group, i) => group.length === b[i].length && group.every((entry, j) => entry === b[i][j]));

function toCompact(entry: MapIndexEntry): MapCompactEntry {
  return {
    id: entry.id,
    fileName: entry.fileName,
    baseName: entry.baseName,
    sourceId: entry.sourceId,
    sourceLabel: entry.sourceLabel,
    prefix: entry.prefix,
    subprefix: entry.subprefix,
    modeGroupId: entry.modeGroupId,
    modeGroupName: entry.modeGroupName,
    badgeColor: entry.badgeColor,
    fileSize: entry.fileSize,
    mtimeMs: entry.mtimeMs,
    isVanillaMap: entry.isVanillaMap,
    missingAssetsCount: entry.missingAssetsCount,
    caseMismatchCount: entry.caseMismatchCount,
    unusedSceneryCount: entry.unusedSceneryCount,
    customAssetsCount: entry.customAssetsCount,
    duplicateCount: entry.duplicateCount,
    hasThumbnail: entry.hasThumbnail,
    limitViolationCount: entry.limitViolationCount,
    parseWarningCount: entry.parseWarningCount,
    title: entry.title,
    texture: entry.texture,
    bgColorTop: entry.bgColorTop,
    bgColorBtm: entry.bgColorBtm,
    weather: entry.weather,
    steps: entry.steps,
    startJet: entry.startJet,
    startJetGame: entry.startJetGame,
    grenadePacks: entry.grenadePacks,
    medikits: entry.medikits,
    polygonCount: entry.polygonCount,
    activePropCount: entry.activePropCount,
    activeColliderCount: entry.activeColliderCount,
    activeSpawnCount: entry.activeSpawnCount,
    activeWaypointCount: entry.activeWaypointCount,
    polyWidth: entry.polyWidth,
    polyHeight: entry.polyHeight,
    polyBounds: entry.polyBounds,
    fullBounds: entry.fullBounds,
    crc32: entry.crc32,
  };
}

/** Filter and sort data from outside the scanner, e.g. the training model's view of every map */
export interface MapQueryLens {
  /** Only these map ids pass */
  allow?: ReadonlySet<string>;
  /** Stars per map id for sortField 'rating' */
  stars?: ReadonlyMap<string, number>;
  snapshot?: number;
}

export class SoldatMapScanner {
  private soldatPath: string;
  private extraSources: ExtraMapSource[];
  private customRules: CustomPrefixRule[];
  private classifier: ReturnType<typeof createMapClassifier>;
  /** SHA-256 of duplicate candidates from the previous scan: saves, fixes and library actions rescan often */
  private duplicateDigests = new Map<string, string>();
  private thumbDir: string;
  private sqliteCache: MapSqliteCache;
  private resolver: SoldatAssetResolver;

  private memorySummaryCache = new Map<string, CachedSummary>();
  /** What the last scan noted for files it could not read. They are tried again with every scan. */
  private unreadable = new Map<string, CachedSummary>();
  private existingThumbs = new Set<string>(); // hex crc32 lowercase

  private indexedById = new Map<string, InternalIndexedMap>();
  private itemsByCrcHex = new Map<string, InternalIndexedMap[]>();
  private defaultSortedList: InternalIndexedMap[] = [];
  private pictureUse?: { of: string; maps: ReadonlyMap<string, number> };
  /** Changes whenever the list of maps does (see getIndexStamp) */
  private indexGeneration = 0;
  private readonly startedAt = Date.now().toString(36);
  /** The generation of the last scan with changes, and the ids taken out of its list since, one step after another */
  private scannedGeneration = 0;
  private removedIds: string[][] = [];
  /** The first scan is finished: from then on there is always a complete index */
  private indexReady = false;
  /** The version of the resolver the records of the index were built with */
  private indexPictures = 0;
  /** Two files of one source have the same id but for a number, which is new in every scan */
  private numberedIds = false;
  private cachedMeta: IndexMetaResponse | null = null;
  private userData: UserDataStore | null = null;
  private duplicateGroups: MapIndexEntry[][] = [];
  private activeScanPromise: Promise<IndexMetaResponse> | null = null;
  private followUpScanPromise: Promise<IndexMetaResponse> | null = null;
  private pendingForceReload = false;

  private scanStatus: ScanProgressStatus = {
    scanning: false,
    phase: 'idle',
    scannedFiles: 0,
    totalFiles: 0,
    parsedFiles: 0,
    failedFiles: 0,
    unavailableSources: [],
    currentFile: '',
    mapsPerSec: 0,
    startedAt: 0,
  };

  constructor(
    soldatPath: string,
    extraSources: ExtraMapSource[],
    customRules: CustomPrefixRule[],
    cacheDir: string,
    thumbDir: string,
    private builtinPrefixOverrides: BuiltinPrefixOverrides = {}
  ) {
    this.soldatPath = soldatPath;
    this.extraSources = extraSources;
    this.customRules = customRules;
    this.classifier = createMapClassifier(customRules, builtinPrefixOverrides);
    this.thumbDir = thumbDir;
    this.sqliteCache = new MapSqliteCache(cacheDir);
    this.resolver = new SoldatAssetResolver(soldatPath, extraSources);
    this.memorySummaryCache = this.sqliteCache.loadAllCachedSummaries();
    this.refreshExistingThumbsSet();
  }

  public getResolver(): SoldatAssetResolver {
    return this.resolver;
  }

  public getSoldatPath(): string {
    return this.soldatPath;
  }

  public getExtraSources(): ExtraMapSource[] {
    return this.extraSources;
  }

  public getScanStatus(): ScanProgressStatus {
    return { ...this.scanStatus };
  }

  public thumbnailKey(hexCrc:string,mapId?:string) {
    const hex=hexCrc.toLowerCase();
    if(!/^[a-f0-9]{1,8}$/.test(hex))return null;
    if(mapId===undefined)return hex;
    return this.pictureKey(hex,this.indexedById.get(mapId));
  }

  /** The same for a map file that lies elsewhere, as if it were at `place` */
  public thumbnailKeyAt(hexCrc:string,place:string,file:string) {
    return this.pictureKey(hexCrc.toLowerCase(),this.recordAt(place,file));
  }

  private pictureKey(hex:string,item?:InternalIndexedMap) {
    const m=item?.full;
    if(!m||(m.crc32>>>0).toString(16)!==hex)return null;
    const pkg=this.resolver.packageRootForMap(m.fullPath,m.sourceId);
    if(pkg)return hex+'-'+this.resolver.packageRenderKey(pkg);
    return item.renderKey?hex+'-'+item.renderKey:hex;
  }

  private hasThumbnail({ crc32 }: PmsSummaryData, renderKey?: string): boolean {
    const hex = crc32.toString(16).toLowerCase();
    return this.existingThumbs.has(renderKey ? hex + '-' + renderKey : hex);
  }

  /**
   * Game-folder maps share one set of artwork, so their thumbnails used to be keyed by the PMS checksum alone and a
   * picture drawn while a scenery file was missing (or before an image was replaced) stayed after the fix. The key
   * now also covers what this map's texture, edges and used sceneries resolve to: only maps whose artwork changed get
   * a new thumbnail. `s` keeps these keys apart from package keys.
   */
  private stockArtworkKey(assets: ResolvedAssetInfo[]): string {
    const hash = createHash('sha256');
    const stamp = (category: 'textures' | 'textures/edges' | 'scenery-gfx', name?: string | null) => {
      if (!name) return null;
      const entry = this.resolver.getExactDiskEntry(category, name);
      return entry ? [name, entry.size, entry.mtimeMs] : [name];
    };
    for (const a of assets) {
      if (a.category === 'scenery-gfx' && a.usedCount === 0) continue;
      const category = a.category === 'textures' ? 'textures' : 'scenery-gfx';
      hash.update(JSON.stringify([
        a.referencedName.toLowerCase(), a.status,
        stamp(category, a.diskName), stamp(category, a.pngOverrideDiskName),
        category === 'textures' ? stamp('textures/edges', a.edgeDiskName) : null,
      ]));
    }
    return 's' + hash.digest('hex').slice(0, 16);
  }

  public markThumbnailCached(cacheKey: string): void {
    const clean = cacheKey.toLowerCase();
    this.existingThumbs.add(clean);
    const hex=clean.split('-')[0];
    for (const item of this.itemsByCrcHex.get(hex) ?? []) {
      if(this.thumbnailKey(hex,item.full.id)!==clean)continue;
      item.compact.hasThumbnail = true;
      item.full.hasThumbnail = true;
    }
  }

  private refreshExistingThumbsSet(): void {
    this.existingThumbs.clear();
    if (!fs.existsSync(this.thumbDir)) return;
    try {
      const files = fs.readdirSync(this.thumbDir);
      for (const f of files) {
        if (f.toLowerCase().endsWith('.webp')) {
          this.existingThumbs.add(f.slice(0, -5).toLowerCase());
        }
      }
    } catch {
      // Ignore
    }
  }

  /**
   * The name of a thumbnail changes with the artwork of its map, so pictures that no map uses stay behind. Nothing is
   * removed while a source is turned off or could not be read: its maps are not in the index.
   */
  public removeOldThumbnails(): void {
    if (this.scanStatus.unavailableSources.length || this.extraSources.some((source) => !source.enabled)) return;
    const used = new Set(this.defaultSortedList.map(({ full }) => this.thumbnailKey((full.crc32 >>> 0).toString(16), full.id)));
    for (const key of this.existingThumbs) {
      const file = path.join(this.thumbDir, key + '.webp');
      try {
        if (used.has(key) || Date.now() - fs.statSync(file).mtimeMs < THUMBNAIL_KEEP_MS) continue;
        fs.unlinkSync(file);
        this.existingThumbs.delete(key);
      } catch {
        // Somebody has it open: the next start tries again
      }
    }
  }

  /** Takes effect with the next forced scan, which reads the folders. */
  public updateConfig(soldatPath: string, extraSources: ExtraMapSource[]): void {
    this.soldatPath = soldatPath;
    this.extraSources = extraSources;
    this.resolver.updateSources(soldatPath, extraSources);
  }

  /**
   * Normalized root folders (with trailing separator) whose maps the last scan has all seen.
   */
  private getScannedRootKeys(): string[] {
    const unread = new Set(this.scanStatus.unavailableSources.map((source) => source.id));
    return this.mapFolders().filter(({ id }) => !unread.has(id)).map(({ dir }) => {
      const abs = diskPathKey(dir);
      return abs.endsWith(path.sep) ? abs : abs + path.sep;
    });
  }

  private applyClassification(
    list: InternalIndexedMap[],
    classifier: ReturnType<typeof createMapClassifier>
  ): void {
    this.listChanged();
    for (const item of list) {
      const cls = classifier.classify(item.full.baseName);
      item.full.prefix = cls.prefix;
      item.full.subprefix = cls.subprefix;
      item.full.modeGroupId = cls.modeGroupId;
      item.full.modeGroupName = cls.modeGroupName;
      item.full.badgeColor = cls.badgeColor;

      item.compact.prefix = cls.prefix;
      item.compact.subprefix = cls.subprefix;
      item.compact.modeGroupId = cls.modeGroupId;
      item.compact.modeGroupName = cls.modeGroupName;
      item.compact.badgeColor = cls.badgeColor;
    }
  }

  /** The summary cache only speeds up the next start, so a failed write (full disk, locked file) must not abort a scan */
  private writeCache(write: () => void): void {
    try {
      write();
    } catch (err) {
      console.warn('[Soldat Map Studio] Could not update the map cache:', err);
    }
  }

  /** Closes the summary cache; nothing may be scanned after it */
  public close(): void {
    this.sqliteCache.close();
  }

  /** Sorts the maps of the index into the groups of changed prefix rules. Reads no file. */
  public updateCustomRules(customRules: CustomPrefixRule[], overrides = this.builtinPrefixOverrides): IndexMetaResponse {
    this.classifier = createMapClassifier(customRules, overrides);
    this.customRules = customRules;
    this.builtinPrefixOverrides = overrides;
    this.applyClassification(this.defaultSortedList, this.classifier);
    this.cachedMeta = this.buildMetaSnapshot(this.cachedMeta?.scanDurationMs ?? 0);
    return this.cachedMeta;
  }

  public getMapFilePath(mapId: string): string | null {
    return this.indexedById.get(mapId)?.full.fullPath ?? null;
  }

  public getMapEntry(mapId: string): MapIndexEntry | null {
    return this.indexedById.get(mapId)?.full ?? null;
  }

  /** What the program did with this map (mapWork.ts) */
  public worksOf(mapId: string): MapWork[] {
    const item = this.indexedById.get(mapId);
    return item ? this.worksOfItem(item) : [];
  }
  private worksOfItem(item: InternalIndexedMap): MapWork[] {
    return item.works ??= worksOf(item.compact.baseName, item.sceneryLower);
  }

  /** Whether files have changed that the list of maps does not show yet */
  public changing: () => boolean = () => this.scanStatus.scanning;

  /** Every indexed map (scan order) */
  public getAllEntries(): MapIndexEntry[] {
    return this.defaultSortedList.map((x) => x.full);
  }

  /** Groups of maps with identical content (same OpenSoldat CRC32 and size), two or more files each */
  public getDuplicateEntryGroups(): MapIndexEntry[][] {
    return this.duplicateGroups;
  }

  /** Changes whenever the list of maps does, also with a restart: open pages and caches derived from all maps compare it */
  public getIndexStamp(): string {
    return this.startedAt + '/' + this.indexGeneration;
  }

  /** The maps that left the list since it had this stamp; nothing when anything else changed as well */
  public removedSince(stamp: string): string[] | undefined {
    const [startedAt, generation] = stamp.split('/');
    if (startedAt !== this.startedAt || Number(generation) < this.scannedGeneration) return undefined;
    return this.removedIds.slice(Number(generation) - this.scannedGeneration).flat();
  }

  private listChanged(): void {
    this.scannedGeneration = ++this.indexGeneration;
    this.removedIds = [];
  }

  /** True from the end of the first scan on. A later scan replaces the index in one step when it is finished. */
  public isIndexReady(): boolean {
    return this.indexReady;
  }

  /**
   * Takes maps whose files were moved away out of the index, which then is what a new scan would find. The library is
   * read again only when a scan is under way that may still have seen the files.
   */
  public async removeMaps(ids: Iterable<string>): Promise<IndexMetaResponse> {
    if (this.activeScanPromise || this.numberedIds || !this.cachedMeta) return this.scanAsync(false);
    const gone = new Map<string, InternalIndexedMap>();
    for (const id of ids) {
      const item = this.indexedById.get(id);
      if (item && !fs.existsSync(item.full.fullPath)) gone.set(id, item);
    }
    if (!gone.size) return this.cachedMeta;
    const stays = ({ id }: MapIndexEntry) => !gone.has(id);
    const pathKeys: string[] = [];
    for (const [id, { full }] of gone) {
      this.indexedById.delete(id);
      const hex = (full.crc32 >>> 0).toString(16), sameCrc = this.itemsByCrcHex.get(hex)!.filter((item) => stays(item.full));
      if (sameCrc.length) this.itemsByCrcHex.set(hex, sameCrc);
      else this.itemsByCrcHex.delete(hex);
      pathKeys.push(diskPathKey(full.fullPath));
    }
    this.defaultSortedList = this.defaultSortedList.filter((item) => stays(item.full));
    this.duplicateGroups = this.duplicateGroups.flatMap((group) => {
      if (group.every(stays)) return [group];
      const left = group.filter(stays);
      for (const { id } of left) setCopies(this.indexedById.get(id)!, left);
      return left.length > 1 ? [left] : [];
    });
    this.forgetSummaries(pathKeys);
    this.indexGeneration++;
    this.removedIds.push([...gone.keys()]);
    this.cachedMeta = this.buildMetaSnapshot(this.cachedMeta.scanDurationMs);
    return this.cachedMeta;
  }

  private forgetSummaries(pathKeys: string[]): void {
    if (!pathKeys.length) return;
    for (const key of pathKeys) this.memorySummaryCache.delete(key);
    this.writeCache(() => this.sqliteCache.deleteKeys(pathKeys));
  }

  /** Map details for the client: the scanned entry plus favourite / tags */
  public getMapEntryWithUserData(mapId: string): MapIndexEntry | null {
    const entry = this.getMapEntry(mapId);
    return entry ? this.withUserData(entry) : null;
  }

  public setUserDataStore(store: UserDataStore): void {
    this.userData = store;
  }

  /** Favourite count and tag cloud of maps that are currently indexed */
  public getUserDataSummary(): { favoriteMapsCount: number; userTags: UserTagCount[] } {
    let favoriteMapsCount = 0;
    const tagCounts = new Map<string, UserTagCount>();
    for (const [mapId, data] of this.userData?.entriesList() ?? []) {
      if (!this.indexedById.has(mapId)) continue;
      if (data.favorite) favoriteMapsCount++;
      for (const tag of data.tags ?? []) {
        const key = tag.toLowerCase();
        const hit = tagCounts.get(key);
        if (hit) hit.count++;
        else tagCounts.set(key, { tag, count: 1 });
      }
    }
    const userTags = Array.from(tagCounts.values()).sort(
      (a, b) => b.count - a.count || NAME_COLLATOR.compare(a.tag, b.tag)
    );
    return { favoriteMapsCount, userTags };
  }

  private withUserData<T extends MapCompactEntry>(entry: T): T {
    const data = this.userData?.get(entry.id);
    if (!data) return entry;
    return { ...entry, favorite: Boolean(data.favorite), tags: data.tags ?? [] };
  }

  public getMeta(): IndexMetaResponse {
    if (this.cachedMeta) {
      return {
        ...this.cachedMeta,
        ...this.getUserDataSummary(),
        scanStatus: { ...this.scanStatus },
      };
    }
    return this.buildMetaSnapshot(0);
  }

  /**
   * Discovers .pms files across Soldat maps/, Soldat downloads/maps/, and all extra sources
   * (with optional subfolder recursion up to depth 8).
   */
  private discoverAllPmsFiles(): DiscoveredPmsFile[] {
    const discovered: DiscoveredPmsFile[] = [];
    const seenPaths = new Set<string>();
    const unread = new Set<string>();

    const walkDir = (
      sourceId: string,
      sourceLabel: string,
      rootDir: string,
      currentDir: string,
      recursive: boolean,
      depth: number
    ) => {
      if (depth > 8) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(currentDir, { withFileTypes: true });
      } catch (err) {
        // A folder that was removed during the scan has no maps; one that cannot be opened may have many.
        if (depth === 0 || (err as NodeJS.ErrnoException).code !== 'ENOENT') unread.add(sourceId);
        return;
      }

      for (const entry of entries) {
        if (entry.isFile()) {
          if (!entry.name.toLowerCase().endsWith('.pms')) continue;
          const fullPath = path.join(currentDir, entry.name);
          const normKey = diskPathKey(fullPath);
          if (seenPaths.has(normKey)) continue;
          seenPaths.add(normKey);

          const baseName = entry.name.slice(0, -4);
          const relFromRoot = path.relative(rootDir, fullPath).replace(/\\/g, '/').slice(0, -4);
          discovered.push({
            sourceId,
            sourceLabel,
            rootDir,
            fullPath,
            relNoExt: relFromRoot,
            fileName: entry.name,
            baseName,
          });
        } else if (recursive && entry.isDirectory()) {
          const lowerDir = entry.name.toLowerCase();
          if (
            // Maps the owner deleted are kept in folders of this name (library tools). They must
            // not come back through a source that happens to contain the application's data.
            lowerDir.startsWith('deleted-maps-') ||
            // Folders of Windows on every drive, which nobody can open or which hold what was thrown away
            lowerDir === 'system volume information' ||
            lowerDir === '$recycle.bin' ||
            lowerDir === 'node_modules' ||
            lowerDir === '.git' ||
            lowerDir === 'scenery-gfx' ||
            lowerDir === 'textures' ||
            lowerDir === 'sfx' ||
            lowerDir === 'anims' ||
            lowerDir === 'bots'
          ) {
            continue;
          }
          walkDir(
            sourceId,
            sourceLabel,
            rootDir,
            path.join(currentDir, entry.name),
            true,
            depth + 1
          );
        }
      }
    };

    const folders = this.mapFolders(true);
    for (const { id, label, dir, recursive } of folders) walkDir(id, label, dir, dir, recursive, 0);
    this.scanStatus.unavailableSources = folders.filter(({ id }) => unread.has(id)).map(({ id, label, dir }) => ({ id, label, path: dir }));

    return discovered;
  }

  /** The folders with the maps of the library, in the order a scan walks them; with `missing` also those that should be there and are not */
  private mapFolders(missing = false): Array<{ id: string; label: string; dir: string; recursive: boolean }> {
    return [
      { id: 'soldat', label: inEnglish('soldat_main'), dir: path.join(this.soldatPath, 'maps'), recursive: false },
      { id: 'soldat_dl', label: 'Soldat (Downloads)', dir: path.join(this.soldatPath, 'downloads', 'maps'), recursive: true },
      // A source that points into a folder of deleted maps itself is not scanned either: the walk
      // only passes over such folders on its way down.
      ...this.extraSources
        .filter((src) => src.enabled && src.path &&
          !path.resolve(src.path).split(/[\\/]+/).some((part) => part.toLowerCase().startsWith('deleted-maps-')))
        .map((src) => ({ id: src.id, label: src.label || path.basename(src.path) || src.path, dir: src.path, recursive: src.recursive !== false })),
    ].filter(({ id, dir }) => (missing && id !== 'soldat_dl') || fs.existsSync(dir));
  }

  /** The id a scan gives to an existing map file; nothing when the file lies outside the library */
  public mapIdOf(file: string): string | undefined {
    // With the letter case of the disk, which the ids have
    return this.placeInLibrary(fs.realpathSync.native(file), fs.realpathSync.native)?.mapId;
  }

  /** The same for a place where the file is not any more, or not yet */
  public mapIdAt(place: string): string | undefined {
    return this.placeInLibrary(place)?.mapId;
  }

  /** The folders whose files the library shows, whether they are there or not. One inside another that is watched as a whole is left out. */
  public watchedFolders(): WatchedFolder[] {
    const all: WatchedFolder[] = [...this.mapFolders(true), { dir: path.join(this.soldatPath, 'downloads', 'maps'), recursive: true },
      ...this.resolver.pictureFolders().map((dir) => ({ dir, recursive: true }))].map(({ dir, recursive }) => ({ dir: path.resolve(dir), recursive }));
    return all.filter((one, i) => !all.some((other, j) => {
      const same = diskPathKey(one.dir) === diskPathKey(other.dir);
      return same ? (other.recursive && !one.recursive) || (other.recursive === one.recursive && j < i) : other.recursive && isInside(diskPathKey(other.dir), diskPathKey(one.dir));
    }));
  }

  /** What a file that was touched outside the program means for the library: nothing when the last scan has seen it as it is now */
  public newsOf(file: string, stat?: fs.Stats): News | undefined {
    const key = diskPathKey(file);
    if (/\.pms$/i.test(file)) {
      const known = this.memorySummaryCache.get(key) ?? this.unreadable.get(key);
      const same = stat ? known?.fileSize === stat.size && known.mtimeMs === stat.mtimeMs && known.changeTimeMs === stat.ctimeMs : !known;
      return same ? undefined : 'maps';
    }
    if (/\.(?:bmp|png|gif|jpe?g|webp|tga|dds)$/i.test(file)) {
      if (!/[\\/](?:scenery-gfx|textures)[\\/]/i.test(file)) return undefined;
      const known = this.resolver.knows(file, stat);
      return known === !!stat ? undefined : 'pictures';
    }
    // A whole folder that was moved in keeps its time, while one in which a file was written gets a new one. That file is told by itself.
    if (stat) return stat.isDirectory() && stat.ctimeMs - stat.mtimeMs > 1000 ? 'pictures' : undefined;
    return this.defaultSortedList.some(({ full }) => diskPathKey(full.fullPath).startsWith(key + path.sep)) ? 'pictures' : undefined;
  }

  /** The opposite of mapIdAt: where the map with this id lies, or lay */
  public placeOf(mapId: string, ext = '.pms'): string | undefined {
    const folder = this.mapFolders().find(({ id }) => id === 'soldat' ? !mapId.includes(':') : mapId.startsWith(id + ':'));
    return folder && path.join(folder.dir, (folder.id === 'soldat' ? mapId : mapId.slice(folder.id.length + 1)) + ext);
  }

  /** The folder of the map source that has this folder name in the backups */
  public mapFolderNamed(segment: string): string | undefined {
    return this.mapFolders().find(({ id, label }) => portableSegment(label || id, 'source') === segment)?.dir;
  }

  private placeInLibrary(file: string, real = (dir: string) => dir) {
    for (const folder of this.mapFolders()) {
      const relative = path.relative(real(folder.dir), file).replace(/\\/g, '/');
      if (relative.startsWith('../') || path.isAbsolute(relative) || (!folder.recursive && relative.includes('/'))) continue;
      return { ...folder, mapId: (folder.id === 'soldat' ? '' : `${folder.id}:`) + relative.slice(0, -4) };
    }
  }

  /** A map file that lies elsewhere, as the library would show it at `place`: with the pictures a map there gets. `sourceId`
   * is for a place in no folder of the library; with any but 'soldat' the pictures beside the map come first. */
  public describeAt(place: string, file: string, sourceId?: string): MapIndexEntry {
    return this.recordAt(place, file, sourceId).full;
  }

  private recordAt(place: string, file: string, sourceId = 'soldat'): InternalIndexedMap {
    const at = this.placeInLibrary(place), fileName = path.basename(place), baseName = fileName.slice(0, -4);
    const { size, mtimeMs } = fs.statSync(file), bytes = fs.readFileSync(file);
    let summary: PmsSummaryData;
    try {
      summary = parsePmsSummary(bytes);
    } catch (err) {
      summary = unreadableSummary(err instanceof Error ? err.message : String(err), soldatCrc32(bytes));
    }
    return this.buildInternalMapRecord(at?.mapId ?? baseName, {
      sourceId: at?.id ?? sourceId, sourceLabel: at?.label ?? '', rootDir: path.dirname(place), fullPath: place, relNoExt: baseName, fileName, baseName,
    }, size, mtimeMs, summary, this.classifier);
  }

  /**
   * Reads the maps in chunks with live progress, so the server answers during a scan, and saves each chunk in the cache.
   *
   * When a scan is already running, exactly one follow-up scan is queued and its promise returned,
   * so a caller that just wrote a new map (e.g. `_f` / `_o`) always gets an index that contains it.
   */
  public scanAsync(forceReloadAssets = false): Promise<IndexMetaResponse> {
    if (this.followUpScanPromise) {
      this.pendingForceReload ||= forceReloadAssets;
      return this.followUpScanPromise;
    }
    if (this.activeScanPromise) {
      this.pendingForceReload ||= forceReloadAssets;
      this.followUpScanPromise = this.activeScanPromise
        .catch(() => undefined)
        .then(() => {
          const force = this.pendingForceReload;
          this.pendingForceReload = false;
          this.followUpScanPromise = null;
          return this.startScan(force);
        });
      return this.followUpScanPromise;
    }
    return this.startScan(forceReloadAssets);
  }

  private startScan(forceReloadAssets: boolean): Promise<IndexMetaResponse> {
    const promise: Promise<IndexMetaResponse> = this.runScan(forceReloadAssets).finally(() => {
      if (this.activeScanPromise === promise) this.activeScanPromise = null;
    });
    this.activeScanPromise = promise;
    return promise;
  }

  private async runScan(forceReloadAssets: boolean): Promise<IndexMetaResponse> {
    const t0 = performance.now();
    this.scanStatus = {
      scanning: true,
      phase: 'discovering',
      scannedFiles: 0,
      totalFiles: 0,
        parsedFiles: 0,
      failedFiles: 0,
      unavailableSources: this.scanStatus.unavailableSources,
      currentFile: '',
      mapsPerSec: 0,
      startedAt: Date.now(),
    };

    try {
      const first = !this.isIndexReady();
      if (first) await this.resolver.prepare();
      if (forceReloadAssets || first) this.resolver.reload();
      if (forceReloadAssets) this.refreshExistingThumbsSet();

      const discovered = this.discoverAllPmsFiles();
      if (first) await lookAhead(discovered.map(({ fullPath }) => fullPath));
      this.scanStatus.phase = 'indexing';
      this.scanStatus.totalFiles = discovered.length;

      const classifier = this.classifier;
      const pictures = this.resolver.version;
      const nextIndexed = new Map<string, InternalIndexedMap>();
      const unreadable = new Map<string, CachedSummary>();
      let reused = 0, numberedIds = false;
      const pendingDbUpserts: Array<CachedSummary & {pathKey:string}> = [];

      const TURN_MS = 20;
      let turn = t0;
      const DB_FLUSH_SIZE = 600;
      const discoveredPathKeys = new Set<string>();

      for (let i = 0; i < discovered.length; i++) {
        const d = discovered[i];
        const pathKey = diskPathKey(d.fullPath);
        discoveredPathKeys.add(pathKey);

        let stat: fs.Stats;
        try {
          stat = fs.statSync(d.fullPath);
        } catch {
          continue;
        }

        let summary: PmsSummaryData;
        const cached = this.memorySummaryCache.get(pathKey);
        if (cached && cached.mtimeMs === stat.mtimeMs && cached.changeTimeMs === stat.ctimeMs && cached.fileSize === stat.size) {
          summary = cached.summary;
        } else {
          let buf: Buffer | null = null;
          try {
            buf = fs.readFileSync(d.fullPath);
            summary = parsePmsSummary(buf);
            this.memorySummaryCache.set(pathKey, {
              mtimeMs: stat.mtimeMs,
              changeTimeMs: stat.ctimeMs,
              fileSize: stat.size,
              summary,
            });
            pendingDbUpserts.push({
              pathKey,
              mtimeMs: stat.mtimeMs,
              changeTimeMs: stat.ctimeMs,
              fileSize: stat.size,
              summary,
            });
            this.scanStatus.parsedFiles++;
          } catch (err) {
            this.scanStatus.failedFiles++;
            summary = unreadableSummary(
              err instanceof Error ? err.message : String(err),
              buf ? soldatCrc32(buf) : 0
            );
            const known = this.unreadable.get(pathKey);
            if (known && known.mtimeMs === stat.mtimeMs && known.fileSize === stat.size && known.summary.crc32 === summary.crc32 &&
                known.summary.parseWarnings[0] === summary.parseWarnings[0]) summary = known.summary;
            unreadable.set(pathKey, { mtimeMs: stat.mtimeMs, changeTimeMs: stat.ctimeMs, fileSize: stat.size, summary });
          }
        }

        if (pendingDbUpserts.length >= DB_FLUSH_SIZE) {
          this.writeCache(() => this.sqliteCache.upsertBatch(pendingDbUpserts));
          pendingDbUpserts.length = 0;
        }

        let mapId = d.sourceId === 'soldat' ? d.relNoExt : `${d.sourceId}:${d.relNoExt}`;
        if (nextIndexed.has(mapId)) {
          mapId = `${mapId}#${i}`;
          numberedIds = true;
        }

        let internal = this.indexedById.get(mapId);
        if (internal && pictures === this.indexPictures && this.isCurrent(internal, d, summary)) {
          reused++;
          if (forceReloadAssets) internal.full.hasThumbnail = internal.compact.hasThumbnail = this.hasThumbnail(summary, internal.renderKey);
        } else {
          internal = this.buildInternalMapRecord(mapId, d, stat.size, stat.mtimeMs, summary, classifier);
        }
        nextIndexed.set(mapId, internal);

        this.scanStatus.scannedFiles = i + 1;
        this.scanStatus.currentFile = d.fileName;
        const elapsedSec = Math.max(0.001, (performance.now() - t0) / 1000);
        this.scanStatus.mapsPerSec = Math.round((i + 1) / elapsedSec);

        // By time and not by number of maps: after an update every map is read again, and the page has to open meanwhile
        if (performance.now() - turn > TURN_MS) {
          await new Promise<void>((r) => setImmediate(r));
          turn = performance.now();
        }
      }

      if (pendingDbUpserts.length > 0) {
        this.writeCache(() => this.sqliteCache.upsertBatch(pendingDbUpserts));
        pendingDbUpserts.length = 0;
      }

      this.scanStatus.phase = 'finalizing';

      // CRC lookup also serves thumbnails; several packages may share this map CRC.
      const byCrc = new Map<number, InternalIndexedMap[]>();
      for (const item of nextIndexed.values()) {
        let arr = byCrc.get(item.full.crc32);
        if (!arr) {
          arr = [];
          byCrc.set(item.full.crc32, arr);
        }
        arr.push(item);
      }
      const nextByCrcHex = new Map<string, InternalIndexedMap[]>();
      for (const [crc, group] of byCrc.entries()) {
        nextByCrcHex.set((crc >>> 0).toString(16), group);
      }

      // Verify the cheap CRC/size candidates against the PMS and resolved artwork before exposing duplicates.
      const byIdentity = new Map<string, InternalIndexedMap[]>();
      for (const item of nextIndexed.values()) {
        const key = duplicateIdentityKey(item.full.crc32, item.full.fileSize);
        if (!key) continue;
        let arr = byIdentity.get(key);
        if (!arr) {
          arr = [];
          byIdentity.set(key, arr);
        }
        arr.push(item);
      }
      const nextDuplicateGroups: MapIndexEntry[][] = [];
      // Only files seen in this scan are kept for the next one, so the cache cannot grow without bound
      const previousDigests = this.duplicateDigests, duplicateDigests = new Map<string,string>();
      this.duplicateDigests = duplicateDigests;
      for (const candidates of byIdentity.values()) {
        if (candidates.length < 2) continue;
        nextDuplicateGroups.push(...await confirmedDuplicateGroups(candidates.map(g => g.full), this.resolver, duplicateDigests, previousDigests));
      }

      // Default natural A-Z sort
      const sorted = Array.from(nextIndexed.values()).sort((a, b) =>
        NAME_COLLATOR.compare(a.compact.baseName, b.compact.baseName)
      );

      // Prefix rules edited while this scan ran must win over the classifier captured at its start
      if (this.classifier !== classifier) {
        this.applyClassification(sorted, this.classifier);
      }

      // Records are shared with the index that was in use until here, so they change in the same step as it is replaced
      const copies = new Map(nextDuplicateGroups.flatMap((group) => group.map((entry): [string, MapIndexEntry[]] => [entry.id, group])));
      for (const [id, item] of nextIndexed) setCopies(item, copies.get(id));
      if (!this.indexReady || reused < nextIndexed.size || reused < this.indexedById.size || !sameGroups(nextDuplicateGroups, this.duplicateGroups)) this.listChanged();
      this.duplicateGroups = nextDuplicateGroups;
      this.indexedById = nextIndexed;
      this.itemsByCrcHex = nextByCrcHex;
      this.defaultSortedList = sorted;
      this.indexPictures = pictures;
      this.numberedIds = numberedIds;
      this.unreadable = unreadable;
      this.indexReady = true;

      // Forget cached summaries of files that no longer exist (renamed / deleted maps)
      // (only inside folders that were actually scanned: a disabled or unplugged archive keeps its cache)
      const scannedRoots = this.getScannedRootKeys();
      this.forgetSummaries([...this.memorySummaryCache.keys()].filter((key) =>
        !discoveredPathKeys.has(key) && scannedRoots.some((root) => key.startsWith(root))));

      const durationMs = Math.round((performance.now() - t0) * 10) / 10;
      this.scanStatus.scanning = false;
      this.scanStatus.phase = 'idle';

      this.cachedMeta = this.buildMetaSnapshot(durationMs);
      return this.cachedMeta;
    } finally {
      this.scanStatus.scanning = false;
      this.scanStatus.phase = 'idle';
    }
  }

  /** Whether a record of the index is what this file would give again. Its category follows the prefix rules by itself. */
  private isCurrent({ full, renderKey, summary }: InternalIndexedMap, d: DiscoveredPmsFile, found: PmsSummaryData): boolean {
    if (summary !== found || full.fullPath !== d.fullPath || full.sourceLabel !== d.sourceLabel) return false;
    const packageRoot = this.resolver.packageRootForMap(d.fullPath, d.sourceId);
    return !packageRoot || renderKey === this.resolver.packageRenderKey(packageRoot);
  }

  private buildInternalMapRecord(
    mapId: string,
    d: DiscoveredPmsFile,
    fileSize: number,
    mtimeMs: number,
    summary: PmsSummaryData,
    classifier: ReturnType<typeof createMapClassifier>
  ): InternalIndexedMap {
    const packageRoot=this.resolver.packageRootForMap(d.fullPath,d.sourceId);
    const textureInfo = this.resolver.resolveMapAsset(
      'textures',
      summary.texture,
      summary.polygonCount,packageRoot
    );

    const sceneryAssets = summary.scenery.map((sc) =>
      this.resolver.resolveMapAsset('scenery-gfx', sc.filename, sc.usedCount,packageRoot)
    );

    const isVanillaMap = d.sourceId === 'soldat' && this.resolver.isVanillaMap(d.fileName);

    let missingAssetsCount = 0;
    let caseMismatchCount = 0;
    let unusedSceneryCount = 0;
    let customAssetsCount = 0;

    if (textureInfo.status === 'missing') missingAssetsCount++;
    if (textureInfo.status === 'case-mismatch') caseMismatchCount++;
    if (!textureInfo.isVanilla && textureInfo.status !== 'missing') customAssetsCount++;

    const seenSceneryLower = new Set<string>();
    const activeSceneryNames: string[] = [];

    for (const sc of sceneryAssets) {
      if (sc.usedCount === 0) {
        unusedSceneryCount++;
        continue;
      }
      const key = sc.referencedName.toLowerCase();
      if (seenSceneryLower.has(key)) continue;
      seenSceneryLower.add(key);
      if (key) activeSceneryNames.push(key);

      if (sc.status === 'missing') missingAssetsCount++;
      if (sc.status === 'case-mismatch') caseMismatchCount++;
      if (!sc.isVanilla && sc.status !== 'missing') customAssetsCount++;
    }

    const cls = classifier.classify(d.baseName);
    const renderKey = packageRoot ? this.resolver.packageRenderKey(packageRoot) : this.stockArtworkKey([textureInfo, ...sceneryAssets]);
    const hasThumbnail = this.hasThumbnail(summary, renderKey);

    const polyWidth = Math.round(summary.polyBounds.width);
    const polyHeight = Math.round(summary.polyBounds.height);

    const limitViolations = checkSoldatMapLimits({
      polygonCount: summary.polygonCount,
      sectorsNum: summary.sectorsNum,
      propCount: summary.propCount,
      sceneryCount: summary.scenery.length,
      colliderCount: summary.colliderCount,
      spawnCount: summary.spawnCount,
      waypointCount: summary.waypointCount,
    });
    const parseWarnings = summary.parseWarnings ?? [];

    const full: MapIndexEntry = {
      id: mapId,
      fullPath: d.fullPath,
      fileName: d.fileName,
      baseName: d.baseName,
      sourceId: d.sourceId,
      sourceLabel: d.sourceLabel,
      prefix: cls.prefix,
      subprefix: cls.subprefix,
      modeGroupId: cls.modeGroupId,
      modeGroupName: cls.modeGroupName,
      badgeColor: cls.badgeColor,
      fileSize,
      mtimeMs,
      isVanillaMap,
      missingAssetsCount,
      caseMismatchCount,
      unusedSceneryCount,
      customAssetsCount,
      duplicateCount: 1,
      duplicateMapIds: [],
      hasThumbnail,
      limitViolationCount: limitViolations.length,
      parseWarningCount: parseWarnings.length,
      limitViolations,
      parseWarnings,
      version: summary.version,
      title: summary.mapName,
      texture: summary.texture,
      textureInfo,
      sceneryAssets,
      bgColorTop: summary.bgColorTop,
      bgColorBtm: summary.bgColorBtm,
      startJet: summary.startJet,
      startJetGame: summary.startJetGame,
      grenadePacks: summary.grenadePacks,
      medikits: summary.medikits,
      weather: summary.weather,
      steps: summary.steps,
      polygonCount: summary.polygonCount,
      polyTypeCounts: summary.polyTypeCounts,
      ground: summary.ground,
      propCount: summary.propCount,
      activePropCount: summary.activePropCount,
      propLevelCounts: summary.propLevelCounts,
      colliderCount: summary.colliderCount,
      activeColliderCount: summary.activeColliderCount,
      spawnCount: summary.spawnCount,
      activeSpawnCount: summary.activeSpawnCount,
      spawnTeamCounts: summary.spawnTeamCounts,
      waypointCount: summary.waypointCount,
      activeWaypointCount: summary.activeWaypointCount,
      polyWidth,
      polyHeight,
      polyBounds: summary.polyBounds,
      fullBounds: summary.fullBounds,
      crc32: summary.crc32,
    };

    const searchHaystack = `${d.baseName}\n${summary.mapName}\n${summary.texture}\n${activeSceneryNames.join(
      '\n'
    )}`.toLowerCase();

    return {
      compact: toCompact(full),
      full,
      searchHaystack,
      nameLower: d.baseName.toLowerCase(),
      titleLower: summary.mapName.toLowerCase(),
      textureLower: summary.texture.toLowerCase(),
      sceneryLower: activeSceneryNames.join('\n'),
      renderKey,
      summary,
    };
  }

  private buildMetaSnapshot(scanDurationMs: number): IndexMetaResponse {
    const validSoldatDir =
      fs.existsSync(this.soldatPath) && fs.existsSync(path.join(this.soldatPath, 'maps'));

    const classifier = this.classifier;
    const groupPrefixCounts = new Map<string, Map<string, number>>();
    const subprefixCounts = new Map<string, { parentPrefix: string; count: number }>();
    const sourceCounts = new Map<string, { label: string; path: string; count: number }>();

    let vanillaMapsCount = 0;
    let customMapsCount = 0;
    let brokenMapsCount = 0;
    let caseMismatchMapsCount = 0;
    let duplicateMapsCount = 0;
    let incompatibleMapsCount = 0;

    for (const item of this.defaultSortedList) {
      const m = item.compact;

      let gMap = groupPrefixCounts.get(m.modeGroupId);
      if (!gMap) {
        gMap = new Map<string, number>();
        groupPrefixCounts.set(m.modeGroupId, gMap);
      }
      gMap.set(m.prefix, (gMap.get(m.prefix) ?? 0) + 1);

      if (m.subprefix) {
        const prev = subprefixCounts.get(m.subprefix);
        if (prev) prev.count++;
        else subprefixCounts.set(m.subprefix, { parentPrefix: m.prefix, count: 1 });
      }

      const prevSrc = sourceCounts.get(m.sourceId);
      if (prevSrc) {
        prevSrc.count++;
      } else {
        const extraMatch = this.extraSources.find((s) => s.id === m.sourceId);
        const srcPath =
          m.sourceId === 'soldat'
            ? path.join(this.soldatPath, 'maps')
            : m.sourceId === 'soldat_dl'
            ? path.join(this.soldatPath, 'downloads', 'maps')
            : extraMatch?.path ?? '';
        sourceCounts.set(m.sourceId, { label: m.sourceLabel, path: srcPath, count: 1 });
      }

      if (m.isVanillaMap) vanillaMapsCount++;
      else customMapsCount++;
      if (m.missingAssetsCount > 0) brokenMapsCount++;
      if (m.caseMismatchCount > 0) caseMismatchMapsCount++;
      if (m.duplicateCount > 1) duplicateMapsCount++;
      if (m.limitViolationCount > 0 || m.parseWarningCount > 0) incompatibleMapsCount++;
    }

    // Build ordered ModeGroups (including custom groups + built-in groups with >=1 map or top built-ins)
    const allGroupIds = new Set<string>([
      ...this.customRules
        .filter((r) => r.enabled && !r.targetGroupId)
        .map((r) => `custom:${r.id}`),
      ...BUILTIN_MODE_GROUPS.map((g) => g.id),
      ...groupPrefixCounts.keys(),
    ]);

    const modeGroups: ModeGroupCountItem[] = [];
    for (const gid of allGroupIds) {
      const gMeta = classifier.getGroupMeta(gid);
      const pMap = groupPrefixCounts.get(gid) ?? new Map<string, number>();
      const groupPrefixes: PrefixCountItem[] = Array.from(pMap.entries())
        .map(([pfx, cnt]) => ({
          ...classifier.getPrefixMeta(pfx),
          count: cnt,
        }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

      const totalGroupCount = groupPrefixes.reduce((acc, p) => acc + p.count, 0);
      if (totalGroupCount > 0 || gMeta.isCustom) {
        modeGroups.push({
          id: gid,
          name: gMeta.name,
          shortName: gMeta.shortName,
          badgeColor: gMeta.badgeColor,
          isCustom: gMeta.isCustom,
          count: totalGroupCount,
          prefixes: groupPrefixes,
        });
      }
    }

    modeGroups.sort((a, b) => {
      if (a.isCustom !== b.isCustom) return a.isCustom ? -1 : 1;
      if (a.id === 'other' && b.id !== 'other') return 1;
      if (b.id === 'other' && a.id !== 'other') return -1;
      return b.count - a.count || a.name.localeCompare(b.name);
    });

    const discoveredSubprefixes: SubprefixCountItem[] = Array.from(subprefixCounts.entries())
      .filter(([, v]) => v.count >= 2)
      .map(([subprefix, v]) => ({
        subprefix,
        parentPrefix: v.parentPrefix,
        count: v.count,
      }))
      .sort((a, b) => b.count - a.count || a.subprefix.localeCompare(b.subprefix));

    const sources: SourceCountItem[] = Array.from(sourceCounts.entries()).map(([id, v]) => ({
      id,
      label: v.label,
      path: v.path,
      count: v.count,
    }));

    const ctfAsh = this.defaultSortedList.find(
      (x) => x.compact.baseName.toLowerCase() === 'ctf_ash'
    );
    const defaultMapId = ctfAsh?.compact.id ?? this.defaultSortedList[0]?.compact.id ?? null;

    return {
      soldatPath: this.soldatPath,
      extraSources: this.extraSources,
      customRules: this.customRules,
      builtinPrefixOverrides: this.builtinPrefixOverrides,
      validSoldatDir,
      scanStatus: { ...this.scanStatus },
      scanDurationMs,
      index: this.getIndexStamp(),
      pictures: this.resolver.pictures.slice(0, 16),
      totalMaps: this.defaultSortedList.length,
      vanillaMapsCount,
      customMapsCount,
      brokenMapsCount,
      caseMismatchMapsCount,
      duplicateMapsCount,
      incompatibleMapsCount,
      ...this.getUserDataSummary(),
      modeGroups,
      discoveredSubprefixes,
      sources,
      defaultMapId,
    };
  }

  /**
   * Filters & sorts up to 100,000 maps in ~4ms and returns the requested virtual window.
   */
  private filterAndSortInternal(req: MapQueryRequest, lens?: MapQueryLens): InternalIndexedMap[] {
    const allow = lens?.allow;
    const statusFilter = req.statusFilter || 'all';
    const modeSet =
      req.modeGroupIds && req.modeGroupIds.length > 0 ? new Set(req.modeGroupIds) : null;
    const prefixSet = req.prefixes && req.prefixes.length > 0 ? new Set(req.prefixes) : null;
    const subprefixSet =
      req.subprefixes && req.subprefixes.length > 0 ? new Set(req.subprefixes) : null;
    const sourceSet = req.sourceIds && req.sourceIds.length > 0 ? new Set(req.sourceIds) : null;
    const packSet =
      statusFilter === 'in_pack' && req.packMapIds ? new Set(req.packMapIds) : null;

    const searchTerms = parseSearchQuery(req.searchQuery || '', currentLanguage().filters).terms;

    const weather = req.weather !== undefined && req.weather !== 'any' ? Number(req.weather) : null;
    const reqCol = Boolean(req.requireColliders);
    const reqWp = Boolean(req.requireWaypoints);
    const reqCase = Boolean(req.requireCaseMismatch);
    const works = cleanMapWorks(req.works);

    const matched: InternalIndexedMap[] = [];

    for (let i = 0; i < this.defaultSortedList.length; i++) {
      const item = this.defaultSortedList[i];
      const m = item.compact;

      if (statusFilter === 'custom' && m.isVanillaMap) continue;
      if (statusFilter === 'vanilla' && !m.isVanillaMap) continue;
      if (statusFilter === 'broken' && m.missingAssetsCount === 0) continue;
      if (statusFilter === 'duplicates' && m.duplicateCount <= 1) continue;
      if (statusFilter === 'incompatible' && m.limitViolationCount === 0 && m.parseWarningCount === 0) {
        continue;
      }
      if (statusFilter === 'in_pack' && (!packSet || !packSet.has(m.id))) continue;
      if (allow && !allow.has(m.id)) continue;
      if (statusFilter === 'favorites' && !this.userData?.get(m.id)?.favorite) continue;

      // Categories, prefixes and sub-prefixes picked in the sidebar add up (Ctrl+click selects several)
      if (
        (modeSet || prefixSet || subprefixSet) &&
        !modeSet?.has(m.modeGroupId) &&
        !prefixSet?.has(m.prefix) &&
        !(m.subprefix && subprefixSet?.has(m.subprefix))
      ) {
        continue;
      }
      if (sourceSet && !sourceSet.has(m.sourceId)) continue;

      if (weather !== null && m.weather !== weather) continue;
      if (reqCol && m.activeColliderCount === 0) continue;
      if (reqWp && m.activeWaypointCount === 0) continue;
      if (reqCase && m.caseMismatchCount === 0) continue;
      if (works.length > 0 && !this.worksOfItem(item).some((work) => works.includes(work))) continue;

      if (searchTerms.length > 0) {
        let allHit = true;
        for (let t = 0; t < searchTerms.length; t++) {
          if (!this.matchesSearchTerm(item, searchTerms[t])) {
            allHit = false;
            break;
          }
        }
        if (!allHit) continue;
      }

      matched.push(item);
    }

    const sortField = req.sortField || 'name';
    const sortDir = req.sortDir || (sortField === 'name' ? 'asc' : 'desc');
    const dirMul = sortDir === 'asc' ? 1 : -1;

    if (sortField === 'name') {
      if (sortDir === 'desc') {
        matched.reverse();
      }
      // Maps called like the words come before those that only use a picture of that name
      const words = searchTerms.filter(isWord);
      if (words.length > 0) {
        const named = matched.filter((item) => !this.wordOutsideName(item, words));
        if (named.length < matched.length) {
          return [...named, ...matched.filter((item) => this.wordOutsideName(item, words))];
        }
      }
    } else if (sortField === 'rating') {
      // Maps without a rating keep their name order after the rated ones
      const stars = lens?.stars;
      const value = (x: InternalIndexedMap) => stars?.get(x.compact.id) ?? -1;
      matched.sort((a, b) => {
        const va = value(a), vb = value(b);
        if (va < 0 || vb < 0) return (va < 0 ? 1 : 0) - (vb < 0 ? 1 : 0);
        return (va - vb) * dirMul;
      });
    } else {
      matched.sort((a, b) => {
        const ma = a.compact;
        const mb = b.compact;
        switch (sortField) {
          case 'polys':
            return (ma.polygonCount - mb.polygonCount) * dirMul;
          case 'props':
            return (ma.activePropCount - mb.activePropCount) * dirMul;
          case 'width':
            return (ma.polyWidth - mb.polyWidth) * dirMul;
          case 'height':
            return (ma.polyHeight - mb.polyHeight) * dirMul;
          case 'size':
            return (ma.fileSize - mb.fileSize) * dirMul;
          case 'mtime':
            return (ma.mtimeMs - mb.mtimeMs) * dirMul;
          default:
            return 0;
        }
      });
    }

    return matched;
  }

  /** The first word that is in neither the file name nor the title */
  private wordOutsideName(item: InternalIndexedMap, words: Word[]): Word | undefined {
    return words.find(({ value }) => !item.nameLower.includes(value) && !item.titleLower.includes(value));
  }

  private withFoundIn(item: InternalIndexedMap, words: Word[]): MapCompactEntry {
    const entry = this.withUserData(item.compact), word = this.wordOutsideName(item, words);
    if (!word) return entry;
    const scenery = item.full.sceneryAssets.find((s) => s.usedCount > 0 && s.referencedName.toLowerCase().includes(word.value));
    return { ...entry, foundIn: scenery ? { kind: 'scenery', name: scenery.referencedName } : { kind: 'texture', name: entry.texture } };
  }

  private numericFieldValue(m: MapCompactEntry, field: SearchNumericField): number {
    switch (field) {
      case 'props':
        return m.activePropCount;
      case 'polys':
        return m.polygonCount;
      case 'colliders':
        return m.activeColliderCount;
      case 'spawns':
        return m.activeSpawnCount;
      case 'waypoints':
        return m.activeWaypointCount;
      case 'width':
        return m.polyWidth;
      case 'height':
        return m.polyHeight;
      case 'sizeKb':
        return Math.round(m.fileSize / 1024); // whole KB, so size:120 / kb=120 can match
      case 'missing':
        return m.missingAssetsCount;
      case 'medikits':
        return m.medikits;
      case 'grenades':
        return m.grenadePacks;
      default:
        return m.startJet;
    }
  }

  /** How many maps draw each scenery picture, by its name without the extension: what `uses:` finds */
  public getPictureUse(): ReadonlyMap<string, number> {
    if (this.pictureUse?.of !== this.getIndexStamp()) {
      const maps = new Map<string, number>();
      for (const { sceneryLower } of this.defaultSortedList) {
        for (const picture of new Set(sceneryLower.split('\n').map((name) => path.parse(name).name))) maps.set(picture, (maps.get(picture) ?? 0) + 1);
      }
      this.pictureUse = { of: this.getIndexStamp(), maps };
    }
    return this.pictureUse.maps;
  }

  private matchesSearchTerm(item: InternalIndexedMap, term: SearchTerm): boolean {
    const m = item.compact;
    let hit: boolean;
    switch (term.kind) {
      case 'text':
        hit = item.searchHaystack.includes(term.value);
        break;
      case 'weather':
        hit = m.weather === term.value;
        break;
      case 'num':
        hit = compareNumber(this.numericFieldValue(m, term.field), term.op, term.value);
        break;
      case 'flag':
        switch (term.flag) {
          case 'fav':
            hit = Boolean(this.userData?.get(m.id)?.favorite);
            break;
          case 'vanilla':
            hit = m.isVanillaMap;
            break;
          case 'custom':
            hit = !m.isVanillaMap;
            break;
          case 'broken':
            hit = m.missingAssetsCount > 0;
            break;
          case 'dup':
            hit = m.duplicateCount > 1;
            break;
          case 'incompatible':
            hit = m.limitViolationCount > 0 || m.parseWarningCount > 0;
            break;
          case 'draft':
            hit=isDraftName(m.baseName, currentLanguage().marks);
            break;
          case 'draft-scenery':
            hit=item.full.sceneryAssets.some(s=>s.usedCount>0 && isDraftName(s.referencedName, currentLanguage().marks));
            break;
          default:
            hit = m.caseMismatchCount > 0;
        }
        break;
      case 'field': {
        const v = term.value;
        switch (term.field) {
          case 'name':
            hit = item.nameLower.includes(v);
            break;
          case 'title':
            hit = item.titleLower.includes(v);
            break;
          case 'tex':
            hit = item.textureLower.includes(v);
            break;
          case 'scenery':
            hit = item.sceneryLower.includes(v);
            break;
          case 'uses': {
            const picture = path.parse(v).name;
            hit = item.sceneryLower.includes(picture) && item.sceneryLower.split('\n').some((name) => path.parse(name).name === picture);
            break;
          }
          case 'prefix':
            hit = item.nameLower.startsWith(v);
            break;
          case 'mode':
            hit = m.modeGroupName.toLowerCase().includes(v) || m.modeGroupId.toLowerCase() === v;
            break;
          case 'source':
            hit = m.sourceLabel.toLowerCase().includes(v) || m.sourceId.toLowerCase() === v;
            break;
          case 'crc':
            hit = (m.crc32 >>> 0).toString(16).padStart(8, '0').startsWith(v.replace(/^0x/, ''));
            break;
          default: {
            const tags = this.userData?.get(m.id)?.tags;
            hit = Boolean(tags?.some((t) => t.toLowerCase() === v));
          }
        }
        break;
      }
    }
    return term.negate ? !hit : hit;
  }

  public queryMaps(req: MapQueryRequest, lens?: MapQueryLens): MapQueryResponse {
    const matched = this.filterAndSortInternal(req, lens);
    const offset = Math.max(0, Math.floor(req.offset ?? 0));
    const limit = Math.max(1, Math.min(2000, Math.floor(req.limit ?? 300)));

    const words = parseSearchQuery(req.searchQuery || '', currentLanguage().filters).terms.filter(isWord);
    const items = matched.slice(offset, offset + limit).map((x) => this.withFoundIn(x, words));

    return {
      totalFiltered: matched.length,
      offset,
      limit,
      items,
      ...(req.locateId ? { locatedIndex: matched.findIndex((x) => x.compact.id === req.locateId) } : {}),
      index: this.getIndexStamp(),
      ...(lens?.snapshot ? { snapshot: lens.snapshot } : {}),
    };
  }

  public queryMatchingIds(req: MapQueryRequest, lens?: MapQueryLens): string[] {
    return this.filterAndSortInternal(req, lens).map((x) => x.compact.id);
  }

  public queryMatchingCompacts(req: MapQueryRequest, lens?: MapQueryLens): MapCompactEntry[] {
    return this.filterAndSortInternal(req, lens).map((x) => this.withUserData(x.compact));
  }
}
