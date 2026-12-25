/** /api/library: duplicates, near copies, unused scenery, letter case, and renaming or deleting map files. */
import express, { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type {
  DeletedMap, DeletedMapReview, DeletedMapsReview, DeletedReason, FirstNamesResult, LibraryMoveResult, LibraryRestoreResult, LibrarySwap, LibrarySwapResult, LibraryUndo, MapIndexEntry,
  OwnedMap, OwnerRecord, RandomName, RenamedMap,
} from '../shared/apiTypes';
import { hasRandomEnding, LONGEST_SERVER_NAME } from '../shared/mapNames';
import { MOST_SELECTED, SAME_MAP, type CopyOfMap, type NearCopyCandidate, type NearCopyReport, type PairComparison, type RatingLeft } from '../shared/nearCopyTypes';
import { BackedUpMaps, type RestoredMap } from './backedUpMaps';
import { auditKey, fileOfKey } from './climbCollections';
import { CopyDecisions } from './copyDecisions';
import type { FirstNames } from './firstNames';
import { t } from './i18n';
import type { RemovedMap } from './leftOutMaps';
import {
  computeCaseMismatches,
  computeUnusedScenery,
  deleteMapFiles,
  LibraryError,
  listDuplicateGroups,
  moveDuplicateMaps,
  moveUnusedScenery,
  renameCaseMismatches,
  runLibraryOperation,
} from './libraryTools';
import { MapNames } from './mapNames';
import {
  compareMaps, compareSelection, copiesInLibrary, copiesOfMap, findNearCopies, nearestCopies, NearCopyStore, otherPictures,
} from './nearCopies';
import { RemovedReview, type DeletedCandidate } from './removedMaps';
import { undoInLists } from './savedRatingLists';
import type { SoldatMapScanner } from './soldatScanner';
import { recordFile } from './trainingCheckpoint';
import { errorText, logOnce, sendError } from './apiErrors';
import { handOver, idOfRemoved, labelledLibrary, takeBack } from './trainingStore';
import type { UserDataStore } from './userDataStore';

export interface LibraryRouterOptions {
  scanner: SoldatMapScanner;
  userData: Pick<UserDataStore, 'get' | 'move' | 'update' | 'entriesList'>;
  /** The folder with the owner's ratings and categories */
  generatorDir: string;
  cacheDir: string;
  backupsDir: string;
  /** The file with what the owner decided about copies (copyDecisions.ts) */
  decisionsFile: string;
  firstNames: Pick<FirstNames, 'all'>;
  /** The setting that allows renaming and deleting map files */
  management: { enabled: () => boolean; set: (enabled: boolean) => void };
  /** Called after maps were deleted */
  onDeleted?: () => void;
  /** Every map deleted so far, with its file in the backups */
  removedMaps?: () => Promise<RemovedMap[]>;
  /** Called when a map file has its new name */
  onRenamed?: (from: string, to: string) => void;
}

// Map management: renaming and deleting map files. Off by default (Settings), and only for this computer:
// the server listens on 127.0.0.1, and the address check keeps that true if that ever changes.
const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export function createLibraryRouter({ scanner, userData, generatorDir, cacheDir, backupsDir, decisionsFile, firstNames, management, onDeleted, removedMaps, onRenamed }: LibraryRouterOptions) {
  const router = Router();
  const backedUp = new BackedUpMaps(scanner, backupsDir), decisions = new CopyDecisions(decisionsFile);
  const names = new MapNames({ scanner, userData, generatorDir, backupsDir, backedUp, removedMaps, onRenamed });

  /** The owner's word on the maps of the library as it is now */
  function ownerRecords(): (entry: MapIndexEntry) => OwnerRecord | undefined {
    const { labels, excluded } = labelledLibrary(generatorDir, scanner.getAllEntries());
    return (entry) => {
      const { rating, category, mode } = labels.get(entry.id) ?? {};
      const record: OwnerRecord = { ...(rating && { rating }), ...(category && mode !== 'exclude' && { category }), ...(excluded(entry) && { excluded: true }) };
      return Object.keys(record).length ? record : undefined;
    };
  }

  /** The same where the maps can be shown without it: nothing for all of them while the ratings are missing */
  function recordsIfAny<T>(read: () => T, none: T): T {
    try { return read(); }
    catch (err) { logOnce('The ratings cannot be read', err); return none; }
  }

  /** What the maps with a random ending were called before, where no map of the library has that name now */
  function freeFirstNames(): (name: string, key: string) => string | undefined {
    const known = firstNames.all(), taken = new Set(scanner.getAllEntries().map((entry) => entry.baseName.toLowerCase()));
    return (name, key) => {
      const first = hasRandomEnding(name) ? known.get(key) : undefined;
      return first && !taken.has(first.toLowerCase()) ? first : undefined;
    };
  }

  const candidateOf = (e: MapIndexEntry, record: OwnerRecord | undefined, firstName?: string): NearCopyCandidate =>
    ({ id: e.id, name: e.baseName, file: e.fullPath, size: e.fileSize, mtimeMs: e.mtimeMs, key: auditKey(e), ...(firstName && { firstName }), ...(record && { record }) });
  /** The `keep` of a near copy */
  function keepOf(id: string, record: OwnerRecord | undefined): number {
    if (record) return record.excluded ? 2 : 3;
    const own = userData.get(id);
    return own?.favorite || own?.tags?.length ? 1 : 0;
  }

  /** The answer after maps were moved away, with what undoes it. Their stars, category, favourite mark and tags go to the
   * copies that stayed. `library` is the library before the move: a record that belongs to another file under the same
   * name goes nowhere. The files are moved by now, so a failure is told and never thrown. */
  function movedAway(result: LibraryMoveResult, library: readonly MapIndexEntry[], kept: Iterable<[string, string]>, exclusions = false): LibraryMoveResult {
    const before = new Map(library.map((entry) => [entry.id, entry]));
    const pairs = [...kept].flatMap(([id, stays]) => {
      const from = before.get(id), to = scanner.getMapEntry(stays);
      return from && to && !scanner.getMapEntry(id) ? [{ from, to }] : [];
    });
    const answer: LibraryMoveResult = { ...result }, undo: LibraryUndo = {}, marks: NonNullable<LibraryUndo['marks']> = [];
    try {
      const { taken, step } = handOver(generatorDir, pairs, exclusions);
      if (taken.length) Object.assign(answer, { taken });
      undo.step = step;
      for (const { from, to } of pairs) {
        const theirs = userData.get(from.id), own = userData.get(to.id), has = new Set(own?.tags?.map((tag) => tag.toLowerCase()));
        const favorite = !!theirs?.favorite && !own?.favorite, tags = (theirs?.tags ?? []).filter((tag) => !has.has(tag.toLowerCase()));
        if (!favorite && !tags.length) continue;
        userData.update(to.id, { ...(favorite && { favorite }), addTags: tags });
        marks.push({ id: to.id, key: auditKey(to), ...(favorite && { favorite }), ...(tags.length && { tags }) });
      }
    } catch (err) {
      console.error('[Soldat Map Studio] The ratings of the moved maps could not go to the maps that stayed:', err);
      answer.takenProblem = err instanceof Error ? err.message : String(err);
    }
    if (result.backupDir && result.moved) answer.undo = { ...undo, folder: path.basename(result.backupDir), ...(marks.length && { marks }) };
    return answer;
  }

  // Library tidy-up: duplicates and unused sceneries. Files are moved into data/backups, never deleted.
  // Library reports and moves always work on an index that matches the disk: a quick (cached) rescan first,
  // which also waits for a scan that is still running (e.g. right after start-up or a Soldat path change)
  router.get('/duplicates', async (_req, res) => {
    try {
      await scanner.scanAsync(false);
      const recordOf = ownerRecords();
      res.json(listDuplicateGroups(scanner, (entry) => {
        const record = recordOf(entry);
        return { record, keep: keepOf(entry.id, record) };
      }));
    } catch (err) {
      sendError(res, err);
    }
  });

  // Near copies: maps that differ only in their name, a few bytes or the archive variant of a scenery file.
  // Signatures are cached, so only the first search parses the whole library (about 20 s for 16 000 maps).
  const nearCopyStore = new NearCopyStore(cacheDir);
  let nearCopySearch: { signal: AbortSignal; ended: Promise<unknown> } | undefined;
  router.get('/near-copies', async (req, res) => {
    const nobodyWaits = new AbortController(), { signal } = nobodyWaits;
    res.on('close', () => { if (!res.writableEnded) nobodyWaits.abort(); });
    try {
      const threshold = Number(req.query.threshold), all = req.query.all === '1';
      if (!Number.isFinite(threshold) || threshold < 50 || threshold > 100) throw new LibraryError(t('Choose a similarity from 50 to 100 %.'));
      // One that was given up is over in a moment
      while (nearCopySearch?.signal.aborted) await nearCopySearch.ended;
      if (nearCopySearch) throw new LibraryError(t('A search for near copies is already running.'), 409);
      const search = (async (): Promise<NearCopyReport> => {
        try {
          await scanner.scanAsync(false);
          const recordOf = ownerRecords(), firstNameOf = freeFirstNames();
          const candidates = scanner.getAllEntries().map((e) => {
            const record = recordOf(e);
            return { ...candidateOf(e, record, firstNameOf(e.baseName, auditKey(e))), keep: keepOf(e.id, record) };
          });
          const report = await findNearCopies(nearCopyStore, candidates, threshold / 100, { both: decisions.made('both'), all, signal });
          // The groups are of use also when the list of deleted maps cannot be read
          const left = await ratingsLeft(candidates, all, signal).catch((err) => { if (!signal.aborted) console.error('[Soldat Map Studio] Could not look up the ratings of deleted maps:', err); });
          return { ...report, ...(left && { ratingsLeft: left }) };
        } finally {
          nearCopySearch = undefined;
        }
      })();
      nearCopySearch = { signal, ended: search.catch(() => undefined) };
      const report = await search;
      console.log(`[Soldat Map Studio] Near copies at ${threshold} %: ${report.groups.length} groups, ${report.extraCopies} extra copies in ${report.ms} ms`);
      res.json(report);
    } catch (err) {
      if (!signal.aborted) sendError(res, err);
    }
  });

  // Decisions about two copies: both stay, the copy does not get the stars of the deleted one, or the deleted one stays deleted
  router.post('/near-copies/decide', (req, res) => {
    try {
      const { kind, keys, made } = req.body ?? {};
      if (!['both', 'stars', 'deleted'].includes(kind) || typeof made !== 'boolean' || !Array.isArray(keys) || !decisions.decide(kind, [[String(keys[0]), String(keys[1])]], made)) {
        throw new LibraryError(t('This map is no longer in the library. Search again.'));
      }
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Of the maps of a list that has been open for a while: which are gone or are another file by now, and what the owner says of the others
  router.post('/near-copies/now', (req, res) => {
    try {
      if (!scanner.isIndexReady()) throw new LibraryError(t('Map index is loading'), 503);
      const recordOf = ownerRecords(), gone: string[] = [], records: Record<string, OwnerRecord> = {};
      for (const [id, key] of (Array.isArray(req.body?.maps) ? req.body.maps : []) as Array<[string, string]>) {
        const entry = scanner.getMapEntry(id), record = entry && recordOf(entry);
        if (!entry || auditKey(entry) !== key) gone.push(id);
        else if (record) records[id] = record;
      }
      res.json({ gone, records });
    } catch (err) {
      sendError(res, err);
    }
  });

  /** The copies of deleted maps in the library, until the deleted maps or the library change */
  let copiesOfRemoved: { of: string; copies: ReturnType<typeof copiesInLibrary> } | undefined;

  /** Rated or categorised maps that were deleted while their only copies in the library have nothing of it. The owner may
   * have said that a copy is to stay without the stars; `all` lists those too. */
  async function ratingsLeft(library: NearCopyCandidate[], all: boolean, signal: AbortSignal): Promise<RatingLeft[]> {
    const { keys, stale } = labelledLibrary(generatorDir, scanner.getAllEntries());
    const files = new Map((await removedMaps?.() ?? []).map((map) => [map.file, map.path]));
    const outside: NearCopyCandidate[] = [];
    for (const id of stale) {
      const { key, mode, rating, category } = recordFile(keys[id]), file = files.get(key);
      if (scanner.getMapEntry(id) || mode === 'exclude' || !file) continue;
      const stat = await fs.promises.stat(file).catch(() => undefined);
      if (stat) outside.push({ id, name: path.basename(file, path.extname(file)), file, size: stat.size, mtimeMs: stat.mtimeMs, key,
        record: { ...(rating && { rating }), ...(category && { category }) } });
    }
    const of = JSON.stringify([scanner.getIndexStamp(), ...outside.map(({ id, file, mtimeMs }) => [id, file, mtimeMs])]);
    if (copiesOfRemoved?.of !== of) {
      copiesOfRemoved = { of, copies: copiesInLibrary(nearCopyStore, outside, library, SAME_MAP, signal) };
      copiesOfRemoved.copies.catch(() => { copiesOfRemoved = undefined; });
    }
    const left = new Map<string, RatingLeft>(), copies = await copiesOfRemoved.copies, byId = new Map(library.map((map) => [map.id, map]));
    const without = decisions.made('stars'), refused = new Set<string>();
    // A map takes from one removed copy, the one with the most stars. When it is not to have those, it gets no fewer either.
    for (const { id, name, key, record } of outside.sort((a, b) => (b.record!.rating ?? 0) - (a.record!.rating ?? 0))) {
      const found = (copies.get(id) ?? []).map(({ id, score }) => ({ copy: byId.get(id)!, score })), what = record!.rating ? 'rating' : 'category';
      const to = found.some(({ copy }) => copy.record?.[what]) ? undefined : found.find(({ copy }) => !copy.record?.excluded);
      if (!to || left.has(to.copy.id) || refused.has(to.copy.id)) continue;
      if (!all && without(key!, to.copy.key!)) refused.add(to.copy.id);
      else left.set(to.copy.id, { from: id, name, to: to.copy.id, toName: to.copy.name, score: to.score, record: record!, keys: [key!, to.copy.key!] });
    }
    return [...left.values()];
  }

  router.post('/near-copies/hand-over', (req, res) => {
    try {
      const pairs = (Array.isArray(req.body?.pairs) ? req.body.pairs : []).flatMap((pair: { from?: unknown; to?: unknown }) => {
        const from = String(pair?.from ?? ''), to = scanner.getMapEntry(String(pair?.to ?? ''));
        return to && !scanner.getMapEntry(from) ? [{ from: { id: from }, to }] : [];
      });
      if (!pairs.length) throw new LibraryError(t('These maps are no longer in the library. Search again.'), 409);
      res.json({ taken: handOver(generatorDir, pairs).taken } satisfies { taken: OwnedMap[] });
    } catch (err) {
      sendError(res, err);
    }
  });

  /** What the owner said of these maps, for a window that is about to delete them; maps he has not judged are left out */
  router.post('/records', (req, res) => {
    try {
      const recordOf = ownerRecords(), ids: unknown[] = Array.isArray(req.body?.ids) ? req.body.ids : [];
      res.json({ records: ids.flatMap((id): OwnedMap[] => {
        const entry = scanner.getMapEntry(String(id)), record = entry && recordOf(entry);
        return record ? [{ id: entry.id, ...record }] : [];
      }) });
    } catch (err) {
      sendError(res, err);
    }
  });

  // The copies of one map, for its details. One search at a time: the first one after an update reads every map of the
  // library, and those of maps the owner has left meanwhile are not even begun.
  let copySearches: Promise<void> = Promise.resolve();
  router.get('/near-copies/of', (req, res) => {
    copySearches = copySearches.then(async () => {
      if (res.destroyed) return;
      const entry = scanner.getMapEntry(String(req.query.id ?? ''));
      if (!entry) throw new LibraryError(t('This map is no longer in the library. Search again.'), 404);
      const found = await copiesOfMap(nearCopyStore, candidateOf(entry, undefined), scanner.getAllEntries().map((e) => candidateOf(e, undefined)));
      const recordOf = found.length ? recordsIfAny<ReturnType<typeof ownerRecords>>(ownerRecords, () => undefined) : () => undefined;
      res.json({ copies: found.map(({ copy: { id, name }, score }): CopyOfMap => {
        const map = scanner.getMapEntry(id), record = map && recordOf(map);
        return { id, name, score, ...(record && { record }) };
      }) });
    }).catch((err) => sendError(res, err));
  });

  router.get('/near-copies/compare', async (req, res) => {
    try {
      const a = backedUp.find(String(req.query.a ?? '')), b = backedUp.find(String(req.query.b ?? ''));
      if (!a || !b) throw new LibraryError(t('This map is no longer in the library. Search again.'), 404);
      const [bytesA, bytesB] = await Promise.all([fs.promises.readFile(a.file), fs.promises.readFile(b.file)]);
      res.json({ ...compareMaps(bytesA, bytesB), otherPictures: await otherPictures(a.entry.sceneryAssets, b.entry.sceneryAssets) } satisfies PairComparison);
    } catch (err) {
      sendError(res, err);
    }
  });

  // The maps selected on the list: which of them are versions of one map, and in which order to compare them
  router.post('/near-copies/selected', async (req, res) => {
    try {
      const ids = new Set<string>(Array.isArray(req.body?.ids) ? req.body.ids.map(String) : []);
      if (ids.size < 2 || ids.size > MOST_SELECTED) throw new LibraryError(t('Select 2 to {most} maps to compare.', { most: MOST_SELECTED }));
      const entries = [...ids].flatMap((id) => scanner.getMapEntry(id) ?? []);
      if (entries.length < 2) throw new LibraryError(t('The selected maps are no longer in the library.'), 404);
      const recordOf = recordsIfAny<ReturnType<typeof ownerRecords>>(ownerRecords, () => undefined);
      res.json(await compareSelection(entries.map((e) => {
        const record = recordOf(e);
        return { ...candidateOf(e, record), keep: keepOf(e.id, record) };
      })));
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/duplicates/move', async (req, res) => {
    try {
      const mapIds = Array.isArray(req.body?.mapIds) ? req.body.mapIds.map(String) : [];
      if (mapIds.length === 0) throw new LibraryError(t('No files selected.'));
      const response = await runLibraryOperation(async () => {
        await scanner.scanAsync(false);
        const before = scanner.getAllEntries();
        const { kept, ...result } = await moveDuplicateMaps(scanner, mapIds, backupsDir);
        console.log(`[Soldat Map Studio] Duplicates: moved ${result.moved} files to ${result.backupDir}`);
        const meta = await scanner.removeMaps(mapIds);
        return { ...movedAway(result, before, kept, true), meta };
      });
      res.json(response);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/unused-scenery', async (_req, res) => {
    try {
      await scanner.scanAsync(false);
      const { allUnusedNames: _all, ...report } = computeUnusedScenery(scanner);
      res.json(report);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/unused-scenery/move', async (req, res) => {
    try {
      const names = Array.isArray(req.body?.names) ? req.body.names.map(String) : [];
      if (names.length === 0) throw new LibraryError(t('No files selected.'));
      const response = await runLibraryOperation(async () => {
        await scanner.scanAsync(false);
        const result = await moveUnusedScenery(scanner, names, backupsDir);
        console.log(`[Soldat Map Studio] Unused sceneries: moved ${result.moved} files to ${result.backupDir}`);
        return { ...result, meta: await scanner.scanAsync(true) };
      });
      res.json(response);
    } catch (err) {
      sendError(res, err);
    }
  });

  // Letter case of scenery / texture names: checked against a fresh asset index (files renamed in Explorer)
  router.get('/case-mismatches', async (_req, res) => {
    try {
      await scanner.scanAsync(true);
      res.json(computeCaseMismatches(scanner));
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/case-mismatches/rename', async (req, res) => {
    try {
      const files = Array.isArray(req.body?.files)
        ? (req.body.files as Array<{ category?: unknown; diskName?: unknown }>).map((f) => ({
            category: String(f?.category ?? ''),
            diskName: String(f?.diskName ?? ''),
          }))
        : [];
      if (files.length === 0) throw new LibraryError(t('No files selected.'));
      const response = await runLibraryOperation(async () => {
        await scanner.scanAsync(true);
        const result = await renameCaseMismatches(scanner, files, backupsDir);
        console.log(`[Soldat Map Studio] Letter case: renamed ${result.moved} files (${result.backupDir})`);
        return { ...result, meta: await scanner.scanAsync(true) };
      });
      res.json(response);
    } catch (err) {
      sendError(res, err);
    }
  });

  function mapManagementRefused(req: express.Request, needsEnabled = true): string | null {
    if (!LOOPBACK_ADDRESSES.has(req.socket.remoteAddress ?? '')) return t('Map management only works on this computer.');
    if (needsEnabled && !management.enabled()) return t('Map management is off — turn it on in Settings.');
    return null;
  }

  router.get('/manage', (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ enabled: management.enabled() });
  });

  router.put('/manage', (req, res) => {
    const refused = mapManagementRefused(req, false);
    if (refused) {
      res.status(403).json({ error: refused });
      return;
    }
    if (typeof req.body?.enabled !== 'boolean') {
      res.status(400).json({ error: t('Expected true or false.') });
      return;
    }
    try {
      management.set(req.body.enabled);
      console.log(`[Soldat Map Studio] Map management ${management.enabled() ? 'enabled' : 'disabled'}`);
      res.json({ enabled: management.enabled() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/rename', async (req, res) => {
    try {
      const refused = mapManagementRefused(req);
      if (refused) throw new LibraryError(refused, 403);
      const mapId = typeof req.body?.mapId === 'string' ? req.body.mapId : '';
      const response = await runLibraryOperation(async () => {
        await scanner.scanAsync(false);
        const { id, file } = await names.rename(mapId, req.body?.name);
        return { mapId: id, to: file, meta: await scanner.scanAsync(false) };
      });
      res.json(response);
    } catch (err) {
      sendError(res, err);
    }
  });

  /** Gives maps that stay the names chosen for them, after `left` were moved away. One that cannot get its name keeps its own. */
  async function renameKept(chosen: Array<[string, string]>, left: readonly MapIndexEntry[]): Promise<Pick<LibraryMoveResult, 'renamed' | 'renameFailed'> & { undo: LibraryUndo }> {
    const renamed: RenamedMap[] = [], renameFailed: NonNullable<LibraryMoveResult['renameFailed']> = [], undo = { renamed: [] as NonNullable<LibraryUndo['renamed']>, lists: [] as NonNullable<LibraryUndo['lists']> };
    for (const [mapId, wanted] of chosen) {
      const { baseName = '' } = scanner.getMapEntry(mapId) ?? {};
      if (!baseName || wanted === baseName) continue;
      try {
        const { from, id, name, file, old, crc32, lists } = await names.rename(mapId, wanted, left);
        renamed.push({ from, id, name, file });
        undo.renamed.push({ id, crc32, name: old });
        undo.lists.push(...lists);
      } catch (err) {
        if (!(err instanceof LibraryError)) console.error(`[Soldat Map Studio] ${baseName} could not be renamed:`, err);
        renameFailed.push({ name: baseName, error: errorText(err) });
      }
    }
    if (renamed.length) await scanner.scanAsync(false);
    return { ...(renamed.length && { renamed }), ...(renameFailed.length && { renameFailed }), undo: renamed.length ? undo : {} };
  }

  /** The best of several maps that want one name: his stars decide, then the newer pictures of the sceneries, then the newer file */
  async function bestOf(maps: Array<{ entry: MapIndexEntry; row: RandomName }>) {
    const stars = ({ row: { record } }: typeof maps[number]) => (record?.excluded ? -1 : record?.rating ?? 0);
    let [best] = maps;
    for (const map of maps.slice(1)) {
      let better = stars(map) - stars(best);
      if (!better) {
        const pictures = await otherPictures(best.entry.sceneryAssets, map.entry.sceneryAssets), count = (side: string) => pictures.filter(({ newer }) => newer === side).length;
        better = count('right') - count('left') || map.entry.mtimeMs - best.entry.mtimeMs;
      }
      if (better > 0) best = map;
    }
    return best;
  }

  // Maps with a random ending whose first name is known: those that can have it back, then those whose name another map has now
  router.get('/first-names', async (_req, res) => {
    try {
      if (!scanner.isIndexReady()) throw new LibraryError(t('Map index is loading'), 503);
      const library = scanner.getAllEntries(), known = firstNames.all(), byName = new Map(library.map((entry) => [entry.baseName.toLowerCase(), entry]));
      const recordOf = recordsIfAny<ReturnType<typeof ownerRecords>>(ownerRecords, () => undefined);
      const free = new Map<string, Array<{ entry: MapIndexEntry; row: RandomName }>>(), taken: RandomName[] = [];
      for (const entry of library) {
        const { id, baseName: name, crc32, hasThumbnail } = entry, key = auditKey(entry), firstName = hasRandomEnding(name) ? known.get(key) : undefined;
        if (!firstName) continue;
        const wanted = firstName.toLowerCase(), holder = byName.get(wanted), record = recordOf(entry);
        if (wanted === name.toLowerCase()) continue;
        const row: RandomName = { id, key, name, firstName, crc32, hasThumbnail, ...(record && { record }), ...(holder && { holder: { id: holder.id, name: holder.baseName } }) };
        if (holder) taken.push(row);
        else free.set(wanted, [...free.get(wanted) ?? [], { entry, row }]);
      }
      for (const maps of free.values()) if (maps[0].row.firstName.length <= LONGEST_SERVER_NAME) (await bestOf(maps)).row.suggested = true;
      const inOrder = (a: RandomName, b: RandomName) => a.firstName.toLowerCase().localeCompare(b.firstName.toLowerCase(), 'en') || Number(!!b.suggested) - Number(!!a.suggested) || a.name.localeCompare(b.name, 'en');
      res.json({ maps: [...[...free.values()].flat().map(({ row }) => row).sort(inOrder), ...taken.sort(inOrder)] });
    } catch (err) {
      sendError(res, err);
    }
  });

  // [map, its key] of the maps that get their first names back, in one step
  router.post('/first-names', async (req, res) => {
    try {
      const refused = mapManagementRefused(req);
      if (refused) throw new LibraryError(refused, 403);
      const maps = (Array.isArray(req.body?.maps) ? req.body.maps : []) as Array<[string, string]>;
      if (!maps.length) throw new LibraryError(t('No files selected.'));
      res.json(await runLibraryOperation(async (): Promise<FirstNamesResult> => {
        if (!scanner.isIndexReady()) throw new LibraryError(t('Map index is loading'), 503);
        // A file another program put in place since is another map
        await scanner.scanAsync(false);
        const firstNameOf = freeFirstNames(), given = new Set<string>(), chosen: Array<[string, string]> = [], failed: NonNullable<LibraryMoveResult['renameFailed']> = [];
        for (const [id, key] of maps) {
          const entry = scanner.getMapEntry(String(id)), name = entry && auditKey(entry) === key ? firstNameOf(entry.baseName, key) : undefined;
          // In two folders both files could have the name
          if (name && !given.has(name.toLowerCase())) {
            given.add(name.toLowerCase());
            chosen.push([entry!.id, name]);
          } else failed.push({ name: entry?.baseName ?? String(id), error: entry && auditKey(entry) === key ? t('Another map has its first name by now.') : t('This map is no longer in the library. Search again.') });
        }
        const { undo, renamed, renameFailed = [] } = await renameKept(chosen, []);
        failed.push(...renameFailed);
        console.log(`[Soldat Map Studio] First names: ${renamed?.length ?? 0} maps renamed, ${failed.length} not`);
        return { ...(renamed && { renamed, undo }), ...(failed.length && { renameFailed: failed }), meta: scanner.getMeta() };
      }));
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/delete', async (req, res) => {
    try {
      const refused = mapManagementRefused(req);
      if (refused) throw new LibraryError(refused, 403);
      const mapIds = Array.isArray(req.body?.mapIds) ? req.body.mapIds.map(String) : [];
      if (mapIds.length === 0) throw new LibraryError(t('No files selected.'));
      // Of near copies the owner keeps one: [deleted map, map that stays]
      const pairs = (value: unknown): Array<[string, string]> => (Array.isArray(value) ? value : []).map((pair: unknown[]) => [String(pair?.[0]), String(pair?.[1])]);
      const kept = pairs(req.body?.kept), deleted = new Set(mapIds);
      // The names chosen for maps that stay: [map that stays, its name from now on]
      const chosen = pairs(req.body?.names).filter(([id]) => !deleted.has(id));
      // The files the owner decided about: [map, its key]. After a renaming or an undo another file can have the same id
      const files = pairs(req.body?.files);
      const response = await runLibraryOperation(async () => {
        if (!scanner.isIndexReady()) throw new LibraryError(t('Map index is loading'), 503);
        const other = files.find(([id, key]) => { const entry = scanner.getMapEntry(id); return !entry || auditKey(entry) !== key; });
        if (other) throw new LibraryError(t('Nothing was deleted: {name} is another file by now or has left the library. Load the list again.', { name: other[0].split(/[/:]/).at(-1)! }), 409);
        const before = scanner.getAllEntries();
        // Each step by itself leaves the maps whole. What the deleted map gives goes over while both have their own names.
        const result = movedAway(await deleteMaps(mapIds), before, kept.filter(([id]) => deleted.has(id)));
        const { undo, ...renaming } = result.undo ? await renameKept(chosen, before.filter(({ id }) => deleted.has(id))) : { undo: {} };
        return { ...result, ...renaming, ...(result.undo && { undo: { ...result.undo, ...undo } }), meta: scanner.getMeta() };
      });
      res.json(response);
    } catch (err) {
      sendError(res, err);
    }
  });

  /** Moves maps to the backups and takes them out of the index */
  async function deleteMaps(mapIds: string[]): Promise<LibraryMoveResult> {
    const result = await deleteMapFiles(scanner, mapIds, backupsDir);
    console.log(`[Soldat Map Studio] Deleted maps: moved ${result.moved} files to ${result.backupDir}`);
    onDeleted?.();
    await scanner.removeMaps(mapIds);
    return result;
  }

  /** The map of the library with this file: under this id, or under another one when it got another name since */
  function withKey(id: string, key: string): MapIndexEntry | undefined {
    const there = scanner.getMapEntry(id);
    return there && auditKey(there) === key ? there : scanner.getAllEntries().find((entry) => auditKey(entry) === key);
  }

  /** Puts maps that had come back in their places in the backups again. One that cannot be moved stays in the library. */
  async function putAway(maps: Array<{ entry: MapIndexEntry; file: string; was: string }>): Promise<Pick<LibraryRestoreResult, 'failed'> & { left: string[] }> {
    const failed: LibraryRestoreResult['failed'] = [], gone: typeof maps = [];
    for (const map of maps) {
      try {
        await backedUp.putAway(map.entry.fullPath, map.file, map.was);
        gone.push(map);
      } catch (err) {
        console.error(`[Soldat Map Studio] ${map.entry.fullPath} could not go back to the backups:`, err);
        failed.push({ name: map.entry.fileName, error: errorText(err) });
      }
    }
    if (gone.length) {
      await scanner.removeMaps(gone.map(({ entry }) => entry.id));
      try { names.wentBack(gone.map(({ entry: { id, crc32, fileSize }, was }) => ({ id, crc32, fileSize, was }))); }
      catch (err) { logOnce('What the owner said of maps that went back to the backups waits under the names they had last', err); }
    }
    return { failed, left: gone.map(({ entry }) => entry.id) };
  }

  /** Puts maps of the backups back in their places, and what the owner said of them applies again. With `freeName` one whose
   * place is taken by now comes back beside the map that has its name. */
  async function restoreMaps(files: string[], freeName = false) {
    const { restored, failed } = await backedUp.restore(files, freeName);
    if (restored.length) {
      await scanner.scanAsync(false);
      await names.returned(restored).catch((err) => logOnce('What the owner said of restored maps waits until the ratings can be read', err));
    }
    console.log(`[Soldat Map Studio] Put back maps: ${restored.length}, failed: ${failed.length}`);
    return { restored, failed };
  }

  /** So many maps deleted in one go were picked by a button and not looked at one by one */
  const MANY = 10;
  /** The deleted maps that can be brought back, the newest first, each with its file as the search for copies needs it. One that
   * has been put back by hand in its old place is none any more. */
  async function deletedMaps(): Promise<Array<{ map: DeletedMap; candidate: DeletedCandidate }>> {
    const library = scanner.getAllEntries(), present = new Map(library.map((entry) => [auditKey(entry), entry]));
    const { keys, excluded } = recordsIfAny<Pick<ReturnType<typeof labelledLibrary>, 'keys' | 'excluded'>>(() => labelledLibrary(generatorDir, library), { keys: {}, excluded: () => false });
    const firstNameOf = freeFirstNames();
    const folderOf = (file: string) => path.relative(backupsDir, file).split(path.sep)[0], removed = await removedMaps?.() ?? [], together = new Map<string, number>();
    for (const { path: file } of removed) together.set(folderOf(file), (together.get(folderOf(file)) ?? 0) + 1);
    const places = new Map<string, Map<string, string>>(), known = new Set<string>(), maps: Array<{ map: DeletedMap; candidate: DeletedCandidate }> = [];
    for (const { file: key, path: file, ground } of [...removed].reverse()) {
      const id = path.relative(backupsDir, file).replaceAll('\\', '/'), folder = folderOf(file), stat = fs.statSync(file, { throwIfNoEntry: false });
      if (!stat) continue;
      if (!places.has(folder)) places.set(folder, backedUp.placesIn(folder));
      const place = places.get(folder)!.get(id), mapId = scanner.mapIdAt(place ?? ''), own = mapId && idOfRemoved(keys, mapId, key), same = present.get(key), there = mapId && scanner.getMapEntry(mapId);
      // Deleted, put back and deleted again: the last copy stands for all
      if ((there && auditKey(there) === key) || known.has(mapId + '|' + key)) continue;
      known.add(mapId + '|' + key);
      const record = own && recordFile(keys[own]), name = path.basename(file, path.extname(file)), firstName = firstNameOf(name, key), bulk = together.get(folder)! >= MANY && !excluded(fileOfKey(key));
      maps.push({ map: { file: id, name, key, deleted: folder.replace(/^deleted-maps-/, ''), ...(bulk && { bulk }), ...(same && { same: same.baseName }), ...(firstName && { firstName }), ...(record && { record: {
        ...(record.rating && { rating: record.rating }), ...(record.mode === 'exclude' ? { excluded: true } : record.category && { category: record.category }) } }) },
        candidate: { id, name, file, key, size: stat.size, mtimeMs: stat.mtimeMs, ground, place: place ?? path.basename(file), bulk } });
    }
    return maps;
  }

  router.get('/removed', async (_req, res) => {
    try {
      res.json({ maps: (await deletedMaps()).map(({ map }) => map) });
    } catch (err) {
      sendError(res, err);
    }
  });

  const review = new RemovedReview(scanner, nearCopyStore, cacheDir);
  // Which deleted maps are worth another look. The first search takes a minute in a large library, so until it is done the answer
  // is how far it got; a later one knows the pairs and takes seconds.
  router.get('/removed/review', async (_req, res) => {
    try {
      if (!scanner.isIndexReady()) throw new LibraryError(t('Map index is loading'), 503);
      const running = review.running(), deleted = running ? [] : (await deletedMaps()).filter(({ map }) => !map.same);
      const search = running ?? review.search(deleted.map(({ candidate }) => candidate)), { copies, gone, done, total, problem } = await review.wait(search, 700);
      if (problem) throw problem;
      if (!copies || running) {
        res.json({ done, total } satisfies DeletedMapsReview);
        return;
      }
      const recordOf = recordsIfAny<ReturnType<typeof ownerRecords>>(ownerRecords, () => undefined), stays = decisions.made('deleted');
      const best = new Map<string, DeletedMapReview>(), byFile = new Map(deleted.map(({ map }) => [map.file, map]));
      /** Of several deleted maps that could take the place of one copy: the one he judged, with the most new pictures, with a name of its own */
      const worth = ({ file, newer }: DeletedMapReview) => { const { name, record } = byFile.get(file)!; return [record ? 1 : 0, newer, hasRandomEnding(name) ? 0 : 1]; };
      const maps = deleted.flatMap(({ map: { file, key, bulk } }): DeletedMapReview[] => {
        const left = (copies.get(file) ?? []).flatMap((copy) => { const entry = scanner.getMapEntry(copy.id); return entry ? [{ ...copy, entry, key: auditKey(entry) }] : []; });
        if (stays(key, key) || left.some((copy) => stays(key, copy.key))) return [];
        const [copy] = left, reasons: DeletedReason[] = !copy ? gone!.has(file) ? ['gone'] : [] : [
          ...(left.every(({ newer }) => newer > 0) ? ['scenery' as const] : []), ...(copy.play.includes('Polygon types') ? ['types' as const] : []),
          ...(copy.play.some((label) => label !== 'Polygon types') ? ['play' as const] : [])];
        // Of those he deleted by himself only the loss of new pictures can have escaped him
        if (!reasons.length || (!bulk && reasons[0] !== 'scenery')) return [];
        const record = copy && recordOf(copy.entry);
        const row: DeletedMapReview = { file, reasons, newer: copy?.newer ?? 0, play: copy?.play ?? [], ...(copy && { copy: { id: copy.id, name: copy.entry.baseName, key: copy.key, ...(record && { record }) } }) };
        if (bulk && reasons.join() === 'scenery' && !copy.older && !record?.excluded) {
          const other = best.get(copy.id), [a, b] = [worth(row), other && worth(other)], at = b ? a.findIndex((n, i) => n !== b[i]) : 0;
          if (!b || (at >= 0 && a[at] > b[at])) best.set(copy.id, row);
        }
        return [row];
      });
      for (const row of best.values()) row.swap = true;
      res.json({ maps: maps.sort((a, b) => b.newer - a.newer) } satisfies DeletedMapsReview);
    } catch (err) {
      sendError(res, err);
    }
  });

  // A deleted map, and after it the maps of the library most like it, for the comparison window
  router.get('/removed/similar', async (req, res) => {
    try {
      const id = String(req.query.file ?? ''), found = backedUp.find(id);
      if (!found || !backedUp.fileOf(id)) throw new LibraryError(t('The file is no longer in the backups.'), 404);
      const recordOf = recordsIfAny<ReturnType<typeof ownerRecords>>(ownerRecords, () => undefined), { entry, file } = found;
      const outside = { ...candidateOf(entry, undefined, freeFirstNames()(entry.baseName, auditKey(entry))), id, file }, maps = (entries: readonly MapIndexEntry[]) => entries.map((e) => candidateOf(e, recordOf(e)));
      // The copies the search has found, the nearest first; without any the whole library is looked through
      const known = maps(review.copiesOf(id).flatMap((copy) => scanner.getMapEntry(copy) ?? [])), copies = known.length ? await nearestCopies(nearCopyStore, outside, known, 0, known.length) : [];
      const place = new Map(known.map((copy, i) => [copy.id, i]));
      const members = copies.length > 1 ? [copies[0], ...copies.slice(1).sort((a, b) => place.get(a.id)! - place.get(b.id)!)]
        : await nearestCopies(nearCopyStore, outside, maps(scanner.getAllEntries()));
      if (!members.length) throw new LibraryError(t('Could not read: {names}', { names: entry.fileName }));
      res.json({ members });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/restore', async (req, res) => {
    try {
      const refused = mapManagementRefused(req);
      if (refused) throw new LibraryError(refused, 403);
      const files = Array.isArray(req.body?.files) ? req.body.files.map(String) : [], { both } = req.body ?? {};
      if (files.length === 0) throw new LibraryError(t('No files selected.'));
      res.json(await runLibraryOperation(async (): Promise<LibraryRestoreResult> => {
        const { restored, failed } = await restoreMaps(files, true), undo: LibraryUndo = { back: restored.map(({ id, file, was }) => ({ id, key: auditKey(scanner.getMapEntry(id)!), file, was })) };
        // The copy it was compared with stays too: that pair is not asked about again
        const pairs: Array<[string, string]> = Array.isArray(both) ? [[String(both[0]), String(both[1])]] : [];
        try { if (restored.length && decisions.decide('both', pairs, true)) undo.decided = { kind: 'both', pairs }; }
        catch (err) { console.error('[Soldat Map Studio] That both copies stay could not be noted:', err); }
        return { restored: restored.map(({ id, name, was }) => ({ id, name, ...(was !== id && { old: was.split(/[/:]/).at(-1) }) })), failed, moved: 0, ...(restored.length && { undo }), meta: scanner.getMeta() };
      }));
    } catch (err) {
      sendError(res, err);
    }
  });

  // Deleted maps take the places of their copies in the library. Each comes back before its copy goes, under a free name while
  // the copy still has its own: whatever fails or is cut off in between, one of the two is in the library.
  router.post('/removed/swap', async (req, res) => {
    try {
      const refused = mapManagementRefused(req);
      if (refused) throw new LibraryError(refused, 403);
      const asked = (Array.isArray(req.body?.maps) ? req.body.maps : []) as Array<Partial<LibrarySwap> | null>;
      if (!asked.length) throw new LibraryError(t('No files selected.'));
      res.json(await runLibraryOperation(async (): Promise<LibrarySwapResult> => {
        if (!scanner.isIndexReady()) throw new LibraryError(t('Map index is loading'), 503);
        const failed: LibraryMoveResult['failed'] = [], wanted = new Map<string, LibrarySwap>(), copies = new Set<string>();
        const inPlace = ({ id, key }: LibrarySwap) => { const entry = scanner.getMapEntry(id); return !!entry && auditKey(entry) === key; };
        const missing = (file: string) => failed.push({ name: path.posix.basename(file), error: t('Its copy is no longer in the library. Search again.') });
        for (const one of asked) {
          const swap: LibrarySwap = { file: String(one?.file), id: String(one?.id), key: String(one?.key), ...(typeof one?.name === 'string' && { name: one.name }) };
          if (!inPlace(swap) || copies.has(swap.id)) {
            missing(swap.file);
            continue;
          }
          copies.add(swap.id);
          wanted.set(swap.file, swap);
        }
        const came = await restoreMaps([...wanted.keys()], true), swapOf = ({ file }: RestoredMap) => wanted.get(file)!;
        failed.push(...came.failed);
        const library = scanner.getAllEntries(), ready = came.restored.filter((map) => inPlace(swapOf(map)));
        const away: LibraryMoveResult = !ready.length ? { moved: 0, failed: [], backupDir: null }
          : await deleteMaps(ready.map((map) => swapOf(map).id)).catch((err) => ({ moved: 0, failed: [{ name: '', error: errorText(err) }], backupDir: null }));
        failed.push(...away.failed);
        const swapped = ready.filter((map) => !scanner.getMapEntry(swapOf(map).id)), stuck = came.restored.filter((map) => !swapped.includes(map));
        for (const map of stuck) if (!ready.includes(map)) missing(map.file);
        failed.push(...(await putAway(stuck.map((map) => ({ ...map, entry: scanner.getMapEntry(map.id)! })))).failed);
        const pairs = swapped.map((map): [string, string] => [auditKey(scanner.getMapEntry(map.id)!), swapOf(map).key]);
        const result = movedAway(away, library, swapped.map((map) => [swapOf(map).id, map.id]), true);
        const ownName = ({ was }: RestoredMap) => was.split(/[/:]/).at(-1)!;
        const { undo, ...renaming } = await renameKept(swapped.map((map) => [map.id, swapOf(map).name ?? ownName(map)]), library.filter(({ id }) => copies.has(id) && !scanner.getMapEntry(id)));
        // Neither the copy nor the map that took its place is offered again beside the other one
        try { decisions.decide('deleted', pairs, true); }
        catch (err) { console.error('[Soldat Map Studio] The swapped maps could not be noted:', err); }
        const named = new Map(renaming.renamed?.map((map) => [map.from, map])), places = new Map(away.backupDir ? [...backedUp.placesIn(path.basename(away.backupDir))].map(([file, place]) => [place, file]) : []);
        const before = new Map(library.map((entry) => [entry.id, entry.fullPath])), idNow = (id: string) => named.get(id)?.id ?? id;
        // The free name a map had until its copy was gone is not worth a word
        const renamed = swapped.flatMap((map) => named.get(map.id) ?? []).filter(({ from, name }) => name !== ownName(came.restored.find(({ id }) => id === from)!));
        return { ...result, ...renaming, renamed: renamed.length ? renamed : undefined, failed, restored: swapped.map((map) => ({ file: map.file, copy: swapOf(map).id, id: idNow(map.id), name: named.get(map.id)?.name ?? map.name })),
          ...(result.undo && { undo: { ...result.undo, ...undo, decided: { kind: 'deleted', pairs },
            back: swapped.map((map, i) => ({ id: idNow(map.id), key: pairs[i][0], file: map.file, was: map.was, copy: places.get(before.get(swapOf(map).id)!) })) } }), meta: scanner.getMeta() };
      }));
    } catch (err) {
      sendError(res, err);
    }
  });

  // Takes a deletion, a restoring, a swap or a decision back, in one step. Maps get their names from before again, before others come:
  // they may have the same name. Those of a swap leave only once their copies are back.
  router.post('/undo', async (req, res) => {
    try {
      const { folder, back, step, marks, renamed: named, lists, decided } = (req.body ?? {}) as LibraryUndo;
      const forget = () => { if (decided) decisions.decide(decided.kind, decided.pairs, false); };
      if (decided && !folder && !back) {
        forget();
        res.json({ restored: [], moved: 0, failed: [], meta: scanner.getMeta() } satisfies LibraryRestoreResult);
        return;
      }
      const refused = mapManagementRefused(req);
      if (refused) throw new LibraryError(refused, 403);
      res.json(await runLibraryOperation(async (): Promise<LibraryRestoreResult> => {
        const inBackup = (file: string) => fs.existsSync(backedUp.fileOf(file) ?? '');
        const leaving = (Array.isArray(back) ? back : []).filter(({ id, key, file }) => backedUp.fileOf(file) && !inBackup(file) && withKey(id, key));
        const coming = typeof folder === 'string' ? backedUp.inFolder(folder) : [];
        const renaming = (Array.isArray(named) ? named : []).filter(({ id, crc32 }) => scanner.getMapEntry(String(id))?.crc32 === crc32);
        if (!leaving.length && !coming.length && !renaming.length) throw new LibraryError(t('There is nothing to undo any more.'), 409);
        const renamed: RenamedMap[] = [], kept: LibraryRestoreResult['failed'] = [];
        for (const { id, name } of renaming) {
          try {
            const back = await names.rename(id, name, [], false);
            renamed.push({ from: back.from, id: back.id, name: back.name, file: back.file });
          } catch (err) {
            kept.push({ name: id, error: errorText(err) });
          }
        }
        if (renamed.length) {
          await scanner.scanAsync(false);
          try { undoInLists(generatorDir, Array.isArray(lists) ? lists : []); }
          catch (err) { console.error('[Soldat Map Studio] The saved lists still have the names that were taken back:', err); }
        }
        const { restored, failed } = coming.length ? await restoreMaps(coming) : { restored: [], failed: [] };
        const unmark = (entry: MapIndexEntry, key = auditKey(entry)) => (Array.isArray(marks) ? marks : []).filter((mark) => mark.key === key)
          .forEach(({ favorite, tags }) => userData.update(entry.id, { ...(favorite && { favorite: false }), removeTags: tags }));
        const going = leaving.filter(({ copy }) => !copy || !inBackup(copy)).map((map) => ({ ...map, entry: withKey(renamed.find(({ from }) => from === map.id)?.id ?? map.id, map.key)! }));
        // A swap is undone pair by pair: a map may be asked about again as soon as its copy is back, whatever becomes of the others
        const open = new Set(going.filter(({ copy }) => copy).map(({ key }) => key));
        try { if (decided) decisions.decide(decided.kind, decided.pairs.filter(([key]) => open.has(key)), false); }
        catch (err) { console.error('[Soldat Map Studio] That a swap was undone could not be noted:', err); }
        // What a map took over from its copy goes with the copy; its stars and category follow in the step below
        for (const { entry, copy } of going) if (copy) unmark(entry);
        const away = await putAway(going);
        const answer: LibraryRestoreResult = { restored: restored.map(({ id, name }) => ({ id, name })), moved: away.left.length, ...(away.left.length && { left: away.left }),
          ...(renamed.length && { renamed }), failed: [...kept, ...failed, ...away.failed], meta: scanner.getMeta() };
        // While a map could not come back, the one that stayed keeps what it took over
        if (answer.failed.length) return answer;
        try {
          forget();
          // The maps of a swap have left by now, and their records with them
          if (Number.isSafeInteger(step) && !takeBack(generatorDir, step!, (id) => !!back || !!scanner.getMapEntry(id))) {
            answer.takenProblem = t('This change of the ratings can no longer be undone.');
          }
          for (const { id, key } of Array.isArray(marks) && !back ? marks : []) {
            const entry = withKey(String(id), key);
            if (entry) unmark(entry);
          }
        } catch (err) {
          console.error('[Soldat Map Studio] The ratings the maps that stayed had taken over could not be taken back:', err);
          answer.takenProblem = err instanceof Error ? err.message : String(err);
        }
        return answer;
      }));
    } catch (err) {
      sendError(res, err);
    }
  });

  return Object.assign(router, { close: () => { review.close(); nearCopyStore.close(); }, names });
}
