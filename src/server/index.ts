import './programEnd';
import { diskPathKey } from './diskPath';
import { exportGuardedMap } from './wallProtectionExport';
import { reviewMissingScenery } from './missingScenery';
import { WALL_PLAN_VERSION } from '../shared/wallProtection';
import { installLocalRestart } from './localRestart';
import { createAdminRouter } from './adminRouter';
import { GeneratorService } from './generatorService';
import { repairInstall } from './mapAiRun';
import { createArchiveJobs } from './archiveJobs';
import { createLibrarySimilarityRouter } from './librarySimilarityJobs';
import express from 'express';
import { loadClimbProfile } from './courseProfile';
import { aiCategorySummary, trainingLabelsRouter } from './trainingLabels';
import { excludeCopies, labelledLibrary, mapTrainingKeys, modeTagsToCategories } from './trainingStore';
import { BackedUpMaps } from './backedUpMaps';
import { FirstNames } from './firstNames';
import { FolderWatch } from './folderWatch';
import { createLibraryRouter } from './libraryRouter';
import { libraryBusy, LibraryError } from './libraryTools';
import { recordCorrection, sceneryCorrectionsRouter } from './sceneryCorrections';
import { activeVisual } from './visualService';
import { countNewPictures, sceneryContents } from './sceneryDescriptions';
import { sceneryLabelsRouter } from './sceneryLabelsRouter';
import { editorChoicesRouter } from './editorChoices';
import { editorSuggestions } from './editorSuggestions';
import { mapAiRouter } from './mapAi';
import { CorrectedDrawings, countCorrections } from './correctedDrawings';
import { DrawingGallery } from './drawingGallery';
import { GroundLight } from './groundLight';
import { KeptDrawings } from './keptDrawings';
import { validDrawingId } from '../shared/mapgen/api';
import { buildingLibrary } from './buildingLibrary';
import { climbFamilies, describeCollections } from './climbCollections';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { extractZipSafely, withSafeZipMembers, ZIP_LIMITS } from './zipSafety';
import sharp from 'sharp';
import { SoldatMapScanner } from './soldatScanner';
import { AssetCategory } from './assetResolver';
import { ConvertedPictures, pictureAsPng } from './convertedPictures';
import { SoldatMapEditorService } from './editorService';
import { compareMaps } from './nearCopies';
import { OverwritePolicy, SoldatMapWorkshop, WorkshopError } from './mapFixerOptimizer';
import { GeneratedOutputRegistry, writeFileAtomic } from './safeFileWriter';
import { brokenStores, readJsonStoreFile } from './jsonStoreFile';
import { ExportDownloads } from './exportDownloads';
import { buildPackPreview, executePackBuild, PackExistsError } from './packBuilder';
import { cleanupOrphanedTileSessions } from './screenshotAssembler';
import { createScreenshotRouter } from './screenshotRouter';
import {
  EditorSaveDestination,
  FixMapRequest,
  IndexMetaResponse,
  MapQueryRequest,
  MapUserDataPatch,
  MapUserDataResponse,
  OptimizeMapOptions,
  PackBuildOptions,
} from '../shared/apiTypes';
import { checkCustomRules, MAX_CUSTOM_RULES, readBuiltinPrefixOverrides } from '../shared/prefixUtils';
import { normalizeConfig, normalizeSources, sourceIdOf, type AppConfig } from './appConfig';
import { finishCarriedMap, type MapNotes } from './carriedRecords';
import { logOnce, sendError } from './apiErrors';
import { OwnWork } from './ownWork';
import { ownWorkRouter } from './ownWorkRouter';
import { parsePmsFull, parsePmsSummary } from '../shared/pmsParser';
import { APP_VERSION } from '../shared/version';
import { i18nMiddleware, t, tp, useLanguages } from './i18n';
import { LanguageStore } from './languages';
import { languagesRouter } from './languagesRouter';
import { installFileLogger } from './logger';
import { openInFileManager, pickerOpen, pickPathDialog } from './platform';
import { PythonCheck } from './pythonCheck';
import { systemRouter } from './systemRouter';
import { savedViewsRouter } from './savedViewsRouter';
import { UserDataStore } from './userDataStore';
import { PackPresetStore } from './packPresets';
import { extractionFolder, markExtracted } from './extractionFolder';
import { leftOutRequest, RemovedMaps, type RemovedMap } from './leftOutMaps';
import { recordFile } from './trainingCheckpoint';
import { versionsOf } from '../shared/mapFamily';
import { hasRandomEnding } from '../shared/mapNames';
import { ServerMaps } from './serverMaps';
import { serverMapsRouter } from './serverMapsRouter';
import { requestGuard, sealAssetResponse, servableAsset } from './requestGuard';

const PORT = Number(process.env.PORT || 4321);
const WORKSPACE_ROOT = process.cwd();
const DATA_DIR = path.join(WORKSPACE_ROOT, 'data');
const CACHE_DIR = path.join(DATA_DIR, 'cache');
const THUMB_DIR = path.join(CACHE_DIR, 'thumbnails');
const EXPORTS_PACKS_DIR = path.join(WORKSPACE_ROOT, 'exports', 'packs');
const EXPORTS_SCREENS_DIR = path.join(WORKSPACE_ROOT, 'exports', 'screenshots');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');

installFileLogger(path.join(DATA_DIR, 'logs'));

fs.mkdirSync(THUMB_DIR, { recursive: true });
fs.mkdirSync(EXPORTS_PACKS_DIR, { recursive: true });
fs.mkdirSync(EXPORTS_SCREENS_DIR, { recursive: true });
const downloads = new ExportDownloads([EXPORTS_PACKS_DIR, EXPORTS_SCREENS_DIR], path.join(DATA_DIR, 'runtime', 'export-download.key'));


function saveConfig(cfg: AppConfig): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  writeFileAtomic(CONFIG_FILE, Buffer.from(JSON.stringify(cfg, null, 2)));
}

let appConfig = normalizeConfig(readJsonStoreFile(CONFIG_FILE));
const scanner = new SoldatMapScanner(
  appConfig.soldatPath,
  appConfig.extraSources,
  appConfig.customRules,
  CACHE_DIR,
  THUMB_DIR,
  appConfig.builtinPrefixOverrides
);
const languages = new LanguageStore(path.join(DATA_DIR, 'languages'));
useLanguages(languages);
const userData = new UserDataStore(path.join(DATA_DIR, 'user-data.json'));
const packPresets = new PackPresetStore(path.join(DATA_DIR, 'pack-presets.json'));
scanner.setUserDataStore(userData);
const backedUp = new BackedUpMaps(scanner, path.join(DATA_DIR, 'backups'));
const outputRegistry = new GeneratedOutputRegistry(path.join(CACHE_DIR, 'generated-outputs.json'));
process.once('exit', () => outputRegistry.flush());
const firstNames = new FirstNames(path.join(DATA_DIR, 'first-names.json'));
const notes: MapNotes = { userData, firstNames, lastDeleted: (id) => library.names.lastDeleted(id, deletedMaps) };
const workshop = new SoldatMapWorkshop(
  scanner,
  path.join(WORKSPACE_ROOT, 'exports'),
  CACHE_DIR,
  path.join(DATA_DIR, 'backups'),
  path.join(DATA_DIR, 'generator'),
  outputRegistry,
  notes
);
const serverMaps = new ServerMaps({ scanner, workshop, packsDir: EXPORTS_PACKS_DIR, generatorDir: path.join(DATA_DIR, 'generator'), registry: outputRegistry, notes });
const editorService = new SoldatMapEditorService(
  scanner,
  path.join(WORKSPACE_ROOT, 'exports'),
  DATA_DIR,
  path.join(DATA_DIR, 'backups'),
  outputRegistry,
  notes
);

/** After a scan: the maps he put back or renamed by hand have his stars, categories, favourite marks and tags again */
const wordsReturn = () => library.names.returned().then(() => library.names.renamedOutside())
  .catch((err) => logOnce('What the owner said of maps put back or renamed by hand waits until the ratings can be read', err));

const folderWatch = new FolderWatch({
  news: (file, stat) => scanner.newsOf(file, stat),
  scan: async (pictures) => {
    await scanner.scanAsync(pictures);
    await wordsReturn();
  },
  busy: () => libraryBusy() || scanner.getScanStatus().scanning,
});
scanner.changing = () => folderWatch.pending || scanner.getScanStatus().scanning;
/** After everything that changes the folders of the library, or the setting */
const watchFolders = () => folderWatch.follow(appConfig.watchFolders ? scanner.watchedFolders() : []);

function convertModeTags(): void {
  try { modeTagsToCategories(path.join(DATA_DIR, 'generator'), userData, (id) => scanner.getMapEntry(id)); }
  catch (err) { logOnce('The mode tags of the maps wait until the ratings can be read', err); }
}

/** Every change of the map folders goes this way: saved first, then used. The scan reads the maps and pictures of the new folders. */
async function applySources(soldatPath: string, extraSources: AppConfig['extraSources']): Promise<IndexMetaResponse> {
  const next = { ...appConfig, soldatPath, extraSources };
  saveConfig(next);
  appConfig = next;
  scanner.updateConfig(soldatPath, extraSources);
  workshop.invalidateCaches();
  const meta = await scanner.scanAsync(true);
  watchFolders();
  return meta;
}

/** Adds a folder of maps to the library, or turns it on again, and gives its id */
async function addMapSource(source: { path: string; label: string; recursive?: boolean }): Promise<string> {
  const existing = appConfig.extraSources.find((s) => diskPathKey(s.path) === diskPathKey(source.path));
  const extraSources = existing
    ? appConfig.extraSources.map((s) => (s === existing ? { ...s, enabled: true } : s))
    : normalizeSources([...appConfig.extraSources, source]);
  await applySources(appConfig.soldatPath, extraSources);
  return (existing ?? extraSources.at(-1)!).id;
}

const app = express();

// Only this machine may talk to the server (requestGuard.ts): no foreign Host header, no request made by
// another site, no page of the application inside a foreign frame.
app.use(requestGuard(() => ({
  foreign: t('access_is_only_allowed'),
  blocked: t('a_request_from_a_foreign_site'),
})));

app.use(i18nMiddleware);
const ownWork = new OwnWork(DATA_DIR);
app.use('/api', (req, _res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') ownWork.beforeChange();
  next();
});
const python = new PythonCheck(path.join(CACHE_DIR, 'python.json'));
const generator = new GeneratorService(path.join(DATA_DIR, 'generator'), undefined, undefined, python,
  () => (scanner.isIndexReady() ? countCorrections(path.join(DATA_DIR, 'generator'), scanner.getAllEntries()) : undefined));
app.use('/api/admin', createAdminRouter(path.join(DATA_DIR, 'admin'), generator));
app.use('/api/editor/scenery-corrections',sceneryCorrectionsRouter(path.join(DATA_DIR,'generator')));
const drawings = new KeptDrawings(path.join(CACHE_DIR, 'map-ai'));
const gallery = new DrawingGallery(path.join(DATA_DIR, 'generator'));
const correctedDrawings = new CorrectedDrawings(path.join(DATA_DIR, 'generator'));
app.use('/api/editor/map-ai',mapAiRouter(path.join(DATA_DIR,'generator'),scanner,path.join(DATA_DIR,'runtime','map-ai'),drawings,
  {python,gallery,corrected:correctedDrawings,light:new GroundLight(path.join(DATA_DIR,'generator'),scanner,CACHE_DIR),training:()=>generator.atWork()!==undefined}));
app.post('/api/editor/choices/suggestions',express.json({limit:'6kb'}),editorSuggestions(path.join(DATA_DIR,'generator'),()=>scanner.getResolver()));
app.use('/api/editor/choices',editorChoicesRouter(path.join(DATA_DIR,'generator')));
app.use('/api/editor/scenery-labels',sceneryLabelsRouter(path.join(DATA_DIR,'generator'),()=>scanner.getResolver()));
let deletedMaps: RemovedMap[] = [];
const training = trainingLabelsRouter(path.join(DATA_DIR,'generator'),scanner,undefined,()=>deletedMaps,()=>library.excludedCopies);
app.use('/api/library/training',training);
app.get('/api/library/ai-categories', (req, res) => {
  if (!scanner.isIndexReady()) { res.status(503).json({ error: t('the_map_list_is_still_loading') }); return; }
  try {
    res.json(aiCategorySummary(training.libraryView(), { aiMinStars: Number(req.query.minStars) }, (id) => scanner.worksOf(id)));
  } catch (err) {
    sendError(res, err);
  }
});
app.use(express.json({ limit: '50mb' }));
app.use('/api/languages', languagesRouter(languages));
app.use('/api/library/views', savedViewsRouter(userData));
const removedMaps = new RemovedMaps(path.join(DATA_DIR, 'removed-maps.json'), path.join(DATA_DIR, 'backups'));
function rememberRemovedMaps(): void {
  removedMaps.list().then(maps => { deletedMaps = maps; }).catch(err => console.error('[Soldat Map Studio] Could not remember the deleted maps:', err));
}
const archiveJobs=createArchiveJobs(path.join(CACHE_DIR,'archive-cleaner'),path.join(WORKSPACE_ROOT,'exports','clean-archives'),()=>appConfig.soldatPath,
  (mapsPath,job)=>addMapSource({path:mapsPath,label:path.basename(job.source)+' · '+job.id.slice(0,8),recursive:false}),async()=>{
    if(!scanner.isIndexReady())throw new Error(t('the_map_list_is_still_loading'));
    const entries=scanner.getAllEntries();
    const records=Object.values(labelledLibrary(path.join(DATA_DIR,'generator'),entries).keys).map(recordFile);
    return leftOutRequest(entries,new Set(records.filter(r=>r.mode==='exclude').map(r=>r.key)),await removedMaps.list());
  },copies=>excludeCopies(path.join(DATA_DIR,'generator'),copies),names=>firstNames.add(names));
app.use('/api/archive-cleaner',archiveJobs);
app.use('/api/library/similar',createLibrarySimilarityRouter(scanner,training.listLens));

/** The climb maps the tunnel tool may measure: by the owner's category first, and without the maps he excluded
 * from training and their identical copies. */
function climbLibrary() {
  const entries = scanner.getAllEntries().map(e => ({ ...e, ...userData.get(e.id) }));
  const { excluded, labels } = labelledLibrary(path.join(DATA_DIR, 'generator'), entries);
  return climbFamilies(entries.filter(e => !excluded(e)), labels);
}

app.get('/api/editor/course-scenery', async (_req, res) => {
  if (!scanner.isIndexReady()) { res.sendStatus(503); return; }
  try {
    const visual=await activeVisual(path.join(DATA_DIR,'generator'),scanner.getResolver());
    res.set('Cache-Control','no-store').json({visual});
  }
  catch(err) { sendError(res,err); }
});

app.get('/api/editor/climb-collections', (_req, res) => {
  if (!scanner.isIndexReady()) { res.status(503).json({ error: t('the_map_list_is_still_loading') }); return; }
  try { res.json(describeCollections(climbLibrary())); }
  catch (err) { sendError(res, err); }
});

app.get('/api/editor/climb-profile', async (req, res) => {
  if (!scanner.isIndexReady()) {
    res.status(503).json({ error: t('the_map_list_is_still_loading') });
    return;
  }
  const collection = req.query.collection ?? 'all', fold = req.query.fold ?? 'all';
  if (typeof collection !== 'string' || collection.length > 256 ||
      (fold !== 'all' && fold !== 'reference' && fold !== 'holdout')) {
    res.status(400).json({ error: 'Invalid library selection' });
    return;
  }
  try { res.json(await loadClimbProfile(climbLibrary(), collection, fold)); }
  catch (err) { sendError(res, err); }
});

// 1. Config, Prefix Rules & Scanning Endpoints
app.post('/api/config', async (req, res) => {
  try {
    const soldatPath =
      typeof req.body?.soldatPath === 'string'
        ? req.body.soldatPath.trim()
        : appConfig.soldatPath;
    if (!soldatPath) {
      res.status(400).json({ error: t('enter_the_path_to_the_soldat_game_folder') });
      return;
    }
    if (!fs.existsSync(soldatPath) || !fs.statSync(soldatPath).isDirectory()) {
      res.status(400).json({ error: t('folder_does_not_exist_path', { path: soldatPath }) });
      return;
    }

    const extraSources = Array.isArray(req.body?.extraSources) ? normalizeSources(req.body.extraSources) : appConfig.extraSources;
    // Only a folder that is new here: one of a drive that is not connected now stays in the list
    const known = new Set(appConfig.extraSources.map((s) => diskPathKey(s.path)));
    const missing = extraSources.find((s) => !known.has(diskPathKey(s.path)) && !fs.statSync(s.path, { throwIfNoEntry: false })?.isDirectory());
    if (missing) {
      res.status(400).json({ error: t('folder_does_not_exist_path', { path: missing.path }) });
      return;
    }
    // A short scan is awaited here; a long one goes on and the client asks for its status
    const scanProm = applySources(soldatPath, extraSources);
    scanProm.catch(() => {});
    await Promise.race([scanProm, new Promise((r) => setTimeout(r, 1500))]);
    res.json(scanner.getMeta());
  } catch (err) {
    sendError(res, err);
  }
});

app.get('/api/watch-folders', (_req, res) => { res.set('Cache-Control', 'no-store').json({ on: appConfig.watchFolders }); });
app.put('/api/watch-folders', (req, res) => {
  try {
    if (typeof req.body?.on !== 'boolean') throw new LibraryError(t('expected_true_or_false'));
    const next = { ...appConfig, watchFolders: req.body.on };
    saveConfig(next);
    appConfig = next;
    watchFolders();
    res.json({ on: appConfig.watchFolders });
    // What was added while nobody watched
    if (appConfig.watchFolders) scanner.scanAsync(true).then(wordsReturn).catch((err) => console.error('[Soldat Map Studio] New files could not be read:', err));
  } catch (err) {
    sendError(res, err);
  }
});

/** What the owner has said about the maps of a source, before he takes it off the list */
app.get('/api/sources/:id/records', (req, res) => {
  try {
    const source = appConfig.extraSources.find((s) => s.id === req.params.id);
    if (!source) { res.json({ count: 0, returns: true }); return; }
    const known = [...Object.keys(mapTrainingKeys(path.join(DATA_DIR, 'generator'))), ...userData.entriesList().map(([id]) => id)];
    res.json({ count: new Set(known.filter((id) => id.startsWith(source.id + ':'))).size, returns: source.id === sourceIdOf(source.path) });
  } catch (err) {
    sendError(res, err);
  }
});

app.use('/api/own-work', ownWorkRouter(ownWork, {
  useFolder(copyFolder) {
    const next = { ...appConfig, copyFolder };
    saveConfig(next);
    appConfig = next;
  },
  async restored() {
    appConfig = normalizeConfig(readJsonStoreFile(CONFIG_FILE));
    userData.load();
    packPresets.load();
    languages.version++;
    scanner.updateCustomRules(appConfig.customRules, appConfig.builtinPrefixOverrides);
    scanner.updateConfig(appConfig.soldatPath, appConfig.extraSources);
    workshop.invalidateCaches();
    await scanner.scanAsync(true);
    convertModeTags();
    watchFolders();
    return scanner.getMeta();
  },
}));

app.post('/api/prefix-rules', (req, res) => {
  try {
    const previous = appConfig;
    let rules = previous.customRules;
    if (req.body?.customRules !== undefined) {
      // The save replaces every rule on disk: a list that would lose a rule or a pattern is refused, not trimmed
      if (!Array.isArray(req.body.customRules)) throw new WorkshopError(t('the_prefix_rules_must_be_a_list'), 400);
      const checked = checkCustomRules(req.body.customRules);
      if (req.body.customRules.length > MAX_CUSTOM_RULES) {
        throw new WorkshopError(t('not_saved_at_most_max_rules_are_allowed', { max: MAX_CUSTOM_RULES }), 400);
      }
      if (checked.dropped > 0 || checked.patternsLost > 0) {
        throw new WorkshopError(
          tp(
            checked.dropped + checked.patternsLost,
            'not_saved_rules_have_an_invalid_name'
          ),
          400
        );
      }
      rules = checked.rules;
    }
    const overrides = req.body?.builtinPrefixOverrides === undefined ? previous.builtinPrefixOverrides :
      readBuiltinPrefixOverrides(req.body.builtinPrefixOverrides);
    const next = { ...previous, customRules: rules, builtinPrefixOverrides: overrides };
    const meta = scanner.updateCustomRules(rules, overrides);
    try {
      saveConfig(next);
    } catch (error) {
      scanner.updateCustomRules(previous.customRules, previous.builtinPrefixOverrides);
      throw error;
    }
    appConfig = next;
    res.json(meta);
  } catch (err) {
    sendError(res, err, 400);
  }
});

app.get('/api/scan/status', (_req, res) => {
  res.json(scanner.getScanStatus());
});

app.get('/api/index/meta', async (req, res) => {
  const force = req.query.refresh === '1' || req.query.refresh === 'true';
  if (force) {
    const scanProm = scanner.scanAsync(true).then(wordsReturn);
    scanProm.catch(() => {});
    await Promise.race([scanProm, new Promise((r) => setTimeout(r, 1200))]);
  }
  res.json(scanner.getMeta());
});

// 2. The map list, page by page
app.post('/api/maps/query', (req, res) => {
  try {
    const queryReq = (req.body || {}) as MapQueryRequest;
    const result = scanner.queryMaps(queryReq, training.listLens(queryReq));
    res.json({ ...result, items: training.withRatings(result.items) });
  } catch (err) {
    sendError(res, err, 400);
  }
});

app.post('/api/maps/query-ids', (req, res) => {
  try {
    const queryReq = (req.body || {}) as MapQueryRequest;
    const ids = scanner.queryMatchingIds(queryReq, training.listLens(queryReq));
    res.json({ ids, count: ids.length });
  } catch (err) {
    sendError(res, err, 400);
  }
});

app.post('/api/maps/query-compacts', (req, res) => {
  try {
    const queryReq = (req.body || {}) as MapQueryRequest;
    const items = training.withRatings(scanner.queryMatchingCompacts(queryReq, training.listLens(queryReq)));
    res.json({ items, count: items.length });
  } catch (err) {
    sendError(res, err, 400);
  }
});

app.get('/api/maps/:mapId/details', (req, res) => {
  const entry = scanner.getMapEntryWithUserData(req.params.mapId);
  if (!entry) {
    res.status(404).json({ error: t('map_not_found_id', { id: req.params.mapId }) });
    return;
  }
  res.json(entry);
});

// Favourite flag and user tags of one map (stored in data/user-data.json, independent of the index)
/** The other versions of a map (_f, _o and so on), for the comparison */
app.get('/api/maps/:mapId/versions', (req, res) => {
  const entry = scanner.getMapEntry(req.params.mapId);
  res.json({ items: entry ? versionsOf(entry.baseName, scanner.getAllEntries()).filter((e) => e.id !== entry.id).map(({ id, baseName }) => ({ id, baseName })) : [] });
});

app.post('/api/maps/:mapId/user-data', (req, res) => {
  try {
    const mapId = req.params.mapId;
    if (!scanner.getMapEntry(mapId)) {
      res.status(404).json({ error: t('map_not_found_id', { id: mapId }) });
      return;
    }
    const patch: MapUserDataPatch = {};
    if (typeof req.body?.favorite === 'boolean') patch.favorite = req.body.favorite;
    if (Array.isArray(req.body?.tags)) patch.tags = req.body.tags;
    if (Array.isArray(req.body?.addTags)) patch.addTags = req.body.addTags;
    if (Array.isArray(req.body?.removeTags)) patch.removeTags = req.body.removeTags;
    const data = userData.update(mapId, patch);
    const response: MapUserDataResponse = {
      mapId,
      favorite: Boolean(data.favorite),
      tags: data.tags ?? [],
      ...scanner.getUserDataSummary(),
    };
    res.json(response);
  } catch (err) {
    sendError(res, err);
  }
});

/** A map of the library, of the bin or of a pack that is about to be added */
const mapNamed = (id: string) => library.newMaps.find(id) ?? backedUp.find(id);
app.get('/api/maps/:mapId/raw', (req, res) => {
  const mapId = req.params.mapId;
  const map = mapNamed(mapId);
  if (!map || !fs.existsSync(map.file)) {
    res.status(404).json({ error: t('map_not_found_id', { id: mapId }) });
    return;
  }
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-cache');
  const pkg=scanner.getResolver().packageRootForMap(map.entry.fullPath,map.entry.sourceId);
  if(pkg)res.setHeader('X-Soldat-Asset-Scope',scanner.getResolver().packageRenderKey(pkg));
  res.sendFile(map.file, { dotfiles: 'allow' });
});

// 3. Asset Serving Endpoint (handles HD .png override, Classic .bmp, and native BMP->PNG conversion!)
const convertedPictures = new ConvertedPictures(96 * 1024 * 1024);

const ALLOWED_ASSET_CATEGORIES = new Set<string>([
  'textures',
  'textures/edges',
  'textures/objects',
  'scenery-gfx',
  'sparks-gfx',
  'objects-gfx',
  'interface-gfx',
  'weapons-gfx',
]);

app.get('/api/assets', async (req, res) => {
  const category = String(req.query.category || '');
  const name = String(req.query.name || '');
  const forcePng = req.query.convert === 'png';
  const applyColorKey = req.query.colorkey === '1';
  const preferClassicBmp = req.query.classic === '1' || req.query.classic === 'true';

  if (!ALLOWED_ASSET_CATEGORIES.has(category) || !name ||
      (category === 'sparks-gfx' && !/^(?:rain|sand|snow)\.png$/i.test(name))) {
    res.status(400).json({ error: 'Invalid asset category or name' });
    return;
  }

  const mapId = req.query.mapId;
  const map=typeof mapId==='string'?mapNamed(mapId)?.entry:null;
  if(mapId!==undefined&&!map){res.status(404).end();return;}
  await scanner.getResolver().prepare();
  const resolver=scanner.getResolver(),pkg=map?resolver.packageRootForMap(map.fullPath,map.sourceId):undefined;
  const entry = resolver.findExistingRenderFile(category as AssetCategory,name,preferClassicBmp,pkg);

  // Pictures only, from the game folder as from a map pack: see servableAsset
  if (!entry || !servableAsset(entry.diskName)) {
    res.status(404).end();
    return;
  }
  sealAssetResponse(res);

  const isExtBmp = entry.fullPath.toLowerCase().endsWith('.bmp');

  // Always convert 1-row/tiny RLE edge BMPs, disguised BMPs, or explicit convert=png requests!
  if (forcePng || (isExtBmp && category === 'textures/edges')) {
    try {
      const st = fs.statSync(entry.fullPath);
      const png = await convertedPictures.get(`${entry.fullPath}|${st.mtimeMs}|${st.size}|${applyColorKey ? 'ck' : 'raw'}`,
        () => pictureAsPng(entry.fullPath, applyColorKey));
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'no-cache');
      res.send(png);
      return;
    } catch {
      // Fallback to raw sendFile below
    }
  }

  // no-cache (revalidated by Last-Modified) so regenerated `_o` tiles never show stale in the viewer
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(entry.fullPath, { dotfiles: 'allow' });
});

// 4. Cached Map Thumbnails
/** Also for a map in the bin, which is called by its path there */
function thumbnailKeyOf({ params, query }: express.Request): string | null {
  const crc = String(params.crc32), mapId = query.mapId === undefined ? undefined : String(query.mapId);
  return scanner.thumbnailKey(crc, mapId) ?? (mapId === undefined ? null : backedUp.thumbnailKey(mapId, crc));
}
app.get('/api/thumbnails/:crc32', (req, res) => {
  const safeCrc = thumbnailKeyOf(req);
  const thumbPath = path.join(THUMB_DIR, `${safeCrc}.webp`);
  if (!safeCrc || (req.query.scope!==undefined&&safeCrc.split('-')[1]!==req.query.scope) || !fs.existsSync(thumbPath)) {
    res.status(404).end();
    return;
  }
  res.setHeader('Content-Type', 'image/webp');
  res.setHeader('Cache-Control', safeCrc.includes('-')?'no-cache':'public, max-age=86400');
  res.sendFile(thumbPath, { dotfiles: 'allow' });
});

app.post(
  '/api/thumbnails/:crc32',
  express.raw({ type: ['image/webp', 'image/png', 'application/octet-stream'], limit: '5mb' }),
  async (req, res) => {
    try {
      const safeCrc = thumbnailKeyOf(req);
      if (!safeCrc) {
        res.status(400).json({ error: 'Invalid thumbnail id' });
        return;
      }
      if(req.query.scope!==undefined && safeCrc.split('-')[1]!==req.query.scope){res.status(409).end();return;}
      const thumbPath = path.join(THUMB_DIR, `${safeCrc}.webp`);
      const buf = req.body as Buffer;
      if (Buffer.isBuffer(buf) && buf.length > 0) {
        const webp = req.headers['content-type'] === 'image/webp' ? buf : await sharp(buf).webp({ quality: 82 }).toBuffer();
        writeFileAtomic(thumbPath, webp, false);
        scanner.markThumbnailCached(safeCrc);
      }
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err);
    }
  }
);

// 5. Library tidy-up, near copies and map management
const library = createLibraryRouter({
  scanner, userData, generatorDir: path.join(DATA_DIR, 'generator'), cacheDir: CACHE_DIR, backupsDir: path.join(DATA_DIR, 'backups'),
  decisionsFile: path.join(DATA_DIR, 'copy-decisions.json'), firstNames,
  management: {
    read: () => ({ enabled: appConfig.mapManagement, atOnce: appConfig.deleteAtOnce }),
    change: ({ enabled = appConfig.mapManagement, atOnce = appConfig.deleteAtOnce }) => {
      const next = { ...appConfig, mapManagement: enabled, deleteAtOnce: atOnce };
      saveConfig(next);
      appConfig = next;
    },
  },
  exclude: training.exclude,
  countGuesses: training.countGuesses,
  onDeleted: rememberRemovedMaps,
  removedMaps,
  onRenamed: (from, to) => {
    try { editorService.versions.renamed(from, to); }
    catch (err) { logOnce('The earlier saves of a renamed map could not follow', err); }
  },
  notes,
});
app.use('/api/library', library);

// Map packs: saved option sets, preview, build, and what an archive holds
app.get('/api/pack-presets', (_req, res) => {
  res.json({ presets: packPresets.list() });
});

app.post('/api/pack-presets', (req, res) => {
  try {
    res.json({ presets: packPresets.save(req.body?.name, req.body?.options) });
  } catch (err) {
    sendError(res, err, 400);
  }
});

app.delete('/api/pack-presets/:name', (req, res) => {
  try {
    res.json({ presets: packPresets.remove(req.params.name) });
  } catch (err) {
    sendError(res, err, 400);
  }
});

app.post('/api/packs/preview', async (req, res) => {
  const gone = new AbortController();
  res.on('close', () => gone.abort());
  try {
    res.json(await buildPackPreview(req.body as PackBuildOptions, scanner, gone.signal));
  } catch (err) {
    if (!gone.signal.aborted) sendError(res, err, 400);
  }
});

app.post('/api/packs/build', async (req, res) => {
  try {
    const options = req.body as PackBuildOptions;
    await scanner.scanAsync(false);
    const result = await executePackBuild(options, scanner, EXPORTS_PACKS_DIR);
    res.json({
      ...result,
      downloadUrl:
        result.format !== 'folder' &&
        fs.existsSync(result.outputPath) &&
        fs.statSync(result.outputPath).isFile()
          ? downloads.link(result.outputPath)
          : null,
    });
  } catch (err) {
    if (err instanceof PackExistsError) res.status(err.status).json({ error: err.message, existingFile: err.file });
    else sendError(res, err);
  }
});

app.post('/api/packs/inspect-archive', async (req, res) => {
  try {
    const archivePath = String(req.body?.archivePath || '').trim();
    if (!archivePath || !fs.existsSync(archivePath)) {
      res.status(404).json({ error: t('the_specified_archive_file_was_not_found') });
      return;
    }
    const maps: Array<{
      name: string;
      title: string;
      polygons: number;
      props: number;
      texture: string;
    }> = [];
    const files: Array<{ path: string; size: number }> = [];
    // Every map file of the archive, also those that are not previewed (too large, past the preview budget, broken)
    let mapFiles = 0;

    // The central directory is read in place (no copy of the archive in memory) and the reader rejects overlapping
    // records. Only plausible map files are decompressed for the preview: a crafted archive may declare gigabytes or
    // use encryption / unsupported compression.
    await withSafeZipMembers(archivePath, async (members) => {
      let previewBytes = 0;
      for (const member of members) {
        if (member.directory || member.fault === 'link') continue;
        files.push({ path: member.name, size: member.size });
        if (member.name.toLowerCase().endsWith('.pms')) mapFiles++;
        if (
          member.name.toLowerCase().endsWith('.pms') &&
          !member.problem &&
          member.size <= ZIP_LIMITS.maxPmsPreviewBytes &&
          previewBytes + member.size <= ZIP_LIMITS.maxPreviewTotalBytes
        ) {
          previewBytes += member.size;
          try {
            const summary = parsePmsSummary(await member.read());
            maps.push({
              name: path.basename(member.name, path.extname(member.name)),
              title: summary.mapName,
              polygons: summary.polygonCount,
              props: summary.activePropCount,
              texture: summary.texture,
            });
          } catch {
            // Ignore malformed PMS inside archive
          }
        }
      }
    });

    res.json({
      archivePath,
      fileName: path.basename(archivePath),
      totalFiles: files.length,
      mapFiles,
      maps,
      files: files.slice(0, 5000),
    });
  } catch (err) {
    sendError(res, err);
  }
});

app.post('/api/packs/extract-archive', async (req, res) => {
  try {
    const archivePath = String(req.body?.archivePath || '').trim();
    if (!archivePath || !fs.existsSync(archivePath)) {
      res.status(404).json({ error: t('the_archive_to_extract_was_not_found') });
      return;
    }

    // Every archive gets its own folder: two packs that share a file name are not merged
    const destDir = extractionFolder(path.join(EXPORTS_PACKS_DIR, 'extracted'), archivePath);

    // Validates every entry first (zip-slip, sizes), skips symbolic links, never writes through a link
    const extracted = await extractZipSafely(archivePath, destDir, ZIP_LIMITS, path.join(DATA_DIR, 'backups'));
    markExtracted(destDir, archivePath);
    console.log(
      `[Soldat Map Studio] Extracted ${extracted.files} files from ${path.basename(archivePath)} to ${destDir}` +
        (extracted.skippedLinks > 0 ? ` (skipped links: ${extracted.skippedLinks})` : '') +
        (extracted.skippedNames.length > 0 ? ` (skipped names: ${extracted.skippedNames.join(', ')})` : '') +
        (extracted.backupDir ? ` (changed files kept in ${extracted.backupDir})` : '')
    );

    await addMapSource({
      path: fs.existsSync(path.join(destDir, 'maps')) ? path.join(destDir, 'maps') : destDir,
      label: t('map_pack_name', { name: path.basename(destDir) }),
    });

    const { skippedNames, replaced, backupDir } = extracted;
    res.json({ outputPath: destDir, meta: scanner.getMeta(), skippedNames, replaced, backupDir });
  } catch (err) {
    sendError(res, err);
  }
});

// Maps made ready for a game server: repaired copies in one pack
app.use('/api/server-maps', serverMapsRouter(serverMaps, { downloadLink: (file) => downloads.link(file), meta: () => scanner.getMeta() }));

// 6. Screenshots of maps
app.use('/api/screenshots', createScreenshotRouter({
  screensDir: EXPORTS_SCREENS_DIR, cacheDir: CACHE_DIR, downloadLink: (file) => downloads.link(file),
}));

// Only finished exports (packs / screenshots) may be downloaded through the browser
app.get('/api/exports/download', (req, res) => {
  try {
    const file = downloads.resolve(String(req.query.path || ''),req.query.token);
    if (!file) { res.status(403).json({error:t('this_file_type_cannot_be_downloaded')}); return; }
    res.download(file, path.basename(file), {dotfiles:'allow'});
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') res.status(404).json({error:t('file_does_not_exist')});
    else sendError(res,error);
  }
});

// 7. Map Workshop Endpoints: Soldat 1.7.1 Scenery Fixer (_f.pms) & Layer Optimizer (_o.pms)
app.post('/api/workshop/missing-scenery/scan', async (req, res) => {
  try {
    res.json(await reviewMissingScenery(scanner, req.body, undefined, () => res.destroyed));
  } catch (error) { sendError(res, error, 400); }
});
app.post('/api/workshop/missing-scenery/export', async (req, res) => {
  try {
    res.json(await reviewMissingScenery(scanner, req.body, path.join(WORKSPACE_ROOT, 'exports', 'missing-scenery')));
  } catch (error) { sendError(res, error, 400); }
});

app.get('/api/workshop/wall-protection', (_req,res)=>res.json({version:WALL_PLAN_VERSION}));
app.post('/api/workshop/wall-protection/:mapId', async (req,res)=>{
  const file = scanner.getMapFilePath(req.params.mapId);
  if (!file) { res.status(404).json({error:'Map not found'}); return; }
  try {
    res.json(await exportGuardedMap(path.join(WORKSPACE_ROOT,'exports','guarded-maps'),file,req.body));
  } catch (error) { sendError(res,error,400); }
});

app.get('/api/workshop/fix-analyze/:mapId', async (req, res) => {
  try {
    const maxLen = Number(req.query.maxLen || 24);
    const analysis = await workshop.analyzeMapFor171Fix(req.params.mapId, maxLen);
    res.json(analysis);
  } catch (err) {
    sendError(res, err, 400);
  }
});

app.post('/api/workshop/fix-check', (req, res) => {
  try {
    const check = workshop.checkFixTarget(
      String(req.body?.mapId || ''),
      Number(req.body?.maxBaseLength || 24),
      (req.body?.destination || 'soldat_maps') as FixMapRequest['destination'],
      req.body?.customOutputFolder ? String(req.body.customOutputFolder) : undefined
    );
    res.json(check);
  } catch (err) {
    sendError(res, err, 400);
  }
});

// An overwrite approval names one file: when the same request now resolves elsewhere (destination, folder or
// name length changed in between), refuse instead of replacing a file the owner never saw
function assertApprovedTarget(expected: unknown, actual: string): void {
  if (typeof expected !== 'string' || !expected) return;
  if (diskPathKey(expected) !== diskPathKey(actual)) {
    throw new WorkshopError(
      t('the_target_changed_after_you_approved', { file: expected }),
      409
    );
  }
}

app.post('/api/workshop/fix-apply', async (req, res) => {
  try {
    const fixReq = req.body as FixMapRequest;
    if (fixReq?.overwriteExisting) {
      assertApprovedTarget(
        fixReq.expectedOutputPath,
        workshop.checkFixTarget(
          String(fixReq.mapId || ''),
          Number(fixReq.maxBaseLength || 24),
          (fixReq.destination || 'soldat_maps') as FixMapRequest['destination'],
          fixReq.customOutputFolder ? String(fixReq.customOutputFolder) : undefined
        ).outputMapPath
      );
    }
    const result = await workshop.fixMap171(fixReq, false);
    res.json({ result, meta: scanner.getMeta() });
  } catch (err) {
    sendError(res, err);
  }
});

app.post('/api/workshop/fix-batch-scan', async (req, res) => {
  try {
    const mapIds = Array.isArray(req.body?.mapIds) ? (req.body.mapIds as string[]) : [];
    const maxBaseLength = Number(req.body?.maxBaseLength || 24);
    const destination = (req.body?.destination || 'soldat_maps') as FixMapRequest['destination'];
    const customOutputFolder = req.body?.customOutputFolder
      ? String(req.body.customOutputFolder)
      : undefined;
    res.json(await workshop.scanBatchFor171Issues(mapIds, maxBaseLength, destination, customOutputFolder, Boolean(req.body?.skipResults)));
  } catch (err) {
    sendError(res, err);
  }
});

app.post('/api/workshop/fix-batch-apply', async (req, res) => {
  try {
    const mapIds = Array.isArray(req.body?.mapIds) ? (req.body.mapIds as string[]) : [];
    res.json(await workshop.fixBatch(mapIds, {
      removeUnusedScenery: Boolean(req.body?.removeUnusedScenery),
      maxBaseLength: Number(req.body?.maxBaseLength || 24),
      destination: (req.body?.destination || 'soldat_maps') as FixMapRequest['destination'],
      customOutputFolder: req.body?.customOutputFolder ? String(req.body.customOutputFolder) : undefined,
      overwriteExisting: Boolean(req.body?.overwriteExisting),
    }, () => res.destroyed));
  } catch (err) {
    sendError(res, err);
  }
});

app.post('/api/workshop/optimize-plan', async (req, res) => {
  try {
    const mapId = String(req.body?.mapId || '');
    const options = req.body?.options as OptimizeMapOptions;
    const plan = await workshop.planSceneryOptimization(mapId, options);
    res.json(plan);
  } catch (err) {
    sendError(res, err, 400);
  }
});

app.post('/api/workshop/optimize-check', async (req, res) => {
  try {
    const mapId = String(req.body?.mapId || '');
    const options = req.body?.options as OptimizeMapOptions;
    res.json(await workshop.checkOptimizeTarget(mapId, options));
  } catch (err) {
    sendError(res, err, 400);
  }
});

app.post('/api/workshop/optimize-session', async (req, res) => {
  try {
    const mapId = String(req.body?.mapId || '');
    const options = req.body?.options as OptimizeMapOptions;
    // The session keeps these options to the end, so the approved file is compared once, here
    if (typeof req.body?.expectedOutputPath === 'string') {
      assertApprovedTarget(req.body.expectedOutputPath, (await workshop.checkOptimizeTarget(mapId, options)).outputMapPath);
    }
    res.json({ sessionId: workshop.startOptimizeSession(mapId, options) });
  } catch (err) {
    sendError(res, err, 400);
  }
});

app.post(
  '/api/workshop/optimize-session/:sessionId/tile',
  express.raw({ type: ['image/png', 'application/octet-stream'], limit: '256mb' }),
  async (req, res) => {
    try {
      let meta: unknown = {};
      try {
        meta = JSON.parse(String(req.query.meta || '{}'));
      } catch {
        res.status(400).json({ error: t('the_data_of_a_tile_are_not_valid') });
        return;
      }
      await workshop.addOptimizeTile(req.params.sessionId, meta, req.body as Buffer);
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err, 400);
    }
  }
);

app.post('/api/workshop/optimize-session/:sessionId/commit', async (req, res) => {
  try {
    const rawPolicy = req.body?.overwritePolicy;
    const policy: OverwritePolicy = rawPolicy === 'own' || rawPolicy === 'always' ? rawPolicy : 'never';
    const expected =
      typeof req.body?.expectedDerivedBaseName === 'string'
        ? {
            derivedBaseName: String(req.body.expectedDerivedBaseName),
            sourceCrc32: req.body.expectedSourceCrc32,
            sourceGraphicsKey: req.body.expectedSourceGraphicsKey,
            tileCount: req.body.expectedTileCount,
            propFixes: Array.isArray(req.body?.expectedPropFixes) ? req.body.expectedPropFixes : [],
          }
        : undefined;
    const result = await workshop.commitOptimizeSession(
      req.params.sessionId,
      policy,
      Boolean(req.body?.skipRescan),
      expected
    );
    res.json({ result, meta: scanner.getMeta() });
  } catch (err) {
    sendError(res, err);
  }
});

app.delete('/api/workshop/optimize-session/:sessionId', (req, res) => {
  workshop.cancelOptimizeSession(req.params.sessionId);
  res.json({ ok: true });
});

// 8. Map Editor: Asset Catalog, Safe Save, Drafts & Prefabs
app.get('/api/editor/assets', async (req, res) => {
  try {
    await scanner.getResolver().prepare();
    res.json(editorService.listAssets(typeof req.query.mapId === 'string' ? req.query.mapId : undefined));
  } catch (err) {
    sendError(res, err);
  }
});

// Apart from the list of files: it is large, and only the tab with the pictures needs it
app.get('/api/editor/scenery-contents', (_req, res) => {
  try {
    res.json(sceneryContents(path.join(DATA_DIR, 'generator')));
  } catch (err) {
    sendError(res, err);
  }
});

app.get('/api/editor/scenery-contents/new', (_req, res) => {
  try {
    const files = editorService.listAssets().sceneries.map((item) => item.name);
    res.json({ count: countNewPictures(path.join(DATA_DIR, 'generator'), files) });
  } catch (err) {
    sendError(res, err);
  }
});

app.post('/api/editor/save-check', (req, res) => {
  try {
    res.json(
      editorService.checkSaveTarget({
        baseName: String(req.body?.baseName || ''),
        destination: req.body?.destination || 'soldat_maps',
        customOutputFolder:
          typeof req.body?.customOutputFolder === 'string' ? req.body.customOutputFolder : undefined,
        sourceMapId: typeof req.body?.sourceMapId === 'string' ? req.body.sourceMapId : null,
        documentId: typeof req.body?.documentId === 'string' ? req.body.documentId : undefined,
      })
    );
  } catch (err) {
    sendError(res, err, 400);
  }
});

app.post('/api/editor/save', async (req, res) => {
  try {
    const sourceMapId = typeof req.body?.sourceMapId === 'string' ? req.body.sourceMapId : null;
    const { drawing } = req.body ?? {};
    let keepCorrection: ReturnType<CorrectedDrawings['saving']> | undefined;
    try { keepCorrection = correctedDrawings.saving({ drawing, file: sourceMapId ? scanner.getMapEntry(sourceMapId) : undefined }); }
    catch (e) { console.warn('[map-ai] Cannot look for the drawing of the map', e); }
    const result = await editorService.saveEditedMap({
      baseName: String(req.body?.baseName || ''),
      destination: req.body?.destination || 'soldat_maps',
      customOutputFolder:
        typeof req.body?.customOutputFolder === 'string' ? req.body.customOutputFolder : undefined,
      sourceMapId,
      confirmOverwrite: Boolean(req.body?.confirmOverwrite),
      documentId: typeof req.body?.documentId === 'string' ? req.body.documentId : undefined,
      expectedCrc32: Number.isInteger(req.body?.expectedCrc32) ? req.body.expectedCrc32 : undefined,
      pmsBase64: String(req.body?.pmsBase64 || ''),
      overlay: req.body?.overlay,
    });
    const bytes = Buffer.from(String(req.body?.pmsBase64 || ''), 'base64');
    // A saved map that keeps a generated terrain but not its scenery is a lesson for the generator.
    try {
      if (recordCorrection(path.join(DATA_DIR, 'generator'), parsePmsFull(bytes), bytes, result.baseName) === 'full') result.correctionsFull = true;
    } catch (e) { console.warn('[scenery] Cannot record the correction', e); }
    if (validDrawingId(drawing)) {
      try {
        if (gallery.has(drawing)) gallery.patch(drawing, { savedAs: result.baseName });
        else drawings.change(drawing, { savedAs: result.baseName });
      } catch { /* It is not among the kept ones any more */ }
    }
    res.json(result);
    // It is compared with every part that was drawn again, which can take seconds
    try { keepCorrection?.(result.baseName, bytes, gallery.has(drawing) ? gallery.drawings : drawings); }
    catch (e) { console.warn('[map-ai] Cannot keep what was corrected', e); }
  } catch (err) {
    sendError(res, err, 400);
  }
});

app.get('/api/editor/overlay', (req, res) => {
  try {
    res.json(editorService.overlayOf(String(req.query.mapId ?? '')) ?? null);
  } catch (err) {
    sendError(res, err);
  }
});

app.get('/api/editor/drafts', (_req, res) => {
  try {
    res.json({ drafts: editorService.listDrafts() });
  } catch (err) {
    sendError(res, err);
  }
});

app.post('/api/editor/drafts/:draftId/claim', (req, res) => {
  try {
    res.json(editorService.claimDraft(req.params.draftId));
  } catch (err) {
    sendError(res, err, 404);
  }
});

app.post('/api/editor/drafts/:draftId', (req, res) => {
  try {
    const summary = editorService.saveDraft(req.params.draftId, {
      tunnels: req.body?.tunnels,
      sketch: req.body?.sketch,
      groups: req.body?.groups,
      overlay: req.body?.overlay,
      projectFile: req.body?.projectFile === true,
      openedMapId: req.body?.openedMapId,
      sourceMapId: typeof req.body?.sourceMapId === 'string' ? req.body.sourceMapId : null,
      sourceBaseName: typeof req.body?.sourceBaseName === 'string' ? req.body.sourceBaseName : null,
      mapAiMode: req.body?.mapAiMode,
      drawing: req.body?.drawing,
      assetMapId: req.body?.assetMapId,
      baseName: String(req.body?.baseName || 'untitled'),
      pmsBase64: String(req.body?.pmsBase64 || ''),
    });
    res.json(summary);
  } catch (err) {
    sendError(res, err, 400);
  }
});

app.delete('/api/editor/drafts/:draftId', (req, res) => {
  try {
    if (req.query.discard) editorService.discardDraft(req.params.draftId);
    else editorService.deleteDraft(req.params.draftId);
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err);
  }
});

const textOf = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
app.get('/api/editor/versions', (req, res) => {
  try {
    const { baseName, destination, folder, mapId, openedMapId } = req.query;
    res.json(editorService.listVersions({
      save: textOf(baseName) ? { baseName: String(baseName), destination: destination as EditorSaveDestination, customOutputFolder: textOf(folder) } : undefined,
      mapIds: [mapId, openedMapId].flatMap((id) => textOf(id) ?? []),
    }));
  } catch (err) {
    sendError(res, err);
  }
});

/** The map of an earlier save, or of a discarded draft */
app.get('/api/editor/versions/:id/map', (req, res) => {
  try {
    const bytes = req.query.draft ? Buffer.from(editorService.getDraft(req.params.id).pmsBase64, 'base64') : editorService.versions.open(req.params.id).bytes;
    res.type('application/octet-stream').send(bytes);
  } catch (err) {
    sendError(res, err);
  }
});

app.post('/api/editor/versions/:id/compare', (req, res) => {
  try {
    res.json(compareMaps(editorService.versions.open(req.params.id).bytes, Buffer.from(String(req.body?.pmsBase64 || ''), 'base64')));
  } catch (err) {
    sendError(res, err);
  }
});

app.post('/api/editor/versions/:id/put-back', async (req, res) => {
  try {
    res.json(await editorService.putBackVersion(req.params.id, textOf(req.body?.documentId)));
  } catch (err) {
    sendError(res, err);
  }
});

app.get('/api/editor/prefabs', (_req, res) => {
  try {
    res.json({ prefabs: editorService.listPrefabs(),buildings:buildingLibrary(path.join(DATA_DIR,'generator')) });
  } catch (err) {
    sendError(res, err);
  }
});

app.post('/api/editor/prefabs', (req, res) => {
  try {
    const item = editorService.savePrefab({
      id: typeof req.body?.id === 'string' ? req.body.id : undefined,
      name: String(req.body?.name || ''),
      bounds: req.body?.bounds,
      bundle: req.body?.bundle,
    });
    res.json(item);
  } catch (err) {
    sendError(res, err, 400);
  }
});

app.delete('/api/editor/prefabs/:id', (req, res) => {
  try {
    editorService.deletePrefab(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err);
  }
});

// 9. System helpers: file manager and native pickers (Windows, Linux, macOS — see platform.ts)
app.post('/api/system/open-path', (req, res) => {
  const target = String(req.body?.path || '').trim();
  if (!target || !fs.existsSync(target)) {
    res.status(404).json({ error: t('path_does_not_exist') });
    return;
  }
  const resolved = path.resolve(target);
  openInFileManager(resolved, fs.statSync(resolved).isFile());
  res.json({ ok: true });
});

async function answerPick(res: express.Response, pick: Promise<string | null>): Promise<void> {
  try {
    res.json({ path: await pick });
  } catch (err) {
    sendError(res, err);
  }
}

app.post('/api/system/pick-folder', (req, res) => {
  const description = String(req.body?.description || t('select_a_folder')).slice(0, 200);
  void answerPick(res, pickPathDialog('folder', description));
});

app.post('/api/system/pick-file', (_req, res) => {
  void answerPick(res, pickPathDialog('file', t('map_archives_zip_smap_zip_smap_all_files')));
});

const enableRestart = installLocalRestart(app, DATA_DIR, PORT, () => [generator.atWork(), archiveJobs.atWork(), library.newMaps.atWork(), serverMaps.atWork(), pickerOpen()].filter((work) => work !== undefined));
const clientDist = path.join(WORKSPACE_ROOT, 'dist', 'client');
app.use('/api/system', systemRouter({
  dataDir: DATA_DIR,
  clientDir: clientDist,
  packageFile: fileURLToPath(new URL('../../package.json', import.meta.url)),
  canRestart: () => process.env.SMS_MANAGED_RESTART === '1',
  meta: () => scanner.getMeta(),
  failures: () => generator.failures(),
  copies: () => ({ copy: ownWork.notice(), broken: brokenStores, needsSecond: ownWork.needsSecond() }),
  python,
}));

// Unknown API routes answer JSON (instead of the SPA index.html fallback)
app.use('/api', (_req, res) => {
  res.status(404).json({ error: t('the_server_does_not_know_this_request') });
});

// Serve built frontend in production
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('/{*splat}', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

// Errors that escape a route (malformed JSON, a body over the limit, a failed download) get a short JSON reply
// instead of Express's HTML error page, which would show the stack trace with local paths
app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  sendError(res, err);
});

/** What a clean archive of before this list knows, for the maps with a random ending in the library and in the backups */
async function learnFirstNames(): Promise<void> {
  if (!scanner.isIndexReady()) return;
  await firstNames.learn(path.join(CACHE_DIR, 'archive-cleaner'), async () =>
    [...scanner.getAllEntries().map((entry) => entry.fullPath), ...(await removedMaps.list()).map((map) => map.path)]
      .filter((file) => hasRandomEnding(path.basename(file, path.extname(file)))), !scanner.getMeta().scanStatus.unavailableSources.length);
}

// The initial scan and the clean-up of the cache start only now, so a second launch that fails with
// "port in use" never changes the index of the running instance.
const server = app.listen(PORT, '127.0.0.1', () => {
  console.log(`[Soldat Map Studio v${APP_VERSION}] Server running on http://127.0.0.1:${PORT}`);
  enableRestart(server);
  ownWork.saveAtExit();
  process.send?.('ready');
  try { repairInstall(path.join(DATA_DIR, 'generator')); }
  catch (err) { console.error('[Soldat Map Studio] The installed Map AI could not be repaired:', err); }
  try { finishCarriedMap(scanner, path.join(DATA_DIR, 'generator'), notes); }
  catch (err) { console.error('[Soldat Map Studio] The rating of the last written map could not follow:', err); }
  try { library.names.finish(); }
  catch (err) { console.error('[Soldat Map Studio] The rating of the last renamed map could not follow:', err); }
  cleanupOrphanedTileSessions(CACHE_DIR);
  workshop.cleanupLeftoverSessions();
  try { serverMaps.removeLeftovers(); }
  catch (err) { console.error('[Soldat Map Studio] The copies of an unfinished pack for a server could not be removed:', err); }
  try { library.newMaps.removeLeftovers(); }
  catch (err) { console.error('[Soldat Map Studio] What was unpacked of a downloaded pack could not be removed:', err); }
  scanner.scanAsync(true)
    .then((meta) => {
      scanner.removeOldThumbnails();
      console.log(
        `[Soldat Map Studio] SQLite WAL Index ready: ${meta.totalMaps} maps (${meta.modeGroups.length} mode groups) in ${meta.scanDurationMs}ms` +
          (meta.scanStatus.failedFiles > 0 ? `, ${meta.scanStatus.failedFiles} unreadable` : '')
      );
      watchFolders();
      return wordsReturn().then(convertModeTags);
    })
    .catch((err) => {
      console.error('[Soldat Map Studio] Initial map scan failed:', err);
    })
    .finally(rememberRemovedMaps)
    .then(learnFirstNames).catch((err) => console.error('[Soldat Map Studio] The first names of maps could not be read from the clean archives:', err));
});

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    console.error(
      `[Soldat Map Studio] Port ${PORT} is already in use. Open http://127.0.0.1:${PORT}: when it is not Soldat Map Studio, close that program or start with another PORT.`
    );
  } else {
    console.error('[Soldat Map Studio] Server error:', err);
  }
  // scripts/serve.mjs opens the running application on 76
  process.exit(err.code === 'EADDRINUSE' ? 76 : 1);
});
