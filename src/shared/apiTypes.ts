import type { MapAiMode } from './mapgen/api';
import type { FaultKind, MapFaults } from './mapFaults';
import type { MapWork } from './mapWork';
import type { CopyDecision } from './nearCopyTypes';
import type { OwnWordFilter } from './ownWord';
import type { StudioProjectData } from './studioProjectData';
import { MapLimitViolation, PmsBounds } from './pmsParser';
import { BuiltinPrefixOverrides, CustomPrefixRule } from './prefixUtils';
import { RgbaColor } from './soldatConstants';
import type { RatingCount, TrainingEditResult } from './trainingLabels';

export type AssetStatus =
  | 'vanilla'       // Default Soldat asset listed in readonly.txt
  | 'custom'        // Custom asset present on disk with exact name
  | 'case-mismatch' // Custom asset present on disk, but casing differs from PMS (Linux server warning!)
  | 'png-override'  // Referenced as .bmp in PMS, found as .png on disk
  | 'missing';      // Not found on disk at all!

export interface ResolvedAssetInfo {
  category: 'textures' | 'textures/edges' | 'scenery-gfx';
  referencedName: string;              // Exact string stored inside .pms
  diskName: string | null;             // Actual filename on disk (for primary/render file)
  diskFullPath?: string | null;        // Full source path on disk (supports multi-folder sources!)
  pngOverrideDiskName?: string | null; // Optional .png companion when .bmp also exists
  pngOverrideFullPath?: string | null;
  pngOverrideFileSize?: number;
  edgeDiskName?: string | null;        // Optional textures/edges/<name> companion
  edgeFullPath?: string | null;
  edgeFileSize?: number;
  edgeIsVanilla?: boolean;
  isVanilla: boolean;
  status: AssetStatus;
  usedCount: number;                   // For scenery: how many active Props use it; for texture: polygon count
  fileSize: number;                    // Bytes on disk
}

export interface ExtraMapSource {
  /** The ids of its maps start with it. A new source gets it from the server; send an empty one. */
  id: string;
  path: string;
  label: string;
  recursive: boolean;
  enabled: boolean;
}

/**
 * Compact map record sent in paged `/api/maps/query` responses: what a row of the list shows
 */
export interface MapCompactEntry {
  id: string;
  fileName: string;
  baseName: string;
  sourceId: string;
  sourceLabel: string;
  prefix: string;
  subprefix: string | null;
  modeGroupId: string;
  modeGroupName: string;
  badgeColor: string;
  fileSize: number;
  mtimeMs: number;
  isVanillaMap: boolean;
  missingAssetsCount: number;
  caseMismatchCount: number;
  unusedSceneryCount: number;
  customAssetsCount: number;
  duplicateCount: number; // > 1 if multiple maps share identical OpenSoldat CRC32!
  hasThumbnail: boolean;
  limitViolationCount: number; // > 0 when Soldat refuses to load the map (MAX_PROPS, MAX_POLYS...)
  parseWarningCount: number;   // > 0 when trailing PMS sections are truncated / corrupted

  title: string;
  texture: string;
  bgColorTop: RgbaColor;
  bgColorBtm: RgbaColor;
  weather: number;
  steps: number;
  startJet: number;
  startJetGame: number;
  grenadePacks: number;
  medikits: number;
  polygonCount: number;
  activePropCount: number;
  activeColliderCount: number;
  activeSpawnCount: number;
  activeWaypointCount: number;
  polyWidth: number;
  polyHeight: number;
  polyBounds: PmsBounds;
  fullBounds: PmsBounds;
  crc32: number;

  // User data (attached when the map is returned; not part of the scanned index)
  favorite?: boolean;
  tags?: string[];
  /** The owner's stars for this very file, in the pages of the map list */
  rating?: number;
  /** The owner excluded this very file from training */
  excluded?: boolean;
  /** For a search: what the words were found in when the name and the title do not hold them all */
  foundIn?: { kind: 'scenery' | 'texture'; name: string };
}

export interface MapUserData {
  favorite?: boolean;
  tags?: string[];
}

export interface MapUserDataPatch {
  favorite?: boolean;
  tags?: string[]; // replaces the whole list
  addTags?: string[]; // applied on the server to its current list, so quick edits never overwrite each other
  removeTags?: string[];
}

export interface UserTagCount {
  tag: string;
  count: number;
}

export interface MapUserDataResponse {
  mapId: string;
  favorite: boolean;
  tags: string[];
  favoriteMapsCount: number;
  userTags: UserTagCount[];
}

/**
 * Full detailed map entry (used on server and returned by `/api/maps/:id/details` for the Inspector).
 */
export interface MapIndexEntry extends MapCompactEntry {
  fullPath: string;
  version: number;
  textureInfo: ResolvedAssetInfo;
  sceneryAssets: ResolvedAssetInfo[];
  propCount: number;
  propLevelCounts: [number, number, number];
  colliderCount: number;
  spawnCount: number;
  spawnTeamCounts: Record<number, number>;
  waypointCount: number;
  polyTypeCounts: Record<number, number>;
  /** Equal for maps with the same ground (PmsSummaryData.ground) */
  ground?: string;
  duplicateMapIds: string[];
  limitViolations: MapLimitViolation[];
  parseWarnings: string[];
}

// Library tidy-up: duplicate maps and unused scenery files
export interface DuplicateMapFile {
  id: string;
  baseName: string;
  fileName: string;
  fullPath: string;
  sourceId: string;
  sourceLabel: string;
  fileSize: number;
  mtimeMs: number;
  title: string;
  record?: OwnerRecord;
  /** How much of the owner's own work is in it, as in NearCopyCandidate */
  keep?: number;
}

export interface DuplicateGroup {
  crc32: number;
  crcHex: string;
  files: DuplicateMapFile[];
  sameName: boolean; // all copies share one name (safe to tidy); different names may be referenced by servers
  suggestedKeepId: string;
}

export interface DuplicatesResponse {
  groups: DuplicateGroup[];
  totalGroups: number;
  totalRemovable: number;
}

export interface UnusedSceneryItem {
  name: string;
  size: number;
  mtimeMs: number;
}

export interface UnusedSceneryReport {
  folder: string;
  totalFiles: number;
  usedFiles: number;
  vanillaSkipped: number;
  unusedCount: number;
  unusedBytes: number;
  items: UnusedSceneryItem[]; // largest first, capped at 5000
  /** Folders whose maps are not known now; nothing may be moved while there are any */
  unavailableSources: UnavailableSource[];
  truncated: boolean;
}

export interface CaseMismatchSpelling {
  name: string; // the file name as maps write it
  mapCount: number;
  sampleMaps: string[];
}

export interface CaseMismatchFile {
  category: 'textures' | 'scenery-gfx';
  diskName: string;
  folder: string;
  spellings: CaseMismatchSpelling[]; // most used first; may include the name on disk itself
  // The one spelling every map uses: renaming the file fixes them all. Null when maps spell it several ways
  // (only a pack or a Linux disk can hold every spelling) or the file is outside the game folder
  renameTo: string | null;
}

export interface CaseMismatchReport {
  files: CaseMismatchFile[]; // renamable first
  affectedMaps: number;
}

/** The owner's own word on a map; nothing when he has not judged it */
export interface OwnerRecord {
  rating?: number;
  category?: string;
  excluded?: boolean;
}
export type OwnedMap = OwnerRecord & { id: string };

/** What takes a deletion back, or a map that was put back: it is sent to /api/library/undo as it was answered */
export interface LibraryUndo {
  /** The folder in the backups whose maps go back to their places */
  folder?: string;
  /** Maps of the library that go to the backups again, each to the place there it came from (`file`). `key` tells it from
   * another map of that name, `was` is the id it had when it was deleted. After a swap `copy` is the file in `folder` that has
   * to be back in the library before. */
  back?: Array<{ id: string; key: string; file: string; was: string; copy?: string }>;
  /** The step of the ratings with what the maps that stayed took over */
  step?: number;
  /** The favourite mark and the tags those maps took over */
  marks?: Array<{ id: string; key: string; favorite?: boolean; tags?: string[] }>;
  /** Maps that got another name with it: which map (`crc32` tells it from another one of that name), and its name before */
  renamed?: Array<{ id: string; crc32: number; name: string }>;
  /** The places in the saved lists where those names stood */
  lists?: Array<{ id: string; version: number; name: string; names: Array<[at: number, old: string]>; resumeId?: string }>;
  /** What the owner had just decided about copies */
  decided?: { kind: CopyDecision; pairs: Array<[string, string]> };
  /** Maps of a pack that were added, with all their pictures: the folder in the backups with the list of these files */
  added?: string;
}

/** A map that got another name outside the program and has its ratings again */
export interface FoundMap { old: string; name: string }

/** A map that has another name now, and with it another id */
export interface RenamedMap { from: string; id: string; name: string; file: string }

export interface LibraryRestoreResult {
  /** The maps that are in the library again. `old` is the name of one that got another because its own was taken. */
  restored: Array<{ id: string; name: string; old?: string }>;
  /** Maps that went to the backups again, and the ids they had last */
  moved: number;
  left?: string[];
  /** Maps that have their name from before again */
  renamed?: RenamedMap[];
  /** Added maps that stay when the adding is taken back, because they are other files by now */
  changed?: string[];
  failed: Array<{ name: string; error: string }>;
  /** The maps are back, but what the maps that stayed had taken over could not be taken from them */
  takenProblem?: string;
  /** The revision of the ratings after a step of them was taken back */
  revision?: number;
  undo?: LibraryUndo;
  meta: IndexMetaResponse;
}

/** What the owner allows with his map files: renaming and deleting them, and deleting one without a question */
export interface MapManagement { enabled: boolean; atOnce: boolean }

/** A deleted map whose file lies in the backups */
export interface DeletedMap {
  /** Its path there: a deleted map is called by it wherever a map of the library has its id */
  file: string;
  name: string;
  /** Local time of the deletion, as in the name of its folder: 2026-12-20-12-06-39 */
  deleted: string;
  /** Stands for the content of the file (auditKey) */
  key: string;
  size: number;
  record?: OwnerRecord;
  /** His favourite mark and tags, which come back with it as the record does */
  favorite?: boolean;
  tags?: string[];
  /** So many maps were deleted in the same go, this one included */
  together: number;
  /** Deleted with the junk key */
  junk?: true;
  /** Deleted in one go with many others, and not because the owner had excluded it */
  bulk?: true;
  /** Another map has its place and its name now: the name under which it would come back */
  freeName?: string;
  /** The map of the library that is the same file under another name or in another folder */
  same?: string;
  /** The name it had before a clean archive cut it, when no map of the library has that */
  firstName?: string;
}

/** A map of the library with a random ending whose first name is known */
export interface RandomName {
  id: string;
  /** Stands for the content of the file (auditKey) */
  key: string;
  name: string;
  firstName: string;
  crc32: number;
  hasThumbnail: boolean;
  record?: OwnerRecord;
  /** The map of the library that has the first name now */
  holder?: { id: string; name: string };
  /** The first name is free, short enough for the servers, and of the maps that want it this is the best one */
  suggested?: true;
}

/** A map with faults its picture does not show */
export interface FaultyMap {
  id: string;
  /** Stands for the content of the file (auditKey) */
  key: string;
  name: string;
  crc32: number;
  hasThumbnail: boolean;
  faults: MapFaults;
  record?: OwnerRecord;
  /** Repaired copies of it that are in the library, and what was repaired on them */
  copies?: Array<{ id: string; name: string; kinds: FaultKind[] }>;
}

/** How far the search for faults is, or what it has found. `unread` maps were never looked at: the search has to be started. */
export type LibraryFaults = { maps?: undefined; done: number; total: number } | { maps: FaultyMap[]; unread: number; unreadable: number };

/** Repaired copies that were written into the library. `id` and `name` are those of the map, `copy` those of its copy. */
export interface RepairedMaps {
  /** `already`: the same repaired map lay in the library before */
  copies: Array<{ id: string; name: string; copy: { id: string; name: string }; repaired: MapFaults; already?: true }>;
  failed: Array<{ name: string; error: string }>;
  meta: IndexMetaResponse;
}

/** Maps got their first names back */
export type FirstNamesResult = Pick<LibraryMoveResult, 'renamed' | 'renameFailed' | 'undo'> & { meta: IndexMetaResponse };

/**
 * What the library lost with a deleted map: its pictures of the sceneries are newer than those of all copies that stayed, the
 * nearest copy has other polygon types or plays differently in another way, or no copy is left.
 */
export type DeletedReason = 'scenery' | 'types' | 'play' | 'gone';

/** A deleted map that is worth another look */
export interface DeletedMapReview {
  file: string;
  reasons: DeletedReason[];
  /** The map of the library nearest to it */
  copy?: { id: string; name: string; key: string; record?: OwnerRecord };
  /** So many scenery files have a newer picture in the deleted map than in that copy */
  newer: number;
  /** What plays differently, as the comparison names it */
  play: string[];
  /** It can take the place of the copy together with all others of this kind: they differ in nothing but the older pictures */
  swap?: true;
}

/** The answer while the deleted maps are held against the library, and the one after it */
export type DeletedMapsReview = { done: number; total: number; maps?: undefined } | { maps: DeletedMapReview[] };

/** A deleted map that takes the place of a map of the library, which is known by its id and its key, and the name it gets */
export interface LibrarySwap { file: string; id: string; key: string; name?: string }

export interface LibraryMoveResult {
  moved: number;
  failed: Array<{ name: string; error: string }>;
  backupDir: string | null;
  /** What the maps that stayed took over from the moved ones */
  taken?: OwnedMap[];
  /** The files are moved, but their ratings could not go to the maps that stayed */
  takenProblem?: string;
  /** Maps that stayed and got the name chosen for them, and those that kept their own because it could not be had */
  renamed?: RenamedMap[];
  renameFailed?: Array<{ name: string; error: string }>;
  undo?: LibraryUndo;
  /** After the junk key: the revision of the ratings with the exclusion, and the maps with the same ground he has not judged */
  revision?: number;
  copies?: TrainingEditResult['copies'];
  meta?: IndexMetaResponse;
}

/** Deleted maps whose files are gone for good, by their paths in the backups */
export interface PurgeResult { purged: string[]; failed: LibraryMoveResult['failed'] }

/** Deleted maps came back and their copies went to the backups. `file` is where one lay there, `copy` the id of its copy. */
export interface LibrarySwapResult extends LibraryMoveResult {
  restored: Array<{ file: string; copy: string; id: string; name: string }>;
  meta: IndexMetaResponse;
}

export interface PrefixCountItem {
  prefix: string;
  label: string;
  modeGroupId: string;
  modeName: string;
  badgeColor: string;
  count: number;
}

export interface ModeGroupCountItem {
  id: string;
  name: string;
  shortName: string;
  badgeColor: string;
  isCustom: boolean;
  count: number;
  prefixes: PrefixCountItem[];
}

export interface SubprefixCountItem {
  subprefix: string;
  parentPrefix: string;
  count: number;
}

export interface SourceCountItem {
  id: string;
  label: string;
  path: string;
  count: number;
}

/** One dated copy of what only the owner can make (ownWork.ts) */
export interface OwnWorkCopy {
  id: string;
  at: number;
  count: RatingCount;
  /** Lies in the program's own folder, in the second folder, or in both */
  here: boolean;
  second: boolean;
  /** Made by another installation, whose data folder this is */
  from?: string;
}

export interface OwnWorkStatus {
  /** Nothing when the file with the ratings cannot be read */
  now?: RatingCount;
  /** The newest first */
  copies: OwnWorkCopy[];
  /** The second folder, empty when there is none */
  folder: string;
  /** The second folder is on the disk of the program */
  sameDisk?: true;
  /** Why the last copy did not work */
  problem?: string;
  /** The newest copy has far fewer ratings than an older one, so that no copy is removed */
  fewer?: true;
}

/** What the owner has to know about his files as soon as the program opens */
export interface OwnWorkNotice {
  copy?: { place: 'here' | 'second'; message: string };
  /** Files that could not be read and were put aside since the program started */
  broken: Array<{ file: string; keptAs: string }>;
}

/** A warning or an error since the program started */
export interface Trouble {
  /** When it came last, and how often it came */
  at: number;
  times: number;
  level: 'warning' | 'error';
  /** Why, when the program knows it in plain words */
  reason?: string;
  /** What stands in the log */
  detail: string;
}

/** Something that is wrong at this moment and that the owner can do something about */
export type WrongNow =
  | { kind: 'game'; path: string }
  | { kind: 'source'; label: string; path: string }
  | { kind: 'maps'; count: number }
  | { kind: 'training'; which: 'maps' | 'scenery' | 'mapai'; at: number; reason: string }
  | { kind: 'disk'; path: string; freeBytes: number }
  | { kind: 'file'; file: string; keptAs: string }
  /** The copies of his work fail, or there is no second one on another disk */
  | { kind: 'copy'; place: 'here' | 'second'; reason: string }
  | { kind: 'no-second-copy' };

export interface TroublesResponse {
  now: WrongNow[];
  /** Newest first */
  log: Trouble[];
}

/** What Python on this computer can do. `unknown`: it did not answer in time. */
export interface PythonState {
  state: 'ready' | 'no-python' | 'no-torch' | 'unknown';
  at: number;
  python?: string;
  torch?: string;
  /** The graphics card PyTorch can use */
  card?: { name: string; bytes: number };
}
export interface ComputerResponse { game: { path: string; found: boolean }; python: PythonState }

/** Asked by an open page from time to time */
export interface ProgramState {
  /** Changes with every start of the server */
  started: string;
  /** Changes when the interface was built again */
  built: number;
  /** The files on the disk are newer than the program that runs */
  newer: boolean;
  /** The version on the disk */
  version: string;
  /** Started by a start file, so it can start itself again */
  canRestart: boolean;
  /** How many things are wrong now */
  wrong: number;
}

export interface UnavailableSource { id: string; label: string; path: string }

export interface ScanProgressStatus {
  scanning: boolean;
  phase: 'idle' | 'discovering' | 'indexing' | 'finalizing';
  scannedFiles: number;
  totalFiles: number;
  parsedFiles: number;
  failedFiles: number; // .pms files that could not be parsed (indexed as "unreadable" entries)
  /** Folders of maps that are missing or could not be read, so their maps are not in the list */
  unavailableSources: UnavailableSource[];
  currentFile: string;
  mapsPerSec: number;
  startedAt: number;
}

export interface IndexMetaResponse {
  soldatPath: string;
  extraSources: ExtraMapSource[];
  customRules: CustomPrefixRule[];
  builtinPrefixOverrides: BuiltinPrefixOverrides;
  validSoldatDir: boolean;
  scanStatus: ScanProgressStatus;
  scanDurationMs: number;
  /** The state of the map list these numbers are from: it changes with every map that comes or goes */
  index?: string;
  /** The state of the scenery and texture files: with another one pictures that were loaded before may be old */
  pictures?: string;
  totalMaps: number;
  vanillaMapsCount: number;
  customMapsCount: number;
  brokenMapsCount: number;
  caseMismatchMapsCount: number;
  duplicateMapsCount: number;
  incompatibleMapsCount: number;
  favoriteMapsCount: number;
  userTags: UserTagCount[];
  modeGroups: ModeGroupCountItem[];
  discoveredSubprefixes: SubprefixCountItem[];
  sources: SourceCountItem[];
  defaultMapId: string | null;
}

export type StatusFilterMode =
  | 'all'
  | 'custom'
  | 'vanilla'
  | 'broken'
  | 'duplicates'
  | 'incompatible'
  | 'favorites'
  | 'in_pack';

export type MapSortField =
  | 'name'
  | 'size'
  | 'width'
  | 'height'
  | 'polys'
  | 'props'
  | 'mtime'
  /** Your rating, else the AI's estimate (maps without either come last) */
  | 'rating';

export interface MapQueryRequest {
  statusFilter?: StatusFilterMode;
  modeGroupIds?: string[];
  prefixes?: string[];
  subprefixes?: string[];
  sourceIds?: string[];
  searchQuery?: string;
  weather?: number | 'any';
  requireColliders?: boolean;
  requireWaypoints?: boolean;
  requireCaseMismatch?: boolean;
  packMapIds?: string[]; // Only passed when statusFilter === 'in_pack'
  /**
   * "By AI" categories in the sidebar: a map's own category from the training panel, else the mode the
   * recognition model gives it when it is sure enough (LOW_TRAINING_CONFIDENCE). Also 'uncertain' (below that)
   * and 'unknown' (not analysed yet). Several ids add up, like mode groups.
   */
  aiCategories?: string[];
  /** Only maps rated at least this many stars: your rating, else the AI's estimate */
  aiMinStars?: number;
  /** Only maps the owner gave stars or a category or did not, or only the ones he excluded */
  ownWord?: OwnWordFilter;
  /** Only maps the program did one of these things to */
  works?: MapWork[];
  /** `snapshot` of the first page: the later ones follow the ratings as they were then, whatever was rated since */
  snapshot?: number;
  sortField?: MapSortField;
  sortDir?: 'asc' | 'desc';
  offset?: number;
  limit?: number;
  /** A map whose place in the whole result is wanted, whatever page is asked for */
  locateId?: string;
}

/** GET /api/library/ai-categories: map counts per "by AI" category for the sidebar */
export interface AiCategoryCount {
  /** A training mode, 'uncertain' or 'unknown' */
  id: string;
  count: number;
  /** How many of them carry your own category rather than the AI's guess */
  own: number;
}
export interface AiCategorySummary {
  /** False until the recognition model has been trained */
  available: boolean;
  categories: AiCategoryCount[];
  /** Maps that pass the star filter */
  total: number;
  /** How many of them the program did this to */
  works: Record<MapWork, number>;
}

export interface MapQueryResponse {
  totalFiltered: number;
  offset: number;
  limit: number;
  items: MapCompactEntry[];
  /** The place of `locateId`, -1 when the result does not hold it */
  locatedIndex?: number;
  /** Which state of the ratings the filters and the order follow, when they do */
  snapshot?: number;
  /** Which state of the map list this page is from: pages of two states do not fit together */
  index: string;
}

export interface PackBuildOptions {
  packName: string;
  mapIds: string[];
  outputFormat: 'zip' | 'smap' | 'folder';
  splitBy?: 'none' | 'prefix' | 'mode'; // Split thousands of maps into clean per-prefix or per-mode packs!
  excludeVanillaAssets: boolean;        // Default: true (like Soldat MPA!)
  excludeUnusedScenery: boolean;        // Default: true (skip dead scenery entries with 0 active props)
  includePngOverrides: boolean;         // Default: true
  includeEdgeTextures: boolean;         // Default: true
  fixLinuxCase: boolean;                // Default: true (rename archive entry to match exact PMS string!)
  generateMapsListTxt: boolean;         // Default: true (creates mapslist.txt)
  generateReadmeManifest: boolean;      // Default: true (creates README_PACK.txt with full report)
  generateCrcManifest?: boolean;        // Default: true (maps_crc32_<pack>.txt: map name, OpenSoldat CRC32, size)
  customOutputFolder?: string;          // Optional target directory when saving on server disk
  replaceFile?: string;                 // The existing .smap the owner agreed to replace
}

/** Saved set of pack options (everything except the map list), stored in data/pack-presets.json */
export interface PackPreset {
  name: string;
  options: Omit<PackBuildOptions, 'mapIds'>;
  updatedAt: number;
}

export interface PackPreviewFile {
  generatedText?: string;
  archivePath: string;                  // e.g. "maps/ctf_Ash.pms", "scenery-gfx/tree.png"
  diskPath: string;
  category: 'map' | 'texture' | 'edge' | 'scenery' | 'generated';
  sizeBytes: number;
  usedByMapsCount: number;
  sampleMaps: string[];
  caseRenamedFrom?: string;
  // Another spelling of a file already in the pack: maps write its name differently and a case-sensitive
  // (Linux) server needs each spelling; on Windows both unpack to one file
  caseAliasOf?: string;
}

export interface PackMissingWarning {
  mapName: string; // base name of the map that references the missing file
  category: 'textures' | 'scenery-gfx' | 'textures/edges';
  referencedName: string;
}

export interface PackPreviewResponse {
  mapCount: number;
  totalFilesCount: number;
  files: PackPreviewFile[];             // Capped to 2500 rows for instant UI rendering even on 20k-map packs
  filesTruncated: boolean;
  splitGroupsPreview?: Array<{ groupKey: string; packFileName: string; mapCount: number }>;
  totalUncompressedBytes: number;
  missingWarningsCount: number;
  missingWarnings: PackMissingWarning[];
  collisionWarnings: string[]; // same archive path, different files on disk (only one can be packed)
  skippedVanillaCount: number;
  skippedUnusedSceneryCount: number;
  caseFixedCount: number;
}

// ============================================================================
// Map Workshop: Soldat 1.7.1 Scenery Auto-Fixer (_f) & Scenery Layer Optimizer (_o)
// ============================================================================

export type SceneryFixReason =
  | 'pot_or_stale'
  | 'hd_upscale_enlarged'
  | 'invalid_zero_dims';

export interface SceneryFixIssueGroup {
  key: string;
  sceneryName: string;
  isVanilla: boolean;
  reason: SceneryFixReason;
  reasonLabel: string;
  pmsWidth: number;
  pmsHeight: number;
  expectedWidth: number;
  expectedHeight: number;
  sampleScaleX: number;
  sampleScaleY: number;
  propIndices: number[];
  recommended: boolean;
}

export interface MapFixAnalysisResponse {
  mapId: string;
  baseName: string;
  derivedBaseName: string;
  maxBaseLength: number;
  totalActiveProps: number;
  affectedPropCount: number;
  unusedSceneryCount: number;
  issues: SceneryFixIssueGroup[];
}

export interface FixMapRequest {
  mapId: string;
  selectedIssueKeys?: string[];
  removeUnusedScenery: boolean;
  maxBaseLength: number;
  destination: 'soldat_maps' | 'exports_fixed' | 'custom';
  customOutputFolder?: string;
  overwriteExisting?: boolean;
  // The file the owner approved replacing: the server refuses when the request now resolves to another one
  expectedOutputPath?: string;
}

/**
 * Pre-flight check of where a derived `_f` / `_o` map would be written and what it would replace.
 */
export interface DerivedTargetCheck {
  derivedBaseName: string;
  outputMapPath: string;
  mapExists: boolean;
  existingMapTitle: string | null;
  existingWasGeneratedByStudio: boolean; // true when the existing file is a previous output of this tool
  existingPngFiles: string[];            // `_o` only: tile PNGs that would be overwritten
}

export type OptimizeCheckResponse = DerivedTargetCheck;

/** What the owner had said about a map and a file written from it took along */
export interface CarriedRecords {
  sameName: boolean;          // saved over the map itself: the stars stay too
  excluded?: boolean;
  category?: string;
  rating?: number;
  error?: string;             // the file is written, its records could not follow
}

export interface FixMapResponse {
  mapId: string;
  derivedBaseName: string;
  outputFileName: string;
  outputPath: string;
  fixedPropCount: number;
  removedUnusedSceneryCount: number;
  /** Objects that pointed at no entry of the scenery list, so the game never drew them */
  removedLostPropCount: number;
  /** The map was saved without its collision grid; the copy has one */
  madeSolid: boolean;
  newMapId?: string | null;
  backupDir?: string | null; // copy of the overwritten file (data/backups/<timestamp>)
  records?: CarriedRecords;
}

export interface BatchScanFixItem {
  mapId: string;
  baseName: string;
  modeGroupName: string;
  derivedBaseName: string;
  affectedPropCount: number;
  issueSummary: string[];
  alreadyHasFixedSibling: boolean;
}

export interface BatchScanFixResponse {
  items: BatchScanFixItem[];
  skippedResults: number; // earlier repairs, left out
  unreadable: number;     // maps that could not be checked
}

/** One portion of a batch repair; the page sends the next one until the list is done or somebody stops it */
export interface FixBatchResponse {
  fixedMapIds: string[];
  totalFixedProps: number;
  madeSolid: number;     // maps that had no collision grid
  skippedExistingCount: number;
  failed: Array<{ mapId: string; error: string }>;
  stoppedEarly: boolean; // too many errors in a row (unwritable folder, full disk...)
  outputDir: string | null;
}

export interface OptimizeMapOptions {
  mergeBack: boolean;
  mergeMid: boolean;
  mergeFront: boolean;
  supersample: 1 | 2 | 3 | 4; // texels per world unit of baked PNG layers (in-game 1080p shows ~2.25 px per unit)
  maxTilePx: 2048 | 4096;
  preserveGiantProps: boolean;
  giantPropThresholdPx: number;
  skipIsolatedSingleProps: boolean;
  removeUnusedScenery: boolean;
  preferClassicBmp: boolean;
  maxBaseLength: number;
  destination: 'soldat_maps' | 'exports_optimized' | 'custom';
  customOutputFolder?: string;
  // Apply the recommended 1.7.1 scenery size fixes (`_f`) before merging; the result is then named `<map>_f_o`
  fixFirst?: boolean;
  // Archive (`<map>_a`): besides merging, every scenery the result still uses and the polygon texture get copies
  // named after the map, so no other pack or game update can replace them. Unused scenery entries are always removed.
  archive?: boolean;
}

export interface OptimizeArchiveSummary {
  copiedFiles: number;     // sceneries kept as single props (not baked) that got the map's own copy
  copiedBytes: number;
  texture: string | null;  // the map's own copy of the polygon texture (textures/)
  textureEdge: boolean;    // its smooth-edge companion was copied to textures/edges/ too
  missing: string[];       // referenced files that were not found, so their references stay shared
}

export interface OptimizePropFix {
  propIndex: number;
  width: number;
  height: number;
}

export interface OptimizeLayerGroupPlan {
  groupId: string;
  level: 0 | 1 | 2;
  runIndex: number;
  insertOrderKey: number;
  propIndices: number[];
  worldBounds: PmsBounds;
  tileCount: number;
}

export interface OptimizePreservedPropInfo {
  propIndex: number;
  level: 0 | 1 | 2;
  sceneryName: string;
  reason: 'animated_gif' | 'missing_image' | 'giant_skybox' | 'layer_disabled' | 'single_isolated' | 'zero_size' | 'off_map';
}

export interface MapOptimizePlanResponse {
  mapId: string;
  sourceCrc32?: number;
  sourceGraphicsKey?: string;
  baseName: string;
  derivedBaseName: string;
  totalActivePropsBefore: number;
  preservedPropsCount: number;
  estimatedTotalPropsAfter: number;
  groups: OptimizeLayerGroupPlan[];
  preservedSample: OptimizePreservedPropInfo[];
  // Baked texture area in megapixels at 1x..4x supersampling, from the props' bounding boxes in each tile
  // (slightly above the real size: the baker crops to the drawn pixels)
  estimatedMegapixelsBySupersample: [number, number, number, number];
  // Exact draw order of the resulting `_o` map: preserved original props and baked groups, per level
  layout: Array<{ level: 0 | 1 | 2; propIndex?: number; groupId?: string }>;
  // 1.7.1 size fixes applied before planning (`fixFirst`); the client bakes from the same corrected props
  appliedPropFixes: OptimizePropFix[];
  // Only for a map drawn with layers that were merged for it: merging them again only blurs them
  mergedFrom?: { original: string | null };
}

export interface BakedSceneryTileUpload {
  tileFileName: string;
  level: 0 | 1 | 2;
  insertOrderKey: number;
  worldX: number;
  worldY: number;
  pngWidth: number;
  pngHeight: number;
  scaleX: number;
  scaleY: number;
  floatPrecision?: boolean;
}

// How an existing output file may be replaced: never, only an unchanged previous Studio output of the same
// source map ('own', used by batch runs), or always (explicit user confirmation)
export type OverwritePolicy = 'never' | 'own' | 'always';

export interface OptimizeSaveResponse {
  derivedBaseName: string;
  outputMapPath: string;
  generatedPngFiles: string[];
  propsBefore: number;
  propsAfter: number;
  madeSolid: boolean;         // the map had no collision grid, the copy has one
  totalPngBytes: number;
  newMapId?: string | null;
  removedOrphanPngs: number;  // stale tiles of the previous `_o` version that were deleted
  floatPrecision: boolean;    // all tiles were composited in a float (RGBA16F) target
  limitWarnings: string[];    // Soldat engine limits the result still exceeds (e.g. > 500 props)
  backupDir?: string | null;  // copies of every overwritten / removed file (data/backups/<timestamp>)
  records?: CarriedRecords;
  archive?: OptimizeArchiveSummary | null;
}

// ============================================================================
// Map Editor: Asset Catalog, Safe Save, Autosave Drafts & Reusable Prefabs
// ============================================================================

export type EditorSaveDestination = 'soldat_maps' | 'exports_editor' | 'custom';

export interface EditorAssetItem {
  name: string;
  category: 'textures' | 'scenery-gfx';
  isVanilla: boolean;
  sizeBytes: number;
}

export interface EditorAssetCatalogResponse {
  textures: EditorAssetItem[];
  sceneries: EditorAssetItem[];
}

/** What a scenery picture shows, in English, as a vision model described it (scripts/ai/scenery-sheets.ts) */
export interface SceneryContent {
  /** File name in lower case */
  name: string;
  category: string;
  subcategory: string;
  tags: string[];
  caption: string;
  /** A signature, dedication, logo, advert, nudity, gore or a broken picture */
  unsuitable?: true;
}

export interface EditorSaveCheckRequest {
  baseName: string;
  destination: EditorSaveDestination;
  customOutputFolder?: string;
  sourceMapId?: string | null;
  documentId?: string;
}

export interface EditorSaveCheckResponse {
  baseName: string;
  fileName: string;
  outputPath: string;
  exists: boolean;
  isSameAsSource: boolean;
  existingMapTitle: string | null;
  isOwnSave: boolean; // the same document wrote the file and nobody changed it since
}

export interface EditorSaveRequest {
  baseName: string;
  destination: EditorSaveDestination;
  customOutputFolder?: string;
  sourceMapId?: string | null;
  confirmOverwrite?: boolean;
  pmsBase64: string;
  documentId?: string; // the editor session's document (draft id): saving it again over its own file needs no backup
  overlay?: unknown; // what lies over the map: the .pms cannot hold it, the program keeps it beside
  expectedCrc32?: number; // Ctrl+S: CRC32 of what this document wrote last; a different file on disk is a conflict
}

export interface EditorSaveResponse {
  baseName: string;
  fileName: string;
  outputPath: string;
  newMapId: string | null;
  backupDir: string | null;
  crc32: number;
  fileSize: number;
  records?: CarriedRecords;
  /** The scenery was corrected on a drawing of the Map AI, but the store of such corrections has no room */
  correctionsFull?: boolean;
  meta?: IndexMetaResponse;
}

export interface EditorDraftSummary {
  draftId: string;
  sourceMapId: string | null;
  baseName: string;
  title: string;
  updatedAt: number;
  polygonCount: number;
  propCount: number;
  fileSize: number;
  discardedAt?: number; // thrown away then, kept for a week
}

/** A state of a map file from before the editor saved over it */
export interface EditorVersion {
  id: string;
  name: string; // of the map file
  own: boolean; // of the file the open document is saved to
  savedAt: number;
  polygonCount: number;
  propCount: number;
  present: boolean; // the file is like this at the moment
}

export interface EditorVersionList { versions: EditorVersion[]; discarded: EditorDraftSummary[] }

export interface EditorDraftPayload extends EditorDraftSummary, StudioProjectData {
  projectFile?: boolean;
  sourceBaseName: string | null; // the map the edit began with, null for a new one
  openedMapId?: string; // its id, when `sourceMapId` has moved on to a saved copy
  mapAiMode?: MapAiMode;
  drawing?: string; // the kept drawing it was made from
  pmsBase64: string;
}

export interface EditorPrefabElementBundle {
  /** The names of the groups in it; `group` of an object is the place of its group in this list */
  groups?: string[];
  polygons: Array<{
    vertices: Array<{ x: number; y: number; color: RgbaColor; u: number; v: number }>;
    polyType: number;
    bounciness: number;
    group?: number;
  }>;
  props: Array<{
    sceneryName: string;
    sceneryDate?: number;
    width: number;
    height: number;
    x: number;
    y: number;
    rotation: number;
    scaleX: number;
    scaleY: number;
    alpha: number;
    color: RgbaColor;
    level: number;
    group?: number;
  }>;
  spawns: Array<{ x: number; y: number; team: number; group?: number }>;
  colliders: Array<{ x: number; y: number; radius: number; group?: number }>;
  waypoints: Array<{
    x: number;
    y: number;
    left: boolean;
    right: boolean;
    up: boolean;
    down: boolean;
    jetpack: boolean;
    pathNum: number;
    action: number;
    connections: number[]; // 0-based indices within this bundle's waypoints list
    group?: number;
  }>;
}

export interface EditorPrefabItem {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  bounds: PmsBounds;
  bundle: EditorPrefabElementBundle;
}
