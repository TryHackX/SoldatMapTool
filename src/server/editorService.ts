import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  EditorAssetCatalogResponse,
  EditorAssetItem,
  EditorDraftPayload,
  EditorDraftSummary,
  EditorPrefabElementBundle,
  EditorPrefabItem,
  EditorSaveCheckRequest,
  EditorSaveCheckResponse,
  EditorSaveDestination,
  EditorSaveRequest,
  EditorSaveResponse,
  EditorVersion,
  EditorVersionList,
} from '../shared/apiTypes';
import {
  checkSoldatMapLimits,
  mapLimitCounts,
  parsePmsFull,
  parsePmsSummary,
  PmsBounds,
  soldatCrc32,
} from '../shared/pmsParser';
import type { MapOverlay } from '../shared/mapOverlay';
import { checkArchiveGameplay } from './archiveGameplayCheck';
import { readStudioProjectData } from '../shared/studioProjectData';
import { mapFileNameProblem, mapFileStem } from '../shared/mapFileName';
import { MAP_AI_MODES, validDrawingId } from '../shared/mapgen/api';
import { t, tText } from './i18n';
import { readJsonStoreFile } from './jsonStoreFile';
import { BackupSession } from './backupFolder';
import { EditorVersions } from './editorVersions';
import { KeptOverlays } from './keptOverlays';
import { logOnce } from './apiErrors';
import {
  GeneratedOutputRegistry,
  WorkshopError,
  writeFileAtomic,
} from './safeFileWriter';
import { SoldatMapScanner } from './soldatScanner';
import { diskPathKey } from './diskPath';
import { followWrittenMap, type MapNotes } from './carriedRecords';

const ALLOWED_IMAGE_EXT = new Set(['.bmp', '.png', '.jpg', '.jpeg', '.gif', '.tga']);
const MAX_DRAFTS_KEPT = 30;
const MAX_PREFABS_KEPT = 500;
const DISCARDED_DAYS = 7;

/** The name of a map file without its extension; refuses what the rename dialog refuses (see mapFileNameProblem). */
export function sanitizeMapBaseName(raw: string, exists = false): string {
  const name = mapFileStem(String(raw || ''));
  const problem = mapFileNameProblem(name, exists);
  if (problem) throw new WorkshopError(t(problem[0], problem[1]), 400);
  return name;
}

function sanitizeSafeToken(raw: string, fallback = 'draft'): string {
  const clean = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .slice(0, 64);
  return clean || fallback;
}

export class SoldatMapEditorService {
  public readonly versions: EditorVersions;
  private readonly overlays: KeptOverlays;
  private readonly draftsDir: string;
  /** Drafts that were thrown away, for a week */
  private readonly discardedDir: string;
  private readonly prefabsFile: string;

  constructor(
    private readonly scanner: SoldatMapScanner,
    private readonly exportsRoot: string,
    private readonly dataDir: string,
    private readonly backupsRoot: string,
    private readonly registry: GeneratedOutputRegistry,
    private readonly notes?: MapNotes
  ) {
    this.draftsDir = path.join(this.dataDir, 'editor-drafts');
    this.discardedDir = path.join(this.draftsDir, 'discarded');
    this.versions = new EditorVersions(path.join(this.dataDir, 'editor-versions'));
    this.overlays = new KeptOverlays(path.join(this.dataDir, 'editor-overlays'));
    this.prefabsFile = path.join(this.dataDir, 'editor-prefabs.json');
  }

  public listAssets(mapId?: string): EditorAssetCatalogResponse {
    const resolver = this.scanner.getResolver();
    const map = mapId ? this.scanner.getMapEntry(mapId) : undefined;
    if (mapId && !map) throw new WorkshopError(t('map_not_found_id', { id: mapId }), 404);
    const root = map ? resolver.packageRootForMap(map.fullPath, map.sourceId) : undefined;
    const buildList = (category: 'textures' | 'scenery-gfx'): EditorAssetItem[] => {
      const rawEntries = resolver.listCategoryEntries(category, root);
      const out: EditorAssetItem[] = [];
      for (const item of rawEntries) {
        const ext = path.extname(item.diskName).toLowerCase();
        if (!ALLOWED_IMAGE_EXT.has(ext)) continue;
        const isVanilla = item.sourcePriority < 2 && resolver.isVanillaAsset(category, item.diskName);
        out.push({
          name: item.diskName,
          category,
          isVanilla,
          sizeBytes: item.size,
        });
      }
      out.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
      return out;
    };

    return {
      textures: buildList('textures'),
      sceneries: buildList('scenery-gfx'),
    };
  }

  private resolveTargetDir(destination: EditorSaveDestination, customOutputFolder?: string): string {
    if (destination === 'soldat_maps') {
      const root = this.scanner.getResolver().getRoot();
      if (!root || !fs.existsSync(root)) {
        throw new WorkshopError(
          t('the_soldat_game_folder_is_not_set_choose'),
          400
        );
      }
      return path.join(root, 'maps');
    }
    if (destination === 'custom') {
      if (!customOutputFolder?.trim()) {
        throw new WorkshopError(t('choose_a_custom_target_folder_or_change'), 400);
      }
      return path.resolve(customOutputFolder.trim());
    }
    return path.join(this.exportsRoot, 'edited_maps', 'maps');
  }

  public checkSaveTarget(req: EditorSaveCheckRequest): EditorSaveCheckResponse {
    const baseName = sanitizeMapBaseName(req.baseName, true);
    const fileName = `${baseName}.pms`;
    const targetDir = this.resolveTargetDir(req.destination, req.customOutputFolder);
    const outputPath = path.join(targetDir, fileName);

    const srcPath = req.sourceMapId ? this.scanner.getMapFilePath(req.sourceMapId) : null;
    const isSameAsSource = Boolean(
      srcPath && diskPathKey(srcPath) === diskPathKey(outputPath)
    );

    const exists = fs.existsSync(outputPath);
    let existingMapTitle: string | null = null;
    if (exists) {
      try {
        existingMapTitle = parsePmsFull(fs.readFileSync(outputPath)).mapName || null;
      } catch {
        existingMapTitle = null;
      }
    }

    return {
      baseName,
      fileName,
      outputPath,
      exists,
      isSameAsSource,
      existingMapTitle,
      isOwnSave: exists && this.isOwnPreviousSave(outputPath, req.documentId),
    };
  }

  public async saveEditedMap(
    req: EditorSaveRequest,
    options?: { skipRescan?: boolean }
  ): Promise<EditorSaveResponse> {
    const baseName = sanitizeMapBaseName(req.baseName, true);
    const fileName = `${baseName}.pms`;
    const targetDir = this.resolveTargetDir(req.destination, req.customOutputFolder);
    const outputPath = path.join(targetDir, fileName);
    const exists = fs.existsSync(outputPath);
    sanitizeMapBaseName(baseName, exists);

    if (!req.pmsBase64 || typeof req.pmsBase64 !== 'string') {
      throw new WorkshopError(t('there_is_no_map_to_save'), 400);
    }

    const bytes = Buffer.from(req.pmsBase64, 'base64');
    if (bytes.byteLength < 100) {
      throw new WorkshopError(t('the_map_file_is_empty_or_damaged'), 400);
    }

    let parsed;
    try {
      parsed = parsePmsFull(bytes);
      if (parsed.parseWarnings.length) throw new Error(parsed.parseWarnings.join(' · '));
    } catch (err) {
      throw new WorkshopError(
        t('not_saved_the_map_file_would_be_damaged', {
          error: tText(err instanceof Error ? err.message : String(err)),
        }),
        400
      );
    }

    const violations = checkSoldatMapLimits(mapLimitCounts(parsed));
    if (violations.length > 0) {
      throw new WorkshopError(
        t('the_map_cannot_be_saved_because', {
          limits: violations.map((v) => `${tText(v.label)}: ${v.value} > ${v.limit}`).join(', '),
        }),
        400
      );
    }

    // The tolerant parser tidies what it reads (a non-finite transform reads as 0, links stop at 20), while untouched
    // rows travel as the original bytes: check those bytes the way the game reads them
    const gameplay = (() => {
      const summary = parsePmsSummary(bytes, { inspectSectorReferences: true });
      const found = checkArchiveGameplay(bytes, summary);
      const problems = found.issues.map(tText);
      if (summary.sectorsDivision < 1 || summary.sectorsNum < 1) problems.push(t('collision_grid_without_a_usable_cell', { size: summary.sectorsDivision, count: summary.sectorsNum }));
      if (summary.invalidSectorReferences) problems.push(t('collision_sectors_name_missing_polygons', { n: summary.invalidSectorReferences }));
      if (found.invalidWaypointTargets.length) problems.push(t('bot_waypoint_links_to_missing_waypoints', { n: found.invalidWaypointTargets.length }));
      return problems;
    })();
    if (gameplay.length) {
      throw new WorkshopError(t('not_saved_the_map_file_would_be_damaged', { error: gameplay.join(' · ') }), 400);
    }

    if (exists && !req.confirmOverwrite) {
      throw new WorkshopError(
        t('file_file_is_already_in_that_folder', {
          file: fileName,
        }),
        409
      );
    }
    // Ctrl+S names the file this editor wrote last time. If something else (another tab, another program) has
    // replaced it since, saving again would silently drop that version, so the owner is asked instead.
    if (exists && typeof req.expectedCrc32 === 'number' && soldatCrc32(fs.readFileSync(outputPath)) !== req.expectedCrc32) {
      throw new WorkshopError(
        t('file_file_changed_on_disk_after', {
          file: fileName,
        }),
        409
      );
    }

    fs.mkdirSync(targetDir, { recursive: true });
    const backup = new BackupSession(this.backupsRoot);
    // Ctrl+S (expectedCrc32) over the document's own file piles up no copies; an overwrite agreed to in the save window always keeps one
    if (exists && !(typeof req.expectedCrc32 === 'number' && this.isOwnPreviousSave(outputPath, req.documentId))) {
      backup.preserve(outputPath);
    }

    // Failing to keep the state before must not hold up the save itself
    try { this.keepVersion(outputPath, bytes); }
    catch (err) { logOnce('The state of a map before a save could not be kept', err); }
    const records = this.writeMap(outputPath, bytes, req, backup.directory !== null);
    if (req.documentId) this.overlays.keep(bytes, sanitizeSafeToken(req.documentId), req.overlay);

    let newMapId: string | null = null;
    if (!options?.skipRescan && req.destination === 'soldat_maps') {
      await this.scanner.scanAsync(true);
      const entry = this.scanner.getMapEntry(baseName);
      newMapId = entry ? entry.id : null;
    }

    return {
      baseName,
      fileName,
      outputPath,
      newMapId,
      backupDir: backup.directory,
      crc32: soldatCrc32(bytes),
      fileSize: bytes.byteLength,
      records,
      meta: !options?.skipRescan ? this.scanner.getMeta() : undefined,
    };
  }

  private writeMap(outputPath: string, bytes: Buffer, { sourceMapId, documentId }: Pick<EditorSaveRequest, 'sourceMapId' | 'documentId'>, backedUp: boolean) {
    const follow = followWrittenMap(this.scanner, path.join(this.dataDir, 'generator'), sourceMapId, outputPath, this.notes);
    writeFileAtomic(outputPath, bytes);
    const records = follow(bytes, backedUp);
    this.registry.record(outputPath, bytes, {
      kind: 'editor',
      sourceMapId: sourceMapId || path.basename(outputPath, '.pms'),
      ...(documentId ? { documentId: String(documentId).slice(0, 120) } : {}),
    });
    this.registry.flush();
    return records;
  }

  // ---------------------------------------------------------------------------
  // Earlier saves of a map (data/editor-versions/) and discarded drafts
  // ---------------------------------------------------------------------------

  /** The overlay a library map had when it was saved here as it is now */
  public overlayOf(mapId: string): MapOverlay | undefined {
    const file = this.scanner.getMapFilePath(mapId);
    return file ? this.overlays.of(fs.readFileSync(file)) : undefined;
  }

  private keepVersion(file: string, next: Uint8Array, needed?: string): void {
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat) return;
    const before = fs.readFileSync(file);
    if (Buffer.compare(before, next) !== 0) this.versions.keep(file, before, stat.mtimeMs, needed);
  }

  /**
   * The earlier saves of the file the editor saves to, or has opened when it saved nothing yet, then those of the
   * library map the edit began with, and what was discarded in the last week.
   */
  public listVersions(req: { save?: EditorSaveCheckRequest; mapIds: string[] }): EditorVersionList {
    const saved = req.save && path.join(this.resolveTargetDir(req.save.destination, req.save.customOutputFolder), `${sanitizeMapBaseName(req.save.baseName, true)}.pms`);
    const files = [saved, ...req.mapIds.map((id) => this.scanner.getMapFilePath(id))].flatMap((file) => file || []);
    const seen = new Set<string>();
    const versions = files.flatMap((file, i): EditorVersion[] => {
      const key = diskPathKey(file);
      if (seen.has(key)) return [];
      seen.add(key);
      const kept = this.versions.of(file);
      const present = kept.length && fs.existsSync(file) ? soldatCrc32(fs.readFileSync(file)) >>> 0 : undefined;
      return kept.flatMap(({ id, path: at, savedAt, crc32 }) => {
        try {
          const { polygonCount, activePropCount } = parsePmsSummary(fs.readFileSync(at));
          return [{ id, name: path.basename(file, '.pms'), own: i === 0, savedAt, polygonCount, propCount: activePropCount, present: crc32 === present }];
        } catch { return []; }
      });
    });
    return { versions, discarded: this.listDiscarded() };
  }

  /** Puts an earlier save back in the place of the map file; the file as it is becomes an earlier save itself. */
  public async putBackVersion(id: string, documentId?: string): Promise<EditorSaveResponse> {
    const { file, bytes } = this.versions.open(id), sourceMapId = this.scanner.mapIdAt(file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.keepVersion(file, bytes, id);
    const records = this.writeMap(file, bytes, { sourceMapId, documentId }, false);
    if (documentId) this.overlays.follow(bytes, sanitizeSafeToken(documentId));
    this.versions.trim(file);
    if (sourceMapId !== undefined) await this.scanner.scanAsync(true);
    return {
      baseName: path.basename(file, '.pms'),
      fileName: path.basename(file),
      outputPath: file,
      newMapId: (sourceMapId !== undefined && this.scanner.getMapEntry(sourceMapId)?.id) || null,
      backupDir: null,
      crc32: soldatCrc32(bytes),
      fileSize: bytes.byteLength,
      records,
      meta: sourceMapId !== undefined ? this.scanner.getMeta() : undefined,
    };
  }

  /**
   * True when the file at `outputPath` is, unchanged, what this same editor document wrote before (Ctrl+S saving
   * again): overwriting it loses nothing the session's undo history doesn't hold, so no backup copy piles up per
   * save. Anything else (another document, even of the same map; a file edited elsewhere) is backed up first.
   */
  private isOwnPreviousSave(outputPath: string, documentId: string | undefined): boolean {
    if (!documentId) return false;
    const prev = this.registry.getRecord(outputPath);
    return Boolean(prev && prev.kind === 'editor' && prev.documentId === documentId);
  }

  // ---------------------------------------------------------------------------
  // Autosave Drafts (stored exclusively in data/editor-drafts/, NEVER in Soldat)
  // ---------------------------------------------------------------------------

  public listDrafts(dir = this.draftsDir): EditorDraftSummary[] {
    if (!fs.existsSync(dir)) return [];
    const summaries: EditorDraftSummary[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(dir, entry.name), 'utf-8'));
        if (raw && typeof raw.draftId === 'string' && typeof raw.baseName === 'string') {
          summaries.push({
            draftId: raw.draftId,
            sourceMapId: raw.sourceMapId ?? null,
            baseName: raw.baseName,
            title: String(raw.title ?? ''),
            updatedAt: Number(raw.updatedAt ?? 0),
            polygonCount: Number(raw.polygonCount ?? 0),
            propCount: Number(raw.propCount ?? 0),
            fileSize: Number(raw.fileSize ?? 0),
            ...(raw.discardedAt ? { discardedAt: Number(raw.discardedAt) } : {}),
          });
        }
      } catch {
        // Ignore unreadable draft
      }
    }
    summaries.sort((a, b) => b.updatedAt - a.updatedAt);
    return summaries;
  }

  /** Where a draft lies: among the ones to restore after a crash, or among the discarded ones */
  private draftFile(id: string): string {
    const [open, discarded] = [this.draftsDir, this.discardedDir].map((dir) => path.join(dir, `${id}.json`));
    return !fs.existsSync(open) && fs.existsSync(discarded) ? discarded : open;
  }

  public getDraft(draftId: string): EditorDraftPayload {
    const id = sanitizeSafeToken(draftId);
    const filePath = this.draftFile(id);
    if (!fs.existsSync(filePath)) {
      throw new WorkshopError(t('draft_not_found_id', { id }), 404);
    }
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    const metadata = readStudioProjectData(raw);
    if (!metadata) throw new WorkshopError(t('the_tunnel_stored_in_this_project'), 400);
    return {
      ...metadata,
      draftId: String(raw.draftId),
      ...(raw.projectFile === true ? { projectFile: true } : {}),
      sourceMapId: raw.sourceMapId ?? null,
      sourceBaseName: raw.sourceBaseName ?? null,
      ...(typeof raw.openedMapId === 'string' ? { openedMapId: raw.openedMapId } : {}),
      ...(raw.mapAiMode ? { mapAiMode: raw.mapAiMode } : {}),
      ...(validDrawingId(raw.drawing) ? { drawing: raw.drawing } : {}),
      baseName: String(raw.baseName || 'untitled'),
      title: String(raw.title || ''),
      updatedAt: Number(raw.updatedAt || 0),
      polygonCount: Number(raw.polygonCount || 0),
      propCount: Number(raw.propCount || 0),
      fileSize: Number(raw.fileSize || 0),
      pmsBase64: String(raw.pmsBase64 || ''),
    };
  }

  public saveDraft(
    draftId: string,
    body: { sourceMapId?: string | null; openedMapId?: unknown; sourceBaseName?: string | null; mapAiMode?: unknown; drawing?: unknown; baseName: string; pmsBase64: string; tunnels?: unknown; sketch?: unknown; groups?: unknown; overlay?: unknown; projectFile?: boolean; assetMapId?: unknown }
  ): EditorDraftSummary {
    const id = sanitizeSafeToken(draftId);
    const bytes = Buffer.from(String(body.pmsBase64 || ''), 'base64');
    if (bytes.byteLength < 88) {
      throw new WorkshopError(t('the_map_file_is_empty_or_damaged'), 400);
    }
    const parsed = parsePmsFull(bytes);

    const metadata = readStudioProjectData(body);
    if (!metadata) throw new WorkshopError(t('the_tunnel_stored_in_this_project'), 400);
    fs.mkdirSync(this.draftsDir, { recursive: true });
    const summary: EditorDraftSummary = {
      draftId: id,
      sourceMapId: body.sourceMapId ?? null,
      baseName: String(body.baseName || 'untitled').slice(0, 64),
      title: parsed.mapName,
      updatedAt: Date.now(),
      polygonCount: parsed.polygons.length,
      propCount: parsed.props.length,
      fileSize: bytes.byteLength,
    };
    const mapAiMode = MAP_AI_MODES.find(mode => mode === body.mapAiMode);
    const payload: EditorDraftPayload = {
      ...summary, ...metadata, ...(body.projectFile === true ? { projectFile: true } : {}),
      sourceBaseName: body.sourceBaseName ?? null, ...(mapAiMode ? { mapAiMode } : {}),
      ...(typeof body.openedMapId === 'string' ? { openedMapId: body.openedMapId } : {}),
      ...(validDrawingId(body.drawing) ? { drawing: body.drawing } : {}),
      pmsBase64: bytes.toString('base64'),
    };
    const filePath = path.join(this.draftsDir, `${id}.json`);
    writeFileAtomic(filePath, Buffer.from(JSON.stringify(payload), 'utf-8'));

    // Prune oldest drafts beyond MAX_DRAFTS_KEPT
    const all = this.listDrafts();
    for (const stale of all.slice(MAX_DRAFTS_KEPT)) {
      try {
        fs.rmSync(path.join(this.draftsDir, `${sanitizeSafeToken(stale.draftId)}.json`), { force: true });
      } catch {
        // Ignore
      }
    }

    return summary;
  }

  /**
   * Restoring moves the draft to a fresh id that only the restoring tab knows. A second tab restoring the same
   * draft then gets "not found" instead of sharing the file, so neither can overwrite or delete the other's newer
   * recovery copy (nor pass as the same writer when saving the map).
   */
  public claimDraft(draftId: string): EditorDraftPayload {
    const id = sanitizeSafeToken(draftId);
    const payload = this.getDraft(id);
    const fresh = `${id.replace(/_r[0-9a-f]{8}$/, '').slice(0, 54)}_r${crypto.randomBytes(4).toString('hex')}`;
    const file = this.draftFile(id);
    const { discardedAt: _, ...raw } = JSON.parse(fs.readFileSync(file, 'utf-8'));
    // The new copy is on disk before the old one goes, so a crash in between keeps the work
    writeFileAtomic(path.join(this.draftsDir, `${fresh}.json`), Buffer.from(JSON.stringify({ ...raw, draftId: fresh }), 'utf-8'));
    fs.rmSync(file, { force: true });
    return { ...payload, draftId: fresh };
  }

  public deleteDraft(draftId: string): void {
    const id = sanitizeSafeToken(draftId);
    const filePath = path.join(this.draftsDir, `${id}.json`);
    fs.rmSync(filePath, { force: true });
  }

  /** Takes a draft out of the ones to restore and keeps it for a week. An empty map is not worth keeping. */
  public discardDraft(draftId: string): void {
    const id = sanitizeSafeToken(draftId), file = path.join(this.draftsDir, `${id}.json`);
    if (!fs.existsSync(file)) return;
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (raw.polygonCount || raw.propCount || raw.sketch || raw.overlay) {
      fs.mkdirSync(this.discardedDir, { recursive: true });
      writeFileAtomic(path.join(this.discardedDir, `${id}.json`), Buffer.from(JSON.stringify({ ...raw, discardedAt: Date.now() }), 'utf-8'));
    }
    fs.rmSync(file, { force: true });
    this.listDiscarded();
  }

  /** The last one first; those older than a week go. */
  private listDiscarded(): EditorDraftSummary[] {
    const since = Date.now() - DISCARDED_DAYS * 86_400_000;
    return this.listDrafts(this.discardedDir).filter(({ draftId, discardedAt }) => {
      if (discardedAt! >= since) return true;
      fs.rmSync(path.join(this.discardedDir, `${sanitizeSafeToken(draftId)}.json`), { force: true });
      return false;
    }).sort((a, b) => b.discardedAt! - a.discardedAt!);
  }

  // ---------------------------------------------------------------------------
  // Reusable Prefabs (stored in data/editor-prefabs.json)
  // ---------------------------------------------------------------------------

  /**
   * A missing file is an empty library. Read errors propagate, so a file that is locked for a moment is never
   * replaced by a nearly empty one on the next save or delete; damaged contents are kept aside as a .broken copy.
   */
  public listPrefabs(): EditorPrefabItem[] {
    const parsed = readJsonStoreFile(this.prefabsFile);
    if (parsed === null) return [];
    if (!Array.isArray(parsed)) {
      fs.renameSync(this.prefabsFile, this.prefabsFile + '.broken-' + crypto.randomUUID());
      return [];
    }
    return (parsed as EditorPrefabItem[]).sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
  }

  public savePrefab(body: {
    id?: string;
    name: string;
    bounds: PmsBounds;
    bundle: EditorPrefabElementBundle;
  }): EditorPrefabItem {
    const name = String(body.name || '').trim().slice(0, 80);
    if (!name) {
      throw new WorkshopError(t('enter_a_prefab_name'), 400);
    }
    if (!body.bundle || typeof body.bundle !== 'object') {
      throw new WorkshopError(t('prefab_has_no_elements'), 400);
    }
    const totalElements =
      (body.bundle.polygons?.length || 0) +
      (body.bundle.props?.length || 0) +
      (body.bundle.spawns?.length || 0) +
      (body.bundle.colliders?.length || 0) +
      (body.bundle.waypoints?.length || 0);
    if (totalElements === 0) {
      throw new WorkshopError(t('prefab_has_no_elements'), 400);
    }

    const existing = this.listPrefabs();
    const now = Date.now();
    const id = body.id ? sanitizeSafeToken(body.id, crypto.randomUUID()) : crypto.randomUUID();
    const prevIdx = existing.findIndex((p) => p.id === id);

    const item: EditorPrefabItem = {
      id,
      name,
      createdAt: prevIdx >= 0 ? existing[prevIdx].createdAt : now,
      updatedAt: now,
      bounds: body.bounds,
      bundle: body.bundle,
    };

    const next = prevIdx >= 0 ? existing.map((p, idx) => (idx === prevIdx ? item : p)) : [item, ...existing];
    if (next.length > MAX_PREFABS_KEPT) {
      throw new WorkshopError(t('you_can_save_at_most_max_prefabs', { max: MAX_PREFABS_KEPT }), 400);
    }

    fs.mkdirSync(path.dirname(this.prefabsFile), { recursive: true });
    writeFileAtomic(this.prefabsFile, Buffer.from(JSON.stringify(next, null, 2), 'utf-8'));
    return item;
  }

  public deletePrefab(id: string): void {
    const cleanId = sanitizeSafeToken(id, '');
    if (!cleanId || !fs.existsSync(this.prefabsFile)) return;
    const next = this.listPrefabs().filter((p) => p.id !== cleanId);
    fs.mkdirSync(path.dirname(this.prefabsFile), { recursive: true });
    writeFileAtomic(this.prefabsFile, Buffer.from(JSON.stringify(next, null, 2), 'utf-8'));
  }
}
